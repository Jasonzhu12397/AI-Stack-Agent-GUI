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
	ID   string `json:"id"`
	Role string `json:"role"`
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

// AutoProvisionIBGP turns a list of freshly onboarded switches into a single
// iBGP fabric. It allocates one /32 loopback per device from 10.255.0.0/16,
// keeps one independent ASN for the fabric, and makes every spine a route
// reflector for the leaf and border-leaf clients. It fails closed on duplicate
// device IDs, unknown roles, or an ASN outside the valid range.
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
		if seen[id] {
			return nil, fail("NETWORK_FABRIC_TOPOLOGY_DEVICE_ID_DUPLICATE")
		}
		seen[id] = true
		normalized = append(normalized, OnboardDevice{ID: id, Role: device.Role})
	}
	sort.Slice(normalized, func(i, j int) bool { return normalized[i].ID < normalized[j].ID })

	spines, clients := make([]string, 0), make([]string, 0)
	for _, device := range normalized {
		if device.Role == "spine" {
			spines = append(spines, device.ID)
		} else {
			clients = append(clients, device.ID)
		}
	}
	if len(spines) == 0 {
		return nil, fail("NETWORK_FABRIC_SPINE_ROUTE_REFLECTOR_REQUIRED")
	}

	_, loopbackNet, _ := net.ParseCIDR(fabricrouting.LoopbackCIDR)
	result := &OnboardResult{
		FabricASN:    fabricASN,
		LoopbackCIDR: fabricrouting.LoopbackCIDR,
		IBGPMode:     fabricrouting.IBGPMode,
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
			ID: device.ID, Role: device.Role, Loopback: ip.String(), ASN: fabricASN,
		})
	}

	for _, device := range normalized {
		neighbors := clients
		reflector := false
		if device.Role == "spine" {
			reflector = true
		} else {
			neighbors = spines
		}
		var b strings.Builder
		fmt.Fprintf(&b, "hostname %s\n!\n", device.ID)
		fmt.Fprintf(&b, "interface lo\n ip address %s/32\n!\n", loopbacks[device.ID])
		fmt.Fprintf(&b, "router bgp %d\n bgp router-id %s\n", fabricASN, loopbacks[device.ID])
		sorted := append([]string(nil), neighbors...)
		sort.Strings(sorted)
		for _, neighbor := range sorted {
			if neighbor == device.ID {
				continue
			}
			fmt.Fprintf(&b, " neighbor %s remote-as %d\n", loopbacks[neighbor], fabricASN)
			fmt.Fprintf(&b, " neighbor %s update-source lo\n", loopbacks[neighbor])
		}
		b.WriteString(" !\n address-family ipv4 unicast\n")
		fmt.Fprintf(&b, "  network %s/32\n", loopbacks[device.ID])
		if reflector {
			for _, neighbor := range sorted {
				if neighbor != device.ID {
					fmt.Fprintf(&b, "  neighbor %s route-reflector-client\n", loopbacks[neighbor])
				}
			}
		}
		b.WriteString(" exit-address-family\n!\n")
		result.Configs[device.ID] = b.String()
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
