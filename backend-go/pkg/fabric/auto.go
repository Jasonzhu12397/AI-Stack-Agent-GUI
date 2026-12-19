package fabric

import (
	"fmt"
	"net"
	"sort"
	"strings"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/fabricrouting"
)

// OnboardDevice is the minimum a switch reports when it joins the fabric.
type OnboardDevice struct {
	ID     string `json:"id"`
	Role   string `json:"role"`
	Vendor string `json:"vendor,omitempty"`
}

// OnboardResult is the iBGP configuration that is pushed as soon as a device
// finishes onboarding. Loopbacks are allocated from the reserved range; the
// caller never supplies addresses.
type OnboardResult struct {
	FabricASN    int                      `json:"fabric_asn"`
	LoopbackCIDR string                   `json:"loopback_cidr"`
	IBGPMode     string                   `json:"ibgp_mode"`
	Devices      []OnboardDeviceResult    `json:"devices"`
	Configs      map[string]string        `json:"configs"`
	Deployment   []map[string]interface{} `json:"deployment_tasks"`
}

type OnboardDeviceResult struct {
	ID       string `json:"id"`
	Role     string `json:"role"`
	Vendor   string `json:"vendor"`
	Loopback string `json:"loopback"`
	ASN      int    `json:"asn"`
}

func validRole(role string) bool {
	switch role {
	case "spine", "leaf", "border_leaf":
		return true
	}
	return false
}

// AutoProvisionIBGP renders the L3/BGP layer for a role-based fabric. Only
// border leaves receive router bgp; spine and leaf switches are intentionally
// skipped because they are Layer-2 VTEPs configured by the L2/VXLAN path.
// Loopbacks are still allocated for every device as VTEP identities. It fails
// closed on duplicate IDs, unknown roles, a missing border leaf or an invalid
// ASN.
func AutoProvisionIBGP(fabricASN int, devices []OnboardDevice) (*OnboardResult, error) {
	if !validASN(fabricASN) {
		return nil, fail("FABRIC_ASN_INVALID")
	}
	if len(devices) == 0 {
		return nil, fail("NETWORK_FABRIC_TOPOLOGY_DEVICES_REQUIRED")
	}
	seen := map[string]bool{}
	normalized := make([]OnboardDevice, 0, len(devices))
	for _, device := range devices {
		id := strings.TrimSpace(device.ID)
		if id == "" || !validRole(device.Role) {
			return nil, fail("NETWORK_FABRIC_TOPOLOGY_DEVICE_INVALID")
		}
		if strings.TrimSpace(device.Vendor) != "" && !supportedSwitchVendor(device.Vendor) {
			return nil, fail("NETWORK_FABRIC_DEVICE_VENDOR_UNSUPPORTED")
		}
		if seen[id] {
			return nil, fail("NETWORK_FABRIC_TOPOLOGY_DEVICE_ID_DUPLICATE")
		}
		seen[id] = true
		normalized = append(normalized, OnboardDevice{ID: id, Role: device.Role, Vendor: normalizeSwitchVendor(device.Vendor)})
	}
	sort.Slice(normalized, func(i, j int) bool { return normalized[i].ID < normalized[j].ID })

	// L3/BGP belongs on border leaves only. Spine and leaf switches are L2
	// VTEPs and receive VLAN/VXLAN configuration from the L2 fabric API; they
	// must never be given a BGP router stanza.
	borderLeaves := make([]string, 0)
	for _, device := range normalized {
		if device.Role == "border_leaf" {
			borderLeaves = append(borderLeaves, device.ID)
		}
	}
	if len(borderLeaves) == 0 {
		return nil, fail("NETWORK_FABRIC_BORDER_LEAF_REQUIRED")
	}

	_, loopbackNet, _ := net.ParseCIDR(fabricrouting.LoopbackCIDR)
	result := &OnboardResult{
		FabricASN:    fabricASN,
		LoopbackCIDR: fabricrouting.LoopbackCIDR,
		IBGPMode:     "border_leaf_l3",
		Configs:      map[string]string{},
	}
	loopbacks := map[string]string{}
	base := append(net.IP(nil), loopbackNet.IP...)
	for index, device := range normalized {
		ip := make(net.IP, len(base))
		copy(ip, base)
		// Reserve .1 and above; .0 is never a host address.
		offset := index + 1
		for i := len(ip) - 1; i >= 0 && offset > 0; i-- {
			sum := int(ip[i]) + offset
			ip[i] = byte(sum % 256)
			offset = sum / 256
		}
		loopbacks[device.ID] = ip.String()
		result.Devices = append(result.Devices, OnboardDeviceResult{
			ID: device.ID, Role: device.Role, Vendor: device.Vendor, Loopback: ip.String(), ASN: fabricASN,
		})
	}

	for _, device := range normalized {
		if device.Role != "border_leaf" {
			// Spine/leaf are L2-only: no router bgp, no BGP neighbors.
			continue
		}
		result.Configs[device.ID] = renderBorderLeafBGP(device, loopbacks, borderLeaves, fabricASN)
		result.Deployment = append(result.Deployment, map[string]interface{}{
			"kind":         "switch_ibgp_apply",
			"target":       device.ID,
			"status":       "PENDING",
			"generated_by": "device_onboard",
		})
	}
	sort.Slice(result.Devices, func(i, j int) bool { return result.Devices[i].ID < result.Devices[j].ID })
	return result, nil
}

func renderBorderLeafBGP(device OnboardDevice, loopbacks map[string]string, borderLeaves []string, asn int) string {
	comment := vendorComment(device.Vendor)
	var b strings.Builder
	self := loopbacks[device.ID]
	neighbors := append([]string(nil), borderLeaves...)
	sort.Strings(neighbors)
	switch normalizeSwitchVendor(device.Vendor) {
	case "huawei":
		fmt.Fprintf(&b, "hostname %s\n%s\n", device.ID, comment)
		fmt.Fprintf(&b, "interface Loopback0\n ip address %s 255.255.255.255\n%s\n", self, comment)
		fmt.Fprintf(&b, "bgp %d\n router-id %s\n", asn, self)
		for _, neighbor := range neighbors {
			if neighbor == device.ID {
				continue
			}
			fmt.Fprintf(&b, " peer %s as-number %d\n", loopbacks[neighbor], asn)
			fmt.Fprintf(&b, " peer %s connect-interface Loopback0\n", loopbacks[neighbor])
		}
		b.WriteString(" " + comment + "\n ipv4-family unicast\n")
		fmt.Fprintf(&b, "  network %s 255.255.255.255\n", self)
		b.WriteString(comment + "\n")
	case "h3c":
		fmt.Fprintf(&b, "hostname %s\n%s\n", device.ID, comment)
		fmt.Fprintf(&b, "interface Loopback0\n ip address %s 32\n%s\n", self, comment)
		fmt.Fprintf(&b, "bgp %d\n router-id %s\n", asn, self)
		for _, neighbor := range neighbors {
			if neighbor == device.ID {
				continue
			}
			fmt.Fprintf(&b, " peer %s as-number %d\n", loopbacks[neighbor], asn)
			fmt.Fprintf(&b, " peer %s connect-interface Loopback0\n", loopbacks[neighbor])
		}
		b.WriteString(" " + comment + "\n address-family ipv4 unicast\n")
		fmt.Fprintf(&b, "  network %s 255.255.255.255\n", self)
		b.WriteString(" exit-address-family\n" + comment + "\n")
	case "zte":
		fmt.Fprintf(&b, "hostname %s\n%s\n", device.ID, comment)
		fmt.Fprintf(&b, "interface Loopback0\n ip address %s/32\n%s\n", self, comment)
		fmt.Fprintf(&b, "router bgp %d\n bgp router-id %s\n", asn, self)
		for _, neighbor := range neighbors {
			if neighbor == device.ID {
				continue
			}
			fmt.Fprintf(&b, " neighbor %s remote-as %d\n", loopbacks[neighbor], asn)
			fmt.Fprintf(&b, " neighbor %s update-source Loopback0\n", loopbacks[neighbor])
		}
		b.WriteString(" " + comment + "\n address-family ipv4 unicast\n")
		fmt.Fprintf(&b, "  network %s/32\n", self)
		b.WriteString(" exit-address-family\n" + comment + "\n")
	default:
		fmt.Fprintf(&b, "hostname %s\n%s\n", device.ID, comment)
		fmt.Fprintf(&b, "interface Loopback0\n ip address %s/32\n%s\n", self, comment)
		fmt.Fprintf(&b, "router bgp %d\n bgp router-id %s\n", asn, self)
		for _, neighbor := range neighbors {
			if neighbor == device.ID {
				continue
			}
			fmt.Fprintf(&b, " neighbor %s remote-as %d\n", loopbacks[neighbor], asn)
			fmt.Fprintf(&b, " neighbor %s update-source Loopback0\n", loopbacks[neighbor])
		}
		b.WriteString(" " + comment + "\n address-family ipv4 unicast\n")
		fmt.Fprintf(&b, "  network %s/32\n", self)
		b.WriteString(" exit-address-family\n" + comment + "\n")
	}
	return b.String()
}
