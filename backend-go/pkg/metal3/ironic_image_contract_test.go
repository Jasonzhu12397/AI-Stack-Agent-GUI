package metal3

import "testing"

func TestIronicImageContractUsesVirtualMediaForISO(t *testing.T) {
	instanceInfo, nodePatch := ironicImageContract("https://images.metal3.top/eph-live-os-v1.37.4-amd64.iso")
	if instanceInfo["image_source"] != "https://images.metal3.top/eph-live-os-v1.37.4-amd64.iso" {
		t.Fatalf("image source was not preserved: %v", instanceInfo)
	}
	if _, exists := instanceInfo["image_disk_format"]; exists {
		t.Fatalf("an ISO must not be declared as a disk format: %v", instanceInfo)
	}
	if nodePatch["boot_interface"] != "redfish-virtualmedia" {
		t.Fatalf("ISO provisioning must use redfish-virtualmedia, got %v", nodePatch)
	}
}

func TestIronicImageContractUsesDiskFormatForQCOW2(t *testing.T) {
	instanceInfo, _ := ironicImageContract("https://images.metal3.top/node.qcow2?token=x")
	if instanceInfo["image_disk_format"] != "qcow2" {
		t.Fatalf("qcow2 image must keep the qcow2 disk format: %v", instanceInfo)
	}
}
