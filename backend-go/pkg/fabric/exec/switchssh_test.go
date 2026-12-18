package exec

import (
	"context"
	"strings"
	"testing"
)

func TestSwitchApplyDryRunRendersVendorScript(t *testing.T) {
	cfg := "hostname leaf-1\ninterface lo\n ip address 10.255.0.11/32\nrouter bgp 65001\n bgp router-id 10.255.0.11\n"
	res := ApplyConfig(context.Background(), SwitchTarget{DeviceID: "leaf-1", Vendor: "arista"}, cfg, true)
	if res.Status != "DRY_RUN" {
		t.Fatalf("expected DRY_RUN, got %+v", res)
	}
	if !strings.Contains(res.Commands, "configure terminal") || !strings.Contains(res.Commands, "write memory") {
		t.Fatalf("script missing CLI envelope: %q", res.Commands)
	}
}

func TestSwitchApplyFailsClosedWithoutCredentials(t *testing.T) {
	res := ApplyConfig(context.Background(), SwitchTarget{DeviceID: "leaf-1", Host: "10.0.0.1"}, "hostname leaf-1", false)
	if res.Status != "FAILED" || res.Error == "" {
		t.Fatalf("missing credentials must fail closed: %+v", res)
	}
}

func TestSwitchApplyFailsClosedWithoutHostKeyPolicy(t *testing.T) {
	res := ApplyConfig(context.Background(), SwitchTarget{
		DeviceID: "leaf-1", Host: "10.0.0.1", Username: "admin", Password: "secret",
	}, "hostname leaf-1", false)
	if res.Status != "FAILED" || !strings.Contains(res.Error, "host key") {
		t.Fatalf("missing host key policy must fail closed: %+v", res)
	}
}

func TestSwitchApplyRejectsUnsupportedVendorAndEmptyConfig(t *testing.T) {
	if res := ApplyConfig(context.Background(), SwitchTarget{DeviceID: "leaf-1", Vendor: "mystery"}, "hostname leaf-1", true); res.Status != "FAILED" {
		t.Fatalf("unsupported vendor must fail: %+v", res)
	}
	if res := ApplyConfig(context.Background(), SwitchTarget{DeviceID: "leaf-1", Vendor: "arista"}, "   ", true); res.Status != "FAILED" {
		t.Fatalf("empty config must fail: %+v", res)
	}
}
