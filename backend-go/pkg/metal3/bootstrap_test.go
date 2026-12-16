package metal3

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"io"
	"strings"
	"testing"
)

func TestBootstrapPlanProducesKubeadmUserData(t *testing.T) {
	plan := &BootstrapPlan{
		Token:       "token-abc",
		ClusterID:   "cluster-demo",
		HostName:    "cp-01",
		Role:        "control-plane-primary",
		Version:     "v1.35.0",
		APIEndpoint: "https://10.0.0.5:6443",
		PodCIDR:     "10.244.0.0/16",
		CNI:         "Calico BGP Overlay",
	}
	userData := plan.cloudInitYAML("https://www.metal3.top/api/v1/metal3/bootstrap/")
	for _, want := range []string{"kubeadm init", "kubeadm token create --print-join-command", "https://10.0.0.5:6443", "v1.35.0", "/opt/metal3-offline/manifests/calico/tigera-operator-v3.33.1.yaml", "missing prebaked kubeadm", "imageRepository: \"registry.metal3.local:5000/k8s\""} {
		if !strings.Contains(userData, want) {
			t.Fatalf("control-plane user-data missing %q:\n%s", want, userData)
		}
	}
	if strings.Contains(userData, "dl.k8s.io") {
		t.Fatalf("offline bootstrap must not download Kubernetes binaries at boot:\n%s", userData)
	}

	worker := &BootstrapPlan{HostName: "worker-01", Role: "worker", Version: "v1.35.0", JoinCommand: "kubeadm join 10.0.0.5:6443 --token abc"}
	workerData := worker.cloudInitYAML("https://www.metal3.top/api/v1/metal3/bootstrap/")
	if !strings.Contains(workerData, "kubeadm join 10.0.0.5:6443") {
		t.Fatalf("worker user-data missing join command:\n%s", workerData)
	}
	if strings.Contains(workerData, "kubeadm init") {
		t.Fatalf("worker user-data must not initialize a control plane")
	}
}

func TestBuildConfigDriveContainsOpenStackUserData(t *testing.T) {
	plan := &BootstrapPlan{HostName: "worker-01", Role: "worker", Version: "v1.35.0", JoinCommand: "kubeadm join 10.0.0.5:6443 --token abc"}
	encoded, err := buildConfigDrive(plan, "https://www.metal3.top/api/v1/metal3/bootstrap/")
	if err != nil {
		t.Fatalf("build config drive: %v", err)
	}
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatalf("decode base64: %v", err)
	}
	gz, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	tr := tar.NewReader(gz)
	found := false
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("tar read: %v", err)
		}
		if hdr.Name == "openstack/latest/user_data" {
			body, _ := io.ReadAll(tr)
			if !strings.Contains(string(body), "kubeadm join") {
				t.Fatalf("config drive user_data does not contain join command")
			}
			found = true
		}
	}
	if !found {
		t.Fatalf("config drive is missing openstack/latest/user_data")
	}
}

func TestBootstrapJoinCommandPropagatesToWorkers(t *testing.T) {
	store := newBootstrapStore()
	cp, err := store.create("cluster-demo", "cp-01", "control-plane-primary", "v1.35.0", "https://10.0.0.5:6443", "Calico", "10.244.0.0/16")
	if err != nil {
		t.Fatalf("create control plane plan: %v", err)
	}
	worker, err := store.create("cluster-demo", "worker-01", "worker", "v1.35.0", "https://10.0.0.5:6443", "Calico", "10.244.0.0/16")
	if err != nil {
		t.Fatalf("create worker plan: %v", err)
	}
	engine := &Engine{bootstrap: store}
	if _, ok := engine.ReportBootstrapStatus(cp.Token, "initialized", "", "kubeadm join 10.0.0.5:6443 --token abc", "", "", "", "", "", "10.0.0.5"); !ok {
		t.Fatalf("control plane status was rejected")
	}
	updated, ok := store.get(worker.Token)
	if !ok || updated.JoinCommand == "" {
		t.Fatalf("worker plan did not receive the join command")
	}
	if updated.RegistryIP != "10.0.0.5" {
		t.Fatalf("worker plan did not receive the registry IP: %q", updated.RegistryIP)
	}
}

func TestWorkerCloudInitResolvesRegistryHost(t *testing.T) {
	plan := &BootstrapPlan{
		Token: "worker-token", ClusterID: "cluster-demo", HostName: "worker-01",
		Role: "worker", Version: "v1.37.4", PodCIDR: "10.244.0.0/16",
		CNI: "Calico", RegistryIP: "10.0.0.5",
	}
	yaml := plan.cloudInitYAML("https://www.metal3.top/api/v1/metal3/bootstrap/")
	if !strings.Contains(yaml, "10.0.0.5 registry.metal3.local") {
		t.Fatalf("worker cloud-init does not pin registry.metal3.local to the primary IP")
	}
	if strings.Contains(yaml, "metal3-registry-bootstrap.sh") {
		t.Fatalf("worker cloud-init must not start a second registry")
	}
}
