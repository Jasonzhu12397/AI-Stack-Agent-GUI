package metal3

import (
	"fmt"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/models"
)

const clusterStageCount = 7

func (e *Engine) clusterStageDefinitions() []models.TargetClusterStage {
	return []models.TargetClusterStage{
		{ID: "preflight", Name: "Metal3 Preflight & Ironic Enrollment", Status: "PENDING", Description: "Verify Ironic conductor, BMC driver_info, OS image URL and selected BareMetalHosts"},
		{ID: "ironic-inspect", Name: "Ironic Inspection & Hardware Inventory", Status: "PENDING", Description: "Wait for every node to reach manageable and persist real inventory"},
		{ID: "cp-provision", Name: "Control Plane Provisioning", Status: "PENDING", Description: "Wait for every control-plane node to reach provision_state=active"},
		{ID: "cluster-bootstrap", Name: "Kubernetes Control Plane Bootstrap", Status: "PENDING", Description: "Require kubeadm-config and all requested control-plane nodes Ready"},
		{ID: "worker-provision", Name: "Worker Provisioning", Status: "PENDING", Description: "Provision worker and GPU nodes after the control plane is healthy"},
		{ID: "fleet-ready", Name: "Fleet Ready", Status: "PENDING", Description: "Require every selected BareMetalHost to be a Ready Kubernetes node"},
		{ID: "cni-ready", Name: "CNI & Data Plane Ready", Status: "PENDING", Description: "Require Calico and Multus daemons to be Running when multi-CNI is requested"},
	}
}

func (e *Engine) updateClusterStage(clusterID, stageID, status, description string, progress int, failure string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	cluster, ok := e.clusters[clusterID]
	if !ok {
		return
	}
	for idx := range cluster.Stages {
		if cluster.Stages[idx].ID != stageID {
			continue
		}
		cluster.Stages[idx].Status = status
		if description != "" {
			cluster.Stages[idx].Description = description
		}
	}
	cluster.ProgressPercent = progress
	cluster.CurrentStage = strings.ToUpper(stageID)
	if failure != "" {
		cluster.Error = failure
	}
}

func (e *Engine) failClusterDeploy(clusterID, stageID, message string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	cluster, ok := e.clusters[clusterID]
	if !ok {
		return
	}
	for idx := range cluster.Stages {
		if cluster.Stages[idx].ID == stageID {
			cluster.Stages[idx].Status = "FAILED"
			cluster.Stages[idx].Description = message
		} else if cluster.Stages[idx].Status == "PENDING" {
			cluster.Stages[idx].Status = "BLOCKED"
		}
	}
	cluster.Status = "FAILED"
	cluster.Error = message
	cluster.CurrentStage = strings.ToUpper(stageID)
	cluster.CompletedAt = timePointer(time.Now())
}

func timePointer(t time.Time) *time.Time {
	return &t
}

func (e *Engine) resolveClusterHosts(selected []string, required int) ([]string, error) {
	e.mu.RLock()
	defer e.mu.RUnlock()
	if required <= 0 {
		return nil, fmt.Errorf("required host count must be positive")
	}
	if len(selected) > 0 {
		seen := map[string]bool{}
		names := make([]string, 0, len(selected))
		for _, raw := range selected {
			name := strings.TrimSpace(raw)
			if name == "" || seen[name] {
				continue
			}
			if _, ok := e.hosts[name]; !ok {
				return nil, fmt.Errorf("selected BareMetalHost %q does not exist", name)
			}
			seen[name] = true
			names = append(names, name)
		}
		if len(names) != required {
			return nil, fmt.Errorf("selected %d BareMetalHosts but the requested topology needs %d", len(names), required)
		}
		return names, nil
	}
	names := make([]string, 0, len(e.hosts))
	for name := range e.hosts {
		names = append(names, name)
	}
	sort.Strings(names)
	if len(names) < required {
		return nil, fmt.Errorf("only %d BareMetalHosts are enrolled; the requested topology needs %d. Enroll more hardware or reduce the node counts", len(names), required)
	}
	return names[:required], nil
}

// StartClusterDeploy creates the direct Metal3 target cluster record and starts
// the real Ironic-driven pipeline. It must never return a READY cluster before
// provisioning, bootstrap and CNI evidence have passed.
func (e *Engine) StartClusterDeploy(req *models.ClusterDeployRequest) (*models.TargetCluster, error) {
	if req == nil {
		return nil, fmt.Errorf("cluster deployment request is required")
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return nil, fmt.Errorf("cluster name is required")
	}
	if strings.TrimSpace(req.ImageURL) == "" {
		if latest := e.LatestPublishedImage(); latest != nil {
			req.ImageURL = latest.URL
			if strings.TrimSpace(req.ImageSHA256) == "" {
				req.ImageSHA256 = latest.SHA256
			}
		}
	}
	version := normalizeVersion(req.K8sVersion)
	if version == "" {
		version = e.ActiveKubernetesVersion()
	}
	if version == "" {
		return nil, fmt.Errorf("no active release lock or catalog baseline provides a Kubernetes version; activate a release in the Release Manager first")
	}
	if !isSupportedClusterVersion(version) {
		return nil, fmt.Errorf("Kubernetes version %s is not supported", version)
	}
	cp := req.ControlPlaneNodes
	if cp <= 0 {
		cp = 3
	}
	workers := req.WorkerNodes
	if workers < 0 {
		workers = 0
	}
	gpus := req.GPUNodes
	if gpus < 0 {
		gpus = 0
	}
	required := cp + workers + gpus
	hostNames, err := e.resolveClusterHosts(req.SelectedHostNames, required)
	if err != nil {
		return nil, err
	}
	imageURL := strings.TrimSpace(req.ImageURL)
	if imageURL == "" {
		imageURL = strings.TrimSpace(os.Getenv("METAL3_DEFAULT_IMAGE_URL"))
	}
	imageSHA := normalizeImageChecksum(req.ImageSHA256)
	if imageSHA == "" {
		imageSHA = normalizeImageChecksum(os.Getenv("METAL3_DEFAULT_IMAGE_SHA256"))
	}
	if imageSHA != "" && len(imageSHA) != 64 {
		return nil, fmt.Errorf("image_sha256 must be a 64-character SHA256 digest")
	}
	if imageURL != "" && !strings.HasPrefix(strings.ToLower(imageURL), "http://") && !strings.HasPrefix(strings.ToLower(imageURL), "https://") {
		return nil, fmt.Errorf("Ironic image_source must be an HTTP(S) URL that the Ironic conductor can fetch; local paths cannot provision bare metal")
	}
	if realDeployGateEnabled() {
		readiness := e.CheckRealDeployReadiness(req)
		if !readiness.Ready {
			return nil, fmt.Errorf("real-machine readiness check failed: %s", strings.Join(readiness.Blockers, "; "))
		}
	}
	cni := strings.TrimSpace(req.CNI)
	if cni == "" {
		cni = "Calico BGP Overlay"
	}
	gpuOp := strings.TrimSpace(req.GPUOperator)
	if gpuOp == "" && gpus > 0 {
		gpuOp = "NVIDIA GPU Operator"
	}
	if gpuOp == "" {
		gpuOp = "Disabled"
	}

	clusterID := fmt.Sprintf("cluster-%s", strings.ToLower(strings.ReplaceAll(strings.ReplaceAll(name, " ", "-"), "_", "-")))
	e.mu.Lock()
	if _, exists := e.clusters[clusterID]; exists {
		e.mu.Unlock()
		return nil, fmt.Errorf("cluster %q already exists", name)
	}
	apiEndpoint := ""
	for _, hostName := range hostNames[:cp] {
		if host, ok := e.hosts[hostName]; ok {
			if ip := strings.TrimSpace(host.IPAddresses["target_ip"]); ip != "" {
				apiEndpoint = "https://" + ip + ":6443"
				break
			}
		}
	}
	cluster := &models.TargetCluster{
		ID:                clusterID,
		Name:              name,
		Version:           version,
		K8sVersion:        version,
		Status:            "CREATING",
		ControlPlaneNodes: cp,
		WorkerNodes:       workers,
		Scale: models.TargetClusterScale{
			ControlPlaneNodes: cp,
			WorkerNodes:       workers,
			GPUNodes:          gpus,
			TotalNodes:        required,
		},
		CNI:             cni,
		GPUOperator:     gpuOp,
		ProgressPercent: 0,
		CurrentStage:    "PREFLIGHT",
		APIEndpoint:     apiEndpoint,
		ImageURL:        imageURL,
		ImageSHA256:     imageSHA,
		SelectedHosts:   append([]string(nil), hostNames...),
		Stages:          e.clusterStageDefinitions(),
		CreatedAt:       time.Now(),
		StartedAt:       time.Now(),
	}
	cluster.Stages[0].Status = "RUNNING"
	e.clusters[clusterID] = cluster
	e.mu.Unlock()

	// Create the first-boot contract for every selected host. Control-plane
	// hosts run kubeadm init and publish the join command; workers consume it.
	e.mu.Lock()
	if e.bootstrap == nil {
		e.bootstrap = newBootstrapStore()
	}
	e.mu.Unlock()
	podCIDR := strings.TrimSpace(os.Getenv("METAL3_POD_CIDR"))
	if podCIDR == "" {
		podCIDR = "10.244.0.0/16"
	}
	for idx, hostName := range hostNames {
		role := "worker"
		if idx == 0 {
			role = "control-plane-primary"
		} else if idx < cp {
			role = "control-plane-secondary"
		}
		if _, err := e.bootstrap.create(clusterID, hostName, role, version, apiEndpoint, cni, podCIDR); err != nil {
			e.mu.Lock()
			delete(e.clusters, clusterID)
			e.mu.Unlock()
			return nil, err
		}
	}

	normalized := *req
	normalized.Name = name
	normalized.K8sVersion = version
	normalized.ControlPlaneNodes = cp
	normalized.WorkerNodes = workers
	normalized.GPUNodes = gpus
	normalized.ImageURL = imageURL
	normalized.ImageSHA256 = imageSHA
	normalized.CNI = cni
	// Return an immutable snapshot of the initial state. The deployment goroutine
	// owns the stored object and may move it to FAILED before the caller reads the
	// fields; returning that shared pointer made the API response depend on a race.
	initial := *cluster
	go e.runClusterDeploy(clusterID, normalized, hostNames, imageURL, imageSHA, version)
	return &initial, nil
}

func isSupportedClusterVersion(version string) bool {
	// Supported windows come from the catalog, not a hardcoded allow-list.
	// Kubernetes 1.33 through 1.37 are the current support window; a version
	// outside it must be explicitly added to the catalog first.
	major, minor, _, ok := versionParts(version)
	if !ok || major != 1 {
		return false
	}
	if minor >= 33 && minor <= 37 {
		return true
	}
	catalog, err := loadReleaseCatalog()
	if err != nil {
		return false
	}
	if rule, ok := catalog.Rules["kubernetes_"+minorOf(version)]; ok && rule != nil {
		return true
	}
	return false
}

func (e *Engine) runClusterDeploy(clusterID string, req models.ClusterDeployRequest, hosts []string, imageURL, imageSHA, version string) {
	cpHosts := append([]string(nil), hosts[:req.ControlPlaneNodes]...)
	remaining := append([]string(nil), hosts[req.ControlPlaneNodes:]...)
	workerHosts := remaining
	if len(workerHosts) == 0 && len(cpHosts) == 0 {
		e.failClusterDeploy(clusterID, "preflight", "no hosts selected")
		return
	}

	// Stage 1: preflight against the real Ironic API and BMC metadata.
	if err := e.clusterPreflight(hosts, imageURL); err != nil {
		e.failClusterDeploy(clusterID, "preflight", err.Error())
		return
	}
	e.updateClusterStage(clusterID, "preflight", "COMPLETED", "Ironic conductor reachable and every selected host is enrolled", 14, "")

	// Stage 2: inspect every node and wait for manageable.
	if err := e.inspectHostsParallel(hosts); err != nil {
		e.failClusterDeploy(clusterID, "ironic-inspect", err.Error())
		return
	}
	e.updateClusterStage(clusterID, "ironic-inspect", "COMPLETED", fmt.Sprintf("%d BareMetalHosts reached manageable with real inventory", len(hosts)), 28, "")

	// Stage 3: provision the primary control plane first. Additional control
	// planes must not run kubeadm init; they join as control-plane nodes, so the
	// primary must be reachable and have published its certificate key before
	// any secondary is provisioned.
	primaryHosts := cpHosts[:1]
	secondaryHosts := cpHosts[1:]
	if err := e.provisionHostsParallel(clusterID, primaryHosts, imageURL, imageSHA); err != nil {
		e.failClusterDeploy(clusterID, "cp-provision", err.Error())
		return
	}
	e.updateClusterStage(clusterID, "cp-provision", "RUNNING", "Primary control plane is active; waiting for kubeadm init evidence", 35, "")
	if err := e.waitForClusterBootstrap(clusterID, req, primaryHosts, version, 1); err != nil {
		e.failClusterDeploy(clusterID, "cp-provision", "primary control plane did not initialize: "+err.Error())
		return
	}
	if len(secondaryHosts) > 0 {
		if err := e.provisionHostsParallel(clusterID, secondaryHosts, imageURL, imageSHA); err != nil {
			e.failClusterDeploy(clusterID, "cp-provision", err.Error())
			return
		}
	}
	e.updateClusterStage(clusterID, "cp-provision", "COMPLETED", fmt.Sprintf("%d control-plane nodes are active in Ironic", len(cpHosts)), 42, "")

	// Stage 4: wait for kubeadm bootstrap evidence including every requested
	// control-plane node.
	if err := e.waitForClusterBootstrap(clusterID, req, cpHosts, version, len(cpHosts)); err != nil {
		e.failClusterDeploy(clusterID, "cluster-bootstrap", err.Error())
		return
	}
	e.updateClusterStage(clusterID, "cluster-bootstrap", "COMPLETED", "kubeadm-config present and requested control-plane nodes Ready", 56, "")

	// Stage 5: provision workers and wait for active.
	if len(workerHosts) > 0 {
		if err := e.provisionHostsParallel(clusterID, workerHosts, imageURL, imageSHA); err != nil {
			e.failClusterDeploy(clusterID, "worker-provision", err.Error())
			return
		}
	}
	e.updateClusterStage(clusterID, "worker-provision", "COMPLETED", fmt.Sprintf("%d worker/GPU nodes active in Ironic", len(workerHosts)), 70, "")

	// Stage 6: every selected host must be a Ready Kubernetes node.
	if err := e.waitForFleetReady(req, cpHosts, len(hosts)); err != nil {
		e.failClusterDeploy(clusterID, "fleet-ready", err.Error())
		return
	}
	e.updateClusterStage(clusterID, "fleet-ready", "COMPLETED", fmt.Sprintf("%d selected BareMetalHosts are Ready Kubernetes nodes", len(hosts)), 85, "")

	// Stage 7: CNI data plane.
	if err := e.waitForCNIReady(req, cpHosts); err != nil {
		e.failClusterDeploy(clusterID, "cni-ready", err.Error())
		return
	}
	e.mu.Lock()
	if cluster, ok := e.clusters[clusterID]; ok {
		cluster.Status = "READY"
		cluster.ProgressPercent = 100
		cluster.CurrentStage = "FLEET_READY"
		cluster.Error = ""
		cluster.CompletedAt = timePointer(time.Now())
		for idx := range cluster.Stages {
			if cluster.Stages[idx].ID == "cni-ready" {
				cluster.Stages[idx].Status = "COMPLETED"
				cluster.Stages[idx].Description = "CNI and multi-network daemons are Running"
			}
		}
	}
	e.mu.Unlock()
}

func (e *Engine) clusterPreflight(hosts []string, imageURL string) error {
	if strings.TrimSpace(imageURL) == "" {
		return fmt.Errorf("no OS image URL configured. Set image_url or METAL3_DEFAULT_IMAGE_URL")
	}
	client, err := newIronicClient()
	if err != nil {
		return err
	}
	if _, _, err := client.request(http.MethodGet, "/nodes?limit=1", nil); err != nil {
		return fmt.Errorf("Ironic conductor is unreachable: %w", err)
	}
	e.mu.RLock()
	refs := make([]struct{ name, bmc string }, 0, len(hosts))
	for _, name := range hosts {
		host, ok := e.hosts[name]
		if !ok {
			e.mu.RUnlock()
			return fmt.Errorf("BareMetalHost %q disappeared from inventory", name)
		}
		if strings.TrimSpace(host.BMCAddress) == "" {
			e.mu.RUnlock()
			return fmt.Errorf("BareMetalHost %q has no BMC address; cannot drive Ironic", name)
		}
		refs = append(refs, struct{ name, bmc string }{name, host.BMCAddress})
	}
	e.mu.RUnlock()
	for _, ref := range refs {
		if _, err := client.findNode(ref.name, ref.bmc); err != nil {
			return fmt.Errorf("BareMetalHost %q is not enrolled in Ironic: %w", ref.name, err)
		}
	}
	return nil
}

func (e *Engine) inspectHostsParallel(hosts []string) error {
	return runHostsParallel(hosts, func(name string) error {
		_, err := e.InspectHost(name)
		return err
	})
}

func (e *Engine) provisionHostsParallel(clusterID string, hosts []string, imageURL, imageSHA string) error {
	return runHostsParallel(hosts, func(name string) error {
		e.mu.Lock()
		host, ok := e.hosts[name]
		if ok && strings.TrimSpace(imageURL) != "" {
			host.BootImage = imageURL
		}
		e.mu.Unlock()
		if !ok {
			return fmt.Errorf("BareMetalHost %q not found", name)
		}
		plan, ok := e.bootstrap.planFor(clusterID, name)
		if !ok {
			return fmt.Errorf("bootstrap plan for %s is missing; refusing to provision without first-boot user-data", name)
		}
		_, err := e.ReprovisionHostWithBootstrap(name, plan.Token, imageURL, imageSHA)
		return err
	})
}

func runHostsParallel(hosts []string, fn func(string) error) error {
	if len(hosts) == 0 {
		return nil
	}
	var wg sync.WaitGroup
	errCh := make(chan error, len(hosts))
	for _, name := range hosts {
		wg.Add(1)
		go func(hostName string) {
			defer wg.Done()
			if err := fn(hostName); err != nil {
				errCh <- fmt.Errorf("%s: %w", hostName, err)
			}
		}(name)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		return err
	}
	return nil
}

func clusterWaitTimeout(envKey string, fallback time.Duration) time.Duration {
	if raw := strings.TrimSpace(os.Getenv(envKey)); raw != "" {
		if sec, err := strconv.Atoi(raw); err == nil && sec > 0 {
			return time.Duration(sec) * time.Second
		}
	}
	return fallback
}

func (e *Engine) waitForClusterBootstrap(clusterID string, req models.ClusterDeployRequest, cpHosts []string, version string, required int) error {
	timeout := clusterWaitTimeout("METAL3_CLUSTER_BOOTSTRAP_TIMEOUT_SEC", 30*time.Minute)
	deadline := time.Now().Add(timeout)
	var lastErr error
	for {
		omniReq := models.OmniDeployRequest{
			ClusterName:       req.Name,
			K8sVersion:        version,
			ControlPlaneNodes: required,
		}
		if _, err := e.verifyBootstrappedCluster(clusterID, omniReq, cpHosts); err == nil {
			return nil
		} else {
			lastErr = err
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("control plane did not become healthy within %s: %v", timeout, lastErr)
		}
		time.Sleep(clusterWaitTimeout("METAL3_CLUSTER_POLL_INTERVAL_SEC", 10*time.Second))
	}
}

func (e *Engine) waitForFleetReady(req models.ClusterDeployRequest, cpHosts []string, expected int) error {
	timeout := clusterWaitTimeout("METAL3_FLEET_READY_TIMEOUT_SEC", 20*time.Minute)
	deadline := time.Now().Add(timeout)
	var lastErr error
	for {
		ready, total, err := e.verifyTargetNodesReady(models.OmniDeployRequest{K8sVersion: req.K8sVersion}, cpHosts)
		if err == nil && ready >= expected {
			return nil
		}
		if err != nil {
			lastErr = err
		} else {
			lastErr = fmt.Errorf("only %d/%d selected hosts are Ready Kubernetes nodes (%d total nodes)", ready, expected, total)
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("fleet did not become Ready within %s: %v", timeout, lastErr)
		}
		time.Sleep(clusterWaitTimeout("METAL3_CLUSTER_POLL_INTERVAL_SEC", 10*time.Second))
	}
}

func (e *Engine) waitForCNIReady(req models.ClusterDeployRequest, cpHosts []string) error {
	cni := strings.ToLower(req.CNI)
	if !strings.Contains(cni, "calico") && !strings.Contains(cni, "multus") {
		return nil
	}
	timeout := clusterWaitTimeout("METAL3_CNI_READY_TIMEOUT_SEC", 10*time.Minute)
	deadline := time.Now().Add(timeout)
	var lastErr error
	for {
		if _, _, err := e.verifyTargetCNIPods(models.OmniDeployRequest{}, cpHosts); err == nil {
			return nil
		} else {
			lastErr = err
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("CNI did not converge within %s: %v", timeout, lastErr)
		}
		time.Sleep(clusterWaitTimeout("METAL3_CLUSTER_POLL_INTERVAL_SEC", 10*time.Second))
	}
}

// normalizeImageChecksum accepts the digest formats emitted by build systems
// and the image factory ("sha256:<hex>" or a bare hex digest).
func normalizeImageChecksum(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	value = strings.TrimPrefix(value, "sha256:")
	return strings.TrimSpace(value)
}

// realDeployGateEnabled is true by default. It can only be disabled for unit
// tests that mock Ironic and do not stage a real offline bundle.
func realDeployGateEnabled() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("METAL3_REAL_DEPLOY_GATE"))) {
	case "0", "false", "no", "off":
		return false
	default:
		return true
	}
}
