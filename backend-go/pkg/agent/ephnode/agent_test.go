package ephnode

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestEphNodeAgentLifecycle(t *testing.T) {
	cfg := AgentConfig{
		AgentID:           "test-agent-eph-01",
		PodName:           "test-pod-eph",
		Namespace:         "metal3-test",
		NodeName:          "test-node-01",
		IronicEndpoint:    "http://127.0.0.1:6385/v1",
		ProbePort:         18081,
		HeartbeatInterval: 100 * time.Millisecond,
	}

	agent := New(cfg)
	if agent == nil {
		t.Fatal("expected agent not to be nil")
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	agent.Start(ctx)

		// Start is asynchronous; wait for the daemon lifecycle state.
	deadline := time.Now().Add(2 * time.Second)
	var telem map[string]interface{}
	for {
		telem = agent.GetTelemetry()
		if telem["status"] == "ONLINE" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("expected status ONLINE, got: %v", telem["status"])
		}
		time.Sleep(10 * time.Millisecond)
	}
	if telem["role"] != 	if telem["role"] != "EPH_BOOTSTRAP_AGENT" {
		t.Errorf("unexpected role: %v", telem["role"])
	}

	// The Go Agent is a disabled legacy entry point; live operations use the Python task/lease Agent.
	if _, err := agent.DispatchCommand("INSPECT_INVENTORY"); err == nil || !strings.Contains(err.Error(), "LEGACY_EPH_OPERATION_UNSUPPORTED") {
		t.Fatalf("expected legacy operation to be rejected, got: %v", err)
	}

	agent.Stop()
	telem = agent.GetTelemetry()
	if telem["status"] != "STOPPED" {
		t.Errorf("expected status STOPPED, got: %v", telem["status"])
	}
}

func TestDHCPMonitorParser(t *testing.T) {
	monitor := NewDHCPMonitor("")
	line := "1731234567 b4:96:91:1a:00:01 10.240.10.10 bmh-master-k8s-01 id-01"
	lease, err := monitor.ParseLeaseLine(line)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if lease.MAC != "b4:96:91:1a:00:01" {
		t.Errorf("expected mac b4:96:91:1a:00:01, got %s", lease.MAC)
	}
	if lease.IP != "10.240.10.10" {
		t.Errorf("expected ip 10.240.10.10, got %s", lease.IP)
	}
	if lease.Hostname != "bmh-master-k8s-01" {
		t.Errorf("expected hostname bmh-master-k8s-01, got %s", lease.Hostname)
	}
}
