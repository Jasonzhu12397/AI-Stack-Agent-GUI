package fabric

import (
	"fmt"
	"net/netip"
	"sort"
	"strings"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/fabricrouting"
)

// WorkloadBGP is the MetalLB / FRR-K8s worker domain. It peers directly with
// Border Leaf devices and never shares an ASN with the switch fabric, Calico
// or the customer edge.
type WorkloadBGP struct {
	Enabled      bool           `json:"enabled"`
	NodeASN      int            `json:"node_asn"`
	BorderLeaves []string       `json:"border_leaves"`
	Nodes        []WorkloadNode `json:"nodes"`
}

// WorkloadNode is one Kubernetes worker that speaks eBGP to Border Leaf.
type WorkloadNode struct {
	Name        string `json:"name"`
	Role        string `json:"role"`
	RouterID    string `json:"router_id"`
	TransportIP string `json:"transport_ip"`
}

// CustomerEdge is a customer or DC edge eBGP session. It may only live on a
// Border Leaf device.
type CustomerEdge struct {
	Enabled         bool     `json:"enabled"`
	DeviceID        string   `json:"device_id"`
	LocalASN        int      `json:"local_asn"`
	PeerASN         int      `json:"peer_asn"`
	PeerIP          string   `json:"peer_ip"`
	AllowedPrefixes []string `json:"allowed_prefixes"`
}

// DomainArtifacts is the rendered output for the two remaining routing domains.
type DomainArtifacts struct {
	WorkloadConfigs     map[string]string
	CustomerEdgeConfigs map[string]string
}

// domainASNs collects every ASN already claimed by another routing domain so a
// new domain can never reuse one.
type domainASNs struct {
	values map[int]string
}

func newDomainASNs() *domainASNs { return &domainASNs{values: map[int]string{}} }

func (d *domainASNs) claim(asn int, domain string) error {
	if asn <= 0 {
		return fail("FABRIC_" + strings.ToUpper(domain) + "_ASN_INVALID")
	}
	if existing, ok := d.values[asn]; ok && existing != domain {
		return fail("FABRIC_ASN_MIXED_ACROSS_DOMAINS")
	}
	d.values[asn] = domain
	return nil
}

func (d *domainASNs) contains(asn int) bool {
	_, ok := d.values[asn]
	return ok
}

// planWorkloadDomain validates and renders the workload eBGP domain.
func planWorkloadDomain(
	workload *WorkloadBGP,
	devices []fabricrouting.Device,
	deviceASNs map[string]int,
	claimed *domainASNs,
) (map[string]string, error) {
	if workload == nil || !workload.Enabled {
		return nil, nil
	}
	if err := claimed.claim(workload.NodeASN, "WORKLOAD"); err != nil {
		return nil, err
	}
	if len(workload.BorderLeaves) == 0 {
		return nil, fail("FABRIC_WORKLOAD_BORDER_LEAF_REQUIRED")
	}
	roles := map[string]string{}
	loopbacks := map[string]string{}
	for _, device := range devices {
		roles[device.ID] = device.Role
		loopbacks[device.ID] = device.Loopback
	}
	borders := map[string]bool{}
	for _, id := range workload.BorderLeaves {
		if roles[id] != "border_leaf" {
			return nil, fail("FABRIC_WORKLOAD_PEER_NOT_BORDER_LEAF")
		}
		borders[id] = true
	}
	if len(workload.Nodes) == 0 {
		return nil, fail("FABRIC_WORKLOAD_NODES_REQUIRED")
	}
	seenName := map[string]bool{}
	seenRouter := map[string]bool{}
	configs := map[string]string{}
	for _, node := range workload.Nodes {
		if node.Name == "" || seenName[node.Name] {
			return nil, fail("FABRIC_WORKLOAD_NODE_DUPLICATE")
		}
		seenName[node.Name] = true
		if node.Role != "worker" {
			return nil, fail("FABRIC_WORKLOAD_NODE_NOT_WORKER")
		}
		routerID, err := netip.ParseAddr(node.RouterID)
		if err != nil || !routerID.Is4() {
			return nil, fail("FABRIC_WORKLOAD_ROUTER_ID_INVALID")
		}
		if seenRouter[node.RouterID] {
			return nil, fail("FABRIC_WORKLOAD_ROUTER_ID_DUPLICATE")
		}
		seenRouter[node.RouterID] = true
		transport, err := netip.ParseAddr(node.TransportIP)
		if err != nil || !transport.Is4() {
			return nil, fail("FABRIC_WORKLOAD_TRANSPORT_IP_INVALID")
		}
		ids := make([]string, 0, len(borders))
		for id := range borders {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		configs[node.Name] = renderWorkloadConfig(node, ids, loopbacks, deviceASNs, workload.NodeASN)
	}
	return configs, nil
}

func renderWorkloadConfig(
	node WorkloadNode,
	borders []string,
	loopbacks map[string]string,
	deviceASNs map[string]int,
	nodeASN int,
) string {
	var b strings.Builder
	fmt.Fprintf(&b, "hostname %s\n!\n", node.Name)
	fmt.Fprintf(&b, "router bgp %d\n", nodeASN)
	fmt.Fprintf(&b, " bgp router-id %s\n", node.RouterID)
	for _, id := range borders {
		loopback, ok := loopbacks[id]
		if !ok {
			continue
		}
		loopback = strings.TrimSuffix(loopback, "/32")
		fmt.Fprintf(&b, " neighbor %s remote-as %d\n", loopback, deviceASNs[id])
		fmt.Fprintf(&b, " neighbor %s description border-leaf-%s\n", loopback, id)
	}
	fmt.Fprintf(&b, " address-family ipv4 unicast\n")
	fmt.Fprintf(&b, "  network %s/32\n", node.TransportIP)
	for _, id := range borders {
		loopback := strings.TrimSuffix(loopbacks[id], "/32")
		fmt.Fprintf(&b, "  neighbor %s activate\n", loopback)
	}
	fmt.Fprintf(&b, " exit-address-family\n")
	return b.String()
}

// planCustomerEdgeDomains validates and renders every customer/DC edge session.
// Only Border Leaf devices are legal owners.
func planCustomerEdgeDomains(
	edges []CustomerEdge,
	devices []fabricrouting.Device,
	deviceASNs map[string]int,
	claimed *domainASNs,
) (map[string]string, error) {
	if len(edges) == 0 {
		return nil, nil
	}
	roles := map[string]string{}
	for _, device := range devices {
		roles[device.ID] = device.Role
	}
	configs := map[string]string{}
	seenPeer := map[string]bool{}
	for _, edge := range edges {
		if !edge.Enabled {
			continue
		}
		if roles[edge.DeviceID] != "border_leaf" {
			return nil, fail("FABRIC_CUSTOMER_EDGE_NOT_BORDER_LEAF")
		}
		if err := claimed.claim(edge.PeerASN, "CUSTOMER_EDGE"); err != nil {
			return nil, err
		}
		if edge.LocalASN != 0 && edge.LocalASN != deviceASNs[edge.DeviceID] {
			return nil, fail("FABRIC_CUSTOMER_EDGE_LOCAL_ASN_MISMATCH")
		}
		peer, err := netip.ParseAddr(edge.PeerIP)
		if err != nil || !peer.Is4() {
			return nil, fail("FABRIC_CUSTOMER_EDGE_PEER_IP_INVALID")
		}
		if seenPeer[edge.PeerIP] {
			return nil, fail("FABRIC_CUSTOMER_EDGE_PEER_DUPLICATE")
		}
		seenPeer[edge.PeerIP] = true
		if len(edge.AllowedPrefixes) == 0 {
			return nil, fail("FABRIC_CUSTOMER_EDGE_PREFIX_REQUIRED")
		}
		for _, prefix := range edge.AllowedPrefixes {
			if _, err := netip.ParsePrefix(prefix); err != nil {
				return nil, fail("FABRIC_CUSTOMER_EDGE_PREFIX_INVALID")
			}
		}
		configs[edge.DeviceID] += renderCustomerEdgeConfig(edge, deviceASNs[edge.DeviceID])
	}
	return configs, nil
}

func renderCustomerEdgeConfig(edge CustomerEdge, deviceASN int) string {
	var b strings.Builder
	fmt.Fprintf(&b, "!\n! customer edge %s (AS%d)\n", edge.PeerIP, edge.PeerASN)
	for i, prefix := range edge.AllowedPrefixes {
		fmt.Fprintf(&b, "ip prefix-list CUSTOMER-%s-IN seq %d permit %s\n", edge.PeerIP, i+1, prefix)
	}
	fmt.Fprintf(&b, "router bgp %d\n", deviceASN)
	fmt.Fprintf(&b, " neighbor %s remote-as %d\n", edge.PeerIP, edge.PeerASN)
	fmt.Fprintf(&b, " neighbor %s description customer-edge\n", edge.PeerIP)
	fmt.Fprintf(&b, " address-family ipv4 unicast\n")
	fmt.Fprintf(&b, "  neighbor %s prefix-list CUSTOMER-%s-IN in\n", edge.PeerIP, edge.PeerIP)
	fmt.Fprintf(&b, "  neighbor %s activate\n", edge.PeerIP)
	fmt.Fprintf(&b, " exit-address-family\n")
	return b.String()
}
