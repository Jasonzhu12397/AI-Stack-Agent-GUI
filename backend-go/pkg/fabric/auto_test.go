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

func TestAutoProvisionDomesticVendorBorderLeaves(t *testing.T) {
	result, err := AutoProvisionIBGP(65010, []OnboardDevice{
		{ID: "border-hw", Role: "border_leaf", Vendor: "huawei"},
		{ID: "border-h3c", Role: "border_leaf", Vendor: "h3c"},
		{ID: "border-zte", Role: "border_leaf", Vendor: "zte"},
		{ID: "leaf-1", Role: "leaf", Vendor: "huawei"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Configs) != 3 {
		t.Fatalf("only border leaves may get L3 config: %+v", result.Configs)
	}
	hw := result.Configs["border-hw"]
	for _, want := range []string{"bgp 65010", "peer ", "as-number 65010", "ipv4-family unicast", "network "} {
		if !strings.Contains(hw, want) {
			t.Fatalf("huawei border config missing %q:\n%s", want, hw)
		}
	}
	if strings.Contains(hw, "router bgp") {
		t.Fatalf("huawei must not use router bgp:\n%s", hw)
	}
	h3c := result.Configs["border-h3c"]
	for _, want := range []string{"bgp 65010", "peer ", "address-family ipv4 unicast", "network "} {
		if !strings.Contains(h3c, want) {
			t.Fatalf("h3c border config missing %q:\n%s", want, h3c)
		}
	}
	zte := result.Configs["border-zte"]
	if !strings.Contains(zte, "router bgp 65010") || !strings.Contains(zte, "neighbor ") {
		t.Fatalf("zte border config invalid:\n%s", zte)
	}
}

func TestAutoProvisionRejectsUnsupportedVendor(t *testing.T) {
	_, err := AutoProvisionIBGP(65000, []OnboardDevice{{ID: "border-1", Role: "border_leaf", Vendor: "ruijie"}})
	if err == nil {
		t.Fatal("unsupported vendor must fail closed")
	}
}
