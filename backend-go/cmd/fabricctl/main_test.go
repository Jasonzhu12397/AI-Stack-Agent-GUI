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
			{"id":"leaf-1","role":"leaf","host":"127.0.0.2"}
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
		raw, err := os.ReadFile(filepath.Join(out, id+".cfg"))
		if err != nil {
			t.Fatalf("missing rendered config for %s: %v", id, err)
		}
		if !strings.Contains(string(raw), "router bgp 65000") {
			t.Fatalf("%s config does not contain the fabric ASN:\n%s", id, raw)
		}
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
	if !strings.Contains(string(records), "spine-1") || !strings.Contains(string(records), "router bgp 65000") {
		t.Fatalf("desired state was not persisted:\n%s", records)
	}
}
