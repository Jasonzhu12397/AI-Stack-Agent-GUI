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
