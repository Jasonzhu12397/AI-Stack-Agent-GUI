package metal3

import (
	"fmt"
	"net/url"
	"os/exec"
	"strings"
)

// SOLTarget describes the out-of-band endpoint used to attach a real
// Serial-over-LAN session. It exists so the HTTP layer can reject requests
// before writing stream headers.
type SOLTarget struct {
	Host     string
	Username string
	Password string
}

// ResolveSOLTarget validates that a host has a usable IPMI-over-LAN address
// and that control-plane credentials are configured. It never falls back to a
// simulated console: callers must surface the error instead.
func ResolveSOLTarget(bmcAddress, username, password string) (SOLTarget, error) {
	if strings.TrimSpace(username) == "" || strings.TrimSpace(password) == "" {
		return SOLTarget{}, fmt.Errorf("SOL requires BMC credentials. Configure BMC username and password in Metal3 runtime settings.")
	}
	host := strings.TrimSpace(bmcAddress)
	if parsed, err := url.Parse(host); err == nil && parsed.Host != "" {
		host = parsed.Host
	}
	host = strings.TrimPrefix(host, "http://")
	host = strings.TrimPrefix(host, "https://")
	if slash := strings.IndexAny(host, "/?#"); slash >= 0 {
		host = host[:slash]
	}
	if host == "" {
		return SOLTarget{}, fmt.Errorf("host has no BMC address; SOL cannot be attached")
	}
	if _, err := exec.LookPath("ipmitool"); err != nil {
		return SOLTarget{}, fmt.Errorf("ipmitool is not installed on this control plane; install ipmitool to stream real SOL")
	}
	return SOLTarget{Host: host, Username: strings.TrimSpace(username), Password: password}, nil
}
