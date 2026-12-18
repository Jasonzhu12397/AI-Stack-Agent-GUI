package exec

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

// SwitchTarget describes one manageable switch. Credentials are never read
// from the topology document; callers resolve them from the secret store/env.
type SwitchTarget struct {
	DeviceID    string `json:"device_id"`
	Host        string `json:"host"`
	Port        int    `json:"port,omitempty"`
	Username    string `json:"username"`
	Password    string `json:"-"`
	HostKeyFile string `json:"host_key_file,omitempty"`
	Vendor      string `json:"vendor,omitempty"`
	Insecure    bool   `json:"insecure_ignore_host_key,omitempty"`
}

type SwitchApplyResult struct {
	DeviceID string `json:"device_id"`
	Status   string `json:"status"`
	DryRun   bool   `json:"dry_run"`
	Commands string `json:"commands,omitempty"`
	Output   string `json:"output,omitempty"`
	Error    string `json:"error,omitempty"`
}

var (
	ErrSwitchCredentialsMissing = errors.New("switch SSH credentials are not configured")
	ErrSwitchHostKeyMissing     = errors.New("switch SSH host key verification is not configured")
)

func switchPort(target SwitchTarget) int {
	if target.Port > 0 {
		return target.Port
	}
	return 22
}

func renderSwitchScript(target SwitchTarget, config string) (string, error) {
	config = strings.TrimSpace(config)
	if config == "" {
		return "", fmt.Errorf("switch %s: generated configuration is empty", target.DeviceID)
	}
	if strings.Contains(config, "\x00") {
		return "", fmt.Errorf("switch %s: configuration contains NUL bytes", target.DeviceID)
	}
	vendor := strings.ToLower(strings.TrimSpace(target.Vendor))
	if vendor == "" {
		vendor = "arista"
	}
	switch vendor {
	case "arista", "eos", "cisco", "nxos", "ios":
		return "configure terminal\n" + config + "\nend\nwrite memory\nexit\n", nil
	default:
		return "", fmt.Errorf("switch %s: unsupported vendor %q", target.DeviceID, vendor)
	}
}

func hostKeyCallback(target SwitchTarget) (ssh.HostKeyCallback, error) {
	if target.Insecure {
		return ssh.InsecureIgnoreHostKey(), nil // explicitly opt-in for lab only
	}
	if strings.TrimSpace(target.HostKeyFile) == "" {
		return nil, ErrSwitchHostKeyMissing
	}
	callback, err := knownhosts.New(target.HostKeyFile)
	if err != nil {
		return nil, fmt.Errorf("switch %s: invalid known_hosts file: %w", target.DeviceID, err)
	}
	return callback, nil
}

func dialSwitch(ctx context.Context, target SwitchTarget, timeout time.Duration) (*ssh.Client, error) {
	if strings.TrimSpace(target.Host) == "" || strings.TrimSpace(target.Username) == "" || target.Password == "" {
		return nil, ErrSwitchCredentialsMissing
	}
	callback, err := hostKeyCallback(target)
	if err != nil {
		return nil, err
	}
	addr := net.JoinHostPort(target.Host, fmt.Sprint(switchPort(target)))
	dialer := net.Dialer{Timeout: timeout}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("switch %s: dial %s: %w", target.DeviceID, addr, err)
	}
	cfg := &ssh.ClientConfig{
		User:            target.Username,
		Auth:            []ssh.AuthMethod{ssh.Password(target.Password)},
		HostKeyCallback: callback,
		Timeout:         timeout,
	}
	clientConn, chans, reqs, err := ssh.NewClientConn(conn, addr, cfg)
	if err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("switch %s: SSH handshake failed: %w", target.DeviceID, err)
	}
	return ssh.NewClient(clientConn, chans, reqs), nil
}

// requiredConfigMarkers extracts stable, non-comment lines that must be visible
// in the running configuration for a push to count as verified.
func requiredConfigMarkers(config string) []string {
	var markers []string
	for _, raw := range strings.Split(config, "\n") {
		line := strings.Join(strings.Fields(raw), " ")
		if line == "" || line == "!" || strings.HasPrefix(line, "!") {
			continue
		}
		if strings.HasPrefix(line, "hostname ") ||
			strings.HasPrefix(line, "router bgp ") ||
			strings.HasPrefix(line, "neighbor ") ||
			strings.HasPrefix(line, "network ") ||
			strings.HasPrefix(line, "ip address ") ||
			strings.HasPrefix(line, "interface ") ||
			strings.HasPrefix(line, "address-family ") ||
			strings.HasPrefix(line, "bgp router-id ") {
			markers = append(markers, line)
		}
	}
	return markers
}

func runSwitchScript(ctx context.Context, target SwitchTarget, script string, timeout time.Duration) (string, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	client, err := dialSwitch(ctx, target, timeout)
	if err != nil {
		return "", err
	}
	defer client.Close()
	session, err := client.NewSession()
	if err != nil {
		return "", fmt.Errorf("switch %s: open session: %v", target.DeviceID, err)
	}
	defer session.Close()
	var out bytes.Buffer
	session.Stdout = &out
	session.Stderr = &out
	if err := session.RequestPty("vt100", 120, 40, ssh.TerminalModes{ssh.ECHO: 0}); err != nil {
		return out.String(), fmt.Errorf("switch %s: request pty: %v", target.DeviceID, err)
	}
	session.Stdin = strings.NewReader(script)
	if err := session.Shell(); err != nil {
		return out.String(), fmt.Errorf("switch %s: start shell: %v", target.DeviceID, err)
	}
	done := make(chan error, 1)
	go func() { done <- session.Wait() }()
	select {
	case <-ctx.Done():
		_ = session.Signal(ssh.SIGKILL)
		return out.String(), fmt.Errorf("switch %s: command timed out: %v", target.DeviceID, ctx.Err())
	case waitErr := <-done:
		if waitErr != nil {
			return out.String(), fmt.Errorf("switch %s: CLI session failed: %v", target.DeviceID, waitErr)
		}
	}
	return out.String(), nil
}

func readRunningConfig(ctx context.Context, target SwitchTarget) (string, error) {
	cmd := strings.TrimSpace(os.Getenv("SWITCH_SSH_READ_CONFIG_COMMAND"))
	if cmd == "" {
		cmd = "show running-config"
	}
	return runSwitchScript(ctx, target, cmd+"\nexit\n", 25*time.Second)
}

// VerifyConfig reads the running configuration back and requires every critical
// rendered line to be present. It never reports success from a mere HTTP 200.
func VerifyConfig(ctx context.Context, target SwitchTarget, config string) SwitchApplyResult {
	result := SwitchApplyResult{DeviceID: target.DeviceID}
	markers := requiredConfigMarkers(config)
	if len(markers) == 0 {
		result.Status = "VERIFY_FAILED"
		result.Error = "no critical configuration markers to verify"
		return result
	}
	output, err := readRunningConfig(ctx, target)
	result.Output = output
	if err != nil {
		result.Status = "VERIFY_FAILED"
		result.Error = err.Error()
		return result
	}
	normalized := strings.Join(strings.Fields(output), " ")
	for _, marker := range markers {
		if !strings.Contains(normalized, strings.Join(strings.Fields(marker), " ")) {
			result.Status = "VERIFY_FAILED"
			result.Error = fmt.Sprintf("running configuration is missing marker: %s", marker)
			return result
		}
	}
	result.Status = "VERIFIED"
	return result
}

// ApplyConfig renders and pushes one switch configuration. Missing
// credentials or host-key policy fail closed; dry-run only renders commands and
// never opens a network connection.
func ApplyConfig(ctx context.Context, target SwitchTarget, config string, dryRun bool) SwitchApplyResult {
	script, err := renderSwitchScript(target, config)
	result := SwitchApplyResult{DeviceID: target.DeviceID, DryRun: dryRun}
	if err != nil {
		result.Status = "FAILED"
		result.Error = err.Error()
		return result
	}
	result.Commands = script
	if dryRun {
		result.Status = "DRY_RUN"
		return result
	}
	if target.Insecure && !strings.EqualFold(strings.TrimSpace(os.Getenv("SWITCH_ALLOW_INSECURE_HOST_KEY")), "true") {
		result.Status = "FAILED"
		result.Error = "insecure host key mode requires SWITCH_ALLOW_INSECURE_HOST_KEY=true"
		return result
	}
	timeout := 25 * time.Second
	output, err := runSwitchScript(ctx, target, script, timeout)
	result.Output = output
	if err != nil {
		result.Status = "FAILED"
		result.Error = err.Error()
		return result
	}
	result.Status = "APPLIED"
	return result
}

// ApplyAndVerify pushes the config, then reads the running configuration back.
func ApplyAndVerify(ctx context.Context, target SwitchTarget, config string, dryRun bool) SwitchApplyResult {
	result := ApplyConfig(ctx, target, config, dryRun)
	if result.Status != "APPLIED" {
		return result
	}
	verify := VerifyConfig(ctx, target, config)
	verify.DryRun = false
	if verify.Status == "VERIFIED" {
		result.Status = "VERIFIED"
		result.Output = verify.Output
		return result
	}
	result.Status = "VERIFY_FAILED"
	result.Error = verify.Error
	result.Output = verify.Output
	return result
}
