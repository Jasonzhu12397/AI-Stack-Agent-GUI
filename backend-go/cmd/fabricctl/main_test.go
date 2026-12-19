package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeTopology(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "topology.json")
	if err := os.WriteFile(path, []byte(`{
		"fabric_asn": 65000,
		"devices": [
			{"id":"spine-1","role":"spine","host":"127.0.0.1","vendor":"arista"},
			{"id":"leaf-1","role":"leaf","host":"127.0.0.2"},
			{"id":"border-1","role":"border_leaf","host":"127.0.0.3"}
		]
	}`), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestRenderWritesOneConfigPerSwitch(t *testing.T) {
	topo := writeTopology(t)
	out := filepath.Join(t.TempDir(), "rendered")
	if err := runRender([]string{"-f", topo, "-out", out}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"spine-1", "leaf-1"} {
		if _, err := os.Stat(filepath.Join(out, id+".cfg")); !os.IsNotExist(err) {
			t.Fatalf("%s is L2-only and must not receive a BGP config", id)
		}
	}
	raw, err := os.ReadFile(filepath.Join(out, "border-1.cfg"))
	if err != nil {
		t.Fatalf("missing rendered config for border-1: %v", err)
	}
	if !strings.Contains(string(raw), "router bgp 65000") {
		t.Fatalf("border leaf config does not contain the fabric ASN:\n%s", raw)
	}
}

func TestApplyDryRunStoresDesiredStateWithoutCredentials(t *testing.T) {
	topo := writeTopology(t)
	storePath := filepath.Join(t.TempDir(), "desired.json")
	if err := runApply([]string{"-f", topo, "--dry-run", "--store", storePath}); err != nil {
		t.Fatal(err)
	}
	records, err := os.ReadFile(storePath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(records), "border-1") || !strings.Contains(string(records), "router bgp 65000") {
		t.Fatalf("desired state was not persisted:\n%s", records)
	}
}

func writeL2(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "l2.json")
	if err := os.WriteFile(path, []byte(`{
		"vlans": [{"id":100,"name":"pxe"},{"id":200,"name":"workload"}],
		"devices": [
			{"id":"border-1","host":"127.0.0.1","vendor":"arista","ports":[
				{"name":"Ethernet1","mode":"access","vlan":100},
				{"name":"Ethernet2","mode":"trunk","vlans":[100,200]}
			]}
		]
	}`), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestL2RenderWritesAccessAndTrunkConfig(t *testing.T) {
	l2 := writeL2(t)
	out := filepath.Join(t.TempDir(), "l2")
	if err := runL2([]string{"render", "-f", l2, "-out", out}); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(out, "border-1.l2.cfg"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	if !strings.Contains(text, "switchport access vlan 100") || !strings.Contains(text, "switchport trunk allowed vlan 100,200") {
		t.Fatalf("L2 config missing access/trunk:\n%s", text)
	}
}

func TestL2ApplyDryRunMergesWithExistingIBGP(t *testing.T) {
	topo := writeTopology(t)
	l2 := writeL2(t)
	storePath := filepath.Join(t.TempDir(), "desired.json")
	if err := runApply([]string{"-f", topo, "--dry-run", "--store", storePath}); err != nil {
		t.Fatal(err)
	}
	if err := runL2([]string{"apply", "-f", l2, "--dry-run", "--store", storePath}); err != nil {
		t.Fatal(err)
	}
	records, err := os.ReadFile(storePath)
	if err != nil {
		t.Fatal(err)
	}
	text := string(records)
	if !strings.Contains(text, "router bgp 65000") || !strings.Contains(text, "! nova:l2 begin") {
		t.Fatalf("L2 apply did not preserve iBGP and add L2 section:\n%s", text)
	}
}
