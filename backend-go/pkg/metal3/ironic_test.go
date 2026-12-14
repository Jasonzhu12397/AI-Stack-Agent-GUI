package metal3

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestIronicInspectAndProvision(t *testing.T) {
	t.Setenv("IRONIC_ENDPOINT", "")
	t.Setenv("IRONIC_USERNAME", "ironic")
	t.Setenv("IRONIC_PASSWORD", "secret")

	var transitions []string
	var provisionBody map[string]interface{}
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
						"provision_state": "enroll",
						"driver_info":     map[string]interface{}{"address": "redfish+https://10.0.0.50"},
					},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555/states/manage":
			transitions = append(transitions, "manage")
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodPost && r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555/states/inspect":
			transitions = append(transitions, "inspect")
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodPost && r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555/states/provide":
			transitions = append(transitions, "provide")
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodPost && r.URL.Path == "/v1/nodes/11111111-2222-3333-4444-555555555555/states/provision":
			transitions = append(transitions, "provision")
			_ = json.NewDecoder(r.Body).Decode(&provisionBody)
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
	message, err := ironicInspectHost("bmh-lab-01", "https://10.0.0.50/redfish/v1/Systems/1")
	if err != nil {
		t.Fatalf("ironic inspect: %v", err)
	}
	if message == "" || len(transitions) != 2 || transitions[0] != "manage" || transitions[1] != "inspect" {
		t.Fatalf("unexpected inspect transitions: %v (%s)", transitions, message)
	}

	transitions = nil
	message, err = ironicProvisionHost("bmh-lab-01", "https://10.0.0.50/redfish/v1/Systems/1", "https://images.metal3.local/ubuntu-24.04.qcow2")
	if err != nil {
		t.Fatalf("ironic provision: %v", err)
	}
	if message == "" || len(transitions) != 3 || transitions[0] != "manage" || transitions[1] != "provide" || transitions[2] != "provision" {
		t.Fatalf("unexpected provision transitions: %v (%s)", transitions, message)
	}
	instanceInfo, _ := provisionBody["instance_info"].(map[string]interface{})
	if instanceInfo["image_source"] != "https://images.metal3.local/ubuntu-24.04.qcow2" {
		t.Fatalf("unexpected instance_info: %v", provisionBody)
	}

	if _, err := ironicProvisionHost("bmh-lab-01", "https://10.0.0.50/redfish/v1/Systems/1", ""); err == nil {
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
