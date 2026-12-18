// Package fabric turns the reserved switch fabric topology into deployable
// FRR configuration and independent Calico BGP manifests.
//
// It deliberately renders only what the product rules fix: /31 underlay links,
// /32 loopbacks, Spine as the Route Reflector, and Calico as a separate domain.
// It never invents an ASN, a peer or an address outside the reserved ranges.
package fabric

import (
	"fmt"
	"sort"
	"strings"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/fabricrouting"
)

// Request is the fabric deployment request validated and rendered here.
type Request struct {
	Topology      *fabricrouting.Topology  `json:"fabric_topology"`
	FabricASN     int                      `json:"fabric_asn"`
	DeviceASNs    map[string]int           `json:"device_asns"`
	Vendors       map[string]string        `json:"vendors"`
	Calico        *fabricrouting.CalicoBGP `json:"calico_bgp"`
	Workload      *WorkloadBGP             `json:"workload_bgp"`
	CustomerEdges []CustomerEdge           `json:"customer_edges"`
}

// Result carries the normalized plan and the rendered artifacts.
type Result struct {
	Topology            *fabricrouting.RouteReflectorTopology `json:"fabric_topology"`
	Calico              *fabricrouting.CalicoResult           `json:"calico_bgp"`
	SwitchConfigs       map[string]string                     `json:"switch_configs"`
	CalicoManifests     []map[string]interface{}              `json:"calico_manifests"`
	WorkloadConfigs     map[string]string                     `json:"workload_configs"`
	CustomerEdgeConfigs map[string]string                     `json:"customer_edge_configs"`
}

type errorCode string

func (e errorCode) Error() string { return string(e) }

func fail(code string) error { return errorCode(code) }

func validASN(asn int) bool { return asn >= 1 && asn <= 4294967295 }

// Plan validates the request and renders every switch configuration plus the
// Calico manifests. Any conflict fails closed with a stable code.
func Plan(request Request) (*Result, error) {
	topology, err := fabricrouting.ValidateTopology(request.Topology)
	if err != nil {
		return nil, err
	}
	if topology == nil {
		return nil, fail("FABRIC_TOPOLOGY_REQUIRED")
	}
	if !validASN(request.FabricASN) {
		return nil, fail("FABRIC_ASN_INVALID")
	}
	calico, err := fabricrouting.ValidateCalico(request.Calico)
	if err != nil {
		return nil, err
	}
	if calico != nil && calico.LocalASN == request.FabricASN {
		return nil, fail("FABRIC_ASN_CONFLICTS_WITH_CALICO")
	}
	asns := map[string]int{}
	for _, device := range topology.Devices {
		asn, ok := request.DeviceASNs[device.ID]
		if !ok || !validASN(asn) {
			return nil, fail("FABRIC_DEVICE_ASN_REQUIRED")
		}
		if asn == request.FabricASN {
			return nil, fail("FABRIC_DEVICE_ASN_CONFLICTS_WITH_FABRIC")
		}
		if calico != nil && asn == calico.LocalASN {
			return nil, fail("FABRIC_DEVICE_ASN_CONFLICTS_WITH_CALICO")
		}
		asns[device.ID] = asn
	}
	vendors := map[string]string{}
	for _, device := range topology.Devices {
		vendor := request.Vendors[device.ID]
		if vendor == "" {
			vendor = "frr"
		}
		if vendor != "frr" && vendor != "sonic" && vendor != "cumulus" {
			return nil, fail("FABRIC_DEVICE_VENDOR_UNSUPPORTED")
		}
		vendors[device.ID] = vendor
	}
	claimed := newDomainASNs()
	if err := claimed.claim(request.FabricASN, "switch_fabric"); err != nil {
		return nil, err
	}
	for _, asn := range asns {
		if err := claimed.claim(asn, "switch_underlay"); err != nil {
			return nil, err
		}
	}
	if calico != nil {
		if err := claimed.claim(calico.LocalASN, "calico"); err != nil {
			return nil, err
		}
	}
	workloadConfigs, err := planWorkloadDomain(request.Workload, topology.Devices, asns, claimed)
	if err != nil {
		return nil, err
	}
	customerEdgeConfigs, err := planCustomerEdgeDomains(request.CustomerEdges, topology.Devices, asns, claimed)
	if err != nil {
		return nil, err
	}
	configs := map[string]string{}
	for _, device := range topology.Devices {
		configs[device.ID] = renderSwitchConfig(device, topology, asns, request.FabricASN)
		if extra, ok := customerEdgeConfigs[device.ID]; ok {
			configs[device.ID] += extra
		}
	}
	manifests, err := renderCalicoManifests(calico)
	if err != nil {
		return nil, err
	}
	return &Result{
		Topology:            topology,
		Calico:              calico,
		SwitchConfigs:       configs,
		CalicoManifests:     manifests,
		WorkloadConfigs:     workloadConfigs,
		CustomerEdgeConfigs: customerEdgeConfigs,
	}, nil
}

func renderSwitchConfig(
	device fabricrouting.Device,
	topology *fabricrouting.RouteReflectorTopology,
	asns map[string]int,
	fabricASN int,
) string {
	byID := map[string]fabricrouting.Device{}
	loops := map[string]string{}
	for _, item := range topology.Devices {
		byID[item.ID] = item
		loops[item.ID] = item.Loopback
	}

	var b strings.Builder
	fmt.Fprintf(&b, "hostname %s\n!\n", device.ID)
	fmt.Fprintf(&b, "interface lo\n ip address %s/32\n!\n", device.Loopback)
	for _, link := range topology.Links {
		for _, endpoint := range link.Endpoints {
			if endpoint.DeviceID != device.ID {
				continue
			}
			fmt.Fprintf(&b, "interface %s\n ip address %s/%s\n!\n",
				endpoint.Interface, endpoint.IP, "31")
		}
	}
	fmt.Fprintf(&b, "router bgp %d\n bgp router-id %s\n", asns[device.ID], device.Loopback)

	// Underlay eBGP runs on the physical /31 link addresses.
	for _, link := range topology.Links {
		peers := peerEndpoints(link, device.ID)
		if peers == nil {
			continue
		}
		for _, peer := range peers {
			peerDevice := byID[peer.DeviceID]
			fmt.Fprintf(&b, " neighbor %s remote-as %d\n", peer.IP, asns[peerDevice.ID])
		}
	}

	// Fabric iBGP runs over loopbacks; Spine is the only Route Reflector.
	spineLoopbacks := make([]string, 0)
	for _, item := range topology.Devices {
		if item.Role == "spine" && item.ID != device.ID {
			spineLoopbacks = append(spineLoopbacks, loops[item.ID])
		}
	}
	clientLoopbacks := make([]string, 0)
	for _, item := range topology.Devices {
		if item.Role != "spine" && item.ID != device.ID {
			clientLoopbacks = append(clientLoopbacks, loops[item.ID])
		}
	}
	neighbors := spineLoopbacks
	if device.Role == "spine" {
		neighbors = clientLoopbacks
	}
	sort.Strings(neighbors)
	for _, neighbor := range neighbors {
		fmt.Fprintf(&b, " neighbor %s remote-as %d\n", neighbor, fabricASN)
		fmt.Fprintf(&b, " neighbor %s update-source lo\n", neighbor)
	}

	b.WriteString(" !\n address-family ipv4 unicast\n")
	fmt.Fprintf(&b, "  network %s/32\n", device.Loopback)
	for _, neighbor := range neighbors {
		if device.Role == "spine" {
			fmt.Fprintf(&b, "  neighbor %s route-reflector-client\n", neighbor)
		}
	}
	b.WriteString(" exit-address-family\n!\n")
	return b.String()
}

func peerEndpoints(link fabricrouting.Link, deviceID string) []fabricrouting.Endpoint {
	peers := make([]fabricrouting.Endpoint, 0, 1)
	for _, endpoint := range link.Endpoints {
		if endpoint.DeviceID != deviceID {
			peers = append(peers, endpoint)
		}
	}
	if len(peers) != 1 {
		return nil
	}
	return peers
}

func renderCalicoManifests(calico *fabricrouting.CalicoResult) ([]map[string]interface{}, error) {
	if calico == nil {
		return nil, nil
	}
	manifests := []map[string]interface{}{
		{
			"apiVersion": "crd.projectcalico.org/v1",
			"kind":       "BGPConfiguration",
			"metadata":   map[string]interface{}{"name": "default"},
			"spec": map[string]interface{}{
				"logLevel":              "INFO",
				"asNumber":              calico.LocalASN,
				"nodeToNodeMeshEnabled": calico.Mode == "node_mesh",
			},
		},
	}
	peers := calicoPeerPairs(calico)
	for _, pair := range peers {
		source, destination := pair[0], pair[1]
		manifests = append(manifests, map[string]interface{}{
			"apiVersion": "crd.projectcalico.org/v1",
			"kind":       "BGPPeer",
			"metadata": map[string]interface{}{
				"name": fmt.Sprintf("bgp-peer-%s-%s", sanitizeName(source.Name), sanitizeName(destination.Name)),
			},
			"spec": map[string]interface{}{
				"peerIP":   destination.RouterID,
				"asNumber": calico.LocalASN,
				"nodeSelector": fmt.Sprintf(
					"kubernetes.io/hostname == %q", source.Name,
				),
			},
		})
	}
	return manifests, nil
}

func calicoPeerPairs(calico *fabricrouting.CalicoResult) [][2]fabricrouting.CalicoNode {
	reflectors := map[string]bool{}
	for _, name := range calico.RouteReflectors {
		reflectors[name] = true
	}
	pairs := make([][2]fabricrouting.CalicoNode, 0)
	if calico.Mode == "node_mesh" {
		for left := 0; left < len(calico.Nodes); left++ {
			for right := left + 1; right < len(calico.Nodes); right++ {
				pairs = append(pairs, [2]fabricrouting.CalicoNode{calico.Nodes[left], calico.Nodes[right]})
				pairs = append(pairs, [2]fabricrouting.CalicoNode{calico.Nodes[right], calico.Nodes[left]})
			}
		}
		return pairs
	}
	for _, node := range calico.Nodes {
		for _, peer := range calico.Nodes {
			if node.Name == peer.Name {
				continue
			}
			if reflectors[node.Name] != reflectors[peer.Name] {
				pairs = append(pairs, [2]fabricrouting.CalicoNode{node, peer})
			}
		}
	}
	return pairs
}

func sanitizeName(value string) string {
	return strings.ToLower(strings.ReplaceAll(value, "_", "-"))
}
