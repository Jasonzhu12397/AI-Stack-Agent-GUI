package metal3

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestIronicInspectAndProvision(t *testing.T) {
	t.Setenv("IRONIC_ENDPOINT", "")
	t.Setenv("IRONIC_USERNAME", "ironic")
	t.Setenv("IRONIC_PASSWORD", "secret")

	t.Setenv("METAL3_IRONIC_POLL_INTERVAL_MS", "5")
	t.Setenv("METAL3_IRONIC_INSPECT_TIMEOUT_SEC", "3")
	t.Setenv("METAL3_IRONIC_PROVISION_TIMEOUT_SEC", "3")
	var transitions []string
	var provisionBody map[string]interface{}
	var provisionState = "enroll"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		username, password, ok := r.BasicAuth()
		if !ok || username != "ironic" || password != "secret" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/nodes":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"nodes": []interface{}{
					map[string]interface{}{
						"uuid":            "11111111-2222-3333-4444-555555555555",
						"name":            "bmh-lab-01",
						"provision_state": provisionState,
						"driver_info":     map[string]interface{}{"address": "redfish+https://10.0.0.50"},
					},
				},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"uuid":            "11111111-2222-3333-4444-555555555555",
				"name":            "bmh-lab-01",
				"provision_state": provisionState,
				"power_state":     "power on",
				"properties":      map[string]interface{}{"cpus": 32, "cpu_arch": "x86_64", "memory_mb": 65536, "local_gb": 480},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555/states/manage":
			transitions = append(transitions, "manage")
			provisionState = "manageable"
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodPost && r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555/states/inspect":
			transitions = append(transitions, "inspect")
			provisionState = "manageable"
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodPost && r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555/states/provide":
			transitions = append(transitions, "provide")
			provisionState = "available"
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodPatch && r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555":
			_ = json.NewDecoder(r.Body).Decode(&provisionBody)
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodPost && r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555/states/provision":
			transitions = append(transitions, "provision")
			_ = json.NewDecoder(r.Body).Decode(&provisionBody)
			provisionState = "active"
			w.WriteHeader(http.StatusAccepted)
		case r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555/console" && r.Method == http.MethodPut:
			var consoleBody map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&consoleBody)
			transitions = append(transitions, fmt.Sprintf("console:%v", consoleBody["enabled"]))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"console_enabled":true}`))
		case r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555/console" && r.Method == http.MethodGet:
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"console_enabled":true}`))
		case r.Method == http.MethodPost && r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555/states/power":
			var powerBody map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&powerBody)
			transitions = append(transitions, "power:"+fmt.Sprint(powerBody["target"]))
			w.WriteHeader(http.StatusAccepted)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	t.Setenv("IRONIC_ENDPOINT", server.URL)
	message, inventory, err := ironicInspectHost("bmh-lab-01", "https://10.0.0.50/redfish/v1/Systems/1")
	if err != nil {
		t.Fatalf("ironic inspect: %v", err)
	}
	if message == "" || inventory["provision_state"] != "manageable" || inventory["cpus"] != float64(32) || len(transitions) != 2 || transitions[0] != "manage" || transitions[1] != "inspect" {
		t.Fatalf("unexpected inspect transitions: %v (%s)", transitions, message)
	}

	transitions = nil
	message, err = ironicProvisionHost("bmh-lab-01", "https://10.0.0.50/redfish/v1/Systems/1", "https://images.metal3.local/ubuntu-24.04.qcow2", "", "")
	if err != nil {
		t.Fatalf("ironic provision: %v", err)
	}
	if message == "" || len(transitions) != 2 || transitions[0] != "provide" || transitions[1] != "provision" {
		t.Fatalf("unexpected provision transitions: %v (%s)", transitions, message)
	}
	instanceInfo, _ := provisionBody["instance_info"].(map[string]interface{})
	if instanceInfo["image_source"] != "https://images.metal3.local/ubuntu-24.04.qcow2" {
		t.Fatalf("unexpected instance_info: %v", provisionBody)
	}

	if _, err := ironicProvisionHost("bmh-lab-01", "https://10.0.0.50/redfish/v1/Systems/1", "", "", ""); err == nil {
		t.Fatalf("expected missing image URL to be rejected")
	}

	transitions = nil
	if _, err := ironicPowerAction("bmh-lab-01", "https://10.0.0.50/redfish/v1/Systems/1", "reboot"); err != nil {
		t.Fatalf("ironic power: %v", err)
	}
	if len(transitions) != 1 || transitions[0] != "power:power cycle" {
		t.Fatalf("unexpected power transitions: %v", transitions)
	}
	if _, err := ironicPowerAction("bmh-lab-01", "https://10.0.0.50/redfish/v1/Systems/1", "pxe-boot"); err == nil {
		t.Fatalf("expected unsupported Ironic power action to be rejected")
	}

	transitions = nil
	enabled := true
	info, err := ironicConsole("bmh-lab-01", "https://10.0.0.50/redfish/v1/Systems/1", &enabled)
	if err != nil {
		t.Fatalf("ironic console: %v", err)
	}
	if info["console_enabled"] != true || len(transitions) != 1 || transitions[0] != "console:true" {
		t.Fatalf("unexpected console response: %v / %v", info, transitions)
	}
}

func TestIronicProvisionFailsWhenNodeEntersDeployFailed(t *testing.T) {
	t.Setenv("METAL3_IRONIC_POLL_INTERVAL_MS", "5")
	t.Setenv("METAL3_IRONIC_PROVISION_TIMEOUT_SEC", "2")
	t.Setenv("METAL3_IRONIC_INSPECT_TIMEOUT_SEC", "2")
	t.Setenv("IRONIC_USERNAME", "")
	t.Setenv("IRONIC_PASSWORD", "")
	state := "available"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/nodes":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"nodes": []interface{}{map[string]interface{}{
				"uuid": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "name": "bmh-fail-01", "provision_state": state,
			}}})
		case r.Method == http.MethodGet && r.URL.Path == "/v1/nodes/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"uuid": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "name": "bmh-fail-01", "provision_state": state,
				"last_error": "BMC rejected virtual media insertion",
			})
		case r.Method == http.MethodPatch && r.URL.Path == "/v1/nodes/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee":
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodPost && r.URL.Path == "/v1/nodes/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/states/provision":
			state = "deploy failed"
			w.WriteHeader(http.StatusAccepted)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	t.Setenv("IRONIC_ENDPOINT", server.URL)

	if _, err := ironicProvisionHost("bmh-fail-01", "", "https://images.metal3.local/node.qcow2", "", ""); err == nil {
		t.Fatalf("expected deploy failed to be reported instead of a successful provision")
	} else if !strings.Contains(err.Error(), "deploy failed") {
		t.Fatalf("expected deploy failed in error, got %v", err)
	}
}

func TestIronicEndpointRequiresTLSWhenConfigured(t *testing.T) {
	t.Setenv("IRONIC_REQUIRE_TLS", "true")
	if _, err := newIronicClientForEndpoint("http://ironic.internal:6385"); err == nil {
		t.Fatal("plaintext Ironic endpoint must be rejected when TLS is required")
	}
	t.Setenv("METAL3_ENV", "production")
	t.Setenv("IRONIC_REQUIRE_TLS", "")
	if _, err := newIronicClientForEndpoint("http://ironic.internal:6385"); err == nil {
		t.Fatal("production must reject plaintext Ironic endpoints by default")
	}
	t.Setenv("IRONIC_REQUIRE_TLS", "false")
	client, err := newIronicClientForEndpoint("https://ironic.internal:6385")
	if err != nil {
		t.Fatal(err)
	}
	transport, ok := client.httpClient.Transport.(*http.Transport)
	if !ok {
		t.Fatal("Ironic client must use a dedicated transport")
	}
	if transport.TLSClientConfig == nil || transport.TLSClientConfig.InsecureSkipVerify {
		t.Fatal("Ironic TLS certificate verification must be enabled by default")
	}
	if client.httpClient.CheckRedirect == nil {
		t.Fatal("Ironic client must reject redirects explicitly")
	}
	if err := client.httpClient.CheckRedirect(nil, nil); err != http.ErrUseLastResponse {
		t.Fatalf("Ironic redirect policy = %v, want ErrUseLastResponse", err)
	}
}
