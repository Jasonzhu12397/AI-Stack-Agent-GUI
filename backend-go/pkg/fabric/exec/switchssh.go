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
		return "configure terminal\n" + config + "\nend\nwrite memory\n", nil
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
	if target.Insecure && strings.EqualFold(strings.TrimSpace(os.Getenv("SWITCH_ALLOW_INSECURE_HOST_KEY")), "true") == false {
		result.Status = "FAILED"
		result.Error = "insecure host key mode requires SWITCH_ALLOW_INSECURE_HOST_KEY=true"
		return result
	}
	timeout := 25 * time.Second
	if ctx == nil {
		ctx = context.Background()
	}
	client, err := dialSwitch(ctx, target, timeout)
	if err != nil {
		result.Status = "FAILED"
		result.Error = err.Error()
		return result
	}
	defer client.Close()

	session, err := client.NewSession()
	if err != nil {
		result.Status = "FAILED"
		result.Error = fmt.Sprintf("switch %s: open session: %v", target.DeviceID, err)
		return result
	}
	defer session.Close()

	var out bytes.Buffer
	session.Stdout = &out
	session.Stderr = &out
	if err := session.RequestPty("vt100", 80, 40, ssh.TerminalModes{ssh.ECHO: 0}); err != nil {
		result.Status = "FAILED"
		result.Error = fmt.Sprintf("switch %s: request pty: %v", target.DeviceID, err)
		return result
	}
	session.Stdin = strings.NewReader(script)
	if err := session.Shell(); err != nil {
		result.Status = "FAILED"
		result.Error = fmt.Sprintf("switch %s: start shell: %v", target.DeviceID, err)
		return result
	}
	done := make(chan error, 1)
	go func() { done <- session.Wait() }()
	select {
	case <-ctx.Done():
		_ = session.Signal(ssh.SIGKILL)
		_ = client.Close()
		result.Status = "FAILED"
		result.Error = fmt.Sprintf("switch %s: apply cancelled: %v", target.DeviceID, ctx.Err())
		result.Output = out.String()
		return result
	case waitErr := <-done:
		result.Output = out.String()
		if waitErr != nil {
			result.Status = "FAILED"
			result.Error = fmt.Sprintf("switch %s: CLI session failed: %v", target.DeviceID, waitErr)
			return result
		}
	}
	result.Status = "APPLIED"
	return result
}
