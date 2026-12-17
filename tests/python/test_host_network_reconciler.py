from __future__ import annotations

from pathlib import Path

import pytest

from apps.target_agent.host_network_reconciler import (
    HostNetworkReconcileError,
    reconcile_host_networks,
)


def _profile():
    return {
        "networks": [
            {
                "name": "control",
                "role": "control",
                "interface": "eno1",
                "cidr": "10.0.0.0/24",
                "ip_pools": [{"start": "10.0.0.10", "end": "10.0.0.20"}],
                "host_roles": ["control_plane", "worker"],
            },
            {
                "name": "workload-data",
                "role": "data",
                "interface": "ens4f0",
                "pci_addresses": ["0000:04:00.0"],
                "cidr": "10.4.0.0/24",
                "ip_pools": [{"start": "10.4.0.10", "end": "10.4.0.20"}],
                "host_roles": ["worker"],
            },
            {
                "name": "ovs-dpdk",
                "role": "ovs-dpdk",
                "interface": "ens5f0",
                "pci_addresses": ["0000:05:00.0"],
                "data_plane": "dpdk",
                "host_roles": ["worker"],
            },
            {
                "name": "storage-internal",
                "role": "storage-internal",
                "interface": "ens7f0",
                "cidr": "10.7.0.0/24",
                "ip_pools": [{"start": "10.7.0.10", "end": "10.7.0.20"}],
                "host_roles": ["storage"],
            },
            {
                "name": "roce-v2",
                "role": "roce-v2",
                "interface": "ens6f0",
                "pci_addresses": ["0000:06:00.0"],
                "cidr": "10.6.0.0/24",
                "ip_pools": [{"start": "10.6.0.10", "end": "10.6.0.20"}],
                "rdma": {
                    "transport": "RoCEv2",
                    "gid_index": 3,
                    "pfc_enabled": True,
                    "pfc_priority": 3,
                    "ecn_enabled": True,
                },
                "host_roles": ["worker"],
            },
        ]
    }


def _observed():
    return {
        "nics": [
            {"name": "ens4f0", "pci_address": "0000:04:00.0", "driver": "ice"},
            {
                "name": "ens5f0",
                "pci_address": "0000:05:00.0",
                "driver": "ice",
                "state": "UP",
                "address_families": [],
            },
            {"name": "ens6f0", "pci_address": "0000:06:00.0", "driver": "mlx5_core"},
        ]
    }


class FakeRunner:
    def __init__(self):
        self.ovs = {
            "initialized": "true",
            "datapath": "netdev",
            "mask": "0x3c",
            "bridge_exists": False,
            "ports": {},
        }
        self.commands = []

    def __call__(self, argv, timeout=30, max_output_bytes=262144):
        self.commands.append(argv)
        if argv[:5] == ["ip", "-j", "route", "show", "default"]:
            return {"available": True, "returncode": 0, "stdout": "[]"}
        if argv == ["rdma", "link", "show"]:
            return {
                "available": True,
                "returncode": 0,
                "stdout": "link mlx5_0/1 state ACTIVE physical_state LINK_UP netdev ens6f0",
            }
        if argv == ["dcb", "pfc", "show", "dev", "ens6f0"]:
            return {
                "available": True,
                "returncode": 0,
                "stdout": "pfc-cap 8 pfc-enabled 1 prio-pfc 0:off 1:off 2:off 3:on",
            }
        if argv == ["ovs-vsctl", "show"]:
            return {"available": True, "returncode": 0, "stdout": ""}
        if argv[:2] == ["ovs-vsctl", "br-exists"]:
            code = 0 if self.ovs["bridge_exists"] else 1
            return {"available": True, "returncode": code, "stdout": ""}
        if argv[:2] == ["ovs-vsctl", "port-to-br"]:
            bridge = self.ovs["ports"].get(argv[2])
            return {
                "available": True,
                "returncode": 0 if bridge else 1,
                "stdout": bridge or "",
            }
        if argv[:2] == ["ovs-vsctl", "get"]:
            if argv[2:5] == ["Open_vSwitch", ".", "dpdk_initialized"]:
                return {"available": True, "returncode": 0, "stdout": self.ovs["initialized"]}
            if argv[2:5] == ["Bridge", "br-dpdk", "datapath_type"]:
                code = 0 if self.ovs["bridge_exists"] else 1
                return {"available": True, "returncode": code, "stdout": self.ovs["datapath"]}
            if argv[-1] == "other_config:pmd-cpu-mask":
                return {"available": True, "returncode": 0, "stdout": self.ovs["mask"]}
            if argv[2:4] == ["Interface", "dpdk0"]:
                if "dpdk0" not in self.ovs["ports"]:
                    return {"available": True, "returncode": 1, "stdout": ""}
                if argv[-1] == "type":
                    return {"available": True, "returncode": 0, "stdout": "dpdk"}
                if argv[-1] == "options:dpdk-devargs":
                    return {
                        "available": True,
                        "returncode": 0,
                        "stdout": "0000:05:00.0",
                    }
        if argv[:2] == ["ovs-vsctl", "list-ports"]:
            ports = [
                port
                for port, bridge in self.ovs["ports"].items()
                if bridge == argv[2]
            ]
            return {
                "available": True,
                "returncode": 0 if self.ovs["bridge_exists"] else 1,
                "stdout": "\n".join(ports),
            }
        if argv[:2] == ["ovs-vsctl", "--may-exist"] and argv[2] == "add-br":
            self.ovs["bridge_exists"] = True
            return {"available": True, "returncode": 0, "stdout": ""}
        if argv[:2] == ["ovs-vsctl", "--may-exist"] and argv[2] == "add-port":
            self.ovs["ports"][argv[4]] = argv[3]
            return {"available": True, "returncode": 0, "stdout": ""}
        if argv[:2] == ["ovs-vsctl", "--if-exists"] and argv[2] == "del-br":
            self.ovs["bridge_exists"] = False
            self.ovs["ports"].clear()
            return {"available": True, "returncode": 0, "stdout": ""}
        if argv[:2] == ["ovs-vsctl", "--if-exists"] and argv[2] == "del-port":
            self.ovs["ports"].pop(argv[4], None)
            return {"available": True, "returncode": 0, "stdout": ""}
        return {"available": True, "returncode": 0, "stdout": ""}


def _sysfs(root: Path):
    netdev = root / "class/net/ens6f0/device/infiniband/mlx5_0"
    gid = root / "class/infiniband/mlx5_0/ports/1/gids/3"
    netdev.mkdir(parents=True)
    gid.parent.mkdir(parents=True)
    gid.write_text("fe80::1", encoding="ascii")
    drivers = root / "bus/pci/drivers"
    for driver in ("ice", "mlx5_core", "vfio-pci"):
        (drivers / driver).mkdir(parents=True)
        (drivers / driver / "bind").touch()
        (drivers / driver / "unbind").touch()
    for pci, driver in (
        ("0000:04:00.0", "ice"),
        ("0000:05:00.0", "ice"),
        ("0000:06:00.0", "mlx5_core"),
    ):
        device = root / "bus/pci/devices" / pci
        device.mkdir(parents=True)
        (device / "driver_override").write_text("", encoding="ascii")
        (device / "driver").symlink_to(drivers / driver)
    (root / "bus/pci/devices/0000:05:00.0/numa_node").write_text(
        "0", encoding="ascii"
    )
    iommu_group = root / "kernel/iommu_groups/42"
    (iommu_group / "devices").mkdir(parents=True)
    dpdk_device = root / "bus/pci/devices/0000:05:00.0"
    (dpdk_device / "iommu_group").symlink_to(iommu_group)
    (iommu_group / "devices/0000:05:00.0").symlink_to(dpdk_device)
    hugepages = (
        root
        / "devices/system/node/node0/hugepages/hugepages-1048576kB/nr_hugepages"
    )
    hugepages.parent.mkdir(parents=True)
    hugepages.write_text("2", encoding="ascii")
    cpu_online = root / "devices/system/cpu/online"
    cpu_online.parent.mkdir(parents=True)
    cpu_online.write_text("0-15", encoding="ascii")
    (root / "devices/system/node/node0/cpulist").write_text(
        "0-15", encoding="ascii"
    )
    return root


def _fake_driver_bind(root, pci, driver, runner, lease_lost_event):
    device = root / "bus/pci/devices" / pci
    link = device / "driver"
    if link.is_symlink():
        link.unlink()
    link.symlink_to(root / "bus/pci/drivers" / driver)


def _failing_vfio_bind(root, pci, driver, runner, lease_lost_event):
    if driver == "vfio-pci":
        raise HostNetworkReconcileError("HOST_NETWORK_TEST_BIND_FAILED")
    _fake_driver_bind(root, pci, driver, runner, lease_lost_event)


def test_host_reconciler_plans_dedicated_three_fabric_bindings(tmp_path):
    result = reconcile_host_networks(
        _profile(),
        observed=_observed(),
        runner=FakeRunner(),
        sysfs_root=_sysfs(tmp_path),
    )
    assert [item["role"] for item in result["fabric_assignments"]] == [
        "data",
        "ovs-dpdk",
        "roce-v2",
    ]
    assert result["planned_driver_actions"] == [
        {
            "interface": "ens5f0",
            "pci_address": "0000:05:00.0",
            "from_driver": "ice",
            "to_driver": "vfio-pci",
        }
    ]
    assert result["deployment_gate_ready"] is False
    assert result["switch_qos_attestation_required"] is True


def test_host_reconciler_rejects_dpdk_default_route(tmp_path):
    runner = FakeRunner()

    def with_default_route(argv, **kwargs):
        result = runner(argv, **kwargs)
        if argv[:5] == ["ip", "-j", "route", "show", "default"]:
            result["stdout"] = '[{"dev":"ens5f0","gateway":"10.0.0.1"}]'
        return result

    with pytest.raises(HostNetworkReconcileError) as error:
        reconcile_host_networks(
            _profile(),
            observed=_observed(),
            runner=with_default_route,
            sysfs_root=_sysfs(tmp_path),
        )
    assert error.value.code == "HOST_NETWORK_DPDK_DEFAULT_ROUTE_CONFLICT"


def test_host_reconciler_requires_change_approval_for_execute():
    with pytest.raises(HostNetworkReconcileError) as error:
        reconcile_host_networks(
            _profile(),
            observed=_observed(),
            runner=FakeRunner(),
            execution_mode="execute",
        )
    assert error.value.code in {
        "HOST_NETWORK_ROOT_PRIVILEGE_REQUIRED",
        "HOST_NETWORK_CHANGE_APPROVAL_REQUIRED",
    }


def test_host_reconciler_rejects_missing_roce_gid(tmp_path):
    root = _sysfs(tmp_path)
    (root / "class/infiniband/mlx5_0/ports/1/gids/3").unlink()
    with pytest.raises(HostNetworkReconcileError) as error:
        reconcile_host_networks(
            _profile(),
            observed=_observed(),
            runner=FakeRunner(),
            sysfs_root=root,
        )
    assert error.value.code == "HOST_NETWORK_ROCE_GID_NOT_FOUND"


def test_host_reconciler_accepts_site_lld_plane_shape(tmp_path):
    site_lld = {
        "planes": {
            "external_data": {
                "interfaces": ["ens4f0"],
                "pci_addresses": ["0000:04:00.0"],
                "driver_binding": "kernel",
            },
            "ovs_dpdk": {
                "interfaces": ["ens5f0"],
                "pci_addresses": ["0000:05:00.0"],
                "driver_binding": "vfio-pci",
                "ovs_dpdk": {
                    "bridge_name": "br-dpdk",
                    "hugepages_1g": 2,
                    "cpu_cores": "2-5",
                },
            },
            "roce_v2": {
                "interfaces": ["ens6f0"],
                "pci_addresses": ["0000:06:00.0"],
                "driver_binding": "mlx5_core",
                "rdma": {
                    "transport": "RoCEv2",
                    "gid_index": 3,
                    "pfc_enabled": True,
                    "pfc_priority": 3,
                    "ecn_enabled": True,
                },
            },
        }
    }
    result = reconcile_host_networks(
        site_lld,
        observed=_observed(),
        runner=FakeRunner(),
        sysfs_root=_sysfs(tmp_path),
    )
    assert result["fabric_assignments"][1]["ovs_dpdk"]["bridge_name"] == "br-dpdk"


def test_host_reconciler_accepts_vfio_bound_nic_missing_from_ip_inventory(tmp_path):
    observed = _observed()
    observed["nics"] = [nic for nic in observed["nics"] if nic["name"] != "ens5f0"]
    root = _sysfs(tmp_path)
    dpdk_driver = root / "bus/pci/devices/0000:05:00.0/driver"
    dpdk_driver.unlink()
    dpdk_driver.symlink_to(root / "bus/pci/drivers/vfio-pci")
    runner = FakeRunner()
    result = reconcile_host_networks(
        _profile(),
        observed=observed,
        runner=runner,
        sysfs_root=root,
    )
    dpdk = next(item for item in result["findings"] if item["role"] == "ovs-dpdk")
    assert dpdk["status"] == "pass"
    assert result["planned_driver_actions"] == []


def test_host_reconciler_requires_roce_pfc_priority(tmp_path):
    runner = FakeRunner()

    def without_pfc(argv, **kwargs):
        result = runner(argv, **kwargs)
        if argv == ["dcb", "pfc", "show", "dev", "ens6f0"]:
            result["stdout"] = "pfc-cap 8 pfc-enabled 0 prio-pfc 3:off"
        return result

    with pytest.raises(HostNetworkReconcileError) as error:
        reconcile_host_networks(
            _profile(),
            observed=_observed(),
            runner=without_pfc,
            sysfs_root=_sysfs(tmp_path),
        )
    assert error.value.code == "HOST_NETWORK_ROCE_PFC_NOT_ENABLED"


def _profile_with_ovs_dpdk():
    profile = _profile()
    profile["networks"][2]["ovs_dpdk"] = {
        "bridge_name": "br-dpdk",
        "hugepages_1g": 2,
        "cpu_cores": "2-5",
    }
    return profile


def test_host_reconciler_executes_approved_dpdk_binding_and_ovs_setup(tmp_path):
    runner = FakeRunner()
    result = reconcile_host_networks(
        _profile_with_ovs_dpdk(),
        observed=_observed(),
        runner=runner,
        execution_mode="execute",
        change_approval_id="CHG-2026-001",
        sysfs_root=_sysfs(tmp_path),
        driver_bind=_fake_driver_bind,
    )
    assert (tmp_path / "bus/pci/devices/0000:05:00.0/driver").resolve().name == "vfio-pci"
    assert result["side_effects"] is True
    assert result["ovs_dpdk"]["ready"] is True
    assert result["deployment_gate_ready"] is False


def test_host_reconciler_rolls_back_failed_dpdk_driver_binding(tmp_path):
    runner = FakeRunner()
    with pytest.raises(HostNetworkReconcileError) as error:
        reconcile_host_networks(
            _profile_with_ovs_dpdk(),
            observed=_observed(),
            runner=runner,
            execution_mode="execute",
            change_approval_id="CHG-2026-002",
            sysfs_root=_sysfs(tmp_path),
            driver_bind=_failing_vfio_bind,
        )
    assert error.value.code == "HOST_NETWORK_DPDK_DRIVER_BIND_FAILED_ROLLED_BACK"
    assert error.value.side_effects is True
    assert (tmp_path / "bus/pci/devices/0000:05:00.0/driver").resolve().name == "ice"
    assert ["ip", "link", "set", "dev", "ens5f0", "up"] in runner.commands


def test_host_reconciler_rejects_shared_iommu_group_before_driver_change(tmp_path):
    root = _sysfs(tmp_path)
    group_device = root / "kernel/iommu_groups/42/devices/0000:05:00.1"
    group_device.symlink_to(root / "bus/pci/devices/0000:05:00.0")
    runner = FakeRunner()
    with pytest.raises(HostNetworkReconcileError) as error:
        reconcile_host_networks(
            _profile_with_ovs_dpdk(),
            observed=_observed(),
            runner=runner,
            execution_mode="execute",
            change_approval_id="CHG-2026-003",
            sysfs_root=root,
            driver_bind=_fake_driver_bind,
        )
    assert error.value.code == "HOST_NETWORK_DPDK_IOMMU_GROUP_SHARED_WITH_UNASSIGNED_DEVICE"
    assert (root / "bus/pci/devices/0000:05:00.0/driver").resolve().name == "ice"
