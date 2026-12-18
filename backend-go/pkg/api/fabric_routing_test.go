package api

import (
	"context"
	"encoding/json"
	fabricexec "github.com/enterprise/ai-agent-studio-backend-go/pkg/fabric/exec"
	"net/http"
	"strings"
	"testing"
)

func fabricRoutingPayload(underlay string) map[string]interface{} {
	return map[string]interface{}{
		"fabric_topology": map[string]interface{}{
			"enabled":       true,
			"underlay_cidr": underlay,
			"loopback_cidr": "10.255.0.0/16",
			"ibgp_mode":     "spine_route_reflector",
			"devices": []map[string]interface{}{
				{"id": "spine-1", "role": "spine", "loopback": "10.255.0.1/32"},
				{"id": "leaf-1", "role": "leaf", "loopback": "10.255.0.11/32"},
			},
			"links": []map[string]interface{}{
				{
					"id":   "spine-1-leaf-1",
					"cidr": "10.254.0.0/31",
					"endpoints": []map[string]interface{}{
						{"device_id": "spine-1", "ip": "10.254.0.0", "interface": "eth1"},
						{"device_id": "leaf-1", "ip": "10.254.0.1", "interface": "eth1"},
					},
				},
			},
		},
		"calico_bgp": map[string]interface{}{
			"local_asn":           64512,
			"mode":                "route_reflector",
			"expected_node_names": []string{"cp-1", "worker-1"},
			"nodes": []map[string]interface{}{
				{"name": "cp-1", "role": "control_plane", "router_id": "10.0.14.11", "transport_ip": "10.0.14.11"},
				{"name": "worker-1", "role": "worker", "router_id": "10.0.14.21", "transport_ip": "10.0.14.21"},
			},
			"route_reflectors": []string{"cp-1"},
		},
	}
}

func TestFabricRoutingValidationIsAdminOnlyAndReserved(t *testing.T) {
	srv := newTestServer()
	rr := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/routing/validate", "usr_elena_admin",
		fabricRoutingPayload("10.254.0.0/16"))
	if rr.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d body=%s", rr.Code, rr.Body.String())
	}
	var okBody struct {
		Success bool                   `json:"success"`
		Data    map[string]interface{} `json:"data"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &okBody); err != nil {
		t.Fatalf("decode: %v", err)
	}
	topology := okBody.Data["fabric_topology"].(map[string]interface{})
	reflectors := topology["route_reflectors"].([]interface{})
	if len(reflectors) != 1 || reflectors[0] != "spine-1" {
		t.Fatalf("expected spine-1 as the only reflector, got %v", reflectors)
	}

	rrBad := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/routing/validate", "usr_elena_admin",
		fabricRoutingPayload("10.250.0.0/16"))
	if rrBad.Code != http.StatusBadRequest ||
		!strings.Contains(rrBad.Body.String(), "NETWORK_FABRIC_UNDERLAY_CIDR_RESERVED") {
		t.Fatalf("expected reserved-range rejection, got %d body=%s", rrBad.Code, rrBad.Body.String())
	}

	rrDenied := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/routing/validate", "usr_alex_dev",
		fabricRoutingPayload("10.254.0.0/16"))
	if rrDenied.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for APP_DEVELOPER, got %d body=%s", rrDenied.Code, rrDenied.Body.String())
	}
}

func fabricPlanPayload() map[string]interface{} {
	payload := fabricRoutingPayload("10.254.0.0/16")
	payload["fabric_asn"] = 65001
	payload["device_asns"] = map[string]int{
		"spine-1": 65101,
		"leaf-1":  65201,
	}
	return payload
}

func TestFabricPlanRendersSwitchConfigsAndCalico(t *testing.T) {
	srv := newTestServer()
	rr := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/plan", "usr_elena_admin", fabricPlanPayload())
	if rr.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d body=%s", rr.Code, rr.Body.String())
	}
	var body struct {
		Success bool `json:"success"`
		Data    struct {
			SwitchConfigs   map[string]string        `json:"switch_configs"`
			CalicoManifests []map[string]interface{} `json:"calico_manifests"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	spine := body.Data.SwitchConfigs["spine-1"]
	if !strings.Contains(spine, "route-reflector-client") {
		t.Fatalf("spine config must reflect:\n%s", spine)
	}
	leaf := body.Data.SwitchConfigs["leaf-1"]
	if strings.Contains(leaf, "route-reflector-client") {
		t.Fatalf("leaf must not reflect:\n%s", leaf)
	}
	if len(body.Data.CalicoManifests) != 3 {
		t.Fatalf("want 3 calico manifests, got %d", len(body.Data.CalicoManifests))
	}

	bad := fabricPlanPayload()
	bad["fabric_asn"] = 64512
	rrBad := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/plan", "usr_elena_admin", bad)
	if rrBad.Code != http.StatusBadRequest ||
		!strings.Contains(rrBad.Body.String(), "FABRIC_ASN_CONFLICTS_WITH_CALICO") {
		t.Fatalf("expected ASN-domain rejection, got %d body=%s", rrBad.Code, rrBad.Body.String())
	}
}

func TestFabricConstantsAreReadOnly(t *testing.T) {
	srv := newTestServer()
	rr := doJSONReq(srv, "GET", "/api/v1/metal3/fabric/constants", "usr_elena_admin", nil)
	if rr.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d body=%s", rr.Code, rr.Body.String())
	}
	for _, want := range []string{"10.254.0.0/16", "10.255.0.0/16", `"editable":false`} {
		if !strings.Contains(rr.Body.String(), want) {
			t.Fatalf("constants missing %s: %s", want, rr.Body.String())
		}
	}
}

func TestFabricTopologyLifecycleIsPersisted(t *testing.T) {
	srv := newTestServer()
	createBody := map[string]interface{}{
		"name":    "site-a",
		"request": fabricPlanPayload(),
	}
	rrCreate := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/topologies", "usr_elena_admin", createBody)
	if rrCreate.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d body=%s", rrCreate.Code, rrCreate.Body.String())
	}
	var created struct {
		Data map[string]interface{} `json:"data"`
	}
	if err := json.Unmarshal(rrCreate.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create: %v", err)
	}
	id, _ := created.Data["id"].(string)
	if id == "" || created.Data["status"] != "PLANNED" || created.Data["plan_hash"] == "" {
		t.Fatalf("unexpected created record: %v", created.Data)
	}

	rrGet := doJSONReq(srv, "GET", "/api/v1/metal3/fabric/topologies/"+id, "usr_elena_admin", nil)
	if rrGet.Code != http.StatusOK || !strings.Contains(rrGet.Body.String(), "site-a") {
		t.Fatalf("expected stored topology, got %d body=%s", rrGet.Code, rrGet.Body.String())
	}

	rrReplan := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/topologies/"+id+"/replan", "usr_elena_admin", nil)
	if rrReplan.Code != http.StatusOK {
		t.Fatalf("expected replan 200, got %d body=%s", rrReplan.Code, rrReplan.Body.String())
	}

	rrDelete := doJSONReq(srv, "DELETE", "/api/v1/metal3/fabric/topologies/"+id, "usr_elena_admin", nil)
	if rrDelete.Code != http.StatusOK {
		t.Fatalf("expected delete 200, got %d body=%s", rrDelete.Code, rrDelete.Body.String())
	}
	rrGone := doJSONReq(srv, "GET", "/api/v1/metal3/fabric/topologies/"+id, "usr_elena_admin", nil)
	if rrGone.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after delete, got %d", rrGone.Code)
	}
}

func TestFabricTopologyLifecycleRequiresClusterManage(t *testing.T) {
	srv := newTestServer()
	rr := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/topologies", "usr_alex_dev", map[string]interface{}{
		"name": "denied", "request": fabricPlanPayload(),
	})
	if rr.Code != http.StatusForbidden {
		t.Fatalf("expected 403, got %d body=%s", rr.Code, rr.Body.String())
	}
}

func TestFabricDeploymentLifecycleRequiresApprovalBeforeSuccess(t *testing.T) {
	srv := newTestServer()
	rrTopo := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/topologies", "usr_elena_admin", map[string]interface{}{
		"name": "site-deploy", "request": fabricPlanPayload(),
	})
	if rrTopo.Code != http.StatusCreated {
		t.Fatalf("topology create: %d %s", rrTopo.Code, rrTopo.Body.String())
	}
	var topo struct {
		Data map[string]interface{} `json:"data"`
	}
	_ = json.Unmarshal(rrTopo.Body.Bytes(), &topo)
	topoID := stringValue(topo.Data["id"])

	rrDep := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/topologies/"+topoID+"/deployments", "usr_elena_admin", nil)
	if rrDep.Code != http.StatusAccepted {
		t.Fatalf("deployment create: %d %s", rrDep.Code, rrDep.Body.String())
	}
	var dep struct {
		Data map[string]interface{} `json:"data"`
	}
	_ = json.Unmarshal(rrDep.Body.Bytes(), &dep)
	depID := stringValue(dep.Data["id"])
	if dep.Data["status"] != "PENDING_APPROVAL" {
		t.Fatalf("new deployment must be pending, got %v", dep.Data["status"])
	}

	rrIllegal := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/deployments/"+depID+"/tasks/task-01/result",
		"usr_elena_admin", map[string]interface{}{"status": "SUCCEEDED"})
	if rrIllegal.Code != http.StatusConflict {
		t.Fatalf("unapproved success must be rejected with 409, got %d %s", rrIllegal.Code, rrIllegal.Body.String())
	}

	rrApprove := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/deployments/"+depID+"/tasks/task-01/approve",
		"usr_elena_admin", nil)
	if rrApprove.Code != http.StatusOK {
		t.Fatalf("approve: %d %s", rrApprove.Code, rrApprove.Body.String())
	}
	rrRun := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/deployments/"+depID+"/tasks/task-01/result",
		"usr_elena_admin", map[string]interface{}{"status": "RUNNING"})
	if rrRun.Code != http.StatusOK {
		t.Fatalf("running: %d %s", rrRun.Code, rrRun.Body.String())
	}
	rrDone := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/deployments/"+depID+"/tasks/task-01/result",
		"usr_elena_admin", map[string]interface{}{"status": "SUCCEEDED", "readback": map[string]interface{}{"bgp": "Established"}})
	if rrDone.Code != http.StatusOK {
		t.Fatalf("success: %d %s", rrDone.Code, rrDone.Body.String())
	}
	if !strings.Contains(rrDone.Body.String(), "PARTIAL") && !strings.Contains(rrDone.Body.String(), "PENDING_APPROVAL") {
		t.Fatalf("one succeeded task must not mark the deployment SUCCEEDED: %s", rrDone.Body.String())
	}
}

func TestFabricDeploymentRollbackRequiresFailure(t *testing.T) {
	srv := newTestServer()
	rrTopo := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/topologies", "usr_elena_admin", map[string]interface{}{
		"name": "site-rb", "request": fabricPlanPayload(),
	})
	var topo struct {
		Data map[string]interface{} `json:"data"`
	}
	_ = json.Unmarshal(rrTopo.Body.Bytes(), &topo)
	rrDep := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/topologies/"+stringValue(topo.Data["id"])+"/deployments", "usr_elena_admin", nil)
	var dep struct {
		Data map[string]interface{} `json:"data"`
	}
	_ = json.Unmarshal(rrDep.Body.Bytes(), &dep)
	rrRollback := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/deployments/"+stringValue(dep.Data["id"])+"/rollback", "usr_elena_admin", nil)
	if rrRollback.Code != http.StatusConflict {
		t.Fatalf("rollback without failed or succeeded tasks must conflict, got %d %s", rrRollback.Code, rrRollback.Body.String())
	}
}

type fakeCalicoRunner struct {
	calls [][]string
}

func (f *fakeCalicoRunner) Run(ctx context.Context, stdin []byte, args ...string) ([]byte, error) {
	f.calls = append(f.calls, args)
	switch strings.Join(args, " ") {
	case "get bgpconfiguration -o json":
		return []byte(`{"items":[{"spec":{"asNumber":64512}}]}`), nil
	case "get bgppeer -o json":
		return []byte(`{"items":[]}`), nil
	}
	return []byte("{}"), nil
}

func TestFabricCalicoTaskExecutesAndReadsBack(t *testing.T) {
	srv := newTestServer()
	rrTopo := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/topologies", "usr_elena_admin", map[string]interface{}{
		"name": "site-exec", "request": fabricPlanPayload(),
	})
	var topo struct {
		Data map[string]interface{} `json:"data"`
	}
	_ = json.Unmarshal(rrTopo.Body.Bytes(), &topo)
	rrDep := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/topologies/"+stringValue(topo.Data["id"])+"/deployments", "usr_elena_admin", nil)
	var dep struct {
		Data map[string]interface{} `json:"data"`
	}
	_ = json.Unmarshal(rrDep.Body.Bytes(), &dep)
	depID := stringValue(dep.Data["id"])

	previous := calicoApplier
	runner := &fakeCalicoRunner{}
	calicoApplier = fabricexec.CalicoApplier{Runner: runner}
	defer func() { calicoApplier = previous }()

	// switch tasks stay on the Target Agent and must not be executed here
	rrSwitch := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/deployments/"+depID+"/tasks/task-01/execute", "usr_elena_admin", nil)
	if rrSwitch.Code != http.StatusConflict || !strings.Contains(rrSwitch.Body.String(), "FABRIC_TASK_EXECUTOR_UNAVAILABLE") {
		t.Fatalf("switch execution must be refused: %d %s", rrSwitch.Code, rrSwitch.Body.String())
	}

	rrApprove := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/deployments/"+depID+"/tasks/task-05/approve", "usr_elena_admin", nil)
	if rrApprove.Code != http.StatusOK {
		t.Fatalf("approve: %d %s", rrApprove.Code, rrApprove.Body.String())
	}
	rrExec := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/deployments/"+depID+"/tasks/task-05/execute", "usr_elena_admin", nil)
	if rrExec.Code != http.StatusOK {
		t.Fatalf("execute: %d %s", rrExec.Code, rrExec.Body.String())
	}
	if !strings.Contains(rrExec.Body.String(), `"status":"SUCCEEDED"`) ||
		!strings.Contains(rrExec.Body.String(), `"bgp_configuration"`) {
		t.Fatalf("expected succeeded with readback: %s", rrExec.Body.String())
	}
	if len(runner.calls) < 3 {
		t.Fatalf("expected applies plus readbacks, got %v", runner.calls)
	}
}
