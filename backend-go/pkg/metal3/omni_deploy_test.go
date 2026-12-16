package metal3

import (
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/models"
)

func TestOmniDeployFailsWithoutLiveIronic(t *testing.T) {
	t.Setenv("METAL3_BMC_EXECUTION", "simulation")
	t.Setenv("METAL3_HOSTS_PATH", filepath.Join(t.TempDir(), "hosts.json"))
	engine := NewEngine()
	progress, err := engine.StartOmniDeployV2(&models.OmniDeployRequest{
		ClusterName:       "cluster-real-check",
		K8sVersion:        "v1.31.2",
		ControlPlaneNodes: 3,
		ImageURL:          "https://images.metal3.local/eph-live-os-test.iso",
		SelectedHostNames: []string{"bmh-master-k8s-01", "bmh-master-k8s-02", "bmh-master-k8s-03"},
	})
	if err != nil {
		t.Fatalf("start deployment: %v", err)
	}
	if progress.Status != "RUNNING" || progress.CurrentStepIndex != 1 || progress.Steps[0].Status != "RUNNING" {
		t.Fatalf("deployment must start at step 1, got %+v", progress)
	}
	next := engine.NextOmniStepV2()
	if next.Status != "FAILED" || !strings.Contains(next.Error, "Ironic") {
		t.Fatalf("step 1 must fail without Ironic instead of faking success: %+v", next)
	}
	if next.Steps[0].Status != "FAILED" {
		t.Fatalf("failed step must be marked FAILED: %+v", next.Steps[0])
	}
}

func TestStartOmniDeployRejectsUnknownHosts(t *testing.T) {
	t.Setenv("METAL3_HOSTS_PATH", filepath.Join(t.TempDir(), "hosts.json"))
	engine := NewEngine()
	if _, err := engine.StartOmniDeployV2(&models.OmniDeployRequest{
		ClusterName:       "cluster-bad-host",
		SelectedHostNames: []string{"does-not-exist"},
	}); err == nil {
		t.Fatalf("expected unknown host to be rejected")
	}
}

func TestVerifyTargetKubernetesUsesLiveAPI(t *testing.T) {
	t.Setenv("OMNI_KUBE_API", "")
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/version":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"gitVersion": "v1.35.0"})
		case "/api/v1/namespaces/kube-system/configmaps/kubeadm-config":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"data": map[string]interface{}{"ClusterConfiguration": "apiServer: {}"}})
		case "/apis/cluster.x-k8s.io/v1beta1/namespaces/default/clusters":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"items": []interface{}{map[string]interface{}{"metadata": map[string]interface{}{"name": "cluster-real-check"}}}})
		case "/api/v1/pods":
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"items": []interface{}{map[string]interface{}{"status": map[string]interface{}{"phase": "Running"}}}})
		case "/api/v1/nodes":
			conditions := []interface{}{map[string]interface{}{"type": "Ready", "status": "True"}}
			node := map[string]interface{}{"status": map[string]interface{}{"conditions": conditions}}
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"items": []interface{}{node}})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	caFile := filepath.Join(t.TempDir(), "target-kube-ca.crt")
	if err := os.WriteFile(caFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw}), 0o600); err != nil {
		t.Fatalf("write test CA: %v", err)
	}
	t.Setenv("OMNI_KUBE_API", server.URL)
	t.Setenv("OMNI_KUBE_CA_FILE", caFile)
	t.Setenv("OMNI_KUBE_INSECURE", "")
	t.Setenv("OMNI_KUBE_TOKEN", "test-token")
	engine := NewEngine()
	version, err := engine.verifyTargetKubernetesAPI(models.OmniDeployRequest{K8sVersion: "v1.35.0", ControlPlaneNodes: 1}, nil)
	if err != nil || !strings.HasPrefix(version, "v1.35.0") {
		t.Fatalf("verify target Kubernetes: %s %v", version, err)
	}
	count, err := engine.verifyTargetCAPIClusters(models.OmniDeployRequest{ClusterName: "cluster-real-check"}, nil)
	if err != nil || count != 1 {
		t.Fatalf("verify CAPI clusters: %d %v", count, err)
	}
	calico, multus, err := engine.verifyTargetCNIPods(models.OmniDeployRequest{}, nil)
	if err != nil || calico != 1 || multus != 1 {
		t.Fatalf("verify CNI pods: %d %d %v", calico, multus, err)
	}
	ready, total, err := engine.verifyTargetNodesReady(models.OmniDeployRequest{}, nil)
	if err != nil || ready != 1 || total != 1 {
		t.Fatalf("verify nodes: %d %d %v", ready, total, err)
	}
}
