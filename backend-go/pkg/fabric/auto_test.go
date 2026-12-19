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
	if result.FabricASN != 65001 || result.IBGPMode != "border_leaf_l3" {
		t.Fatalf("unexpected fabric identity: %+v", result)
	}
	if len(result.Devices) != 3 || len(result.Configs) != 1 || len(result.Deployment) != 1 {
		t.Fatalf("expected three devices but only border leaf L3 config, got %+v", result)
	}
	loops := map[string]string{}
	for _, device := range result.Devices {
		if device.Loopback == "" || device.ASN != 65001 {
			t.Fatalf("device missing loopback/asn: %+v", device)
		}
		loops[device.ID] = device.Loopback
	}
	if _, ok := result.Configs["spine-1"]; ok {
		t.Fatal("spine must be L2-only and must not receive a BGP config")
	}
	if _, ok := result.Configs["leaf-2"]; ok {
		t.Fatal("leaf must be L2-only and must not receive a BGP config")
	}
	border := result.Configs["border-1"]
	if !strings.Contains(border, "router bgp 65001") {
		t.Fatalf("border leaf must receive L3 BGP:\n%s", border)
	}
	if strings.Contains(border, "route-reflector-client") {
		t.Fatalf("border leaf mesh must not use route reflection:\n%s", border)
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
