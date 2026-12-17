from __future__ import annotations

import hashlib
import hmac
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from apps.target_agent.host_network_reconciler import (
    HostNetworkReconcileError,
    _verify_switch_qos_attestation,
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
                "mtu": 9000,
                "cidr": "10.4.0.0/24",
                "ip_pools": [{"start": "10.4.0.10", "end": "10.4.0.20"}],
                "host_roles": ["worker", "storage"],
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
                "mtu": 9000,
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
            {
                "name": "ens4f0",
                "pci_address": "0000:04:00.0",
                "driver": "ice",
                "state": "UP",
                "mtu": 9000,
            },
            {
                "name": "ens5f0",
                "pci_address": "0000:05:00.0",
                "driver": "ice",
                "address_families": [],
                "state": "UP",
                "mtu": 9000,
            },
            {
                "name": "ens6f0",
                "pci_address": "0000:06:00.0",
                "driver": "mlx5_core",
                "state": "UP",
                "mtu": 9000,
            },
        ]
    }


class FakeRunner:
    def __init__(self, drivers=None):
        self.drivers = drivers or {
            "0000:04:00.0": "ice",
            "0000:05:00.0": "ice",
            "0000:06:00.0": "mlx5_core",
        }
        self.commands = []

    def __call__(self, argv, timeout=30, max_output_bytes=262144):
        self.commands.append(argv)
        if argv[:5] == ["ip", "-j", "route", "show", "default"]:
            return {"available": True, "returncode": 0, "stdout": "[]"}
        if argv[:2] == ["lspci", "-Dnnk"]:
            pci = argv[-1]
            driver = self.drivers.get(pci, "")
            stdout = f"Kernel driver in use: {driver}" if driver else ""
            return {"available": True, "returncode": 0, "stdout": stdout}
        if argv[:4] == ["dcb", "pfc", "show", "dev"]:
            return {"available": True, "returncode": 0, "stdout": "prio-pfc 3:on"}
        if argv == ["rdma", "link", "show"]:
            return {
                "available": True,
                "returncode": 0,
                "stdout": "link mlx5_0/1 state ACTIVE physical_state LINK_UP netdev ens6f0",
            }
        return {"available": True, "returncode": 0, "stdout": ""}


def _bind_sysfs_driver(root: Path, pci_address: str, driver: str) -> None:
    device = root / "bus/pci/devices" / pci_address
    device.mkdir(parents=True, exist_ok=True)
    driver_dir = root / "bus/pci/drivers" / driver
    driver_dir.mkdir(parents=True, exist_ok=True)
    (device / "driver").symlink_to(driver_dir, target_is_directory=True)


def _iommu_group(root: Path, pci_address: str) -> None:
    group_devices = root / "bus/pci/devices" / pci_address / "iommu_group/devices"
    group_devices.mkdir(parents=True, exist_ok=True)
    (group_devices / pci_address).mkdir(exist_ok=True)


def _sysfs(root: Path):
    netdev = root / "class/net/ens6f0/device/infiniband/mlx5_0"
    gid = root / "class/infiniband/mlx5_0/ports/1/gids/3"
    netdev.mkdir(parents=True)
    gid.parent.mkdir(parents=True)
    gid.write_text("fe80::1", encoding="ascii")
    _iommu_group(root, "0000:05:00.0")
    _bind_sysfs_driver(root, "0000:05:00.0", "ice")
    _bind_sysfs_driver(root, "0000:04:00.0", "ice")
    _bind_sysfs_driver(root, "0000:06:00.0", "mlx5_core")
    return root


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
    root = tmp_path
    (root / "class/net/ens6f0/device/infiniband/mlx5_0").mkdir(parents=True)
    _iommu_group(root, "0000:05:00.0")
    _bind_sysfs_driver(root, "0000:05:00.0", "ice")
    _bind_sysfs_driver(root, "0000:06:00.0", "mlx5_core")
    with pytest.raises(HostNetworkReconcileError) as error:
        reconcile_host_networks(
            _profile(),
            observed=_observed(),
            runner=FakeRunner(),
            sysfs_root=root,
        )
    assert error.value.code == "HOST_NETWORK_ROCE_GID_NOT_FOUND"


def _signed_switch_attestation(key, **overrides):
    now = datetime.now(UTC)
    payload = {
        "schema_version": 1,
        "fabric": "roce-v2",
        "interfaces": ["ens6f0"],
        "pci_addresses": ["0000:06:00.0"],
        "switch_ports": {"ens6f0": "leaf-01/Ethernet1/1"},
        "pfc_enabled": True,
        "pfc_priority": 3,
        "ecn_enabled": True,
        "switch_id": "leaf-01",
        "verified_at": now.isoformat(),
        "expires_at": (now + timedelta(hours=1)).isoformat(),
    }
    payload.update(overrides)
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    payload["signature"] = hmac.new(key.encode(), canonical, hashlib.sha256).hexdigest()
    return payload


def test_switch_qos_attestation_requires_valid_signature_and_matching_fabric():
    key = "test-switch-attestation-key-with-at-least-32-bytes"
    evidence = _verify_switch_qos_attestation(
        _signed_switch_attestation(key),
        key,
        ["ens6f0"],
        ["0000:06:00.0"],
        3,
    )
    assert evidence["verified"] is True
    assert evidence["switch_id"] == "leaf-01"


def test_switch_qos_attestation_rejects_tampered_or_wrong_priority():
    key = "test-switch-attestation-key-with-at-least-32-bytes"
    attestation = _signed_switch_attestation(key)
    attestation["pfc_priority"] = 4
    evidence = _verify_switch_qos_attestation(
        attestation, key, ["ens6f0"], ["0000:06:00.0"], 3
    )
    assert evidence == {
        "verified": False,
        "reason": "SWITCH_QOS_SIGNATURE_MISMATCH",
    }


def test_switch_qos_attestation_rejects_expired_evidence():
    key = "test-switch-attestation-key-with-at-least-32-bytes"
    expired = datetime.now(UTC) - timedelta(hours=2)
    attestation = _signed_switch_attestation(
        key,
        verified_at=(expired - timedelta(hours=1)).isoformat(),
        expires_at=expired.isoformat(),
    )
    evidence = _verify_switch_qos_attestation(
        attestation, key, ["ens6f0"], ["0000:06:00.0"], 3
    )
    assert evidence == {
        "verified": False,
        "reason": "SWITCH_QOS_ATTESTATION_EXPIRED_OR_INVALID",
    }
