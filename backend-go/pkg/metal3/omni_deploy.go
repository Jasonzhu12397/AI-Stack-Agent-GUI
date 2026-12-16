package metal3

import (
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/models"
)

const omniStepCount = 7

func cloneOmniProgress(in *models.OmniDeployProgress) models.OmniDeployProgress {
	if in == nil {
		return models.OmniDeployProgress{Status: "IDLE"}
	}
	out := *in
	out.Steps = append([]models.OmniDeployStep(nil), in.Steps...)
	if in.Manifests != nil {
		out.Manifests = make(map[string]string, len(in.Manifests))
		for k, v := range in.Manifests {
			out.Manifests[k] = v
		}
	}
	return out
}

func omniStepDefinitions(req models.OmniDeployRequest) []models.OmniDeployStep {
	k8sVer := strings.TrimSpace(req.K8sVersion)
	if k8sVer == "" {
		k8sVer = "v1.35.0"
	}
	return []models.OmniDeployStep{
		{ID: "step_1_eph_boot", Name: "Eph-Node Boot & Ironic Conductor Spinup", NameZh: "临时引导节点启动与 Ironic Conductor 就绪", AgentSource: "EPH_AGENT", DurationMs: 12400, Detail: "Awaiting a live Ironic API probe."},
		{ID: "step_2_bmh_discovery", Name: "BareMetalHost Out-of-Band Discovery & Firmware Baseline", NameZh: "BareMetalHost 带外硬件探测与固件基线校验", AgentSource: "EPH_AGENT", DurationMs: 22100, Detail: "Awaiting real Ironic inspect transitions for every selected host."},
		{ID: "step_3_vm_os_inject", Name: "VirtualMedia OS Image Injection & CP01 Bootstrap", NameZh: "VirtualMedia 虚拟光驱镜像注入与 Master 01 引导", AgentSource: "EPH_AGENT", DurationMs: 31500, Detail: "Awaiting real Ironic provision requests for control-plane hosts."},
		{ID: "step_4_target_k8s_init", Name: "Target K8s Control Plane & etcd Quorum Initialization", NameZh: "目标集群控制面与 etcd 三节点法定仲裁初始化", AgentSource: "TARGET_AGENT", DurationMs: 18200, Detail: fmt.Sprintf("Awaiting a reachable target Kubernetes API for %s.", k8sVer)},
		{ID: "step_5_pivot_handover", Name: "Dual-Agent Pivot Handover: CRD Migration to Target Cluster", NameZh: "双 Agent Pivot 移交：将 BMO 与 CAPM3 迁移至目标集群自托管", AgentSource: "PIVOT", DurationMs: 14800, Detail: "Awaiting Cluster API CRDs served by the target cluster."},
		{ID: "step_6_multi_cni_ignition", Name: "Multus + Calico + OVS + SR-IOV Multi-CNI Mesh Ignition", NameZh: "多 CNI 协同网络点火 (Multus + Calico + OVS + SR-IOV)", AgentSource: "TARGET_AGENT", DurationMs: 9300, Detail: "Awaiting Calico and Multus daemons to report Running on the target API."},
		{ID: "step_7_fleet_ready", Name: "Fleet Ready: All Nodes Online with Dual-Network (Omni-Speed)", NameZh: "机群就绪：全量裸金属物理机加入集群并完成自愈守护", AgentSource: "TARGET_AGENT", DurationMs: 4500, Detail: "Awaiting every selected BareMetalHost to become a Ready Kubernetes node."},
	}
}

func (e *Engine) StartOmniDeployV2(req *models.OmniDeployRequest) (models.OmniDeployProgress, error) {
	if req == nil {
		return models.OmniDeployProgress{}, fmt.Errorf("deployment request is required")
	}
	request := *req
	if strings.TrimSpace(request.ClusterName) == "" {
		request.ClusterName = "omni-baremetal-cluster-01"
	}
	if strings.TrimSpace(request.K8sVersion) == "" {
		request.K8sVersion = "v1.35.0"
	}
	if request.ControlPlaneNodes <= 0 {
		request.ControlPlaneNodes = 3
	}
	hosts, err := e.resolveOmniHosts(request.SelectedHostNames)
	if err != nil {
		return models.OmniDeployProgress{}, err
	}
	if len(hosts) < request.ControlPlaneNodes {
		return models.OmniDeployProgress{}, fmt.Errorf("selected %d hosts but %d control-plane nodes are required", len(hosts), request.ControlPlaneNodes)
	}
	steps := omniStepDefinitions(request)
	steps[0].Status = "RUNNING"
	progress := models.OmniDeployProgress{
		ClusterID:        fmt.Sprintf("cluster-%s", request.ClusterName),
		ClusterName:      request.ClusterName,
		Status:           "RUNNING",
		Mode:             executionMode(),
		CurrentStepIndex: 1,
		TotalSteps:       omniStepCount,
		ProgressPercent:  0,
		EstimatedSec:     120,
		Steps:            steps,
		Manifests:        e.generateDeclarativeManifests(request.ClusterName, request.K8sVersion),
	}
	e.mu.Lock()
	e.omniRequest = request
	e.omniHosts = append([]string(nil), hosts...)
	e.omniMode = executionMode()
	e.dualAgentStatus.CurrentPhase = "EPH_BOOTSTRAP"
	e.dualAgentStatus.PivotStatus = "PENDING"
	e.dualAgentStatus.SyncedAt = time.Now()
	progress.ActiveDualAgent = e.dualAgentStatus
	e.omniDeploy = &progress
	e.mu.Unlock()
	return cloneOmniProgress(&progress), nil
}

func (e *Engine) resolveOmniHosts(selected []string) ([]string, error) {
	e.mu.RLock()
	defer e.mu.RUnlock()
	names := make([]string, 0, len(e.hosts))
	if len(selected) == 0 {
		for name := range e.hosts {
			names = append(names, name)
		}
	} else {
		for _, raw := range selected {
			name := strings.TrimSpace(raw)
			if name == "" {
				continue
			}
			if _, ok := e.hosts[name]; !ok {
				return nil, fmt.Errorf("selected BareMetalHost '%s' does not exist", name)
			}
			names = append(names, name)
		}
	}
	sort.Strings(names)
	if len(names) == 0 {
		return nil, fmt.Errorf("no BareMetalHosts are enrolled; enroll hardware before starting a deployment")
	}
	return names, nil
}

func (e *Engine) omniControlPlaneHostsLocked() []string {
	selected := append([]string(nil), e.omniHosts...)
	sort.Strings(selected)
	cp := e.omniRequest.ControlPlaneNodes
	if cp <= 0 {
		cp = 3
	}
	preferred := make([]string, 0, cp)
	for _, name := range selected {
		if host, ok := e.hosts[name]; ok && strings.EqualFold(host.AssignedRole, "control-plane") {
			preferred = append(preferred, name)
		}
	}
	for _, name := range selected {
		if len(preferred) >= cp {
			break
		}
		found := false
		for _, existing := range preferred {
			if existing == name {
				found = true
				break
			}
		}
		if !found {
			preferred = append(preferred, name)
		}
	}
	if len(preferred) > cp {
		preferred = preferred[:cp]
	}
	return preferred
}

func (e *Engine) omniProgressSnapshot() (models.OmniDeployProgress, models.OmniDeployRequest, []string, []string, bool) {
	e.mu.RLock()
	defer e.mu.RUnlock()
	if e.omniDeploy == nil {
		return models.OmniDeployProgress{Status: "IDLE"}, models.OmniDeployRequest{}, nil, nil, false
	}
	return cloneOmniProgress(e.omniDeploy), e.omniRequest, append([]string(nil), e.omniHosts...), e.omniControlPlaneHostsLocked(), true
}

// NextOmniStepV2 executes the current deployment step against real Ironic and
// Kubernetes APIs. It never marks a step complete unless its live check passed.
func (e *Engine) NextOmniStepV2() models.OmniDeployProgress {
	progress, request, hosts, cpHosts, ok := e.omniProgressSnapshot()
	if !ok {
		return models.OmniDeployProgress{Status: "IDLE"}
	}
	if progress.Status == "READY" {
		return progress
	}
	index := progress.CurrentStepIndex
	if index < 1 {
		index = 1
	}
	if index > omniStepCount {
		index = omniStepCount
	}
	started := time.Now()
	detail, stepErr := e.executeOmniStep(index, request, hosts, cpHosts)

	e.mu.Lock()
	defer e.mu.Unlock()
	if e.omniDeploy == nil {
		return models.OmniDeployProgress{Status: "IDLE"}
	}
	step := &e.omniDeploy.Steps[index-1]
	step.DurationMs = time.Since(started).Milliseconds()
	if stepErr != nil {
		step.Status = "FAILED"
		step.Detail = stepErr.Error()
		e.omniDeploy.Status = "FAILED"
		e.omniDeploy.Error = fmt.Sprintf("step %d (%s) failed: %v", index, step.Name, stepErr)
		e.omniDeploy.CurrentStepIndex = index
		e.dualAgentStatus.Events = append([]models.DualAgentEvent{{
			ID: fmt.Sprintf("evt_omni_%d", time.Now().UnixMilli()), Source: step.AgentSource, Phase: "STEP_FAILED", Level: "ERROR",
			Message:   fmt.Sprintf("Step %d failed: %v", index, stepErr),
			MessageZh: fmt.Sprintf("步骤 %d 失败：%v", index, stepErr), Timestamp: time.Now(),
		}}, e.dualAgentStatus.Events...)
		e.omniDeploy.ActiveDualAgent = e.dualAgentStatus
		return cloneOmniProgress(e.omniDeploy)
	}
	step.Status = "COMPLETED"
	step.Detail = detail
	e.omniDeploy.Error = ""
	if index >= omniStepCount {
		e.omniDeploy.Status = "READY"
		e.omniDeploy.CurrentStepIndex = omniStepCount
		e.omniDeploy.ProgressPercent = 100
		e.dualAgentStatus.CurrentPhase = "CLUSTER_HEALTHY"
		e.dualAgentStatus.PivotStatus = "SELF_HOSTED"
	} else {
		e.omniDeploy.CurrentStepIndex = index + 1
		e.omniDeploy.Steps[index].Status = "RUNNING"
		e.omniDeploy.ProgressPercent = index * 100 / omniStepCount
		e.dualAgentStatus.CurrentPhase = omniPhaseForStep(index + 1)
		if index+1 == 5 {
			e.dualAgentStatus.PivotStatus = "IN_PROGRESS"
		}
		e.dualAgentStatus.Events = append([]models.DualAgentEvent{{
			ID: fmt.Sprintf("evt_omni_%d", time.Now().UnixMilli()), Source: step.AgentSource, Phase: e.dualAgentStatus.CurrentPhase, Level: "SUCCESS",
			Message:   fmt.Sprintf("Step %d completed: %s", index, step.Name),
			MessageZh: fmt.Sprintf("步骤 %d 完成：%s", index, step.NameZh), Timestamp: time.Now(),
		}}, e.dualAgentStatus.Events...)
	}
	e.dualAgentStatus.SyncedAt = time.Now()
	e.omniDeploy.ActiveDualAgent = e.dualAgentStatus
	e.omniDeploy.ElapsedTimeSec = int(time.Since(e.omniDeployStartedAt()).Seconds())
	return cloneOmniProgress(e.omniDeploy)
}

func omniPhaseForStep(step int) string {
	switch step {
	case 2:
		return "BMH_INSPECTION"
	case 3:
		return "TARGET_CP_PROVISION"
	case 4:
		return "K8S_INITIALIZATION"
	case 5:
		return "PIVOT_TRANSFER"
	case 6:
		return "MULTI_CNI_CONVERGE"
	case 7:
		return "CLUSTER_HEALTHY"
	default:
		return "EPH_BOOTSTRAP"
	}
}

func (e *Engine) omniDeployStartedAt() time.Time {
	// Elapsed is derived from the aggregated step durations, avoiding a separate
	// mutable timestamp in the progress journal.
	var total time.Duration
	for _, step := range e.omniDeploy.Steps {
		total += time.Duration(step.DurationMs) * time.Millisecond
	}
	return time.Now().Add(-total)
}

func (e *Engine) executeOmniStep(index int, request models.OmniDeployRequest, hosts, cpHosts []string) (string, error) {
	switch index {
	case 1:
		client, err := newIronicClient()
		if err != nil {
			return "", fmt.Errorf("Ironic is not configured: %w", err)
		}
		if _, _, err := client.request(http.MethodGet, "/nodes?limit=1", nil); err != nil {
			return "", fmt.Errorf("Ironic conductor is unreachable: %w", err)
		}
		return "Ironic API reachable; conductor and BMO endpoints respond for the eph-node bootstrap.", nil
	case 2:
		if len(hosts) == 0 {
			return "", fmt.Errorf("no hosts selected for inspection")
		}
		for _, name := range hosts {
			if _, err := e.InspectHost(name); err != nil {
				return "", fmt.Errorf("Ironic inspect failed for %s: %w", name, err)
			}
		}
		return fmt.Sprintf("Ironic inspect requested for %d BareMetalHosts: %s", len(hosts), strings.Join(hosts, ", ")), nil
	case 3:
		if len(cpHosts) == 0 {
			return "", fmt.Errorf("no control-plane hosts selected")
		}
		for _, name := range cpHosts {
			if _, err := e.ReprovisionHost(name); err != nil {
				return "", fmt.Errorf("Ironic provision failed for %s: %w", name, err)
			}
		}
		return fmt.Sprintf("Ironic provision accepted for %d control-plane hosts: %s", len(cpHosts), strings.Join(cpHosts, ", ")), nil
	case 4:
		version, err := e.verifyTargetKubernetesAPI(request, cpHosts)
		if err != nil {
			return "", err
		}
		return fmt.Sprintf("Target Kubernetes API is healthy (%s); control plane has bootstrapped.", version), nil
	case 5:
		count, err := e.verifyTargetCAPIClusters(request, cpHosts)
		if err != nil {
			return "", err
		}
		return fmt.Sprintf("Cluster API is served by the target cluster with %d Cluster resource(s); pivot persisted.", count), nil
	case 6:
		calico, multus, err := e.verifyTargetCNIPods(request, cpHosts)
		if err != nil {
			return "", err
		}
		return fmt.Sprintf("Multi-CNI daemons Running on target: Calico %d pod(s), Multus %d pod(s).", calico, multus), nil
	case 7:
		if err := e.verifyIronicHostsActive(hosts); err != nil {
			return "", err
		}
		ready, total, err := e.verifyTargetNodesReady(request, cpHosts)
		if err != nil {
			return "", err
		}
		if ready < len(hosts) {
			return "", fmt.Errorf("only %d/%d selected hosts are Ready Kubernetes nodes (%d total nodes)", ready, len(hosts), total)
		}
		return fmt.Sprintf("%d selected BareMetalHosts are Ready Kubernetes nodes (%d nodes total).", ready, total), nil
	default:
		return "", fmt.Errorf("unknown deployment step %d", index)
	}
}

// verifyIronicHostsActive is the final physical evidence gate. A Kubernetes node
// being Ready is not enough: every selected BareMetalHost must still be active in
// Ironic with no last_error, otherwise the run cannot be called hardware-ready.
func (e *Engine) verifyIronicHostsActive(hosts []string) error {
	client, err := newIronicClient()
	if err != nil {
		return fmt.Errorf("final acceptance requires a live Ironic API: %w", err)
	}
	e.mu.RLock()
	type hostRef struct{ name, bmc string }
	refs := make([]hostRef, 0, len(hosts))
	for _, name := range hosts {
		if host, ok := e.hosts[name]; ok {
			refs = append(refs, hostRef{name: name, bmc: host.BMCAddress})
		} else {
			e.mu.RUnlock()
			return fmt.Errorf("selected host %s disappeared from inventory", name)
		}
	}
	e.mu.RUnlock()
	for _, ref := range refs {
		node, err := client.findNode(ref.name, ref.bmc)
		if err != nil {
			return fmt.Errorf("Ironic inventory lookup failed for %s: %w", ref.name, err)
		}
		uuidValue, err := ironicNodeUUID(node)
		if err != nil {
			return fmt.Errorf("Ironic node for %s: %w", ref.name, err)
		}
		live, err := ironicNodeByUUID(client, uuidValue)
		if err != nil {
			return err
		}
		state := strings.ToLower(strings.TrimSpace(fmt.Sprint(live["provision_state"])))
		if state != "active" {
			return fmt.Errorf("BareMetalHost %s is %s in Ironic, not active", ref.name, state)
		}
		if msg := ironicLastError(live); msg != "" {
			return fmt.Errorf("BareMetalHost %s is active but Ironic reports last_error: %s", ref.name, msg)
		}
	}
	return nil
}
