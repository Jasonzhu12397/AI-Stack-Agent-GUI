package fleet

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/metal3"
)

func TestFirmwareJobTracksRedfishTaskToCompletion(t *testing.T) {
	t.Setenv("METAL3_BMC_USERNAME", "admin")
	t.Setenv("METAL3_BMC_PASSWORD", "secret")
	t.Setenv("METAL3_BMC_EXECUTION", "live")
	t.Setenv("METAL3_BMC_TIMEOUT_MS", "5000")
	t.Setenv("METAL3_HOSTS_PATH", filepath.Join(t.TempDir(), "hosts.json"))

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/redfish/v1/UpdateService":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"Actions": map[string]interface{}{
					"#UpdateService.SimpleUpdate": map[string]interface{}{"target": "/redfish/v1/UpdateService/Actions/UpdateService.SimpleUpdate"},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/redfish/v1/UpdateService/Actions/UpdateService.SimpleUpdate":
			w.Header().Set("Location", serverURL(r)+"/redfish/v1/TaskService/Tasks/9")
			w.WriteHeader(http.StatusAccepted)
		case r.URL.Path == "/redfish/v1/TaskService/Tasks/9":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"TaskState": "Completed", "PercentComplete": 100,
				"Messages": []interface{}{map[string]interface{}{"Message": "Firmware update completed."}},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	engine := metal3.NewEngine()
	if _, err := engine.RegisterHost(metal3.RegisterHostInput{
		Name: "bmh-fleet-01", BMCAddress: server.URL + "/redfish/v1/Systems/1", BootMACAddress: "aa:bb:cc:dd:ee:11", AssignedRole: "worker-compute",
	}); err != nil {
		t.Fatalf("register host: %v", err)
	}
	service := New(engine, filepath.Join(t.TempDir(), "fleet.json"))
	job, err := service.StartFirmwareJob("bmh-fleet-01", "BIOS 4.15.2", "https://images.metal3.local/bios.bin")
	if err != nil {
		t.Fatalf("start firmware job: %v", err)
	}
	if job.Mode != "redfish" || job.TaskMonitor == "" {
		t.Fatalf("firmware job is not bound to a Redfish task: %+v", job)
	}
	service.pollFirmwareJobs()
	stored, err := service.FirmwareJob("bmh-fleet-01", job.ID)
	if err != nil {
		t.Fatalf("read firmware job: %v", err)
	}
	if stored.Status != "COMPLETED" || stored.Progress != 100 {
		t.Fatalf("expected completed firmware job, got %+v", stored)
	}
	host, _ := engine.GetHost("bmh-fleet-01")
	if host.FirmwareVersion != "BIOS 4.15.2" {
		t.Fatalf("expected firmware version to be recorded, got %q", host.FirmwareVersion)
	}
}

func TestFirmwareJobRefusesSimulation(t *testing.T) {
	t.Setenv("METAL3_BMC_EXECUTION", "simulation")
	t.Setenv("METAL3_HOSTS_PATH", filepath.Join(t.TempDir(), "hosts.json"))
	engine := metal3.NewEngine()
	if _, err := engine.RegisterHost(metal3.RegisterHostInput{Name: "bmh-fleet-02", BMCAddress: "https://10.0.0.8", BootMACAddress: "aa:bb:cc:dd:ee:12"}); err != nil {
		t.Fatalf("register host: %v", err)
	}
	service := New(engine, filepath.Join(t.TempDir(), "fleet.json"))
	if _, err := service.StartFirmwareJob("bmh-fleet-02", "BIOS 1.0", "https://images.metal3.local/bios.bin"); err == nil {
		t.Fatalf("expected simulation mode to refuse a fake firmware success")
	}
}

func serverURL(r *http.Request) string { return "http://" + r.Host }
