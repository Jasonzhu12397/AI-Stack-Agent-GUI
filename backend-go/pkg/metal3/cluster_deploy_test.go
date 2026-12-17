package metal3

import (
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/models"
)

func TestStartClusterDeployFailsWithoutIronicInsteadOfReady(t *testing.T) {
	t.Setenv("METAL3_HOSTS_PATH", filepath.Join(t.TempDir(), "hosts.json"))
	t.Setenv("IRONIC_ENDPOINT", "")
	t.Setenv("METAL3_DEFAULT_IMAGE_URL", "")
	engine := NewEngine()
	cluster, err := engine.StartClusterDeploy(&models.ClusterDeployRequest{
		Name:              "direct-metal3-fail-closed",
		K8sVersion:        "v1.35.0",
		ControlPlaneNodes: 3,
		WorkerNodes:       2,
		ImageURL:          "https://images.metal3.local/node-os-v1.35.0.qcow2",
	})
	if err != nil {
		t.Fatalf("start direct deployment: %v", err)
	}
	if cluster.Status != "CREATING" || cluster.ProgressPercent != 0 {
		t.Fatalf("cluster must start as CREATING/0%%, got %s/%d", cluster.Status, cluster.ProgressPercent)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		engine.mu.RLock()
		current := engine.clusters[cluster.ID]
		status := current.Status
		failure := current.Error
		engine.mu.RUnlock()
		if status == "FAILED" {
			if !strings.Contains(failure, "Ironic endpoint is not configured") {
				t.Fatalf("expected Ironic configuration failure, got %q", failure)
			}
			return
		}
		if status == "READY" {
			t.Fatalf("cluster became READY without a real Ironic deployment")
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("direct deployment did not fail closed within the timeout")
}

func TestStartClusterDeployRejectsTopologyBeyondInventory(t *testing.T) {
	t.Setenv("METAL3_HOSTS_PATH", filepath.Join(t.TempDir(), "hosts.json"))
	engine := NewEngine()
	_, err := engine.StartClusterDeploy(&models.ClusterDeployRequest{
		Name:              "direct-metal3-too-large",
		K8sVersion:        "v1.35.0",
		ControlPlaneNodes: 3,
		WorkerNodes:       100,
		ImageURL:          "https://images.metal3.local/node-os-v1.35.0.qcow2",
	})
	if err == nil || !strings.Contains(err.Error(), "only 15 BareMetalHosts") {
		t.Fatalf("expected inventory size rejection, got %v", err)
	}
	if _, exists := engine.clusters["cluster-direct-metal3-too-large"]; exists {
		t.Fatalf("rejected topology must not create a cluster record")
	}
}

func TestDirectClusterPipelineReachesReadyOnlyWithLiveEvidence(t *testing.T) {
	t.Setenv("METAL3_HOSTS_PATH", filepath.Join(t.TempDir(), "hosts.json"))
	t.Setenv("METAL3_IRONIC_POLL_INTERVAL_MS", "5")
	t.Setenv("METAL3_IRONIC_INSPECT_TIMEOUT_SEC", "2")
	t.Setenv("METAL3_IRONIC_PROVISION_TIMEOUT_SEC", "2")
	t.Setenv("METAL3_CLUSTER_POLL_INTERVAL_SEC", "1")
	t.Setenv("METAL3_CLUSTER_BOOTSTRAP_TIMEOUT_SEC", "2")
	t.Setenv("METAL3_FLEET_READY_TIMEOUT_SEC", "2")
	t.Setenv("METAL3_CNI_READY_TIMEOUT_SEC", "2")
	t.Setenv("IRONIC_USERNAME", "")
	t.Setenv("IRONIC_PASSWORD", "")

	engine := NewEngine()
	engine.mu.RLock()
	hostNames := make([]string, 0, len(engine.hosts))
	for name := range engine.hosts {
		hostNames = append(hostNames, name)
	}
	engine.mu.RUnlock()
	sort.Strings(hostNames)
	selected := hostNames[:5]

	states := map[string]string{}
	for _, name := range selected {
		states[name] = "enroll"
	}
	var statesMu sync.RWMutex
	ironicServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/nodes":
			nodes := []interface{}{}
			statesMu.RLock()
			for _, name := range selected {
				nodes = append(nodes, map[string]interface{}{"uuid": "uuid-" + name, "name": name, "provision_state": states[name]})
			}
			statesMu.RUnlock()
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"nodes": nodes})
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/v1/nodes/uuid-"):
			name := strings.TrimPrefix(r.URL.Path, "/v1/nodes/uuid-")
			statesMu.RLock()
			provisionState := states[name]
			statesMu.RUnlock()
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"uuid": "uuid-" + name, "name": name, "provision_state": provisionState, "power_state": "power on",
				"properties":    map[string]interface{}{"cpus": 32, "cpu_arch": "x86_64", "memory_mb": 65536, "local_gb": 480},
				"instance_info": map[string]interface{}{"image_source": "https://images.metal3.local/node-os-v1.35.0.qcow2"},
			})
		case r.Method == http.MethodPost && strings.Contains(r.URL.Path, "/states/manage"):
			name := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/v1/nodes/uuid-"), "/states/manage")
			statesMu.Lock()
			states[name] = "manageable"
			statesMu.Unlock()
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodPost && strings.Contains(r.URL.Path, "/states/inspect"):
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodPost && strings.Contains(r.URL.Path, "/states/provide"):
			name := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/v1/nodes/uuid-"), "/states/provide")
			statesMu.Lock()
			states[name] = "available"
			statesMu.Unlock()
			w.WriteHeader(http.StatusAccepted)
		case r.Method == http.MethodPatch && strings.HasPrefix(r.URL.Path, "/v1/nodes/uuid-"):
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodPost && strings.Contains(r.URL.Path, "/states/provision"):
			name := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/v1/nodes/uuid-"), "/states/provision")
			statesMu.Lock()
			states[name] = "active"
			statesMu.Unlock()
			w.WriteHeader(http.StatusAccepted)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer ironicServer.Close()
	t.Setenv("IRONIC_ENDPOINT", ironicServer.URL)

	kubeServer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer pipeline-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/version":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"gitVersion": "v1.35.0"})
		case "/api/v1/namespaces/kube-system/configmaps/kubeadm-config":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"data": map[string]interface{}{"ClusterConfiguration": "apiServer: {}"}})
		case "/api/v1/nodes":
			conditions := []interface{}{map[string]interface{}{"type": "Ready", "status": "True"}}
			items := []interface{}{}
			for _, name := range selected {
				items = append(items, map[string]interface{}{"metadata": map[string]interface{}{"name": name}, "status": map[string]interface{}{"conditions": conditions}})
			}
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"items": items})
		case "/api/v1/pods":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"items": []interface{}{map[string]interface{}{"status": map[string]interface{}{"phase": "Running"}}}})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer kubeServer.Close()
	caFile := filepath.Join(t.TempDir(), "pipeline-kube-ca.crt")
	if err := os.WriteFile(caFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: kubeServer.Certificate().Raw}), 0o600); err != nil {
		t.Fatalf("write kube CA: %v", err)
	}
	t.Setenv("OMNI_KUBE_API", kubeServer.URL)
	t.Setenv("OMNI_KUBE_CA_FILE", caFile)
	t.Setenv("OMNI_KUBE_TOKEN", "pipeline-token")
	t.Setenv("METAL3_BOOTSTRAP_CALLBACK_URL", "https://control-plane.example/api/v1/metal3/bootstrap/")

	cluster, err := engine.StartClusterDeploy(&models.ClusterDeployRequest{
		Name:              "direct-metal3-live-evidence",
		K8sVersion:        "v1.35.0",
		CNI:               "Calico BGP Overlay",
		ControlPlaneNodes: 3,
		WorkerNodes:       2,
		SelectedHostNames: selected,
		ImageURL:          "https://images.metal3.local/node-os-v1.35.0.qcow2",
	})
	if err != nil {
		t.Fatalf("start pipeline: %v", err)
	}
	deadline := time.Now().Add(8 * time.Second)
	for time.Now().Before(deadline) {
		engine.mu.RLock()
		current := engine.clusters[cluster.ID]
		status := current.Status
		failure := current.Error
		engine.mu.RUnlock()
		if status == "READY" {
			return
		}
		if status == "FAILED" {
			t.Fatalf("pipeline failed with live emulator evidence: %s", failure)
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("pipeline did not reach READY in time")
}
