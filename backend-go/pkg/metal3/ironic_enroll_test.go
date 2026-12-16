package metal3

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestRegisterHostEnrollsIronicNodeWithoutPersistingBMCSecret(t *testing.T) {
	const nodeUUID = "11111111-2222-3333-4444-555555555555"
	var mu sync.Mutex
	deleted := false
	created := map[string]interface{}{}
	nodeCreated := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/nodes":
			mu.Lock()
			nodes := []interface{}{}
			if nodeCreated {
				nodes = append(nodes, map[string]interface{}{
					"uuid":            nodeUUID,
					"name":            "ironic-edge-01",
					"driver":          "redfish",
					"provision_state": "enroll",
					"driver_info":     map[string]interface{}{"redfish_address": "https://10.0.0.91"},
				})
			}
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"nodes": nodes})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/nodes":
			mu.Lock()
			_ = json.NewDecoder(r.Body).Decode(&created)
			nodeCreated = true
			mu.Unlock()
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"uuid":            nodeUUID,
				"name":            "ironic-edge-01",
				"driver":          "redfish",
				"provision_state": "enroll",
			})
		case r.Method == http.MethodDelete && r.URL.Path == "/v1/nodes/"+nodeUUID:
			mu.Lock()
			deleted = true
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]interface{}{})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	t.Setenv("METAL3_HOSTS_PATH", filepath.Join(t.TempDir(), "hosts.json"))
	t.Setenv("IRONIC_ENDPOINT", server.URL)
	t.Setenv("IRONIC_USERNAME", "ironic")
	t.Setenv("IRONIC_PASSWORD", "ironic-secret")
	t.Setenv("METAL3_BMC_USERNAME", "bmc-admin")
	t.Setenv("METAL3_BMC_PASSWORD", "bmc-password-must-not-persist")
	t.Setenv("METAL3_BMC_TLS_INSECURE", "true")

	engine := NewEngine()
	host, err := engine.RegisterHost(RegisterHostInput{
		Name:           "ironic-edge-01",
		BMCAddress:     "https://10.0.0.91/redfish/v1/Systems/1",
		BootMACAddress: "52:54:00:aa:bb:cc",
		Cores:          32,
		RAMGB:          128,
	})
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	if host.IronicNodeUUID != nodeUUID || host.IronicDriver != "redfish" || host.LifecycleState != "ironic_enrolled" {
		t.Fatalf("unexpected Ironic identity: %+v", host)
	}
	if host.ProvisioningStatus != "Available" || host.BMCProtocol != "Redfish" {
		t.Fatalf("unexpected initial state: %s/%s", host.ProvisioningStatus, host.BMCProtocol)
	}

	mu.Lock()
	driverInfo, _ := created["driver_info"].(map[string]interface{})
	mu.Unlock()
	if created["driver"] != "redfish" || driverInfo["redfish_address"] != "https://10.0.0.91" {
		t.Fatalf("Ironic create payload is not Redfish: %v", created)
	}
	if driverInfo["redfish_username"] != "bmc-admin" || driverInfo["redfish_password"] != "bmc-password-must-not-persist" {
		t.Fatalf("Ironic create payload is missing BMC credentials: %v", driverInfo)
	}

	rawHost, _ := json.Marshal(host)
	if strings.Contains(string(rawHost), "bmc-password-must-not-persist") {
		t.Fatalf("BMC password leaked into persisted BareMetalHost: %s", rawHost)
	}

	restarted := NewEngine()
	synced, err := restarted.GetHost("ironic-edge-01")
	if err != nil {
		t.Fatalf("host did not persist: %v", err)
	}
	if synced.IronicNodeUUID != nodeUUID {
		t.Fatalf("Ironic identity did not survive restart: %+v", synced)
	}

	if err := restarted.DeleteHost("ironic-edge-01"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	mu.Lock()
	wasDeleted := deleted
	mu.Unlock()
	if !wasDeleted {
		t.Fatalf("host deletion did not remove the Ironic node")
	}
	if _, err := restarted.GetHost("ironic-edge-01"); err == nil {
		t.Fatalf("host stayed in local inventory after deletion")
	}
}
