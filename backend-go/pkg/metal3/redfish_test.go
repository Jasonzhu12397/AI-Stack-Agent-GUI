package metal3

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestNormalizeRedfishAddress(t *testing.T) {
	origin, systemPath, err := normalizeRedfishAddress("redfish-virtualmedia+https://192.168.100.10/redfish/v1/Systems/System.Embedded.1")
	if err != nil {
		t.Fatalf("normalize address: %v", err)
	}
	if origin != "https://192.168.100.10" || systemPath != "/redfish/v1/Systems/System.Embedded.1" {
		t.Fatalf("unexpected normalized address: %s %s", origin, systemPath)
	}
	origin, systemPath, err = normalizeRedfishAddress("192.168.100.11")
	if err != nil {
		t.Fatalf("normalize bare IP: %v", err)
	}
	if origin != "https://192.168.100.11" || systemPath != "" {
		t.Fatalf("unexpected bare IP normalization: %s %s", origin, systemPath)
	}
}

func TestResetTypeFor(t *testing.T) {
	cases := map[string]string{"on": "On", "off": "ForceOff", "reboot": "ForceRestart", "pxe-boot": "Pxe"}
	for action, expected := range cases {
		actual, err := resetTypeFor(action)
		if err != nil {
			t.Fatalf("reset type for %s: %v", action, err)
		}
		if actual != expected {
			t.Fatalf("reset type for %s = %s, want %s", action, actual, expected)
		}
	}
}

func TestRedfishPowerAndInspectAgainstBMC(t *testing.T) {
	t.Setenv("METAL3_BMC_USERNAME", "admin")
	t.Setenv("METAL3_BMC_PASSWORD", "secret")
	t.Setenv("METAL3_BMC_TLS_INSECURE", "true")
	t.Setenv("METAL3_BMC_TIMEOUT_MS", "5000")

	var resetBody map[string]string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		username, password, ok := r.BasicAuth()
		if !ok || username != "admin" || password != "secret" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/redfish/v1/Systems":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"Members": []interface{}{map[string]interface{}{"@odata.id": "/redfish/v1/Systems/1"}}})
		case r.Method == http.MethodGet && r.URL.Path == "/redfish/v1/Systems/1":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"PowerState":   "On",
				"Manufacturer": "Dell Inc.",
				"Model":        "PowerEdge R760",
				"SerialNumber": "SN-TEST-01",
				"BiosVersion":  "2.1.3",
				"Status":       map[string]interface{}{"Health": "OK"},
				"ProcessorSummary": map[string]interface{}{
					"Count": 2, "CoreCount": 64, "Model": "Intel Xeon 6430",
				},
				"MemorySummary": map[string]interface{}{"TotalSystemMemoryGiB": 1024},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/redfish/v1/Systems/1/Actions/ComputerSystem.Reset":
			_ = json.NewDecoder(r.Body).Decode(&resetBody)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	resetType, systemURL, status, err := redfishSetPower(server.URL, "off")
	if err != nil {
		t.Fatalf("redfish power: %v", err)
	}
	if resetType != "ForceOff" || systemURL != server.URL+"/redfish/v1/Systems/1" || status != http.StatusNoContent {
		t.Fatalf("unexpected power result: %s %s %d", resetType, systemURL, status)
	}
	if resetBody["ResetType"] != "ForceOff" {
		t.Fatalf("unexpected ResetType payload: %v", resetBody)
	}

	inventory, err := redfishInspect(server.URL)
	if err != nil {
		t.Fatalf("redfish inspect: %v", err)
	}
	if inventory.Manufacturer != "Dell Inc." || inventory.Model != "PowerEdge R760" || inventory.CoreCount != 64 || inventory.TotalMemoryGiB != 1024 || inventory.Health != "OK" {
		t.Fatalf("unexpected inventory: %+v", inventory)
	}
}

func TestRegisterAndDeleteBareMetalHost(t *testing.T) {
	engine := NewEngine()
	host, err := engine.RegisterHost(RegisterHostInput{
		Name:           "bmh-lab-01",
		BMCAddress:     "https://10.0.0.50/redfish/v1/Systems/1",
		BootMACAddress: "aa:bb:cc:dd:ee:ff",
		AssignedRole:   "worker-compute",
		Cores:          32,
		RAMGB:          128,
	})
	if err != nil {
		t.Fatalf("register host: %v", err)
	}
	if host.Name != "bmh-lab-01" {
		t.Fatalf("unexpected host name: %s", host.Name)
	}
	if _, err := engine.RegisterHost(RegisterHostInput{
		Name:           "bmh-lab-01",
		BMCAddress:     "https://10.0.0.50/redfish/v1/Systems/1",
		BootMACAddress: "aa:bb:cc:dd:ee:ff",
	}); err == nil {
		t.Fatalf("expected duplicate host rejection")
	}
	if err := engine.DeleteHost("bmh-lab-01"); err != nil {
		t.Fatalf("delete host: %v", err)
	}
	if _, err := engine.GetHost("bmh-lab-01"); err == nil {
		t.Fatalf("expected deleted host to be absent")
	}
}
