package fabricrouting

import "testing"

func validTopology() *Topology {
	return &Topology{
		Enabled:      true,
		UnderlayCIDR: UnderlayCIDR,
		LoopbackCIDR: LoopbackCIDR,
		IBGPMode:     IBGPMode,
		Devices: []Device{
			{ID: "spine-1", Role: "spine", Loopback: "10.255.0.1/32"},
			{ID: "spine-2", Role: "spine", Loopback: "10.255.0.2/32"},
			{ID: "leaf-1", Role: "leaf", Loopback: "10.255.0.11/32"},
			{ID: "border-1", Role: "border_leaf", Loopback: "10.255.0.21/32"},
		},
		Links: []Link{
			{ID: "spine-1-leaf-1", CIDR: "10.254.0.0/31", Endpoints: []Endpoint{
				{DeviceID: "spine-1", IP: "10.254.0.0", Interface: "eth1"},
				{DeviceID: "leaf-1", IP: "10.254.0.1", Interface: "eth1"},
			}},
			{ID: "spine-2-border-1", CIDR: "10.254.0.2/31", Endpoints: []Endpoint{
				{DeviceID: "spine-2", IP: "10.254.0.2", Interface: "eth1"},
				{DeviceID: "border-1", IP: "10.254.0.3", Interface: "eth1"},
			}},
		},
	}
}

func expectCode(t *testing.T, err error, code string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected %s, got nil", code)
	}
	if err.Error() != code {
		t.Fatalf("expected %s, got %s", code, err.Error())
	}
}

func TestValidTopologyUsesSpineAsRouteReflector(t *testing.T) {
	topology, err := ValidateTopology(validTopology())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(topology.RouteReflectors) != 2 {
		t.Fatalf("want 2 reflectors, got %v", topology.RouteReflectors)
	}
}

func TestUnderlayAndLoopbackAreReserved(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*Topology)
		code   string
	}{
		{"underlay changed", func(tp *Topology) { tp.UnderlayCIDR = "10.250.0.0/16" }, "NETWORK_FABRIC_UNDERLAY_CIDR_RESERVED"},
		{"loopback changed", func(tp *Topology) { tp.LoopbackCIDR = "10.250.0.0/16" }, "NETWORK_FABRIC_LOOPBACK_CIDR_RESERVED"},
		{"loopback outside", func(tp *Topology) { tp.Devices[0].Loopback = "10.250.0.1/32" }, "NETWORK_FABRIC_LOOPBACK_OUTSIDE_RESERVED_RANGE"},
		{"loopback not /32", func(tp *Topology) { tp.Devices[0].Loopback = "10.255.0.1/24" }, "NETWORK_FABRIC_LOOPBACK_OUTSIDE_RESERVED_RANGE"},
		{"no spine", func(tp *Topology) {
			tp.Devices[0].Role = "leaf"
			tp.Devices[1].Role = "leaf"
		}, "NETWORK_FABRIC_SPINE_ROUTE_REFLECTOR_REQUIRED"},
		{"link outside underlay", func(tp *Topology) { tp.Links[0].CIDR = "10.250.0.0/31" }, "NETWORK_FABRIC_UNDERLAY_LINK_OUTSIDE_RESERVED_RANGE"},
		{"link not /31", func(tp *Topology) { tp.Links[0].CIDR = "10.254.0.0/30" }, "NETWORK_FABRIC_UNDERLAY_LINK_OUTSIDE_RESERVED_RANGE"},
		{"endpoint outside link", func(tp *Topology) { tp.Links[0].Endpoints[1].IP = "10.254.0.2" }, "NETWORK_FABRIC_UNDERLAY_ENDPOINT_OUTSIDE_LINK"},
		{"duplicate endpoint ip", func(tp *Topology) {
			tp.Links[1].Endpoints[0].IP = "10.254.0.0"
			tp.Links[1].CIDR = "10.254.0.0/31"
		}, "NETWORK_FABRIC_UNDERLAY_ENDPOINT_DUPLICATE"},
		{"bad interface", func(tp *Topology) { tp.Links[0].Endpoints[0].Interface = "-eth0" }, "NETWORK_FABRIC_UNDERLAY_INTERFACE_INVALID"},
		{"same device twice", func(tp *Topology) { tp.Links[0].Endpoints[1].DeviceID = "spine-1" }, "NETWORK_FABRIC_UNDERLAY_DEVICE_UNKNOWN"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			topology := validTopology()
			test.mutate(topology)
			_, err := ValidateTopology(topology)
			expectCode(t, err, test.code)
		})
	}
}

func TestOverlappingLinkIsRejected(t *testing.T) {
	topology := validTopology()
	topology.Links[1].CIDR = "10.254.0.0/31"
	topology.Links[1].Endpoints[0].IP = "10.254.0.1"
	topology.Links[1].Endpoints[1].IP = "10.254.0.0"
	_, err := ValidateTopology(topology)
	if err == nil {
		t.Fatal("expected overlap rejection")
	}
}

func validCalico() *CalicoBGP {
	return &CalicoBGP{
		LocalASN:          64512,
		Mode:              "route_reflector",
		ExpectedNodeNames: []string{"cp-1", "cp-2", "worker-1"},
		Nodes: []CalicoNode{
			{Name: "cp-1", Role: "control_plane", RouterID: "10.0.14.11", TransportIP: "10.0.14.11"},
			{Name: "cp-2", Role: "control_plane", RouterID: "10.0.14.12", TransportIP: "10.0.14.12"},
			{Name: "worker-1", Role: "worker", RouterID: "10.0.14.21", TransportIP: "10.0.14.21"},
		},
		RouteReflectors: []string{"cp-1"},
	}
}

func TestCalicoDomainIsIndependentAndComplete(t *testing.T) {
	result, err := ValidateCalico(validCalico())
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.SessionClass != "calico_ibgp" {
		t.Fatalf("want calico_ibgp, got %s", result.SessionClass)
	}
	if len(result.Nodes) != 3 {
		t.Fatalf("want 3 nodes, got %d", len(result.Nodes))
	}
}

func TestCalicoRejectsIncompleteOrAmbiguousInventories(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*CalicoBGP)
		code   string
	}{
		{"invalid asn", func(c *CalicoBGP) { c.LocalASN = 0 }, "NETWORK_FABRIC_CALICO_ASN_INVALID"},
		{"invalid mode", func(c *CalicoBGP) { c.Mode = "bgp_only" }, "NETWORK_FABRIC_CALICO_MODE_INVALID"},
		{"missing node", func(c *CalicoBGP) {
			c.ExpectedNodeNames = append(c.ExpectedNodeNames, "worker-2")
		}, "NETWORK_FABRIC_CALICO_NODE_COVERAGE_MISMATCH"},
		{"duplicate router id", func(c *CalicoBGP) {
			c.Nodes[2].RouterID = "10.0.14.11"
		}, "NETWORK_FABRIC_CALICO_NODE_IDENTITY_DUPLICATE"},
		{"reflector not a node", func(c *CalicoBGP) { c.RouteReflectors = []string{"cp-9"} }, "NETWORK_FABRIC_CALICO_ROUTE_REFLECTOR_INVALID"},
		{"reflector must be control plane", func(c *CalicoBGP) { c.RouteReflectors = []string{"worker-1"} }, "NETWORK_FABRIC_CALICO_ROUTE_REFLECTOR_REQUIRED"},
		{"reflector in node mesh", func(c *CalicoBGP) { c.Mode = "node_mesh" }, "NETWORK_FABRIC_CALICO_ROUTE_REFLECTOR_UNEXPECTED"},
		{"invalid node role", func(c *CalicoBGP) { c.Nodes[0].Role = "gateway" }, "NETWORK_FABRIC_CALICO_NODE_INVALID"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			calico := validCalico()
			test.mutate(calico)
			_, err := ValidateCalico(calico)
			expectCode(t, err, test.code)
		})
	}
}
