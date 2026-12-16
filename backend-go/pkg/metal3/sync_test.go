package metal3

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestSyncFromIronicReconcilesInventoryAndPersists(t *testing.T) {
	t.Setenv("METAL3_HOSTS_PATH", filepath.Join(t.TempDir(), "hosts.json"))
	t.Setenv("IRONIC_USERNAME", "")
	t.Setenv("IRONIC_PASSWORD", "")

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/v1/nodes" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"nodes": []interface{}{
				map[string]interface{}{
					"uuid":            "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
					"name":            "ironic-lab-node-01",
					"power_state":     "power on",
					"provision_state": "active",
					"driver":          "redfish",
					"driver_info":     map[string]interface{}{"address": "redfish+https://10.0.0.70"},
					"properties":      map[string]interface{}{"cpus": 96.0, "memory_mb": 524288.0, "local_gb": 2048.0},
				},
			},
		})
	}))
	defer server.Close()
	t.Setenv("IRONIC_ENDPOINT", server.URL)

	engine := NewEngine()
	result, err := engine.SyncFromIronic()
	if err != nil {
		t.Fatalf("sync: %v", err)
	}
	if result["created"] != 1 {
		t.Fatalf("expected one created node, got %v", result)
	}
	if hosts := engine.ListHosts(); len(hosts) != 1 {
		t.Fatalf("Ironic sync must replace demo inventory, got %d hosts", len(hosts))
	}
	host, err := engine.GetHost("ironic-lab-node-01")
	if err != nil {
		t.Fatalf("synced host not found: %v", err)
	}
	if host.PowerStatus != "ON" || host.ProvisioningStatus != "ActiveInCluster" {
		t.Fatalf("unexpected state mapping: %s/%s", host.PowerStatus, host.ProvisioningStatus)
	}
	if host.Hardware["cpu_cores"] != 96 || host.Hardware["memory_gb"] != 512 {
		t.Fatalf("unexpected hardware mapping: %v", host.Hardware)
	}

	telemetry, err := engine.GetHostTelemetry("ironic-lab-node-01")
	if err != nil {
		t.Fatalf("ironic telemetry: %v", err)
	}
	if telemetry["mode"] != "ironic" || telemetry["provision_state"] != "active" {
		t.Fatalf("unexpected ironic telemetry: %v", telemetry)
	}

	restarted := NewEngine()
	if _, err := restarted.GetHost("ironic-lab-node-01"); err != nil {
		t.Fatalf("synced host was not persisted: %v", err)
	}
}

func TestRegisterHostPersistsAndDeleteRemoves(t *testing.T) {
	t.Setenv("METAL3_HOSTS_PATH", filepath.Join(t.TempDir(), "hosts.json"))
	t.Setenv("IRONIC_ENDPOINT", "")
	t.Setenv("METAL3_BMC_USERNAME", "")
	t.Setenv("METAL3_BMC_PASSWORD", "")
	engine := NewEngine()
	host, err := engine.RegisterHost(RegisterHostInput{
		Name:           "custom-edge-01",
		BMCAddress:     "https://10.0.0.91/redfish/v1",
		BootMACAddress: "52:54:00:aa:bb:cc",
	})
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	if host == nil {
		t.Fatalf("register returned nil host")
	}
	restarted := NewEngine()
	if _, err := restarted.GetHost("custom-edge-01"); err != nil {
		t.Fatalf("registered host did not survive restart: %v", err)
	}
	if err := restarted.DeleteHost("custom-edge-01"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	third := NewEngine()
	if _, err := third.GetHost("custom-edge-01"); err == nil {
		t.Fatalf("deleted host reappeared after restart")
	}
}
