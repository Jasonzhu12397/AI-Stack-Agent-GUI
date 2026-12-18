package fabric

import "testing"

import "strings"

func workloadFixture() *WorkloadBGP {
	return &WorkloadBGP{
		Enabled:      true,
		NodeASN:      64600,
		BorderLeaves: []string{"border-1"},
		Nodes: []WorkloadNode{
			{Name: "worker-1", Role: "worker", RouterID: "10.0.14.21", TransportIP: "10.0.14.21"},
		},
	}
}

func TestWorkloadDomainPeersOnlyBorderLeaf(t *testing.T) {
	req := request()
	req.Workload = workloadFixture()
	result, err := Plan(req)
	if err != nil {
		t.Fatalf("plan: %v", err)
	}
	cfg, ok := result.WorkloadConfigs["worker-1"]
	if !ok {
		t.Fatalf("missing worker config: %v", result.WorkloadConfigs)
	}
	if !strings.Contains(cfg, "router bgp 64600") {
		t.Fatalf("workload config must use its own ASN:\n%s", cfg)
	}
	if !strings.Contains(cfg, "neighbor 10.255.0.21 remote-as 65301") {
		t.Fatalf("workload peer must be border loopback with border device ASN:\n%s", cfg)
	}
	if !strings.Contains(cfg, "network 10.0.14.21/32") {
		t.Fatalf("workload config must advertise transport IP:\n%s", cfg)
	}
}

func TestWorkloadDomainRejectsNonWorkerAndWrongPeer(t *testing.T) {
	req := request()
	bad := workloadFixture()
	bad.BorderLeaves = []string{"leaf-1"}
	req.Workload = bad
	if _, err := Plan(req); err == nil || !strings.Contains(err.Error(), "FABRIC_WORKLOAD_PEER_NOT_BORDER_LEAF") {
		t.Fatalf("expected border-leaf-only peer, got %v", err)
	}
	req.Workload = workloadFixture()
	req.Workload.Nodes[0].Role = "control_plane"
	if _, err := Plan(req); err == nil || !strings.Contains(err.Error(), "FABRIC_WORKLOAD_NODE_NOT_WORKER") {
		t.Fatalf("expected worker-only nodes, got %v", err)
	}
}

func TestDomainsCannotShareASNs(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*Request)
		code   string
	}{
		{"workload equals fabric", func(r *Request) { r.Workload = workloadFixture(); r.Workload.NodeASN = r.FabricASN }, "FABRIC_ASN_MIXED_ACROSS_DOMAINS"},
		{"workload equals calico", func(r *Request) { r.Workload = workloadFixture(); r.Workload.NodeASN = r.Calico.LocalASN }, "FABRIC_ASN_MIXED_ACROSS_DOMAINS"},
		{"customer equals border underlay", func(r *Request) {
			r.CustomerEdges = []CustomerEdge{{Enabled: true, DeviceID: "border-1", PeerASN: 65301, PeerIP: "192.168.10.1", AllowedPrefixes: []string{"192.168.10.0/24"}}}
		}, "FABRIC_ASN_MIXED_ACROSS_DOMAINS"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := request()
			tc.mutate(&req)
			_, err := Plan(req)
			if err == nil || !strings.Contains(err.Error(), tc.code) {
				t.Fatalf("expected %s, got %v", tc.code, err)
			}
		})
	}
}

func TestCustomerEdgeOnlyOnBorderLeaf(t *testing.T) {
	req := request()
	req.CustomerEdges = []CustomerEdge{{
		Enabled: true, DeviceID: "leaf-1", PeerASN: 64900, PeerIP: "192.168.10.1",
		AllowedPrefixes: []string{"192.168.10.0/24"},
	}}
	if _, err := Plan(req); err == nil || !strings.Contains(err.Error(), "FABRIC_CUSTOMER_EDGE_NOT_BORDER_LEAF") {
		t.Fatalf("expected border-leaf-only customer edge, got %v", err)
	}
}

func TestCustomerEdgeRendersIntoBorderLeafConfig(t *testing.T) {
	req := request()
	req.CustomerEdges = []CustomerEdge{{
		Enabled: true, DeviceID: "border-1", PeerASN: 64900, PeerIP: "192.168.10.1",
		AllowedPrefixes: []string{"192.168.10.0/24", "192.168.20.1/32"},
	}}
	result, err := Plan(req)
	if err != nil {
		t.Fatalf("plan: %v", err)
	}
	cfg := result.SwitchConfigs["border-1"]
	if !strings.Contains(cfg, "neighbor 192.168.10.1 remote-as 64900") {
		t.Fatalf("border leaf must carry customer session:\n%s", cfg)
	}
	if !strings.Contains(cfg, "ip prefix-list CUSTOMER-192.168.10.1-IN seq 1 permit 192.168.10.0/24") ||
		!strings.Contains(cfg, "seq 2 permit 192.168.20.1/32") {
		t.Fatalf("customer prefixes missing:\n%s", cfg)
	}
	if strings.Contains(result.SwitchConfigs["leaf-1"], "64900") {
		t.Fatal("customer edge must not leak onto a non-border leaf")
	}
}

func TestCustomerEdgeRejectsInvalidPrefix(t *testing.T) {
	req := request()
	req.CustomerEdges = []CustomerEdge{{
		Enabled: true, DeviceID: "border-1", PeerASN: 64900, PeerIP: "192.168.10.1",
		AllowedPrefixes: []string{"not-a-prefix"},
	}}
	if _, err := Plan(req); err == nil || !strings.Contains(err.Error(), "FABRIC_CUSTOMER_EDGE_PREFIX_INVALID") {
		t.Fatalf("expected invalid prefix, got %v", err)
	}
}
