package fabric

import (
	"strings"
	"testing"
)

func TestRenderL2FabricAccessAndTrunk(t *testing.T) {
	result, err := RenderL2Fabric(L2FabricRequest{
		VLANS: []L2VLAN{{ID: 100, Name: "pxe"}, {ID: 200, Name: "workload"}},
		Devices: []L2Device{
			{ID: "leaf-1", Ports: []L2Port{
				{Name: "Ethernet1", Mode: "access", VLAN: 100},
				{Name: "Ethernet2", Mode: "trunk", VLANs: []int{200, 100, 200}},
			}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	cfg := result.Configs["leaf-1"]
	for _, expected := range []string{
		"vlan 100", "name pxe", "vlan 200", "interface Ethernet1",
		"switchport access vlan 100", "switchport mode trunk",
		"switchport trunk allowed vlan 100,200", "no shutdown",
	} {
		if !strings.Contains(cfg, expected) {
			t.Fatalf("config missing %q:\n%s", expected, cfg)
		}
	}
}

func TestRenderL2FabricRejectsInvalidInput(t *testing.T) {
	_, err := RenderL2Fabric(L2FabricRequest{Devices: []L2Device{
		{ID: "leaf-1", Ports: []L2Port{{Name: "Ethernet1", Mode: "access", VLAN: 5000}}},
	}})
	if err == nil {
		t.Fatal("VLAN 5000 must be rejected")
	}
	_, err = RenderL2Fabric(L2FabricRequest{Devices: []L2Device{
		{ID: "leaf-1", Ports: []L2Port{{Name: "Ethernet1", Mode: "trunk"}}},
	}})
	if err == nil {
		t.Fatal("empty trunk must be rejected")
	}
	_, err = RenderL2Fabric(L2FabricRequest{Devices: []L2Device{
		{ID: "leaf-1", Ports: []L2Port{{Name: "Ethernet1", Mode: "access", VLAN: 100}}},
		{ID: "leaf-1", Ports: []L2Port{{Name: "Ethernet2", Mode: "access", VLAN: 101}}},
	}})
	if err == nil {
		t.Fatal("duplicate device must be rejected")
	}
}

func TestMergeL2SectionReplacesOnlyManagedBlock(t *testing.T) {
	existing := "hostname leaf-1\nrouter bgp 65000\n! nova:l2 begin\nvlan 100\n! nova:l2 end\n"
	merged := MergeL2Section(existing, "! nova:l2 begin\nvlan 200\n! nova:l2 end")
	if !strings.Contains(merged, "router bgp 65000") {
		t.Fatal("existing iBGP config was lost")
	}
	if strings.Contains(merged, "vlan 100") {
		t.Fatal("old L2 section was not replaced")
	}
	if !strings.Contains(merged, "vlan 200") {
		t.Fatal("new L2 section missing")
	}
	if strings.Count(merged, "! nova:l2 begin") != 1 {
		t.Fatal("duplicate L2 sections")
	}
}

func TestRenderL2VXLANLeavesAreL2Only(t *testing.T) {
	result, err := RenderL2Fabric(L2FabricRequest{
		VLANS: []L2VLAN{
			{ID: 100, Name: "pxe", VNI: 10100, FloodVTEPs: []string{"10.255.0.2", "10.255.0.3"}},
			{ID: 200, Name: "workload", VNI: 10200, FloodVTEPs: []string{"10.255.0.2", "10.255.0.3"}},
		},
		Devices: []L2Device{
			{ID: "leaf-1", Role: "leaf", LoopbackIP: "10.255.0.2", Ports: []L2Port{{Name: "Ethernet1", Mode: "trunk", VLANs: []int{100, 200}}}},
			{ID: "spine-1", Role: "spine", LoopbackIP: "10.255.0.3", Ports: []L2Port{{Name: "Ethernet1", Mode: "trunk", VLANs: []int{100, 200}}}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"leaf-1", "spine-1"} {
		cfg := result.Configs[id]
		if strings.Contains(cfg, "router bgp") {
			t.Fatalf("%s must be L2-only, no router bgp:\n%s", id, cfg)
		}
		for _, expected := range []string{
			"interface Loopback0", "ip address 10.255.0.", "interface Vxlan1",
			"vxlan source-interface Loopback0", "vxlan vlan 100 vni 10100", "vxlan vlan 200 vni 10200",
		} {
			if !strings.Contains(cfg, expected) {
				t.Fatalf("%s missing %q:\n%s", id, expected, cfg)
			}
		}
	}
	if !strings.Contains(result.Configs["leaf-1"], "vxlan vlan 100 flood vtep 10.255.0.3") {
		t.Fatalf("leaf flood list must contain the remote spine:\n%s", result.Configs["leaf-1"])
	}
	if !strings.Contains(result.Configs["spine-1"], "vxlan vlan 100 flood vtep 10.255.0.2") {
		t.Fatalf("spine flood list must contain the remote leaf:\n%s", result.Configs["spine-1"])
	}
	if result.VNIs[100] != 10100 || result.VNIs[200] != 10200 {
		t.Fatalf("unexpected VNI map: %+v", result.VNIs)
	}
}

func TestRenderL2VXLANRejectsInvalidVNIAndMissingLoopback(t *testing.T) {
	_, err := RenderL2Fabric(L2FabricRequest{
		VLANS:   []L2VLAN{{ID: 100, VNI: 10100}, {ID: 200, VNI: 10100}},
		Devices: []L2Device{{ID: "leaf-1", LoopbackIP: "10.255.0.2", Ports: []L2Port{{Name: "Ethernet1", Mode: "trunk", VLANs: []int{100, 200}}}}},
	})
	if err == nil {
		t.Fatal("duplicate VNI must be rejected")
	}
	_, err = RenderL2Fabric(L2FabricRequest{
		VLANS:   []L2VLAN{{ID: 100, VNI: 10100}},
		Devices: []L2Device{{ID: "leaf-1", Ports: []L2Port{{Name: "Ethernet1", Mode: "access", VLAN: 100}}}},
	})
	if err == nil {
		t.Fatal("missing VTEP loopback must be rejected")
	}
	_, err = RenderL2Fabric(L2FabricRequest{
		VLANS:   []L2VLAN{{ID: 100, VNI: 10100}},
		Devices: []L2Device{{ID: "leaf-1", LoopbackIP: "10.255.0.2", Ports: []L2Port{{Name: "Ethernet1", Mode: "access", VLAN: 200}}}},
	})
	if err == nil {
		t.Fatal("used VLAN without VNI must be rejected")
	}
}

func TestRenderL2RejectsDuplicateVLAN(t *testing.T) {
	_, err := RenderL2Fabric(L2FabricRequest{
		VLANS:   []L2VLAN{{ID: 100, VNI: 10100}, {ID: 100, VNI: 10200}},
		Devices: []L2Device{{ID: "leaf-1", LoopbackIP: "10.255.0.2", Ports: []L2Port{{Name: "Ethernet1", Mode: "access", VLAN: 100}}}},
	})
	if err == nil {
		t.Fatal("duplicate VLAN must be rejected")
	}
}

func TestRenderL2RejectsSelfFloodAndInvalidFlood(t *testing.T) {
	result, err := RenderL2Fabric(L2FabricRequest{
		VLANS:   []L2VLAN{{ID: 100, VNI: 10100, FloodVTEPs: []string{"10.255.0.2"}}},
		Devices: []L2Device{{ID: "leaf-1", LoopbackIP: "10.255.0.2", Ports: []L2Port{{Name: "Ethernet1", Mode: "access", VLAN: 100}}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(result.Configs["leaf-1"], "flood vtep") {
		t.Fatalf("a device must never flood to its own loopback:\n%s", result.Configs["leaf-1"])
	}
	_, err = RenderL2Fabric(L2FabricRequest{
		VLANS:   []L2VLAN{{ID: 100, VNI: 10100, FloodVTEPs: []string{"not-an-ip"}}},
		Devices: []L2Device{{ID: "leaf-1", LoopbackIP: "10.255.0.2", Ports: []L2Port{{Name: "Ethernet1", Mode: "access", VLAN: 100}}}},
	})
	if err == nil {
		t.Fatal("invalid flood VTEP must be rejected")
	}
	_, err = RenderL2Fabric(L2FabricRequest{
		VLANS:   []L2VLAN{{ID: 100, FloodVTEPs: []string{"10.255.0.2", "10.255.0.3"}}},
		Devices: []L2Device{{ID: "leaf-1", LoopbackIP: "10.255.0.2", Ports: []L2Port{{Name: "Ethernet1", Mode: "access", VLAN: 100}}}},
	})
	if err == nil {
		t.Fatal("flood list without a VNI must be rejected")
	}
}

func TestRenderL2DomesticVendors(t *testing.T) {
	result, err := RenderL2Fabric(L2FabricRequest{
		VLANS: []L2VLAN{{ID: 100, Name: "pxe"}},
		Devices: []L2Device{
			{ID: "hw-leaf", Role: "leaf", Vendor: "huawei", LoopbackIP: "10.255.0.11", Ports: []L2Port{
				{Name: "Ethernet1", Mode: "access", VLAN: 100},
				{Name: "Ethernet2", Mode: "trunk", VLANs: []int{100}},
			}},
			{ID: "h3c-spine", Role: "spine", Vendor: "h3c", LoopbackIP: "10.255.0.12", Ports: []L2Port{
				{Name: "Ethernet1", Mode: "access", VLAN: 100},
				{Name: "Ethernet2", Mode: "trunk", VLANs: []int{100}},
			}},
			{ID: "zte-leaf", Role: "leaf", Vendor: "zte", LoopbackIP: "10.255.0.13", Ports: []L2Port{
				{Name: "Ethernet1", Mode: "access", VLAN: 100},
			}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	hw := result.Configs["hw-leaf"]
	for _, want := range []string{"# nova:l2 begin", "port link-type access", "port default vlan 100", "port link-type trunk", "port trunk allow-pass vlan 100"} {
		if !strings.Contains(hw, want) {
			t.Fatalf("huawei config missing %q:\n%s", want, hw)
		}
	}
	if strings.Contains(hw, "switchport") {
		t.Fatalf("huawei config must not use switchport:\n%s", hw)
	}
	h3c := result.Configs["h3c-spine"]
	for _, want := range []string{"# nova:l2 begin", "port link-mode bridge", "port access vlan 100", "port trunk permit vlan 100"} {
		if !strings.Contains(h3c, want) {
			t.Fatalf("h3c config missing %q:\n%s", want, h3c)
		}
	}
	zte := result.Configs["zte-leaf"]
	for _, want := range []string{"switchport mode access", "switchport access vlan 100"} {
		if !strings.Contains(zte, want) {
			t.Fatalf("zte config missing %q:\n%s", want, zte)
		}
	}
}

func TestRenderL2VXLANHuaweiAndH3C(t *testing.T) {
	result, err := RenderL2Fabric(L2FabricRequest{
		VLANS: []L2VLAN{{ID: 100, VNI: 10100, FloodVTEPs: []string{"10.255.0.2", "10.255.0.3"}}},
		Devices: []L2Device{
			{ID: "hw-leaf", Vendor: "huawei", LoopbackIP: "10.255.0.2", Ports: []L2Port{{Name: "Ethernet1", Mode: "access", VLAN: 100}}},
			{ID: "h3c-leaf", Vendor: "h3c", LoopbackIP: "10.255.0.3", Ports: []L2Port{{Name: "Ethernet1", Mode: "access", VLAN: 100}}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	hw := result.Configs["hw-leaf"]
	for _, want := range []string{"bridge-domain 100", "vxlan vni 10100", "l2 binding vlan 100", "interface nve1", "source 10.255.0.2", "vni 10100 head-end peer-list 10.255.0.3"} {
		if !strings.Contains(hw, want) {
			t.Fatalf("huawei vxlan missing %q:\n%s", want, hw)
		}
	}
	if strings.Contains(hw, "interface Vxlan1") {
		t.Fatalf("huawei must use bridge-domain/NVE, not Vxlan1:\n%s", hw)
	}
	h3c := result.Configs["h3c-leaf"]
	for _, want := range []string{"l2vpn enable", "interface tunnel 1 mode vxlan", "source 10.255.0.3", "destination 10.255.0.2", "vsi nova-100", "vxlan 10100", "tunnel 1"} {
		if !strings.Contains(h3c, want) {
			t.Fatalf("h3c vxlan missing %q:\n%s", want, h3c)
		}
	}
}

func TestRenderL2ZteUsesZteTrunkSyntax(t *testing.T) {
	result, err := RenderL2Fabric(L2FabricRequest{
		VLANS: []L2VLAN{{ID: 100}, {ID: 200}},
		Devices: []L2Device{{
			ID: "zte-leaf", Vendor: "zte",
			Ports: []L2Port{{Name: "Ethernet1", Mode: "trunk", VLANs: []int{100, 200}}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	cfg := result.Configs["zte-leaf"]
	if !strings.Contains(cfg, "switchport trunk vlan 100,200") {
		t.Fatalf("zte trunk syntax invalid:\n%s", cfg)
	}
	if strings.Contains(cfg, "allowed vlan") {
		t.Fatalf("zte must not use Arista trunk syntax:\n%s", cfg)
	}
}

func TestRenderL2RejectsUnsupportedVendor(t *testing.T) {
	_, err := RenderL2Fabric(L2FabricRequest{
		Devices: []L2Device{{ID: "unknown-1", Vendor: "ruijie", Ports: []L2Port{{Name: "Ethernet1", Mode: "access", VLAN: 100}}}},
	})
	if err == nil {
		t.Fatal("unsupported vendor must fail closed")
	}
}
