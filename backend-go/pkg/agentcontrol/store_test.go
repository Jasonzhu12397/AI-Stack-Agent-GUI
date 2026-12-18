package agentcontrol

import (
	"path/filepath"
	"testing"
	"time"
)

func newTestService(t *testing.T) *Service {
	t.Helper()
	s, err := New(filepath.Join(t.TempDir(), "agent-control.json"))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestCommandLifecycleAdvancesDeployment(t *testing.T) {
	s := newTestService(t)
	if _, err := s.RegisterAgent(Agent{ID: "eph-1", Role: "eph"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RegisterAgent(Agent{ID: "target-1", Role: "target", ClusterID: "cluster-a"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Heartbeat(Agent{ID: "eph-1", Role: "eph"}, 1, "ready", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Heartbeat(Agent{ID: "target-1", Role: "target", ClusterID: "cluster-a"}, 1, "ready", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateDeployment("dep-1", "cluster-a", "eph-1", "target-1"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetSpec("dep-1", map[string]interface{}{"cluster_name": "demo"}); err != nil {
		t.Fatal(err)
	}
	first, err := s.Claim(Agent{ID: "eph-1", Role: "eph"})
	if err != nil || first == nil {
		t.Fatalf("first claim: %v %v", first, err)
	}
	if first.Action != "eph.preflight" || first.Payload["cluster_name"] != "demo" {
		t.Fatalf("unexpected first command: %+v", first)
	}
	token := first.Lease.PlainToken
	deployment, err := s.PersistCheckpoint(Agent{ID: "eph-1", Role: "eph"}, "dep-1", first.ID, first.Lease.ID, token, "not_started", 0, "eph_single_node_ready", map[string]interface{}{"ok": true}, "digest-1")
	if err != nil {
		t.Fatal(err)
	}
	if deployment.Phase != "eph_single_node_ready" || deployment.Sequence != 1 {
		t.Fatalf("checkpoint did not advance: %+v", deployment)
	}
	accepted, err := s.Result(Agent{ID: "eph-1", Role: "eph"}, first.ID, first.Lease.ID, token, "succeeded", "", map[string]interface{}{"ok": true}, false)
	if err != nil || !accepted {
		t.Fatalf("result: %v %v", accepted, err)
	}
	next, err := s.Claim(Agent{ID: "eph-1", Role: "eph"})
	if err != nil || next == nil {
		t.Fatalf("next claim: %v %v", next, err)
	}
	if next.Action != "eph.controlstack.apply" {
		t.Fatalf("expected controlstack command, got %s", next.Action)
	}
}

func TestCheckpointRejectsStaleSequenceAndLease(t *testing.T) {
	s := newTestService(t)
	_, _ = s.RegisterAgent(Agent{ID: "eph-1", Role: "eph"})
	_, _ = s.Heartbeat(Agent{ID: "eph-1", Role: "eph"}, 1, "ready", nil)
	_, _ = s.CreateDeployment("dep-1", "", "eph-1", "")
	first, err := s.Claim(Agent{ID: "eph-1", Role: "eph"})
	if err != nil || first == nil {
		t.Fatal("claim failed")
	}
	token := first.Lease.PlainToken
	if _, err := s.PersistCheckpoint(Agent{ID: "eph-1", Role: "eph"}, "dep-1", first.ID, first.Lease.ID, token, "not_started", 9, "eph_single_node_ready", nil, ""); err != ErrCheckpoint {
		t.Fatalf("stale sequence must be rejected, got %v", err)
	}
	if _, err := s.PersistCheckpoint(Agent{ID: "eph-1", Role: "eph"}, "dep-1", first.ID, first.Lease.ID, "wrong-token", "not_started", 0, "eph_single_node_ready", nil, ""); err != ErrLease {
		t.Fatalf("wrong token must be rejected, got %v", err)
	}
}

func TestIdempotentCommandIsNotDuplicated(t *testing.T) {
	s := newTestService(t)
	_, _ = s.CreateDeployment("dep-1", "", "eph-1", "")
	a, err := s.Enqueue("dep-1", "eph-1", "eph", "eph.preflight", "same-key", map[string]interface{}{}, "0123456789012345678901234567890123456789012345678901234567890123", 0)
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.Enqueue("dep-1", "eph-1", "eph", "eph.preflight", "same-key", map[string]interface{}{}, "0123456789012345678901234567890123456789012345678901234567890123", 0)
	if err != nil {
		t.Fatal(err)
	}
	if a.ID != b.ID {
		t.Fatalf("idempotency key produced two commands: %s %s", a.ID, b.ID)
	}
}

func TestSnapshotHidesCommandPayloadAndInspectReturnsIt(t *testing.T) {
	s := newTestService(t)
	if _, err := s.RegisterAgent(Agent{ID: "eph-1", Role: "eph"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Heartbeat(Agent{ID: "eph-1", Role: "eph"}, 1, "ready", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateDeployment("dep-1", "cluster-a", "eph-1", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetSpec("dep-1", map[string]interface{}{"bmc_password": "super-secret"}); err != nil {
		t.Fatal(err)
	}
	first, err := s.Claim(Agent{ID: "eph-1", Role: "eph"})
	if err != nil || first == nil {
		t.Fatalf("claim: %v %v", first, err)
	}
	commands := s.Snapshot()["commands"].([]*Command)
	if len(commands) != 1 || commands[0].Payload != nil || commands[0].Result != nil {
		t.Fatalf("snapshot leaked command payload or result: %+v", commands)
	}
	inspect, err := s.InspectCommand(first.ID)
	if err != nil {
		t.Fatal(err)
	}
	if inspect.Payload["bmc_password"] != "super-secret" {
		t.Fatalf("inspect did not return the platform-only payload: %+v", inspect.Payload)
	}
	if inspect.Lease == nil || inspect.Lease.TokenHash != "" || inspect.Lease.PlainToken != "" {
		t.Fatalf("inspect leaked lease credentials: %+v", inspect.Lease)
	}
}

func TestCommandStatusReturnsResultWithoutPayloadOrLease(t *testing.T) {
	s := newTestService(t)
	_, _ = s.RegisterAgent(Agent{ID: "target-1", Role: "target", ClusterID: "cluster-a"})
	_, err := s.Heartbeat(Agent{
		ID: "target-1",
		Role: "target",
		ClusterID: "cluster-a",
		Capabilities: []string{"target.network.host.reconcile"},
	}, 1, "ready", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateDeployment("network-dep", "cluster-a", "", ""); err != nil {
		t.Fatal(err)
	}
	command, err := s.Enqueue(
		"network-dep",
		"target-1",
		"target",
		"target.network.host.reconcile",
		"network-idempotency-key",
		map[string]interface{}{"execution_mode": "plan"},
		"0123456789012345678901234567890123456789012345678901234567890123",
		600*time.Second,
	)
	if err != nil {
		t.Fatal(err)
	}
	claimed, err := s.Claim(Agent{ID: "target-1", Role: "target"})
	if err != nil || claimed == nil {
		t.Fatalf("claim: %v %v", claimed, err)
	}
	accepted, err := s.Result(
		Agent{ID: "target-1", Role: "target"},
		claimed.ID,
		claimed.Lease.ID,
		claimed.Lease.PlainToken,
		"succeeded",
		"",
		map[string]interface{}{
			"deployment_gate_ready": false,
			"findings": []interface{}{map[string]interface{}{"role": "roce-v2", "status": "pass"}},
		},
		false,
	)
	if err != nil || !accepted {
		t.Fatalf("result: %v %v", accepted, err)
	}
	status, ok := s.CommandStatus(command.ID)
	if !ok {
		t.Fatal("command status not found")
	}
	if status.Payload != nil || status.Lease != nil {
		t.Fatalf("sensitive command fields must be omitted: %+v", status)
	}
	if status.Result["deployment_gate_ready"] != false {
		t.Fatalf("expected reconciliation result, got %+v", status.Result)
	}
}


func TestHeartbeatRejectsUnregisteredAgent(t *testing.T) {
	s := newTestService(t)
	if _, err := s.Heartbeat(Agent{ID: "attacker-1", Role: "eph"}, 1, "ready", nil); err != ErrUnauthorized {
		t.Fatalf("unregistered heartbeat must be rejected, got %v", err)
	}
}
