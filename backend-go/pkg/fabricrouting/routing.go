// Package fabricrouting enforces the product-reserved switch fabric address
// plan and the independent Calico BGP domain.
//
// The two ranges below are product constants, not tenant settings: the GUI must
// not offer them for editing, and a tenant whose existing network overlaps them
// has to resolve the conflict before deployment. Validation therefore rejects
// out-of-range values instead of remapping them.
package fabricrouting

import (
	"fmt"
	"net"
	"regexp"
)

const (
	// UnderlayCIDR carries the Spine/Leaf/Border-Leaf L3 links, one /31 each.
	UnderlayCIDR = "10.254.0.0/16"
	// LoopbackCIDR carries one /32 per switch and is the iBGP peer address.
	LoopbackCIDR = "10.255.0.0/16"
	// IBGPMode is fixed: Spine is the route reflector, everything else is a client.
	IBGPMode = "spine_route_reflector"
)

var (
	underlay = mustCIDR(UnderlayCIDR)
	loopback = mustCIDR(LoopbackCIDR)
	// interfaceName matches a Linux/Vendor interface identifier.
	interfaceName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_.:/-]{0,63}$`)
)

type errorCode string

func (e errorCode) Error() string { return string(e) }

func fail(code string) error { return errorCode(code) }

func mustCIDR(value string) *net.IPNet {
	_, network, err := net.ParseCIDR(value)
	if err != nil {
		panic(err)
	}
	return network
}

// Device is one switch in the fabric topology.
type Device struct {
	ID       string `json:"id"`
	Role     string `json:"role"`
	Loopback string `json:"loopback"`
}

// Endpoint is one side of an underlay link.
type Endpoint struct {
	DeviceID  string `json:"device_id"`
	IP        string `json:"ip"`
	Interface string `json:"interface"`
}

// Link is a /31 underlay link between two switches.
type Link struct {
	ID        string     `json:"id"`
	CIDR      string     `json:"cidr"`
	Endpoints []Endpoint `json:"endpoints"`
}

// Topology is the operator-supplied fabric topology.
type Topology struct {
	Enabled      bool     `json:"enabled"`
	UnderlayCIDR string   `json:"underlay_cidr"`
	LoopbackCIDR string   `json:"loopback_cidr"`
	IBGPMode     string   `json:"ibgp_mode"`
	Devices      []Device `json:"devices"`
	Links        []Link   `json:"links"`
}

// RouteReflectorTopology is the normalized topology returned to callers.
type RouteReflectorTopology struct {
	Enabled         bool     `json:"enabled"`
	UnderlayCIDR    string   `json:"underlay_cidr"`
	LoopbackCIDR    string   `json:"loopback_cidr"`
	IBGPMode        string   `json:"ibgp_mode"`
	RouteReflectors []string `json:"route_reflectors"`
	Devices         []Device `json:"devices"`
	Links           []Link   `json:"links"`
}

// CalicoNode is one Kubernetes node that participates in Calico iBGP.
type CalicoNode struct {
	Name        string `json:"name"`
	Role        string `json:"role"`
	RouterID    string `json:"router_id"`
	TransportIP string `json:"transport_ip"`
}

// CalicoBGP is the independent Calico routing domain.
type CalicoBGP struct {
	LocalASN          int          `json:"local_asn"`
	Mode              string       `json:"mode"`
	ExpectedNodeNames []string     `json:"expected_node_names"`
	Nodes             []CalicoNode `json:"nodes"`
	RouteReflectors   []string     `json:"route_reflectors"`
}

// CalicoResult is the normalized Calico domain.
type CalicoResult struct {
	Enabled           bool         `json:"enabled"`
	LocalASN          int          `json:"local_asn"`
	Mode              string       `json:"mode"`
	Nodes             []CalicoNode `json:"nodes"`
	ExpectedNodeNames []string     `json:"expected_node_names"`
	RouteReflectors   []string     `json:"route_reflectors"`
	SessionClass      string       `json:"session_class"`
}

// ValidateTopology normalizes and validates the switch fabric topology.
func ValidateTopology(value *Topology) (*RouteReflectorTopology, error) {
	if value == nil {
		return nil, nil
	}
	if !value.Enabled {
		return nil, fail("NETWORK_FABRIC_TOPOLOGY_INVALID")
	}
	if value.UnderlayCIDR != UnderlayCIDR {
		return nil, fail("NETWORK_FABRIC_UNDERLAY_CIDR_RESERVED")
	}
	if value.LoopbackCIDR != LoopbackCIDR {
		return nil, fail("NETWORK_FABRIC_LOOPBACK_CIDR_RESERVED")
	}
	if len(value.Devices) == 0 {
		return nil, fail("NETWORK_FABRIC_TOPOLOGY_DEVICES_REQUIRED")
	}
	if len(value.Links) == 0 {
		return nil, fail("NETWORK_FABRIC_TOPOLOGY_LINKS_REQUIRED")
	}
	devices := make([]Device, 0, len(value.Devices))
	deviceIDs := map[string]bool{}
	loopbacks := map[string]bool{}
	for _, raw := range value.Devices {
		if raw.ID == "" || !validRole(raw.Role) {
			return nil, fail("NETWORK_FABRIC_TOPOLOGY_DEVICE_INVALID")
		}
		ip, network, err := net.ParseCIDR(raw.Loopback)
		if err != nil {
			return nil, fail("NETWORK_FABRIC_LOOPBACK_INVALID")
		}
		ones, _ := network.Mask.Size()
		if ones != 32 || !loopback.Contains(ip) {
			return nil, fail("NETWORK_FABRIC_LOOPBACK_OUTSIDE_RESERVED_RANGE")
		}
		if deviceIDs[raw.ID] {
			return nil, fail("NETWORK_FABRIC_TOPOLOGY_DEVICE_ID_DUPLICATE")
		}
		if loopbacks[ip.String()] {
			return nil, fail("NETWORK_FABRIC_LOOPBACK_DUPLICATE")
		}
		deviceIDs[raw.ID] = true
		loopbacks[ip.String()] = true
		devices = append(devices, Device{ID: raw.ID, Role: raw.Role, Loopback: ip.String()})
	}
	reflectors := make([]string, 0)
	for _, device := range devices {
		if device.Role == "spine" {
			reflectors = append(reflectors, device.ID)
		}
	}
	if len(reflectors) == 0 {
		return nil, fail("NETWORK_FABRIC_SPINE_ROUTE_REFLECTOR_REQUIRED")
	}
	if value.IBGPMode != "" && value.IBGPMode != IBGPMode {
		return nil, fail("NETWORK_FABRIC_IBGP_MODE_UNSUPPORTED")
	}
	links := make([]Link, 0, len(value.Links))
	linkIDs := map[string]bool{}
	usedIPs := map[string]bool{}
	usedNets := make([]*net.IPNet, 0, len(value.Links))
	for _, raw := range value.Links {
		if raw.ID == "" || linkIDs[raw.ID] {
			return nil, fail("NETWORK_FABRIC_UNDERLAY_LINK_ID_INVALID")
		}
		network, err := parseStrictCIDR(raw.CIDR)
		if err != nil {
			return nil, fail("NETWORK_FABRIC_UNDERLAY_LINK_CIDR_INVALID")
		}
		ones, bits := network.Mask.Size()
		if bits != 32 || ones != 31 || !underlay.Contains(network.IP) {
			return nil, fail("NETWORK_FABRIC_UNDERLAY_LINK_OUTSIDE_RESERVED_RANGE")
		}
		if len(raw.Endpoints) != 2 {
			return nil, fail("NETWORK_FABRIC_UNDERLAY_LINK_ENDPOINTS_INVALID")
		}
		endpoints := make([]Endpoint, 0, 2)
		endpointDevices := map[string]bool{}
		for _, endpoint := range raw.Endpoints {
			if endpoint.DeviceID == "" || !deviceIDs[endpoint.DeviceID] || endpointDevices[endpoint.DeviceID] {
				return nil, fail("NETWORK_FABRIC_UNDERLAY_DEVICE_UNKNOWN")
			}
			ip := net.ParseIP(endpoint.IP)
			if ip == nil || ip.To4() == nil {
				return nil, fail("NETWORK_FABRIC_UNDERLAY_ENDPOINT_IP_INVALID")
			}
			if !network.Contains(ip) || ip.String() != endpoint.IP {
				return nil, fail("NETWORK_FABRIC_UNDERLAY_ENDPOINT_OUTSIDE_LINK")
			}
			if usedIPs[endpoint.IP] {
				return nil, fail("NETWORK_FABRIC_UNDERLAY_ENDPOINT_DUPLICATE")
			}
			if !interfaceName.MatchString(endpoint.Interface) {
				return nil, fail("NETWORK_FABRIC_UNDERLAY_INTERFACE_INVALID")
			}
			endpointDevices[endpoint.DeviceID] = true
			usedIPs[endpoint.IP] = true
			endpoints = append(endpoints, Endpoint{
				DeviceID:  endpoint.DeviceID,
				IP:        endpoint.IP,
				Interface: endpoint.Interface,
			})
		}
		if len(endpointDevices) != 2 {
			return nil, fail("NETWORK_FABRIC_UNDERLAY_LINK_ENDPOINTS_INVALID")
		}
		for _, other := range usedNets {
			if other.Contains(network.IP) || network.Contains(other.IP) {
				return nil, fail("NETWORK_FABRIC_UNDERLAY_LINK_OVERLAP")
			}
		}
		linkIDs[raw.ID] = true
		usedNets = append(usedNets, network)
		links = append(links, Link{ID: raw.ID, CIDR: network.String(), Endpoints: endpoints})
	}
	return &RouteReflectorTopology{
		Enabled:         true,
		UnderlayCIDR:    UnderlayCIDR,
		LoopbackCIDR:    LoopbackCIDR,
		IBGPMode:        IBGPMode,
		RouteReflectors: reflectors,
		Devices:         devices,
		Links:           links,
	}, nil
}

// ValidateCalico validates the independent Calico BGP domain. Calico peers are
// never merged into the workload eBGP peer list or the switch fabric peers.
func ValidateCalico(value *CalicoBGP) (*CalicoResult, error) {
	if value == nil {
		return nil, nil
	}
	if value.LocalASN < 1 || value.LocalASN > 4294967295 {
		return nil, fail("NETWORK_FABRIC_CALICO_ASN_INVALID")
	}
	if value.Mode != "node_mesh" && value.Mode != "route_reflector" {
		return nil, fail("NETWORK_FABRIC_CALICO_MODE_INVALID")
	}
	if len(value.ExpectedNodeNames) == 0 || len(value.Nodes) == 0 {
		return nil, fail("NETWORK_FABRIC_CALICO_NODE_INVENTORY_REQUIRED")
	}
	expected := map[string]bool{}
	for _, name := range value.ExpectedNodeNames {
		if name == "" || expected[name] {
			return nil, fail("NETWORK_FABRIC_CALICO_NODE_INVENTORY_REQUIRED")
		}
		expected[name] = true
	}
	nodes := make([]CalicoNode, 0, len(value.Nodes))
	names := map[string]bool{}
	routers := map[string]bool{}
	transports := map[string]bool{}
	for _, raw := range value.Nodes {
		if raw.Name == "" || (raw.Role != "control_plane" && raw.Role != "worker") {
			return nil, fail("NETWORK_FABRIC_CALICO_NODE_INVALID")
		}
		router := net.ParseIP(raw.RouterID)
		transport := net.ParseIP(raw.TransportIP)
		if router == nil || router.To4() == nil || transport == nil || transport.To4() == nil {
			return nil, fail("NETWORK_FABRIC_CALICO_NODE_ADDRESS_INVALID")
		}
		if names[raw.Name] || routers[raw.RouterID] || transports[raw.TransportIP] ||
			router.IsUnspecified() || transport.IsUnspecified() {
			return nil, fail("NETWORK_FABRIC_CALICO_NODE_IDENTITY_DUPLICATE")
		}
		names[raw.Name] = true
		routers[raw.RouterID] = true
		transports[raw.TransportIP] = true
		nodes = append(nodes, CalicoNode{
			Name: raw.Name, Role: raw.Role,
			RouterID: router.String(), TransportIP: transport.String(),
		})
	}
	if len(names) != len(expected) {
		return nil, fail("NETWORK_FABRIC_CALICO_NODE_COVERAGE_MISMATCH")
	}
	for name := range expected {
		if !names[name] {
			return nil, fail("NETWORK_FABRIC_CALICO_NODE_COVERAGE_MISMATCH")
		}
	}
	reflectors := map[string]bool{}
	for _, name := range value.RouteReflectors {
		if !names[name] || reflectors[name] {
			return nil, fail("NETWORK_FABRIC_CALICO_ROUTE_REFLECTOR_INVALID")
		}
		reflectors[name] = true
	}
	if value.Mode == "route_reflector" {
		found := false
		for _, node := range nodes {
			if reflectors[node.Name] && node.Role == "control_plane" {
				found = true
				break
			}
		}
		if !found {
			return nil, fail("NETWORK_FABRIC_CALICO_ROUTE_REFLECTOR_REQUIRED")
		}
	} else if len(reflectors) > 0 {
		return nil, fail("NETWORK_FABRIC_CALICO_ROUTE_REFLECTOR_UNEXPECTED")
	}
	return &CalicoResult{
		Enabled:           true,
		LocalASN:          value.LocalASN,
		Mode:              value.Mode,
		Nodes:             nodes,
		ExpectedNodeNames: append([]string(nil), value.ExpectedNodeNames...),
		RouteReflectors:   append([]string(nil), value.RouteReflectors...),
		SessionClass:      "calico_ibgp",
	}, nil
}

// Spec is the routing section of a fabric deployment request.
type Spec struct {
	FabricTopology *Topology  `json:"fabric_topology"`
	CalicoBGP      *CalicoBGP `json:"calico_bgp"`
}

// Validate validates both domains and keeps them independent.
func Validate(spec Spec) (map[string]interface{}, error) {
	topology, err := ValidateTopology(spec.FabricTopology)
	if err != nil {
		return nil, err
	}
	calico, err := ValidateCalico(spec.CalicoBGP)
	if err != nil {
		return nil, err
	}
	return map[string]interface{}{"fabric_topology": topology, "calico_bgp": calico}, nil
}

func validRole(role string) bool {
	return role == "spine" || role == "leaf" || role == "border_leaf"
}

func parseStrictCIDR(value string) (*net.IPNet, error) {
	ip, network, err := net.ParseCIDR(value)
	if err != nil {
		return nil, err
	}
	ones, bits := network.Mask.Size()
	if bits != 32 || ip.String() != network.IP.String() || network.String() != value {
		return nil, fmt.Errorf("cidr %q has host bits set", value)
	}
	_ = ones
	return network, nil
}
