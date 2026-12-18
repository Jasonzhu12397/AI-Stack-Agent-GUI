package fabric

import (
	"strings"
	"testing"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/fabricrouting"
)

func topology() *fabricrouting.Topology {
	return &fabricrouting.Topology{
		Enabled:      true,
		UnderlayCIDR: "10.254.0.0/16",
		LoopbackCIDR: "10.255.0.0/16",
		IBGPMode:     "spine_route_reflector",
		Devices: []fabricrouting.Device{
			{ID: "spine-1", Role: "spine", Loopback: "10.255.0.1/32"},
			{ID: "leaf-1", Role: "leaf", Loopback: "10.255.0.11/32"},
			{ID: "border-1", Role: "border_leaf", Loopback: "10.255.0.21/32"},
		},
		Links: []fabricrouting.Link{
			{ID: "spine-leaf", CIDR: "10.254.0.0/31", Endpoints: []fabricrouting.Endpoint{
				{DeviceID: "spine-1", IP: "10.254.0.0", Interface: "eth1"},
				{DeviceID: "leaf-1", IP: "10.254.0.1", Interface: "eth1"},
			}},
			{ID: "spine-border", CIDR: "10.254.0.2/31", Endpoints: []fabricrouting.Endpoint{
				{DeviceID: "spine-1", IP: "10.254.0.2", Interface: "eth2"},
				{DeviceID: "border-1", IP: "10.254.0.3", Interface: "eth1"},
			}},
		},
	}
}

func calico() *fabricrouting.CalicoBGP {
	return &fabricrouting.CalicoBGP{
		LocalASN:          64512,
		Mode:              "route_reflector",
		ExpectedNodeNames: []string{"cp-1", "worker-1"},
		Nodes: []fabricrouting.CalicoNode{
			{Name: "cp-1", Role: "control_plane", RouterID: "10.0.14.11", TransportIP: "10.0.14.11"},
			{Name: "worker-1", Role: "worker", RouterID: "10.0.14.21", TransportIP: "10.0.14.21"},
		},
		RouteReflectors: []string{"cp-1"},
	}
}

func request() Request {
	return Request{
		Topology:  topology(),
		FabricASN: 65001,
		DeviceASNs: map[string]int{
			"spine-1":  65101,
			"leaf-1":   65201,
			"border-1": 65301,
		},
		Calico: calico(),
	}
}

func TestPlanRendersSpineAsRouteReflectorOnly(t *testing.T) {
	result, err := Plan(request())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	spine := result.SwitchConfigs["spine-1"]
	if !strings.Contains(spine, "router bgp 65101") {
		t.Fatalf("spine config missing device ASN:\n%s", spine)
	}
	if !strings.Contains(spine, "neighbor 10.255.0.11 remote-as 65001") {
		t.Fatalf("spine config missing iBGP peer:\n%s", spine)
	}
	if !strings.Contains(spine, "neighbor 10.255.0.11 route-reflector-client") {
		t.Fatalf("spine must reflect to leaf:\n%s", spine)
	}
	leaf := result.SwitchConfigs["leaf-1"]
	if strings.Contains(leaf, "route-reflector-client") {
		t.Fatalf("leaf must not act as reflector:\n%s", leaf)
	}
	if !strings.Contains(leaf, "neighbor 10.255.0.1 remote-as 65001") {
		t.Fatalf("leaf must peer with spine loopback:\n%s", leaf)
	}
	if !strings.Contains(leaf, "ip address 10.254.0.1/31") {
		t.Fatalf("leaf underlay address must be on the /31:\n%s", leaf)
	}
}

func TestPlanKeepsCalicoInItsOwnDomain(t *testing.T) {
	result, err := Plan(request())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(result.CalicoManifests) != 3 { // BGPConfiguration + two directional BGPPeers
		t.Fatalf("want 3 calico manifests, got %d", len(result.CalicoManifests))
	}
	config := result.CalicoManifests[0]
	spec := config["spec"].(map[string]interface{})
	if spec["asNumber"] != 64512 {
		t.Fatalf("calico ASN leaked into fabric: %v", spec["asNumber"])
	}
	if spec["nodeToNodeMeshEnabled"] != false {
		t.Fatalf("route-reflector mode must disable node mesh")
	}
	for _, manifest := range result.CalicoManifests[1:] {
		peerSpec := manifest["spec"].(map[string]interface{})
		if peerSpec["asNumber"] != 64512 {
			t.Fatalf("BGPPeer must stay in the calico ASN: %v", peerSpec["asNumber"])
		}
	}
}

func TestPlanFailsClosedOnASNAndInventoryConflicts(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*Request)
		code   string
	}{
		{"fabric asn equals calico", func(r *Request) { r.FabricASN = 64512 }, "FABRIC_ASN_CONFLICTS_WITH_CALICO"},
		{"invalid fabric asn", func(r *Request) { r.FabricASN = 0 }, "FABRIC_ASN_INVALID"},
		{"missing device asn", func(r *Request) { delete(r.DeviceASNs, "leaf-1") }, "FABRIC_DEVICE_ASN_REQUIRED"},
		{"device asn equals fabric", func(r *Request) { r.DeviceASNs["leaf-1"] = 65001 }, "FABRIC_DEVICE_ASN_CONFLICTS_WITH_FABRIC"},
		{"device asn equals calico", func(r *Request) { r.DeviceASNs["leaf-1"] = 64512 }, "FABRIC_DEVICE_ASN_CONFLICTS_WITH_CALICO"},
		{"unsupported vendor", func(r *Request) { r.Vendors = map[string]string{"spine-1": "huawei"} }, "FABRIC_DEVICE_VENDOR_UNSUPPORTED"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			value := request()
			test.mutate(&value)
			_, err := Plan(value)
			if err == nil || err.Error() != test.code {
				t.Fatalf("want %s, got %v", test.code, err)
			}
		})
	}
}

func TestPlanRequiresATopology(t *testing.T) {
	value := request()
	value.Topology = nil
	_, err := Plan(value)
	if err == nil || err.Error() != "FABRIC_TOPOLOGY_REQUIRED" {
		t.Fatalf("want FABRIC_TOPOLOGY_REQUIRED, got %v", err)
	}
}
