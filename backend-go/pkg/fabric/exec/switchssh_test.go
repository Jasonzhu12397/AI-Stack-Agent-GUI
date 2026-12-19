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

func TestRequiredConfigMarkersKeepCriticalLinesOnly(t *testing.T) {
	cfg := "hostname leaf-1\n!\nrouter bgp 65001\n bgp router-id 10.255.0.11\n neighbor 10.255.0.1 remote-as 65001\n address-family ipv4 unicast\n  network 10.255.0.11/32\n"
	markers := requiredConfigMarkers(cfg)
	if len(markers) < 5 {
		t.Fatalf("expected critical markers, got %#v", markers)
	}
	for _, marker := range markers {
		if strings.HasPrefix(marker, "!") || strings.TrimSpace(marker) == "" {
			t.Fatalf("comment marker leaked into verification: %q", marker)
		}
	}
}

func TestVerifyConfigFailsClosedWithoutCredentials(t *testing.T) {
	res := VerifyConfig(context.Background(), SwitchTarget{DeviceID: "leaf-1", Host: "10.0.0.1"}, "hostname leaf-1\n")
	if res.Status != "VERIFY_FAILED" || res.Error == "" {
		t.Fatalf("verification without credentials must fail closed: %+v", res)
	}
}

func TestSanitizeRunningConfigStripsBannerPromptsAndEcho(t *testing.T) {
	raw := "switch-1#show running-config\nBuilding configuration...\n!\nhostname leaf-1\n!\ninterface lo\n ip address 10.255.0.11/32\n!\nend\nswitch-1#"
	clean, err := SanitizeRunningConfig(raw)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(clean, "show running-config") || strings.Contains(clean, "Building configuration") || strings.Contains(clean, "switch-1#") {
		t.Fatalf("banner/prompt leaked into rollback payload: %q", clean)
	}
	if !strings.Contains(clean, "hostname leaf-1") || !strings.Contains(clean, "ip address 10.255.0.11/32") {
		t.Fatalf("rollback payload lost configuration: %q", clean)
	}
}

func TestSanitizeRunningConfigRejectsEmptyBody(t *testing.T) {
	if _, err := SanitizeRunningConfig("switch-1#\nend\n"); err == nil {
		t.Fatal("empty running-config must not become a replayable rollback payload")
	}
}

func TestCompareRunningConfigDetectsDrift(t *testing.T) {
	desired := "hostname leaf-1\nrouter bgp 65001\n neighbor 10.255.0.1 remote-as 65001\n"
	inSync, missing := CompareRunningConfig("hostname leaf-1\nrouter bgp 65001\n neighbor 10.255.0.1 remote-as 65001\n", desired)
	if !inSync || len(missing) != 0 {
		t.Fatalf("expected in-sync, got missing=%v", missing)
	}
	drifted, missing := CompareRunningConfig("hostname leaf-1\nrouter bgp 65001\n", desired)
	if drifted || len(missing) == 0 {
		t.Fatalf("expected drift, got missing=%v", missing)
	}
}

func TestSwitchApplyDryRunRendersDomesticVendorScripts(t *testing.T) {
	for _, tc := range []struct {
		vendor string
		enter  string
		save   string
	}{
		{vendor: "huawei", enter: "system-view", save: "save"},
		{vendor: "h3c", enter: "system-view", save: "save"},
		{vendor: "zte", enter: "configure terminal", save: "write"},
	} {
		res := ApplyConfig(context.Background(), SwitchTarget{DeviceID: "leaf-1", Vendor: tc.vendor}, "hostname leaf-1", true)
		if res.Status != "DRY_RUN" {
			t.Fatalf("%s dry-run failed: %+v", tc.vendor, res)
		}
		if !strings.Contains(res.Commands, tc.enter) || !strings.Contains(res.Commands, tc.save) {
			t.Fatalf("%s script missing expected commands: %s", tc.vendor, res.Commands)
		}
		if !strings.Contains(res.Commands, "hostname leaf-1") {
			t.Fatalf("%s script missing config body: %s", tc.vendor, res.Commands)
		}
	}
}

func TestReadConfigCommandForDomesticVendors(t *testing.T) {
	if got := defaultReadConfigCommand("huawei"); got != "display current-configuration" {
		t.Fatalf("huawei read command=%q", got)
	}
	if got := defaultReadConfigCommand("h3c"); got != "display current-configuration" {
		t.Fatalf("h3c read command=%q", got)
	}
	if got := defaultReadConfigCommand("zte"); got != "show running-config" {
		t.Fatalf("zte read command=%q", got)
	}
}

func TestCompareRunningConfigUnderstandsDomesticVendorLines(t *testing.T) {
	desired := "interface Ethernet1\n port link-type access\n port default vlan 100\nvxlan vlan 100 vni 10100"
	running := "interface Ethernet1\n port link-type access\n port default vlan 100\n interface Vxlan1\n  vxlan vlan 100 vni 10100"
	ok, missing := CompareRunningConfig(running, desired)
	if !ok {
		t.Fatalf("vendor syntax should verify, missing=%v", missing)
	}
}
