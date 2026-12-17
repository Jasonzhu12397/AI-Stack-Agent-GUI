"""Reconcile dedicated workload, OVS-DPDK and RoCEv2 host NICs.

The reconciler is fail-closed. It plans by default and only binds DPDK devices
after explicit maintenance approval. RoCE switch QoS remains an external gate.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from packages.agent_contracts.infra_networks import (
    NETWORK_SPEC_VERSION,
    InfraNetworkError,
    plan_infra_networks,
)

_PCI = re.compile(r"^[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7]$")
_INTERFACE = re.compile(r"^[A-Za-z0-9_.:-]{1,15}$")
_MAX_OUTPUT = 256 * 1024


class HostNetworkReconcileError(ValueError):
    def __init__(self, code: str, side_effects: bool = False) -> None:
        super().__init__(code)
        self.code = code
        self.side_effects = side_effects


def _run(
    runner: Callable[..., dict[str, Any]],
    argv: list[str],
    *,
    timeout: int = 30,
    lease_lost_event: Any = None,
) -> dict[str, Any]:
    if lease_lost_event is not None and lease_lost_event.is_set():
        raise HostNetworkReconcileError("HOST_NETWORK_COMMAND_LEASE_LOST")
    result = runner(argv, timeout=timeout, max_output_bytes=_MAX_OUTPUT)
    if lease_lost_event is not None and lease_lost_event.is_set():
        raise HostNetworkReconcileError("HOST_NETWORK_COMMAND_LEASE_LOST")
    if not isinstance(result, dict) or result.get("available") is not True:
        raise HostNetworkReconcileError("HOST_NETWORK_COMMAND_UNAVAILABLE")
    if result.get("returncode") != 0:
        raise HostNetworkReconcileError("HOST_NETWORK_COMMAND_FAILED")
    return result


def _json_output(result: dict[str, Any], code: str) -> Any:
    try:
        return json.loads(result.get("stdout") or "")
    except (TypeError, ValueError) as exc:
        raise HostNetworkReconcileError(code) from exc


def _interfaces(network: dict[str, Any]) -> list[str]:
    declared = network.get("interfaces")
    if isinstance(declared, list):
        return [item for item in declared if isinstance(item, str) and item]
    bond = network.get("bond")
    if isinstance(bond, dict):
        values = bond.get("interfaces")
        if isinstance(values, list):
            return [item for item in values if isinstance(item, str) and item]
    interface = network.get("interface")
    return [interface] if isinstance(interface, str) and interface else []


def _nics(observed: dict[str, Any]) -> dict[str, dict[str, Any]]:
    values = observed.get("nics")
    if not isinstance(values, list):
        raise HostNetworkReconcileError("HOST_NETWORK_NIC_INVENTORY_MISSING")
    result = {}
    for item in values:
        if isinstance(item, dict) and isinstance(item.get("name"), str):
            result[item["name"]] = item
    return result


def _default_route_interfaces(runner: Callable[..., dict[str, Any]]) -> set[str]:
    document = _json_output(
        _run(runner, ["ip", "-j", "route", "show", "default"]),
        "HOST_NETWORK_DEFAULT_ROUTE_JSON_INVALID",
    )
    if not isinstance(document, list):
        raise HostNetworkReconcileError("HOST_NETWORK_DEFAULT_ROUTE_JSON_INVALID")
    return {
        item["dev"]
        for item in document
        if isinstance(item, dict) and isinstance(item.get("dev"), str)
    }


def _pci_driver(sysfs_root: Path, pci: str) -> str:
    driver_link = sysfs_root / "bus/pci/devices" / pci / "driver"
    try:
        return driver_link.resolve(strict=True).name
    except OSError:
        return ""


def _bind_pci_driver(
    sysfs_root: Path,
    pci: str,
    driver: str,
    runner: Callable[..., dict[str, Any]],
    lease_lost_event: Any,
) -> None:
    device = sysfs_root / "bus/pci/devices" / pci
    override = device / "driver_override"
    if not override.is_file():
        raise HostNetworkReconcileError("HOST_NETWORK_PCI_DRIVER_OVERRIDE_UNAVAILABLE")
    target_driver = sysfs_root / "bus/pci/drivers" / driver
    if not target_driver.is_dir():
        _run(runner, ["modprobe", driver], lease_lost_event=lease_lost_event)
    if not target_driver.is_dir():
        raise HostNetworkReconcileError("HOST_NETWORK_PCI_DRIVER_NOT_AVAILABLE")
    current_driver = _pci_driver(sysfs_root, pci)
    if current_driver == driver:
        return
    if lease_lost_event is not None and lease_lost_event.is_set():
        raise HostNetworkReconcileError("HOST_NETWORK_COMMAND_LEASE_LOST")
    try:
        override.write_text(driver, encoding="ascii")
        if lease_lost_event is not None and lease_lost_event.is_set():
            raise HostNetworkReconcileError("HOST_NETWORK_COMMAND_LEASE_LOST")
        if current_driver:
            unbind = sysfs_root / "bus/pci/drivers" / current_driver / "unbind"
            unbind.write_text(pci, encoding="ascii")
        if lease_lost_event is not None and lease_lost_event.is_set():
            raise HostNetworkReconcileError("HOST_NETWORK_COMMAND_LEASE_LOST")
        (target_driver / "bind").write_text(pci, encoding="ascii")
    except OSError as exc:
        raise HostNetworkReconcileError("HOST_NETWORK_PCI_DRIVER_BIND_FAILED") from exc


def _parse_cpu_set(value: str) -> set[int]:
    cpus: set[int] = set()
    for token in value.split(","):
        parts = [int(part) for part in token.split("-")]
        if len(parts) == 1:
            selected = {parts[0]}
        elif len(parts) == 2 and parts[0] <= parts[1]:
            selected = set(range(parts[0], parts[1] + 1))
        else:
            raise HostNetworkReconcileError("HOST_NETWORK_OVS_DPDK_CPUSET_INVALID")
        if cpus.intersection(selected):
            raise HostNetworkReconcileError("HOST_NETWORK_OVS_DPDK_CPUSET_INVALID")
        cpus.update(selected)
    if not cpus or min(cpus) < 0 or max(cpus) > 4095:
        raise HostNetworkReconcileError("HOST_NETWORK_OVS_DPDK_CPUSET_INVALID")
    return cpus


def _cpu_mask(value: str) -> str:
    return hex(sum(1 << cpu for cpu in _parse_cpu_set(value)))


def _parse_cpu_list(value: str) -> set[int]:
    cpus: set[int] = set()
    for token in value.split(","):
        parts = [int(part) for part in token.split("-")]
        if len(parts) == 1:
            cpus.add(parts[0])
        elif len(parts) == 2 and parts[0] <= parts[1]:
            cpus.update(range(parts[0], parts[1] + 1))
        else:
            raise HostNetworkReconcileError("HOST_NETWORK_CPU_TOPOLOGY_INVALID")
    return cpus


def _validate_dpdk_iommu_groups(
    sysfs_root: Path,
    pci_addresses: list[str],
) -> None:
    assigned = set(pci_addresses)
    for pci in pci_addresses:
        group_link = sysfs_root / "bus/pci/devices" / pci / "iommu_group"
        if not group_link.exists():
            raise HostNetworkReconcileError("HOST_NETWORK_DPDK_IOMMU_GROUP_UNAVAILABLE")
        group_devices = group_link.resolve() / "devices"
        try:
            members = {item.name for item in group_devices.iterdir()}
        except OSError as exc:
            raise HostNetworkReconcileError(
                "HOST_NETWORK_DPDK_IOMMU_GROUP_UNAVAILABLE"
            ) from exc
        if not members or not members.issubset(assigned):
            raise HostNetworkReconcileError(
                "HOST_NETWORK_DPDK_IOMMU_GROUP_SHARED_WITH_UNASSIGNED_DEVICE"
            )


def _validate_pmd_cpu_locality(
    sysfs_root: Path,
    numa_node: int | None,
    cpu_cores: str,
) -> bool:
    if numa_node is None:
        return False
    try:
        selected = _parse_cpu_set(cpu_cores)
        online = _parse_cpu_list(
            (sysfs_root / "devices/system/cpu/online").read_text(encoding="ascii").strip()
        )
        local = _parse_cpu_list(
            (
                sysfs_root
                / f"devices/system/node/node{numa_node}/cpulist"
            ).read_text(encoding="ascii").strip()
        )
    except (OSError, ValueError, HostNetworkReconcileError):
        return False
    return bool(selected) and selected.issubset(online) and selected.issubset(local)


def _probe(
    runner: Callable[..., dict[str, Any]],
    argv: list[str],
) -> str | None:
    try:
        result = runner(argv, timeout=30, max_output_bytes=_MAX_OUTPUT)
    except (OSError, TimeoutError):
        return None
    if (
        not isinstance(result, dict)
        or result.get("available") is not True
        or result.get("returncode") != 0
    ):
        return None
    return str(result.get("stdout", "")).strip().strip('"')


def _pci_numa_node(sysfs_root: Path, pci: str) -> int | None:
    path = sysfs_root / "bus/pci/devices" / pci / "numa_node"
    try:
        value = int(path.read_text(encoding="ascii").strip())
    except (OSError, ValueError):
        return None
    return value if value >= 0 else None


def _hugepage_path(sysfs_root: Path, numa_node: int) -> Path:
    return (
        sysfs_root
        / f"devices/system/node/node{numa_node}/hugepages/hugepages-1048576kB/nr_hugepages"
    )


def _hugepage_count(sysfs_root: Path, numa_node: int | None) -> int | None:
    if numa_node is None:
        return None
    try:
        return int(_hugepage_path(sysfs_root, numa_node).read_text(encoding="ascii").strip())
    except (OSError, ValueError):
        return None


def _preflight_ovs_dpdk(
    runner: Callable[..., dict[str, Any]],
    config: dict[str, Any],
    pci_addresses: list[str],
) -> tuple[bool, set[str]]:
    bridge = config["bridge_name"]
    bridge_exists = _probe(runner, ["ovs-vsctl", "br-exists", bridge]) is not None
    if bridge_exists:
        datapath = _probe(
            runner, ["ovs-vsctl", "get", "Bridge", bridge, "datapath_type"]
        )
        if datapath != "netdev":
            raise HostNetworkReconcileError(
                "HOST_NETWORK_OVS_DPDK_EXISTING_BRIDGE_CONFLICT"
            )
    existing_ports: set[str] = set()
    for index, pci in enumerate(pci_addresses):
        port = f"dpdk{index}"
        attached_bridge = _probe(runner, ["ovs-vsctl", "port-to-br", port])
        if attached_bridge is None:
            continue
        if attached_bridge != bridge:
            raise HostNetworkReconcileError(
                "HOST_NETWORK_OVS_DPDK_PORT_ATTACHED_ELSEWHERE"
            )
        port_type = _probe(
            runner, ["ovs-vsctl", "get", "Interface", port, "type"]
        )
        devargs = _probe(
            runner, ["ovs-vsctl", "get", "Interface", port, "options:dpdk-devargs"]
        )
        if port_type != "dpdk" or devargs != pci:
            raise HostNetworkReconcileError(
                "HOST_NETWORK_OVS_DPDK_EXISTING_PORT_CONFLICT"
            )
        vlan_id = config.get("vlan_id")
        if vlan_id is not None:
            tag = _probe(runner, ["ovs-vsctl", "get", "Port", port, "tag"])
            if tag != str(vlan_id):
                raise HostNetworkReconcileError(
                    "HOST_NETWORK_OVS_DPDK_EXISTING_VLAN_CONFLICT"
                )
        mtu = _probe(runner, ["ovs-vsctl", "get", "Interface", port, "mtu_request"])
        if mtu != str(config.get("mtu", 1500)):
            raise HostNetworkReconcileError(
                "HOST_NETWORK_OVS_DPDK_EXISTING_MTU_CONFLICT"
            )
        existing_ports.add(port)
    return bridge_exists, existing_ports


def _verify_ovs_dpdk(
    runner: Callable[..., dict[str, Any]],
    sysfs_root: Path,
    config: dict[str, Any] | None,
    pci_addresses: list[str],
    numa_node: int | None,
) -> dict[str, Any]:
    if not isinstance(config, dict):
        return {"ready": False, "reason": "OVS_DPDK_CONFIG_REQUIRED"}
    bridge = config.get("bridge_name")
    hugepages = config.get("hugepages_1g")
    cpu_cores = config.get("cpu_cores")
    if (
        not isinstance(bridge, str)
        or not isinstance(hugepages, int)
        or hugepages < 1
        or not isinstance(cpu_cores, str)
    ):
        return {"ready": False, "reason": "OVS_DPDK_CONFIG_INVALID"}
    try:
        mask = _cpu_mask(cpu_cores)
    except HostNetworkReconcileError:
        return {"ready": False, "reason": "OVS_DPDK_CPUSET_INVALID"}
    current_hugepages = _hugepage_count(sysfs_root, numa_node)
    cpu_locality_verified = _validate_pmd_cpu_locality(
        sysfs_root, numa_node, cpu_cores
    )
    initialized = _probe(
        runner, ["ovs-vsctl", "get", "Open_vSwitch", ".", "dpdk_initialized"]
    )
    datapath = _probe(
        runner, ["ovs-vsctl", "get", "Bridge", bridge, "datapath_type"]
    )
    observed_mask = _probe(
        runner,
        ["ovs-vsctl", "get", "Open_vSwitch", ".", "other_config:pmd-cpu-mask"],
    )
    ports = _probe(runner, ["ovs-vsctl", "list-ports", bridge])
    expected_ports = [f"dpdk{index}" for index in range(len(pci_addresses))]
    ports_ready = ports is not None and set(ports.splitlines()).issuperset(expected_ports)
    devices_ready = True
    for index, pci in enumerate(pci_addresses):
        port = f"dpdk{index}"
        port_type = _probe(
            runner, ["ovs-vsctl", "get", "Interface", port, "type"]
        )
        devargs = _probe(
            runner, ["ovs-vsctl", "get", "Interface", port, "options:dpdk-devargs"]
        )
        vlan_id = config.get("vlan_id")
        tag_ready = True
        if vlan_id is not None:
            tag = _probe(runner, ["ovs-vsctl", "get", "Port", port, "tag"])
            tag_ready = tag == str(vlan_id)
        mtu = _probe(runner, ["ovs-vsctl", "get", "Interface", port, "mtu_request"])
        mtu_ready = mtu == str(config.get("mtu", 1500))
        devices_ready = (
            devices_ready
            and port_type == "dpdk"
            and devargs == pci
            and tag_ready
            and mtu_ready
        )
    ready = (
        initialized == "true"
        and datapath == "netdev"
        and observed_mask == mask
        and cpu_locality_verified
        and ports_ready
        and devices_ready
        and current_hugepages is not None
        and current_hugepages >= hugepages
    )
    return {
        "ready": ready,
        "bridge": bridge,
        "datapath_type": datapath,
        "dpdk_initialized": initialized == "true",
        "restart_required": initialized != "true",
        "pmd_cpu_mask": mask,
        "observed_pmd_cpu_mask": observed_mask,
        "numa_node": numa_node,
        "numa_locality_verified": numa_node is not None,
        "cpu_locality_verified": cpu_locality_verified,
        "requested_hugepages_1g": hugepages,
        "observed_hugepages_1g": current_hugepages,
        "ports": ports.splitlines() if ports is not None else [],
        "ports_ready": ports_ready,
        "devices_ready": devices_ready,
        "vlan_id": config.get("vlan_id"),
    }


def _apply_ovs_dpdk(
    runner: Callable[..., dict[str, Any]],
    sysfs_root: Path,
    config: dict[str, Any],
    pci_addresses: list[str],
    numa_node: int | None,
    lease_lost_event: Any,
) -> bool:
    bridge = config["bridge_name"]
    hugepages = config["hugepages_1g"]
    mask = _cpu_mask(config["cpu_cores"])
    if numa_node is None:
        raise HostNetworkReconcileError("HOST_NETWORK_OVS_DPDK_NUMA_NODE_UNKNOWN")
    hugepage_file = _hugepage_path(sysfs_root, numa_node)
    current = _hugepage_count(sysfs_root, numa_node)
    if current is None:
        raise HostNetworkReconcileError("HOST_NETWORK_OVS_DPDK_1G_HUGEPAGES_UNAVAILABLE")
    if not _validate_pmd_cpu_locality(
        sysfs_root, numa_node, config["cpu_cores"]
    ):
        raise HostNetworkReconcileError("HOST_NETWORK_OVS_DPDK_CPU_NUMA_MISMATCH")
    changed = False
    if lease_lost_event is not None and lease_lost_event.is_set():
        raise HostNetworkReconcileError("HOST_NETWORK_COMMAND_LEASE_LOST")
    try:
        if current < hugepages:
            hugepage_file.write_text(str(hugepages), encoding="ascii")
            changed = True
        commands = [
            [
                "ovs-vsctl",
                "set",
                "Open_vSwitch",
                ".",
                "other_config:dpdk-init=true",
            ],
            [
                "ovs-vsctl",
                "set",
                "Open_vSwitch",
                ".",
                f"other_config:pmd-cpu-mask={mask}",
            ],
            [
                "ovs-vsctl",
                "--may-exist",
                "add-br",
                bridge,
                "--",
                "set",
                "Bridge",
                bridge,
                "datapath_type=netdev",
            ],
        ]
        for index, pci in enumerate(pci_addresses):
            port = f"dpdk{index}"
            commands.append(
                [
                    "ovs-vsctl",
                    "--may-exist",
                    "add-port",
                    bridge,
                    port,
                    "--",
                    "set",
                    "Interface",
                    port,
                    "type=dpdk",
                    f"options:dpdk-devargs={pci}",
                ]
            )
            vlan_id = config.get("vlan_id")
            if vlan_id is not None:
                commands.append(
                    ["ovs-vsctl", "set", "Port", port, f"tag={vlan_id}"]
                )
            commands.append(
                [
                    "ovs-vsctl",
                    "set",
                    "Interface",
                    port,
                    f"mtu_request={config.get('mtu', 1500)}",
                ]
            )
        for command in commands:
            _run(runner, command, lease_lost_event=lease_lost_event)
            changed = True
        if lease_lost_event is not None and lease_lost_event.is_set():
            raise HostNetworkReconcileError(
                "HOST_NETWORK_COMMAND_LEASE_LOST",
                side_effects=changed,
            )
    except (HostNetworkReconcileError, OSError) as exc:
        if isinstance(exc, HostNetworkReconcileError):
            exc.side_effects = exc.side_effects or changed
            raise
        raise HostNetworkReconcileError(
            "HOST_NETWORK_OVS_DPDK_APPLY_FAILED",
            side_effects=changed,
        ) from exc
    return changed


def _verify_switch_qos_attestation(
    attestation: Any,
    key: str | None,
    interfaces: list[str],
    pci_addresses: list[str],
    pfc_priority: int,
) -> dict[str, Any]:
    """Verify a short-lived HMAC attestation emitted by the trusted switch controller."""
    if not isinstance(key, str) or len(key) < 32 or not isinstance(attestation, dict):
        return {"verified": False, "reason": "SWITCH_QOS_ATTESTATION_UNAVAILABLE"}
    signature = attestation.get("signature")
    if not isinstance(signature, str) or not re.fullmatch(r"[a-f0-9]{64}", signature):
        return {"verified": False, "reason": "SWITCH_QOS_SIGNATURE_INVALID"}
    signed_fields = {name: value for name, value in attestation.items() if name != "signature"}
    canonical = json.dumps(
        signed_fields,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    expected_signature = hmac.new(key.encode("utf-8"), canonical, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature, expected_signature):
        return {"verified": False, "reason": "SWITCH_QOS_SIGNATURE_MISMATCH"}
    if (
        attestation.get("schema_version") != 1
        or attestation.get("fabric") != "roce-v2"
        or attestation.get("interfaces") != sorted(interfaces)
        or attestation.get("pci_addresses") != sorted(pci_addresses)
        or not isinstance(attestation.get("switch_ports"), dict)
        or set(attestation["switch_ports"]) != set(interfaces)
        or any(
            not isinstance(port, str) or not port
            for port in attestation["switch_ports"].values()
        )
        or attestation.get("pfc_enabled") is not True
        or attestation.get("pfc_priority") != pfc_priority
        or attestation.get("ecn_enabled") is not True
        or not isinstance(attestation.get("switch_id"), str)
        or not attestation["switch_id"]
    ):
        return {"verified": False, "reason": "SWITCH_QOS_ATTESTATION_CONTENT_INVALID"}
    try:
        verified_at = datetime.fromisoformat(
            str(attestation["verified_at"]).replace("Z", "+00:00")
        )
        expires_at = datetime.fromisoformat(
            str(attestation["expires_at"]).replace("Z", "+00:00")
        )
    except (KeyError, TypeError, ValueError):
        return {"verified": False, "reason": "SWITCH_QOS_ATTESTATION_TIME_INVALID"}
    now = datetime.now(UTC)
    if (
        verified_at.tzinfo is None
        or expires_at.tzinfo is None
        or verified_at > now
        or expires_at <= now
        or expires_at <= verified_at
        or expires_at - verified_at > timedelta(hours=24)
    ):
        return {"verified": False, "reason": "SWITCH_QOS_ATTESTATION_EXPIRED_OR_INVALID"}
    return {
        "verified": True,
        "switch_id": attestation["switch_id"],
        "verified_at": verified_at.isoformat(),
        "expires_at": expires_at.isoformat(),
    }


def _validate_profile(profile: Any) -> dict[str, Any]:
    if isinstance(profile, dict) and isinstance(profile.get("planes"), dict):
        planes = profile["planes"]
        plane_roles = (
            ("external_data", "data"),
            ("ovs_dpdk", "ovs-dpdk"),
            ("roce_v2", "roce-v2"),
        )
        networks = []
        for plane_key, role in plane_roles:
            plane = planes.get(plane_key)
            if not isinstance(plane, dict):
                raise HostNetworkReconcileError("HOST_NETWORK_THREE_FABRIC_PROFILE_REQUIRED")
            ovs_config = plane.get("ovs_dpdk")
            if isinstance(ovs_config, dict):
                ovs_config = dict(ovs_config)
                if plane.get("vlan_id") is not None:
                    ovs_config["vlan_id"] = plane["vlan_id"]
                ovs_config["mtu"] = plane.get("mtu", 1500)
            networks.append({
                "name": plane_key,
                "role": role,
                "interfaces": plane.get("interfaces"),
                "pci_addresses": plane.get("pci_addresses"),
                "mtu": plane.get("mtu", 1500),
                "cidr": plane.get("cidr"),
                "gateway_ipv4": plane.get("gateway_ipv4", plane.get("gateway")),
                "ip_pools": plane.get("ip_pools", []),
                "vlan": plane.get("vlan_id", plane.get("vlan")),
                "dhcp": plane.get("dhcp", False),
                "default_route": plane.get("default_route", False),
                "driver_binding": plane.get(
                    "driver_binding",
                    {"data": "kernel", "ovs-dpdk": "vfio-pci", "roce-v2": "mlx5_core"}[role],
                ),
                "rdma": plane.get("rdma"),
                "ovs_dpdk": ovs_config,
            })
        plan = {"networks": networks}
    else:
        try:
            plan = plan_infra_networks(profile)
        except InfraNetworkError as exc:
            raise HostNetworkReconcileError(exc.code) from exc
    by_role = {item["role"]: item for item in plan["networks"]}
    required = {"data", "ovs-dpdk", "roce-v2"}
    if not required.issubset(by_role):
        raise HostNetworkReconcileError("HOST_NETWORK_THREE_FABRIC_PROFILE_REQUIRED")
    expected_drivers = {"data": "kernel", "ovs-dpdk": "vfio-pci", "roce-v2": "mlx5_core"}
    claimed_interfaces: dict[str, str] = {}
    claimed_pci: dict[str, str] = {}
    for role in required:
        network = by_role[role]
        if network.get("default_route") is True:
            raise HostNetworkReconcileError(
                "HOST_NETWORK_DATA_FABRIC_DEFAULT_ROUTE_FORBIDDEN"
            )
        if role == "ovs-dpdk" and any(
            network.get(field) not in (None, "", [], False)
            for field in (
                "cidr",
                "gateway_ipv4",
                "ip_pools",
                "dhcp",
            )
        ):
            raise HostNetworkReconcileError(
                "HOST_NETWORK_OVS_DPDK_L3_CONFIG_FORBIDDEN"
            )
        if network.get("driver_binding") != expected_drivers[role]:
            raise HostNetworkReconcileError("HOST_NETWORK_DRIVER_BINDING_INVALID")
        ports = _interfaces(network)
        pci_addresses = network.get("pci_addresses")
        if (
            not ports
            or not isinstance(pci_addresses, list)
            or not pci_addresses
        ):
            raise HostNetworkReconcileError("HOST_NETWORK_FABRIC_BINDING_REQUIRED")
        if len(ports) != len(pci_addresses):
            raise HostNetworkReconcileError("HOST_NETWORK_INTERFACE_PCI_COUNT_MISMATCH")
        for port, pci in zip(ports, pci_addresses, strict=True):
            if not isinstance(port, str) or not _INTERFACE.fullmatch(port):
                raise HostNetworkReconcileError("HOST_NETWORK_FABRIC_BINDING_INVALID")
            if not isinstance(pci, str) or not _PCI.fullmatch(pci):
                raise HostNetworkReconcileError("HOST_NETWORK_FABRIC_BINDING_INVALID")
            if port in claimed_interfaces or pci in claimed_pci:
                raise HostNetworkReconcileError("HOST_NETWORK_FABRIC_BINDING_CONFLICT")
            claimed_interfaces[port] = role
            claimed_pci[pci] = role
        if role == "roce-v2":
            rdma = network.get("rdma")
            if (
                not isinstance(rdma, dict)
                or rdma.get("transport") != "RoCEv2"
                or rdma.get("pfc_enabled") is not True
                or rdma.get("ecn_enabled") is not True
            ):
                raise HostNetworkReconcileError("HOST_NETWORK_ROCE_PROFILE_INVALID")
        if role == "ovs-dpdk" and network.get("ovs_dpdk") is not None:
            ovs = network["ovs_dpdk"]
            if not isinstance(ovs, dict) or not isinstance(ovs.get("bridge_name"), str):
                raise HostNetworkReconcileError("HOST_NETWORK_OVS_DPDK_PROFILE_INVALID")
    return plan


def reconcile_host_networks(
    profile: Any,
    *,
    observed: dict[str, Any],
    runner: Callable[..., dict[str, Any]],
    execution_mode: str = "plan",
    change_approval_id: str | None = None,
    lease_lost_event: Any = None,
    sysfs_root: Path = Path("/sys"),
    driver_bind: Callable[[Path, str, str, Callable[..., dict[str, Any]], Any], None]
    | None = None,
    switch_qos_attestation: Any = None,
    switch_qos_hmac_key: str | None = None,
    effective_uid: Callable[[], int] | None = None,
) -> dict[str, Any]:
    """Plan or execute the DPDK driver transition and verify all three fabrics."""
    if execution_mode not in {"plan", "execute"}:
        raise HostNetworkReconcileError("HOST_NETWORK_EXECUTION_MODE_INVALID")
    if execution_mode == "execute" and (
        not isinstance(change_approval_id, str)
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{5,127}", change_approval_id)
    ):
        raise HostNetworkReconcileError("HOST_NETWORK_CHANGE_APPROVAL_REQUIRED")
    if execution_mode == "execute":
        uid = (effective_uid or os.geteuid)()
        if uid != 0:
            raise HostNetworkReconcileError("HOST_NETWORK_ROOT_PRIVILEGE_REQUIRED")
    plan = _validate_profile(profile)
    nic_index = _nics(observed)
    defaults = _default_route_interfaces(runner)
    by_role = {item["role"]: item for item in plan["networks"]}
    dpdk_pci_addresses = by_role["ovs-dpdk"]["pci_addresses"]
    _validate_dpdk_iommu_groups(sysfs_root, dpdk_pci_addresses)
    dpdk_numa_nodes = {
        _pci_numa_node(sysfs_root, pci) for pci in dpdk_pci_addresses
    }
    dpdk_numa_node = (
        next(iter(dpdk_numa_nodes))
        if len(dpdk_numa_nodes) == 1
        else None
    )
    ovs_config = by_role["ovs-dpdk"].get("ovs_dpdk")
    bridge_preexisting = False
    preexisting_ovs_ports: set[str] = set()
    if execution_mode == "execute":
        if not isinstance(ovs_config, dict):
            raise HostNetworkReconcileError("HOST_NETWORK_OVS_DPDK_CONFIG_REQUIRED")
        if len(dpdk_numa_nodes) != 1 or dpdk_numa_node is None:
            raise HostNetworkReconcileError("HOST_NETWORK_OVS_DPDK_NUMA_NODE_UNKNOWN")
        if not _validate_pmd_cpu_locality(
            sysfs_root, dpdk_numa_node, ovs_config.get("cpu_cores", "")
        ):
            raise HostNetworkReconcileError("HOST_NETWORK_OVS_DPDK_CPU_NUMA_MISMATCH")
        if _hugepage_count(sysfs_root, dpdk_numa_node) is None:
            raise HostNetworkReconcileError("HOST_NETWORK_OVS_DPDK_1G_HUGEPAGES_UNAVAILABLE")
        if _probe(runner, ["ovs-vsctl", "show"]) is None:
            raise HostNetworkReconcileError("HOST_NETWORK_OVSDB_UNAVAILABLE")
        bridge_preexisting, preexisting_ovs_ports = _preflight_ovs_dpdk(
            runner, ovs_config, dpdk_pci_addresses
        )
        if _probe(runner, ["ip", "-Version"]) is None:
            raise HostNetworkReconcileError("HOST_NETWORK_IP_TOOL_UNAVAILABLE")
    findings: list[dict[str, Any]] = []
    actions: list[dict[str, str]] = []
    side_effects = False
    bind_driver = driver_bind or _bind_pci_driver

    for role, expected_driver in (
        ("data", "kernel"),
        ("roce-v2", "mlx5_core"),
        ("ovs-dpdk", "vfio-pci"),
    ):
        network = by_role[role]
        ports = _interfaces(network)
        for port, pci in zip(ports, network["pci_addresses"], strict=True):
            nic = nic_index.get(port)
            current_driver = _pci_driver(sysfs_root, pci)
            if nic is None and not (role == "ovs-dpdk" and current_driver == "vfio-pci"):
                raise HostNetworkReconcileError("HOST_NETWORK_ASSIGNED_NIC_NOT_PRESENT")
            if nic is not None and str(nic.get("pci_address") or "").lower() != pci:
                raise HostNetworkReconcileError("HOST_NETWORK_ASSIGNED_PCI_MISMATCH")
            if port in defaults:
                code = (
                    "HOST_NETWORK_DPDK_DEFAULT_ROUTE_CONFLICT"
                    if role == "ovs-dpdk"
                    else "HOST_NETWORK_DATA_FABRIC_DEFAULT_ROUTE_CONFLICT"
                )
                raise HostNetworkReconcileError(code)
            if role in {"data", "roce-v2"}:
                if str(nic.get("state", "")).upper() != "UP":
                    raise HostNetworkReconcileError(
                        "HOST_NETWORK_FABRIC_LINK_NOT_UP"
                    )
                expected_mtu = network.get("mtu", 1500)
                if nic.get("mtu") != expected_mtu:
                    raise HostNetworkReconcileError(
                        "HOST_NETWORK_FABRIC_MTU_MISMATCH"
                    )
            if role == "data":
                if current_driver == "vfio-pci":
                    raise HostNetworkReconcileError(
                        "HOST_NETWORK_WORKLOAD_NIC_NOT_KERNEL_MANAGED"
                    )
                findings.append({
                    "role": role,
                    "interface": port,
                    "pci_address": pci,
                    "driver": current_driver or "unknown",
                    "status": "pass" if current_driver else "unknown",
                })
                continue
            if role == "ovs-dpdk":
                if nic is not None and nic.get("address_families"):
                    raise HostNetworkReconcileError("HOST_NETWORK_DPDK_INTERFACE_HAS_IP")
                if current_driver != expected_driver:
                    actions.append({
                        "interface": port,
                        "pci_address": pci,
                        "from_driver": current_driver or "unbound",
                        "to_driver": expected_driver,
                    })
                    if execution_mode == "execute":
                        if not current_driver:
                            raise HostNetworkReconcileError(
                                "HOST_NETWORK_DPDK_PREVIOUS_DRIVER_UNKNOWN"
                            )
                        if lease_lost_event is not None and lease_lost_event.is_set():
                            raise HostNetworkReconcileError(
                                "HOST_NETWORK_COMMAND_LEASE_LOST"
                            )
                        _run(
                            runner,
                            ["modprobe", "vfio-pci"],
                            lease_lost_event=lease_lost_event,
                        )
                        _run(
                            runner,
                            ["ip", "link", "set", "dev", port, "down"],
                            lease_lost_event=lease_lost_event,
                        )
                        side_effects = True
                        try:
                            bind_driver(
                                sysfs_root,
                                pci,
                                "vfio-pci",
                                runner,
                                lease_lost_event,
                            )
                            current_driver = _pci_driver(sysfs_root, pci)
                            if current_driver != expected_driver:
                                raise HostNetworkReconcileError(
                                    "HOST_NETWORK_DPDK_DRIVER_BIND_FAILED",
                                    side_effects=True,
                                )
                        except HostNetworkReconcileError as exc:
                            try:
                                bind_driver(
                                    sysfs_root,
                                    pci,
                                    actions[-1]["from_driver"],
                                    runner,
                                    None,
                                )
                                if str(nic.get("state", "")).upper() == "UP":
                                    _run(
                                        runner,
                                        ["ip", "link", "set", "dev", port, "up"],
                                    )
                            except HostNetworkReconcileError:
                                raise HostNetworkReconcileError(
                                    "HOST_NETWORK_DPDK_ROLLBACK_FAILED",
                                    side_effects=True,
                                ) from exc
                            raise HostNetworkReconcileError(
                                "HOST_NETWORK_DPDK_DRIVER_BIND_FAILED_ROLLED_BACK",
                                side_effects=True,
                            ) from exc
                findings.append({
                    "role": role,
                    "interface": port,
                    "pci_address": pci,
                    "driver": current_driver or "unknown",
                    "status": "pass" if current_driver == expected_driver else "planned",
                })
                continue

            if current_driver != expected_driver:
                raise HostNetworkReconcileError("HOST_NETWORK_ROCE_DRIVER_MISMATCH")
            rdma = network.get("rdma")
            if not isinstance(rdma, dict) or rdma.get("transport") != "RoCEv2":
                raise HostNetworkReconcileError("HOST_NETWORK_ROCE_PROFILE_INVALID")
            rdma_links = _run(
                runner, ["rdma", "link", "show"], lease_lost_event=lease_lost_event
            ).get("stdout", "")
            rdma_link = next(
                (
                    line
                    for line in rdma_links.splitlines()
                    if re.search(rf"\bnetdev\s+{re.escape(port)}\b", line)
                ),
                "",
            )
            if not rdma_link:
                raise HostNetworkReconcileError("HOST_NETWORK_ROCE_RDMA_LINK_NOT_FOUND")
            if not re.search(r"\bstate\s+ACTIVE\b", rdma_link):
                raise HostNetworkReconcileError("HOST_NETWORK_ROCE_LINK_NOT_ACTIVE")
            pfc_output = _run(
                runner,
                ["dcb", "pfc", "show", "dev", port],
                lease_lost_event=lease_lost_event,
            ).get("stdout", "").lower()
            priority = rdma.get("pfc_priority")
            if not isinstance(priority, int) or not re.search(
                rf"\b{priority}:on\b", pfc_output
            ):
                raise HostNetworkReconcileError("HOST_NETWORK_ROCE_PFC_NOT_ENABLED")
            rdma_path = sysfs_root / "class/net" / port / "device/infiniband"
            try:
                rdma_devices = sorted(item.name for item in rdma_path.iterdir() if item.is_dir())
            except OSError as exc:
                raise HostNetworkReconcileError(
                    "HOST_NETWORK_ROCE_DEVICE_NOT_FOUND"
                ) from exc
            if not rdma_devices:
                raise HostNetworkReconcileError("HOST_NETWORK_ROCE_DEVICE_NOT_FOUND")
            gid_path = (
                sysfs_root / "class/infiniband" / rdma_devices[0]
                / "ports/1/gids" / str(rdma["gid_index"])
            )
            try:
                gid = gid_path.read_text(encoding="ascii").strip()
            except OSError as exc:
                raise HostNetworkReconcileError("HOST_NETWORK_ROCE_GID_NOT_FOUND") from exc
            if not gid or gid == "::":
                raise HostNetworkReconcileError("HOST_NETWORK_ROCE_GID_NOT_CONFIGURED")
            findings.append({
                "role": role,
                "interface": port,
                "pci_address": pci,
                "driver": current_driver,
                "rdma_device": rdma_devices[0],
                "gid_index": rdma["gid_index"],
                "gid_present": True,
                "status": "pass",
            })

    if execution_mode == "execute":
        if not isinstance(ovs_config, dict):
            raise HostNetworkReconcileError(
                "HOST_NETWORK_OVS_DPDK_CONFIG_REQUIRED",
                side_effects=side_effects,
            )
        try:
            side_effects = (
                _apply_ovs_dpdk(
                    runner,
                    sysfs_root,
                    ovs_config,
                    dpdk_pci_addresses,
                    dpdk_numa_node,
                    lease_lost_event,
                )
                or side_effects
            )
        except HostNetworkReconcileError as exc:
            try:
                if bridge_preexisting:
                    for index in range(len(dpdk_pci_addresses)):
                        port = f"dpdk{index}"
                        if port not in preexisting_ovs_ports:
                            _run(
                                runner,
                                [
                                    "ovs-vsctl",
                                    "--if-exists",
                                    "del-port",
                                    ovs_config["bridge_name"],
                                    port,
                                ],
                                timeout=60,
                            )
                else:
                    _run(
                        runner,
                        ["ovs-vsctl", "--if-exists", "del-br", ovs_config["bridge_name"]],
                        timeout=60,
                    )
                for action in reversed(actions):
                    bind_driver(
                        sysfs_root,
                        action["pci_address"],
                        action["from_driver"],
                        runner,
                        None,
                    )
                    nic = nic_index.get(action["interface"])
                    if nic is not None and str(nic.get("state", "")).upper() == "UP":
                        _run(
                            runner,
                            [
                                "ip",
                                "link",
                                "set",
                                "dev",
                                action["interface"],
                                "up",
                            ],
                        )
            except HostNetworkReconcileError as rollback_error:
                raise HostNetworkReconcileError(
                    "HOST_NETWORK_OVS_DPDK_ROLLBACK_FAILED",
                    side_effects=True,
                ) from rollback_error
            raise HostNetworkReconcileError(
                "HOST_NETWORK_OVS_DPDK_APPLY_FAILED_ROLLED_BACK",
                side_effects=True,
            ) from exc
    ovs_evidence = _verify_ovs_dpdk(
        runner,
        sysfs_root,
        ovs_config,
        dpdk_pci_addresses,
        dpdk_numa_node,
    )
    roce = by_role["roce-v2"].get("rdma", {})
    roce_interfaces = _interfaces(by_role["roce-v2"])
    switch_qos_required = bool(roce.get("pfc_enabled") or roce.get("ecn_enabled"))
    switch_qos_evidence = (
        _verify_switch_qos_attestation(
            switch_qos_attestation,
            switch_qos_hmac_key,
            roce_interfaces,
            by_role["roce-v2"]["pci_addresses"],
            roce.get("pfc_priority", -1),
        )
        if switch_qos_required
        else {"verified": True, "reason": None}
    )
    switch_qos_verified = switch_qos_evidence["verified"]
    pending_driver_actions = [
        action
        for action in actions
        if _pci_driver(sysfs_root, action["pci_address"]) != action["to_driver"]
    ]
    return {
        "network_contract_version": NETWORK_SPEC_VERSION,
        "fabric_assignments": [
            {
                "role": role,
                "interfaces": _interfaces(by_role[role]),
                "pci_addresses": by_role[role]["pci_addresses"],
                "driver_binding": by_role[role].get("driver_binding"),
                "ovs_dpdk": by_role[role].get("ovs_dpdk"),
                "rdma": by_role[role].get("rdma"),
            }
            for role in ("data", "ovs-dpdk", "roce-v2")
        ],
        "findings": findings,
        "planned_driver_actions": actions,
        "pending_driver_actions": pending_driver_actions,
        "ovs_dpdk": ovs_evidence,
        "switch_qos_attestation_required": switch_qos_required,
        "switch_qos_verified": switch_qos_verified,
        "switch_qos_evidence": switch_qos_evidence,
        "deployment_gate_ready": (
            not pending_driver_actions
            and all(item["status"] == "pass" for item in findings)
            and ovs_evidence["ready"]
            and (not switch_qos_required or switch_qos_verified)
        ),
        "execution_mode": execution_mode,
        "change_approval_id": change_approval_id if execution_mode == "execute" else None,
        "side_effects": side_effects,
    }
