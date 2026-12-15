package metal3

import (
	"net/url"
	"os/exec"
	"strings"
	"testing"
)

func TestResolveSOLTargetExtractsIPMIHost(t *testing.T) {
	if _, err := exec.LookPath("ipmitool"); err != nil {
		t.Skip("ipmitool is not installed in the test environment")
	}
	parsed, _ := url.Parse("https://10.240.10.20/redfish/v1")
	target, err := ResolveSOLTarget(parsed.String(), "admin", "secret")
	if err != nil {
		t.Fatalf("ResolveSOLTarget: %v", err)
	}
	if target.Host != "10.240.10.20" {
		t.Fatalf("expected host 10.240.10.20, got %q", target.Host)
	}
}

func TestResolveSOLTargetRejectsMissingCredentials(t *testing.T) {
	_, err := ResolveSOLTarget("https://10.0.0.1", "", "")
	if err == nil || !strings.Contains(err.Error(), "credentials") {
		t.Fatalf("expected credential error, got %v", err)
	}
}
