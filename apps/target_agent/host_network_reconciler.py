"""Reconcile dedicated workload, OVS-DPDK and RoCEv2 host NICs.

The reconciler is fail-closed. It plans by default and only binds DPDK devices
after explicit maintenance approval. RoCE switch QoS remains an external gate.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

from packages.agent_contracts.infra_networks import (
    InfraNetworkError,
    NETWORK_SPEC_VERSION,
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


def _pci_driver(runner: Callable[..., dict[str, Any]], pci: str) -> str:
    output = _run(runner, ["lspci", "-Dnnk", "-s", pci]).get("stdout", "")
    match = re.search(r"Kernel driver in use:\s*([A-Za-z0-9_-]+)", output)
    return match.group(1) if match else ""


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
            networks.append({
                "name": plane_key,
                "role": role,
                "interfaces": plane.get("interfaces"),
                "pci_addresses": plane.get("pci_addresses"),
                "driver_binding": plane.get(
                    "driver_binding",
                    {"data": "kernel", "ovs-dpdk": "vfio-pci", "roce-v2": "mlx5_core"}[role],
                ),
                "rdma": plane.get("rdma"),
                "ovs_dpdk": plane.get("ovs_dpdk"),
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
) -> dict[str, Any]:
    """Plan or execute the DPDK driver transition and verify all three fabrics."""
    if execution_mode not in {"plan", "execute"}:
        raise HostNetworkReconcileError("HOST_NETWORK_EXECUTION_MODE_INVALID")
    if execution_mode == "execute" and (
        not isinstance(change_approval_id, str)
        or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{5,127}", change_approval_id)
    ):
        raise HostNetworkReconcileError("HOST_NETWORK_CHANGE_APPROVAL_REQUIRED")
    plan = _validate_profile(profile)
    nic_index = _nics(observed)
    defaults = _default_route_interfaces(runner)
    by_role = {item["role"]: item for item in plan["networks"]}
    findings: list[dict[str, Any]] = []
    actions: list[dict[str, str]] = []
    side_effects = False

    for role, expected_driver in (
        ("data", "kernel"),
        ("ovs-dpdk", "vfio-pci"),
        ("roce-v2", "mlx5_core"),
    ):
        network = by_role[role]
        ports = _interfaces(network)
        for port, pci in zip(ports, network["pci_addresses"], strict=True):
            nic = nic_index.get(port)
            current_driver = _pci_driver(runner, pci)
            if nic is None and not (role == "ovs-dpdk" and current_driver == "vfio-pci"):
                raise HostNetworkReconcileError("HOST_NETWORK_ASSIGNED_NIC_NOT_PRESENT")
            if nic is not None and str(nic.get("pci_address") or "").lower() != pci:
                raise HostNetworkReconcileError("HOST_NETWORK_ASSIGNED_PCI_MISMATCH")
            if port in defaults:
                raise HostNetworkReconcileError("HOST_NETWORK_DATA_FABRIC_DEFAULT_ROUTE_CONFLICT")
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
                            _run(
                                runner,
                                ["driverctl", "set-override", pci, "vfio-pci"],
                                lease_lost_event=lease_lost_event,
                            )
                            current_driver = _pci_driver(runner, pci)
                            if current_driver != expected_driver:
                                raise HostNetworkReconcileError(
                                    "HOST_NETWORK_DPDK_DRIVER_BIND_FAILED",
                                    side_effects=True,
                                )
                        except HostNetworkReconcileError as exc:
                            try:
                                _run(
                                    runner,
                                    ["driverctl", "set-override", pci, actions[-1]["from_driver"]],
                                    timeout=60,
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

    roce = by_role["roce-v2"].get("rdma", {})
    switch_qos_required = bool(roce.get("pfc_enabled") or roce.get("ecn_enabled"))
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
        "switch_qos_attestation_required": switch_qos_required,
        "switch_qos_verified": False,
        "deployment_gate_ready": (
            not actions
            and all(item["status"] == "pass" for item in findings)
            and not switch_qos_required
        ),
        "execution_mode": execution_mode,
        "change_approval_id": change_approval_id if execution_mode == "execute" else None,
        "side_effects": side_effects,
    }
