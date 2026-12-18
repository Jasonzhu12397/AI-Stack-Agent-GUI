package fabric

import (
	"strings"
	"testing"
)

func TestAutoProvisionIBGPPushesLoopbackFabric(t *testing.T) {
	result, err := AutoProvisionIBGP(65001, []OnboardDevice{
		{ID: "leaf-2", Role: "leaf"},
		{ID: "spine-1", Role: "spine"},
		{ID: "border-1", Role: "border_leaf"},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.FabricASN != 65001 || result.IBGPMode != "spine_route_reflector" {
		t.Fatalf("unexpected fabric identity: %+v", result)
	}
	if len(result.Devices) != 3 || len(result.Configs) != 3 || len(result.Deployment) != 3 {
		t.Fatalf("expected three onboarded devices, got %+v", result)
	}
	loops := map[string]string{}
	for _, device := range result.Devices {
		if device.Loopback == "" || device.ASN != 65001 {
			t.Fatalf("device missing loopback/asn: %+v", device)
		}
		loops[device.ID] = device.Loopback
	}
	spine := result.Configs["spine-1"]
	if !strings.Contains(spine, "neighbor "+loops["leaf-2"]+" remote-as 65001") {
		t.Fatalf("spine must peer with leaf over loopback:\n%s", spine)
	}
	if !strings.Contains(spine, "neighbor "+loops["leaf-2"]+" route-reflector-client") {
		t.Fatalf("spine must reflect to leaf clients:\n%s", spine)
	}
	leaf := result.Configs["leaf-2"]
	if !strings.Contains(leaf, "neighbor "+loops["spine-1"]+" remote-as 65001") {
		t.Fatalf("leaf must peer with spine loopback:\n%s", leaf)
	}
	if strings.Contains(leaf, "route-reflector-client") {
		t.Fatalf("leaf must not act as reflector:\n%s", leaf)
	}
	for _, device := range result.Devices {
		if !strings.HasPrefix(device.Loopback, "10.255.") {
			t.Fatalf("loopback outside reserved range: %s", device.Loopback)
		}
	}
}

func TestAutoProvisionIBGPRejectsUnsafeOnboarding(t *testing.T) {
	cases := []struct {
		name    string
		asn     int
		devices []OnboardDevice
	}{
		{"invalid_asn", 0, []OnboardDevice{{ID: "spine-1", Role: "spine"}}},
		{"missing_spine", 65001, []OnboardDevice{{ID: "leaf-1", Role: "leaf"}}},
		{"duplicate_device", 65001, []OnboardDevice{{ID: "spine-1", Role: "spine"}, {ID: "spine-1", Role: "leaf"}}},
		{"invalid_role", 65001, []OnboardDevice{{ID: "x", Role: "router"}}},
	}
	for _, tc := range cases {
		if _, err := AutoProvisionIBGP(tc.asn, tc.devices); err == nil {
			t.Fatalf("%s: expected rejection", tc.name)
		}
	}
}
