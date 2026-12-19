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

func normalizeVendor(vendor string) string {
	switch strings.ToLower(strings.TrimSpace(vendor)) {
	case "", "arista", "eos":
		return "arista"
	case "cisco", "ios", "nxos":
		return "cisco"
	case "huawei", "vrp", "huawei-vrp":
		return "huawei"
	case "h3c", "comware", "h3c-comware":
		return "h3c"
	case "zte", "zxr10", "zte-zxr10":
		return "zte"
	default:
		return strings.ToLower(strings.TrimSpace(vendor))
	}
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
	vendor := normalizeVendor(target.Vendor)
	switch vendor {
	case "arista", "cisco":
		return "configure terminal\n" + config + "\nend\nwrite memory\nexit\n", nil
	case "huawei", "h3c":
		return "system-view\n" + config + "\nreturn\nsave\ny\nexit\n", nil
	case "zte":
		return "configure terminal\n" + config + "\nend\nwrite\nexit\n", nil
	default:
		return "", fmt.Errorf("switch %s: unsupported vendor %q", target.DeviceID, target.Vendor)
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
		if line == "" || line == "!" || line == "#" || strings.HasPrefix(line, "!") || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "hostname ") ||
			strings.HasPrefix(line, "router bgp ") ||
			strings.HasPrefix(line, "neighbor ") ||
			strings.HasPrefix(line, "network ") ||
			strings.HasPrefix(line, "ip address ") ||
			strings.HasPrefix(line, "interface ") ||
			strings.HasPrefix(line, "address-family ") ||
			strings.HasPrefix(line, "bgp router-id ") ||
			strings.HasPrefix(line, "bgp ") ||
			strings.HasPrefix(line, "router-id ") ||
			strings.HasPrefix(line, "peer ") ||
			strings.HasPrefix(line, "ipv4-family ") ||
			strings.HasPrefix(line, "vxlan ") ||
			strings.HasPrefix(line, "vlan ") ||
			strings.HasPrefix(line, "port ") ||
			strings.HasPrefix(line, "switchport ") ||
			strings.HasPrefix(line, "bridge-domain ") ||
			strings.HasPrefix(line, "vni ") ||
			strings.HasPrefix(line, "source ") ||
			strings.HasPrefix(line, "destination ") ||
			strings.HasPrefix(line, "l2 binding ") ||
			strings.HasPrefix(line, "l2vpn ") ||
			strings.HasPrefix(line, "vsi ") ||
			strings.HasPrefix(line, "tunnel ") {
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

func defaultReadConfigCommand(vendor string) string {
	switch normalizeVendor(vendor) {
	case "huawei", "h3c":
		return "display current-configuration"
	default:
		return "show running-config"
	}
}

func ReadRunningConfig(ctx context.Context, target SwitchTarget) (string, error) {
	cmd := strings.TrimSpace(os.Getenv("SWITCH_SSH_READ_CONFIG_COMMAND"))
	if cmd == "" {
		cmd = defaultReadConfigCommand(target.Vendor)
	}
	return runSwitchScript(ctx, target, cmd+"\nexit\n", 25*time.Second)
}

// CompareRunningConfig reports drift by checking every critical line from the
// desired config against the switch's running configuration.
func CompareRunningConfig(runningConfig, desiredConfig string) (bool, []string) {
	markers := requiredConfigMarkers(desiredConfig)
	normalized := strings.Join(strings.Fields(runningConfig), " ")
	var missing []string
	for _, marker := range markers {
		if !strings.Contains(normalized, strings.Join(strings.Fields(marker), " ")) {
			missing = append(missing, marker)
		}
	}
	return len(missing) == 0 && len(markers) > 0, missing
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
	output, err := ReadRunningConfig(ctx, target)
	result.Output = output
	if err != nil {
		result.Status = "VERIFY_FAILED"
		result.Error = err.Error()
		return result
	}
	matched, missing := CompareRunningConfig(output, config)
	if !matched {
		result.Status = "VERIFY_FAILED"
		result.Error = fmt.Sprintf("running configuration is missing marker: %s", strings.Join(missing, ", "))
		return result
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

// SanitizeRunningConfig strips CLI banners, echoed commands and prompts so a
// captured running configuration can be replayed as a rollback payload.
func SanitizeRunningConfig(raw string) (string, error) {
	var kept []string
	started := false
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r", ""), "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.Contains(trimmed, "show running-config") || strings.Contains(trimmed, "display current-configuration") ||
			strings.HasPrefix(trimmed, "system-view") || trimmed == "save" || trimmed == "return" {
			continue
		}
		if !started {
			if strings.HasPrefix(trimmed, "hostname ") || strings.HasPrefix(trimmed, "version ") ||
				strings.HasPrefix(trimmed, "interface ") || strings.HasPrefix(trimmed, "router ") ||
				strings.HasPrefix(trimmed, "bgp ") || strings.HasPrefix(trimmed, "vxlan ") ||
				strings.HasPrefix(trimmed, "bridge-domain ") || strings.HasPrefix(trimmed, "vsi ") ||
				strings.HasPrefix(trimmed, "l2vpn ") || strings.HasPrefix(trimmed, "tunnel ") ||
				strings.HasPrefix(trimmed, "vlan ") || strings.HasPrefix(trimmed, "ip route") ||
				trimmed == "!" {
				started = true
			} else {
				continue
			}
		}
		if strings.HasSuffix(trimmed, "#") || strings.HasSuffix(trimmed, ">") {
			continue
		}
		if strings.HasPrefix(trimmed, "end") && len(trimmed) == 3 {
			break
		}
		kept = append(kept, line)
	}
	config := strings.TrimSpace(strings.Join(kept, "\n"))
	if config == "" {
		return "", fmt.Errorf("running configuration did not contain a replayable body")
	}
	return config, nil
}

func RollbackConfig(ctx context.Context, target SwitchTarget, previous string) (string, error) {
	clean, err := SanitizeRunningConfig(previous)
	if err != nil {
		return "", err
	}
	res := ApplyConfig(ctx, target, clean, false)
	if res.Status != "APPLIED" {
		return res.Status, fmt.Errorf("%s", res.Error)
	}
	verify := VerifyConfig(ctx, target, clean)
	if verify.Status != "VERIFIED" {
		return verify.Status, fmt.Errorf("%s", verify.Error)
	}
	return "VERIFIED", nil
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
