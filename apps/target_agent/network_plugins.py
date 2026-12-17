"""Target cluster network-stack install planning.

After the Target Agent takes over the target control plane, the cluster needs
its networking layering installed and verified:

* ``calico``: cluster CNI and network policies (base, always enabled);
* ``multus``: multi-attach CNI for additional host/network interfaces;
* ``ovs``: virtual switching for the data plane;
* ``sriov``: SR-IOV CNI plus the SR-IOV device plugin for VF allocation;
* ``dpdk``: userspace high-performance OVS data-plane datapath on dedicated vfio-pci NICs;
* ``roce_v2``: RDMA fabric on separate mlx5_core NICs with RoCEv2, PFC and ECN.

The traffic split is fixed by design: control-plane traffic uses its management
NIC; ordinary workload data, OVS-DPDK and RoCEv2 each use separate physical
NIC assignments. OVS-DPDK devices are bound to vfio-pci, while RoCEv2 devices
remain on the mlx5_core RDMA driver. The planner declares plugins for that stack
validates the supplied configuration; it does not apply manifests or touch any
host NIC.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

_VERSION_PATTERN = re.compile(r"^v?[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.]+)?$")


class NetworkStackError(ValueError):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


#: Supported plugins and their networking role.
_PLUGIN_ROLES: dict[str, str] = {
    "calico": "cni",
    "multus": "multus",
    "ovs": "switch",
    "sriov": "vf",
    "dpdk": "dataplane",
    "roce_v2": "rdma",
}

#: Plugins that are part of the high-performance data plane rather than the
#: control/management plane.
DATA_PLANE_PLUGINS: frozenset[str] = frozenset({"ovs", "sriov", "dpdk", "roce_v2"})


@dataclass(frozen=True)
class NetworkPlugin:
    name: str
    role: str
    enabled: bool
    version: str | None
    config: dict[str, Any] | None


def _valid_version(value: Any) -> str:
    if not isinstance(value, str) or not _VERSION_PATTERN.fullmatch(value):
        raise NetworkStackError("NETWORK_STACK_VERSION_INVALID")
    return value


def plan_network_stack(spec: Any) -> list[NetworkPlugin]:
    """Return the target network plugins, enabled according to the spec.

    ``calico`` is always enabled as the base CNI. Every other plugin is
    disabled unless explicitly listed with ``enabled: true``. Unknown plugin
    names, non-boolean flags and malformed versions are rejected fail-closed.
    """

    if not isinstance(spec, dict):
        raise NetworkStackError("NETWORK_STACK_SPEC_INVALID")
    plugins = spec.get("plugins", {})
    if plugins is None:
        plugins = {}
    if not isinstance(plugins, dict):
        raise NetworkStackError("NETWORK_STACK_PLUGINS_INVALID")

    unknown = set(plugins) - set(_PLUGIN_ROLES)
    if unknown:
        raise NetworkStackError("NETWORK_STACK_PLUGINS_INVALID")

    planned: list[NetworkPlugin] = []
    for name, role in _PLUGIN_ROLES.items():
        entry = plugins.get(name)
        if entry is None:
            enabled = name == "calico"
            version = None
            config = (
                {"dataplane": "eBPF", "kube_proxy_replacement": True}
                if name == "calico"
                else None
            )
        else:
            if not isinstance(entry, dict):
                raise NetworkStackError("NETWORK_STACK_PLUGIN_ENTRY_INVALID")
            enabled = entry.get("enabled", name == "calico")
            if not isinstance(enabled, bool):
                raise NetworkStackError("NETWORK_STACK_ENABLED_INVALID")
            version = entry.get("version")
            normalized_version = _valid_version(version) if version is not None else None
            config = entry.get("config")
            if config is not None and not isinstance(config, dict):
                raise NetworkStackError("NETWORK_STACK_CONFIG_INVALID")
            version = normalized_version
            if name == "roce_v2" and enabled:
                normalized_config = dict(config or {})
                interfaces = normalized_config.get("interfaces")
                pci_addresses = normalized_config.get("pci_addresses")
                if (
                    not isinstance(interfaces, list)
                    or not interfaces
                    or any(
                        not isinstance(item, str) or not item.strip()
                        for item in interfaces
                    )
                ):
                    raise NetworkStackError("NETWORK_STACK_ROCE_V2_INTERFACES_REQUIRED")
                if not isinstance(pci_addresses, list) or len(pci_addresses) != len(interfaces):
                    raise NetworkStackError("NETWORK_STACK_ROCE_V2_PCI_BINDING_REQUIRED")
                if any(
                    not isinstance(item, str)
                    or not re.fullmatch(
                        r"[0-9a-fA-F]{4}:[0-9a-fA-F]{2}:[0-9a-fA-F]{2}\.[0-7]",
                        item,
                    )
                    for item in pci_addresses
                ):
                    raise NetworkStackError("NETWORK_STACK_ROCE_V2_PCI_INVALID")
                if (
                    normalized_config.get("driver_binding") != "mlx5_core"
                    or normalized_config.get("transport") != "RoCEv2"
                ):
                    raise NetworkStackError("NETWORK_STACK_ROCE_V2_DRIVER_INVALID")
                gid_index = normalized_config.get("gid_index", 3)
                pfc_priority = normalized_config.get("pfc_priority", 3)
                if (
                    not isinstance(gid_index, int)
                    or isinstance(gid_index, bool)
                    or not 0 <= gid_index <= 255
                ):
                    raise NetworkStackError("NETWORK_STACK_ROCE_V2_GID_INVALID")
                if (
                    not isinstance(pfc_priority, int)
                    or isinstance(pfc_priority, bool)
                    or not 0 <= pfc_priority <= 7
                ):
                    raise NetworkStackError("NETWORK_STACK_ROCE_V2_PFC_PRIORITY_INVALID")
                if (
                    normalized_config.get("pfc_enabled") is not True
                    or normalized_config.get("ecn_enabled") is not True
                ):
                    raise NetworkStackError("NETWORK_STACK_ROCE_V2_LOSSLESS_CONFIG_REQUIRED")
                config = {**normalized_config, "gid_index": gid_index, "pfc_priority": pfc_priority}
            if name == "calico":
                if not enabled:
                    raise NetworkStackError("NETWORK_STACK_CALICO_REQUIRED")
                normalized_config = dict(config or {})
                if normalized_config.get("dataplane", "eBPF") != "eBPF":
                    raise NetworkStackError("NETWORK_STACK_CALICO_EBPF_REQUIRED")
                if normalized_config.get("kube_proxy_replacement", True) is not True:
                    raise NetworkStackError("NETWORK_STACK_KUBE_PROXY_REPLACEMENT_REQUIRED")
                config = {
                    **normalized_config,
                    "dataplane": "eBPF",
                    "kube_proxy_replacement": True,
                }
        planned.append(
            NetworkPlugin(
                name=name,
                role=role,
                enabled=enabled,
                version=version,
                config=config,
            )
        )
    return planned


def data_plane_plugins() -> frozenset[str]:
    """Return the plugin names that belong to the high-performance data plane."""

    return DATA_PLANE_PLUGINS
