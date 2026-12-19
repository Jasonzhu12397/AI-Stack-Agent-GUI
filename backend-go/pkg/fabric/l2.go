package fabric

import (
	"fmt"
	"net"
	"sort"
	"strconv"
	"strings"
)

const (
	l2SectionBegin     = "! nova:l2 begin"
	l2SectionEnd       = "! nova:l2 end"
	l2SectionBeginHash = "# nova:l2 begin"
	l2SectionEndHash   = "# nova:l2 end"
)

func normalizeSwitchVendor(vendor string) string {
	switch strings.ToLower(strings.TrimSpace(vendor)) {
	case "huawei", "vrp", "huawei-vrp":
		return "huawei"
	case "h3c", "comware", "h3c-comware":
		return "h3c"
	case "zte", "zxr10", "zte-zxr10":
		return "zte"
	case "cisco", "ios", "nxos", "eos":
		return "cisco"
	case "arista", "":
		return "arista"
	default:
		return strings.ToLower(strings.TrimSpace(vendor))
	}
}

func supportedSwitchVendor(vendor string) bool {
	switch normalizeSwitchVendor(vendor) {
	case "arista", "cisco", "huawei", "h3c", "zte":
		return true
	default:
		return false
	}
}

func vendorComment(vendor string) string {
	switch normalizeSwitchVendor(vendor) {
	case "huawei", "h3c":
		return "#"
	default:
		return "!"
	}
}

// L2Port is one switch port with an access or trunk VLAN assignment.
type L2Port struct {
	Name        string `json:"name"`
	Mode        string `json:"mode"`
	VLAN        int    `json:"vlan,omitempty"`
	VLANs       []int  `json:"vlans,omitempty"`
	Description string `json:"description,omitempty"`
}

// L2Device is a switch that participates in the Layer-2 VLAN fabric.
type L2Device struct {
	ID         string   `json:"id"`
	Role       string   `json:"role,omitempty"`
	Vendor     string   `json:"vendor,omitempty"`
	LoopbackIP string   `json:"loopback_ip,omitempty"`
	Ports      []L2Port `json:"ports"`
}

// L2VLAN optionally names a VLAN rendered on every participating switch.
type L2VLAN struct {
	ID         int      `json:"id"`
	Name       string   `json:"name,omitempty"`
	VNI        int      `json:"vni,omitempty"`
	FloodVTEPs []string `json:"flood_vteps,omitempty"`
}

type L2FabricRequest struct {
	VLANS   []L2VLAN   `json:"vlans,omitempty"`
	Devices []L2Device `json:"devices"`
}

type L2FabricResult struct {
	VLANS   []int             `json:"vlans"`
	VNIs    map[int]int       `json:"vnis,omitempty"`
	Configs map[string]string `json:"configs"`
}

func validVLAN(id int) bool { return id >= 1 && id <= 4094 }

func normalizeVLANs(values []int) ([]int, error) {
	seen := map[int]bool{}
	out := make([]int, 0, len(values))
	for _, id := range values {
		if !validVLAN(id) {
			return nil, fmt.Errorf("L2_VLAN_ID_INVALID: %d must be 1-4094", id)
		}
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	sort.Ints(out)
	return out, nil
}

func formatVLANList(values []int) string {
	ids := make([]string, 0, len(values))
	for _, id := range values {
		ids = append(ids, strconv.Itoa(id))
	}
	return strings.Join(ids, ",")
}

// RenderL2Fabric renders idempotent, vendor-neutral switch CLI for VLANs,
// access ports and trunk ports. Validation is fail-closed: invalid VLANs,
// duplicate devices/ports, unknown port modes and empty trunks are rejected
// instead of producing a partial configuration.
func RenderL2Fabric(request L2FabricRequest) (*L2FabricResult, error) {
	if len(request.Devices) == 0 {
		return nil, fmt.Errorf("L2_DEVICES_REQUIRED")
	}
	declared := map[int]string{}
	floodByVLAN := map[int][]string{}
	vniByVLAN := map[int]int{}
	vniOwners := map[int]int{}
	for _, v := range request.VLANS {
		if !validVLAN(v.ID) {
			return nil, fmt.Errorf("L2_VLAN_ID_INVALID: %d must be 1-4094", v.ID)
		}
		if _, ok := declared[v.ID]; ok {
			return nil, fmt.Errorf("L2_VLAN_DUPLICATE: %d", v.ID)
		}
		declared[v.ID] = strings.TrimSpace(v.Name)
		if v.VNI != 0 {
			if v.VNI < 1 || v.VNI > 16777215 {
				return nil, fmt.Errorf("L2_VNI_INVALID: %d must be 1-16777215", v.VNI)
			}
			if owner, ok := vniOwners[v.VNI]; ok && owner != v.ID {
				return nil, fmt.Errorf("L2_VNI_DUPLICATE: %d used by VLAN %d and %d", v.VNI, owner, v.ID)
			}
			vniOwners[v.VNI] = v.ID
			vniByVLAN[v.ID] = v.VNI
		}
		seenFlood := map[string]bool{}
		for _, raw := range v.FloodVTEPs {
			ipText := strings.TrimSpace(raw)
			ip := net.ParseIP(ipText)
			if ip == nil || ip.To4() == nil {
				return nil, fmt.Errorf("L2_VTEP_FLOOD_INVALID: VLAN %d has invalid flood VTEP %q", v.ID, raw)
			}
			if seenFlood[ipText] {
				return nil, fmt.Errorf("L2_VTEP_FLOOD_DUPLICATE: VLAN %d repeats flood VTEP %s", v.ID, ipText)
			}
			seenFlood[ipText] = true
			floodByVLAN[v.ID] = append(floodByVLAN[v.ID], ipText)
		}
		if len(floodByVLAN[v.ID]) > 0 && v.VNI == 0 {
			return nil, fmt.Errorf("L2_VNI_REQUIRED: VLAN %d has flood VTEPs but no VNI", v.ID)
		}
	}
	allVLANs := map[int]bool{}
	for id := range declared {
		allVLANs[id] = true
	}
	seenDevices := map[string]bool{}
	configs := map[string]string{}
	for _, device := range request.Devices {
		id := strings.TrimSpace(device.ID)
		if id == "" {
			return nil, fmt.Errorf("L2_DEVICE_ID_REQUIRED")
		}
		if seenDevices[id] {
			return nil, fmt.Errorf("L2_DEVICE_DUPLICATE: %s", id)
		}
		seenDevices[id] = true
		role := strings.ToLower(strings.TrimSpace(device.Role))
		if role != "" && !validRole(role) {
			return nil, fmt.Errorf("L2_DEVICE_ROLE_INVALID: %s (%s)", id, device.Role)
		}
		if strings.TrimSpace(device.Vendor) != "" && !supportedSwitchVendor(device.Vendor) {
			return nil, fmt.Errorf("L2_DEVICE_VENDOR_UNSUPPORTED: %s (%s)", id, device.Vendor)
		}
		if len(device.Ports) == 0 {
			return nil, fmt.Errorf("L2_DEVICE_PORTS_REQUIRED: %s", id)
		}
		if len(vniByVLAN) > 0 {
			ip := net.ParseIP(strings.TrimSpace(device.LoopbackIP))
			if ip == nil || ip.To4() == nil {
				return nil, fmt.Errorf("L2_VTEP_LOOPBACK_REQUIRED: %s valid IPv4 loopback_ip is required for VXLAN", id)
			}
		}
		vendor := normalizeSwitchVendor(device.Vendor)
		comment := vendorComment(vendor)
		seenPorts := map[string]bool{}
		lines := []string{
			comment + " nova:l2 begin",
			fmt.Sprintf("%s device: %s (%s)", comment, id, vendor),
			comment,
		}
		deviceVLANs := map[int]bool{}
		for _, port := range device.Ports {
			name := strings.TrimSpace(port.Name)
			if name == "" {
				return nil, fmt.Errorf("L2_PORT_NAME_REQUIRED: %s", id)
			}
			if seenPorts[name] {
				return nil, fmt.Errorf("L2_PORT_DUPLICATE: %s/%s", id, name)
			}
			seenPorts[name] = true
			mode := strings.ToLower(strings.TrimSpace(port.Mode))
			switch mode {
			case "access":
				if !validVLAN(port.VLAN) {
					return nil, fmt.Errorf("L2_ACCESS_VLAN_INVALID: %s/%s", id, name)
				}
				deviceVLANs[port.VLAN] = true
			case "trunk":
				vlans, err := normalizeVLANs(port.VLANs)
				if err != nil {
					return nil, err
				}
				if len(vlans) == 0 {
					return nil, fmt.Errorf("L2_TRUNK_VLANS_REQUIRED: %s/%s", id, name)
				}
				for _, vlan := range vlans {
					deviceVLANs[vlan] = true
				}
			default:
				return nil, fmt.Errorf("L2_PORT_MODE_INVALID: %s/%s (%s)", id, name, port.Mode)
			}
		}
		for vlan := range deviceVLANs {
			allVLANs[vlan] = true
			if len(vniByVLAN) > 0 && vniByVLAN[vlan] == 0 {
				return nil, fmt.Errorf("L2_VNI_REQUIRED: device %s uses VLAN %d without a VNI", id, vlan)
			}
		}
		vlanIDs := make([]int, 0, len(deviceVLANs))
		for vlan := range deviceVLANs {
			vlanIDs = append(vlanIDs, vlan)
		}
		sort.Ints(vlanIDs)
		for _, vlan := range vlanIDs {
			lines = append(lines, fmt.Sprintf("vlan %d", vlan))
			if name := declared[vlan]; name != "" {
				lines = append(lines, "   name "+name)
			}
			lines = append(lines, comment)
		}
		ownLoopback := strings.TrimSpace(device.LoopbackIP)
		remoteFloods := map[int][]string{}
		for vlan, floods := range floodByVLAN {
			for _, flood := range floods {
				if flood != ownLoopback {
					remoteFloods[vlan] = append(remoteFloods[vlan], flood)
				}
			}
		}
		if len(vniByVLAN) > 0 {
			switch vendor {
			case "huawei":
				lines = append(lines,
					"interface Loopback0",
					"   ip address "+ownLoopback+" 255.255.255.255",
					comment,
				)
				for _, vlan := range vlanIDs {
					lines = append(lines,
						fmt.Sprintf("bridge-domain %d", vlan),
						fmt.Sprintf("   vxlan vni %d", vniByVLAN[vlan]),
						fmt.Sprintf("   l2 binding vlan %d", vlan),
						comment,
					)
				}
				lines = append(lines, "interface nve1", "   source "+ownLoopback)
				for _, vlan := range vlanIDs {
					if floods := remoteFloods[vlan]; len(floods) > 0 {
						lines = append(lines, fmt.Sprintf("   vni %d head-end peer-list %s", vniByVLAN[vlan], strings.Join(floods, " ")))
					}
				}
				lines = append(lines, comment)
			case "h3c":
				lines = append(lines,
					"l2vpn enable",
					"interface Loopback0",
					"   ip address "+ownLoopback+" 32",
					comment,
				)
				remotes := map[string]bool{}
				for _, vlan := range vlanIDs {
					for _, flood := range remoteFloods[vlan] {
						remotes[flood] = true
					}
				}
				remoteList := make([]string, 0, len(remotes))
				for remote := range remotes {
					remoteList = append(remoteList, remote)
				}
				sort.Strings(remoteList)
				tunnelByRemote := map[string]int{}
				for index, remote := range remoteList {
					tunnelByRemote[remote] = index + 1
					lines = append(lines,
						fmt.Sprintf("interface tunnel %d mode vxlan", index+1),
						"   source "+ownLoopback,
						"   destination "+remote,
						comment,
					)
				}
				for _, vlan := range vlanIDs {
					lines = append(lines,
						fmt.Sprintf("vsi nova-%d", vlan),
						fmt.Sprintf("   vxlan %d", vniByVLAN[vlan]),
					)
					for _, flood := range remoteFloods[vlan] {
						if tunnel := tunnelByRemote[flood]; tunnel > 0 {
							lines = append(lines, fmt.Sprintf("   tunnel %d", tunnel))
						}
					}
					lines = append(lines, comment)
				}
			default:
				lines = append(lines,
					"interface Loopback0",
					"   ip address "+ownLoopback+"/32",
					comment,
					"interface Vxlan1",
					"   vxlan source-interface Loopback0",
					"   vxlan udp-port 4789",
				)
				for _, vlan := range vlanIDs {
					if vni := vniByVLAN[vlan]; vni > 0 {
						lines = append(lines, fmt.Sprintf("   vxlan vlan %d vni %d", vlan, vni))
					}
					if floods := remoteFloods[vlan]; len(floods) > 0 {
						lines = append(lines, fmt.Sprintf("   vxlan vlan %d flood vtep %s", vlan, strings.Join(floods, " ")))
					}
				}
				lines = append(lines, comment)
			}
		}
		for _, port := range device.Ports {
			name := strings.TrimSpace(port.Name)
			lines = append(lines, "interface "+name)
			if strings.TrimSpace(port.Description) != "" {
				lines = append(lines, "   description "+strings.TrimSpace(port.Description))
			}
			mode := strings.ToLower(strings.TrimSpace(port.Mode))
			switch vendor {
			case "huawei":
				if mode == "access" {
					lines = append(lines, "   port link-type access")
					lines = append(lines, fmt.Sprintf("   port default vlan %d", port.VLAN))
				} else {
					vlans, _ := normalizeVLANs(port.VLANs)
					lines = append(lines, "   port link-type trunk")
					lines = append(lines, "   port trunk allow-pass vlan "+formatVLANList(vlans))
				}
				lines = append(lines, "   undo shutdown")
			case "h3c":
				lines = append(lines, "   port link-mode bridge")
				if mode == "access" {
					lines = append(lines, "   port link-type access")
					lines = append(lines, fmt.Sprintf("   port access vlan %d", port.VLAN))
				} else {
					vlans, _ := normalizeVLANs(port.VLANs)
					lines = append(lines, "   port link-type trunk")
					lines = append(lines, "   port trunk permit vlan "+strings.ReplaceAll(formatVLANList(vlans), ",", " "))
				}
				lines = append(lines, "   undo shutdown")
			default:
				if mode == "access" {
					lines = append(lines, "   switchport mode access")
					lines = append(lines, fmt.Sprintf("   switchport access vlan %d", port.VLAN))
				} else {
					vlans, _ := normalizeVLANs(port.VLANs)
					lines = append(lines, "   switchport mode trunk")
					if vendor == "zte" {
						lines = append(lines, "   switchport trunk vlan "+formatVLANList(vlans))
					} else {
						lines = append(lines, "   switchport trunk allowed vlan "+formatVLANList(vlans))
					}
				}
				lines = append(lines, "   no shutdown")
			}
			lines = append(lines, comment)
		}
		lines = append(lines, comment+" nova:l2 end")
		configs[id] = strings.Join(lines, "\n") + "\n"
	}
	vlanIDs := make([]int, 0, len(allVLANs))
	for vlan := range allVLANs {
		vlanIDs = append(vlanIDs, vlan)
	}
	sort.Ints(vlanIDs)
	if len(vniByVLAN) == 0 {
		vniByVLAN = nil
	}
	return &L2FabricResult{VLANS: vlanIDs, VNIs: vniByVLAN, Configs: configs}, nil
}

// MergeL2Section replaces the managed L2 section in an existing desired
// config. This keeps switch iBGP and VLAN configuration in one authoritative
// record instead of overwriting each other.
func MergeL2Section(existing, l2 string) string {
	existing = strings.ReplaceAll(existing, "\r\n", "\n")
	for {
		start := -1
		endMarker := l2SectionEnd
		for _, marker := range []string{l2SectionBegin, l2SectionBeginHash} {
			if idx := strings.Index(existing, marker); idx >= 0 && (start < 0 || idx < start) {
				start = idx
				if marker == l2SectionBeginHash {
					endMarker = l2SectionEndHash
				} else {
					endMarker = l2SectionEnd
				}
			}
		}
		if start < 0 {
			break
		}
		end := strings.Index(existing[start:], endMarker)
		if end < 0 {
			existing = existing[:start]
			break
		}
		existing = existing[:start] + existing[start+end+len(endMarker):]
	}
	existing = strings.TrimRight(existing, "\n \t")
	l2 = strings.TrimSpace(l2)
	if existing == "" {
		return l2 + "\n"
	}
	separator := "!"
	if strings.Contains(l2, l2SectionBeginHash) {
		separator = "#"
	}
	return existing + "\n" + separator + "\n" + l2 + "\n"
}

func L2SectionBegin() string { return l2SectionBegin }
