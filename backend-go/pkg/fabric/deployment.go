package fabric

import (
	"fmt"
	"sort"
	"strings"
)

// Task kinds for a fabric deployment. Switch tasks are fanned out per device so
// each Spine / Leaf / Border Leaf is applied and verified independently; the
// Calico task rolls the BGP manifests out to the Kubernetes API exactly once.
const (
	TaskSwitchApply    = "switch_apply"
	TaskSwitchVerify   = "switch_verify"
	TaskCalicoApply    = "calico_apply"
	TaskCalicoVerify   = "calico_verify"
	TaskWorkloadApply  = "workload_apply"
	TaskWorkloadVerify = "workload_verify"
)

// Task lifecycle. A task may only move along these edges; anything else is a
// protocol violation and is rejected before state is written.
var taskTransitions = map[string][]string{
	"PENDING_APPROVAL": {"APPROVED", "CANCELLED"},
	"APPROVED":         {"RUNNING", "CANCELLED"},
	"RUNNING":          {"SUCCEEDED", "FAILED"},
	"FAILED":           {"ROLLING_BACK"},
	"ROLLING_BACK":     {"ROLLED_BACK", "ROLLBACK_FAILED"},
	"SUCCEEDED":        {"ROLLING_BACK"},
}

// DeploymentTask is one unit of work handed to a Target Agent.
type DeploymentTask struct {
	ID           string                 `json:"id"`
	Kind         string                 `json:"kind"`
	Target       string                 `json:"target"`
	Hostname     string                 `json:"hostname,omitempty"`
	Vendor       string                 `json:"vendor,omitempty"`
	Action       string                 `json:"action"`
	Payload      map[string]interface{} `json:"payload"`
	Status       string                 `json:"status"`
	Attempts     int                    `json:"attempts"`
	ErrorMessage string                 `json:"error_message,omitempty"`
	Readback     map[string]interface{} `json:"readback,omitempty"`
	UpdatedAt    string                 `json:"updated_at,omitempty"`
}

// BuildDeploymentTasks expands a rendered plan into per-device tasks. Ordering
// is deterministic: switch apply, switch verify, then Calico.
func BuildDeploymentTasks(request *Request, result *Result) []DeploymentTask {
	if request == nil {
		return nil
	}
	topology := request.Topology
	tasks := make([]DeploymentTask, 0, len(result.SwitchConfigs)*2+2)
	if topology == nil {
		return tasks
	}
	devices := make([]string, 0, len(result.SwitchConfigs))
	for id := range result.SwitchConfigs {
		devices = append(devices, id)
	}
	sort.Strings(devices)
	roles := map[string]string{}
	vendors := map[string]string{}
	for _, d := range topology.Devices {
		roles[d.ID] = d.Role
		vendors[d.ID] = request.Vendors[d.ID]
	}
	for i, id := range devices {
		vendor := vendors[id]
		if vendor == "" {
			vendor = "frr"
		}
		hostname := id
		tasks = append(tasks, DeploymentTask{
			ID:       fmt.Sprintf("task-%02d", i+1),
			Kind:     TaskSwitchApply,
			Target:   id,
			Hostname: hostname,
			Vendor:   vendor,
			Action:   "target.network.fabric.switch.apply",
			Status:   "PENDING_APPROVAL",
			Payload: map[string]interface{}{
				"device_id": id,
				"role":      roles[id],
				"vendor":    vendor,
				"config":    result.SwitchConfigs[id],
			},
		})
	}
	for i, id := range devices {
		tasks = append(tasks, DeploymentTask{
			ID:     fmt.Sprintf("task-%02d", len(devices)+i+1),
			Kind:   TaskSwitchVerify,
			Target: id,
			Vendor: vendors[id],
			Action: "target.network.fabric.switch.status",
			Status: "PENDING_APPROVAL",
			Payload: map[string]interface{}{
				"device_id": id,
				"expected_routes": []string{
					"bgp summary",
					"show ip route",
				},
			},
		})
	}
	workloadNodes := make([]string, 0, len(result.WorkloadConfigs))
	for name := range result.WorkloadConfigs {
		workloadNodes = append(workloadNodes, name)
	}
	sort.Strings(workloadNodes)
	for _, name := range workloadNodes {
		tasks = append(tasks, DeploymentTask{
			ID:     fmt.Sprintf("task-%02d", len(tasks)+1),
			Kind:   TaskWorkloadApply,
			Target: name,
			Action: "target.network.fabric.workload.apply",
			Status: "PENDING_APPROVAL",
			Payload: map[string]interface{}{
				"node":   name,
				"config": result.WorkloadConfigs[name],
			},
		})
	}
	if result.Calico != nil {
		tasks = append(tasks, DeploymentTask{
			ID:     fmt.Sprintf("task-%02d", len(tasks)+1),
			Kind:   TaskCalicoApply,
			Target: "kubernetes-control-plane",
			Action: "target.network.fabric.calico.apply",
			Status: "PENDING_APPROVAL",
			Payload: map[string]interface{}{
				"manifests": result.CalicoManifests,
				"asn":       result.Calico.LocalASN,
				"mode":      result.Calico.Mode,
			},
		})
		tasks = append(tasks, DeploymentTask{
			ID:     fmt.Sprintf("task-%02d", len(tasks)+1),
			Kind:   TaskCalicoVerify,
			Target: "kubernetes-control-plane",
			Action: "target.network.fabric.calico.status",
			Status: "PENDING_APPROVAL",
			Payload: map[string]interface{}{
				"checks": []string{
					"calico BGPConfiguration asNumber",
					"calico BGPPeer sessions Established",
				},
			},
		})
	}
	for _, name := range workloadNodes {
		tasks = append(tasks, DeploymentTask{
			ID:     fmt.Sprintf("task-%02d", len(tasks)+1),
			Kind:   TaskWorkloadVerify,
			Target: name,
			Action: "target.network.fabric.workload.status",
			Status: "PENDING_APPROVAL",
			Payload: map[string]interface{}{
				"node":   name,
				"checks": []string{"bgp summary", "metallb speaker session Established"},
			},
		})
	}
	return tasks
}

// ValidateTaskTransition rejects illegal lifecycle moves (for example a task
// jumping from PENDING_APPROVAL straight to SUCCEEDED without approval).
func ValidateTaskTransition(from, to string) error {
	allowed, ok := taskTransitions[from]
	if !ok {
		return fmt.Errorf("FABRIC_TASK_STATE_UNKNOWN: %q", from)
	}
	for _, candidate := range allowed {
		if candidate == to {
			return nil
		}
	}
	return fmt.Errorf("FABRIC_TASK_TRANSITION_INVALID: %s -> %s", from, to)
}

// AggregateStatus derives the deployment status from its tasks. It never
// reports success while any task is unapproved, running or failed.
func AggregateStatus(tasks []DeploymentTask) string {
	if len(tasks) == 0 {
		return "PLANNED"
	}
	succeeded, cancelled, failed, rollback, running, pending := 0, 0, 0, 0, 0, 0
	for _, task := range tasks {
		switch task.Status {
		case "SUCCEEDED":
			succeeded++
		case "CANCELLED":
			cancelled++
		case "FAILED", "ROLLBACK_FAILED":
			failed++
		case "ROLLING_BACK", "ROLLED_BACK":
			rollback++
		case "RUNNING":
			running++
		default:
			pending++
		}
	}
	switch {
	case failed > 0:
		return "FAILED"
	case rollback > 0:
		return "ROLLING_BACK"
	case running > 0:
		return "RUNNING"
	case succeeded == len(tasks):
		return "SUCCEEDED"
	case cancelled == len(tasks):
		return "CANCELLED"
	case succeeded+cancelled > 0:
		return "PARTIAL"
	default:
		return "PENDING_APPROVAL"
	}
}

// NextTask returns the first task that is ready to run, preferring apply before
// verify so verification never runs against an unapplied device.
func NextTask(tasks []DeploymentTask) (DeploymentTask, bool) {
	order := map[string]int{
		TaskSwitchApply: 0, TaskCalicoApply: 1, TaskWorkloadApply: 2,
		TaskSwitchVerify: 3, TaskCalicoVerify: 4, TaskWorkloadVerify: 5,
	}
	var best *DeploymentTask
	for i := range tasks {
		task := &tasks[i]
		if task.Status != "APPROVED" {
			continue
		}
		if best == nil || order[task.Kind] < order[best.Kind] ||
			(order[task.Kind] == order[best.Kind] && strings.Compare(task.ID, best.ID) < 0) {
			best = task
		}
	}
	if best == nil {
		return DeploymentTask{}, false
	}
	return *best, true
}
