package metal3

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestRedfishFirmwareSimpleUpdateAndTaskPolling(t *testing.T) {
	t.Setenv("METAL3_BMC_USERNAME", "admin")
	t.Setenv("METAL3_BMC_PASSWORD", "secret")
	t.Setenv("METAL3_BMC_EXECUTION", "live")
	t.Setenv("METAL3_BMC_TIMEOUT_MS", "5000")
	t.Setenv("METAL3_HOSTS_PATH", filepath.Join(t.TempDir(), "hosts.json"))

	var submitted map[string]string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if username, password, ok := r.BasicAuth(); !ok || username != "admin" || password != "secret" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/redfish/v1/UpdateService":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"Actions": map[string]interface{}{
					"#UpdateService.SimpleUpdate": map[string]interface{}{"target": "/redfish/v1/UpdateService/Actions/UpdateService.SimpleUpdate"},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/redfish/v1/UpdateService/Actions/UpdateService.SimpleUpdate":
			_ = json.NewDecoder(r.Body).Decode(&submitted)
			w.Header().Set("Location", "/redfish/v1/TaskService/Tasks/7")
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodGet && r.URL.Path == "/redfish/v1/TaskService/Tasks/7":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"TaskState":       "Running",
				"PercentComplete": 42,
				"Messages":        []interface{}{map[string]interface{}{"Message": "Flashing BIOS image."}},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	engine := NewEngine()
	if _, err := engine.RegisterHost(RegisterHostInput{
		Name:           "bmh-fw-01",
		BMCAddress:     server.URL + "/redfish/v1/Systems/1",
		BootMACAddress: "aa:bb:cc:dd:ee:01",
		AssignedRole:   "worker-compute",
		Cores:          16,
		RAMGB:          64,
	}); err != nil {
		t.Fatalf("register host: %v", err)
	}
	task, err := engine.StartFirmwareUpgrade("bmh-fw-01", "https://images.metal3.local/bios-4.15.2.bin")
	if err != nil {
		t.Fatalf("start firmware upgrade: %v", err)
	}
	if task.TaskMonitor != server.URL+"/redfish/v1/TaskService/Tasks/7" {
		t.Fatalf("expected task monitor from Location header, got %q", task.TaskMonitor)
	}
	if submitted["ImageURI"] != "https://images.metal3.local/bios-4.15.2.bin" || submitted["TransferProtocol"] != "HTTPS" {
		t.Fatalf("unexpected SimpleUpdate payload: %+v", submitted)
	}
	status, err := engine.PollFirmwareUpgrade("bmh-fw-01", task.TaskMonitor)
	if err != nil {
		t.Fatalf("poll firmware task: %v", err)
	}
	if status["state"] != "RUNNING" || status["percent"] != 42 {
		t.Fatalf("unexpected firmware task status: %+v", status)
	}
	if status["message"] != "Flashing BIOS image." {
		t.Fatalf("expected task message, got %+v", status)
	}
}

func TestRedfishFirmwareRequiresLiveAccess(t *testing.T) {
	t.Setenv("METAL3_BMC_EXECUTION", "simulation")
	t.Setenv("METAL3_HOSTS_PATH", filepath.Join(t.TempDir(), "hosts.json"))
	engine := NewEngine()
	if _, err := engine.RegisterHost(RegisterHostInput{Name: "bmh-fw-02", BMCAddress: "https://10.0.0.9", BootMACAddress: "aa:bb:cc:dd:ee:02"}); err != nil {
		t.Fatalf("register host: %v", err)
	}
	if _, err := engine.StartFirmwareUpgrade("bmh-fw-02", "https://images.metal3.local/bios.bin"); err == nil {
		t.Fatalf("expected firmware upgrade to require live Redfish access")
	}
}

func TestResolveRedfishLinkRejectsForeignOrigin(t *testing.T) {
	if _, err := resolveRedfishLink("https://10.0.0.9", "https://evil.example/task/1"); err == nil {
		t.Fatalf("expected foreign task monitor to be rejected")
	}
	if resolved, err := resolveRedfishLink("https://10.0.0.9", "/redfish/v1/Tasks/1"); err != nil || resolved != "https://10.0.0.9/redfish/v1/Tasks/1" {
		t.Fatalf("relative task link was not resolved: %s %v", resolved, err)
	}
}
