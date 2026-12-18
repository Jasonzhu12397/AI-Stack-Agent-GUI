"""Business data, OVS-DPDK and RoCEv2 are three independent host planes."""

from __future__ import annotations

import pytest

from packages.agent_contracts.infra_networks import InfraNetworkError, plan_infra_networks

BASE = [
    {
        "name": "ctl",
        "role": "control",
        "cidr": "10.0.10.0/24",
        "ip_pools": [{"start": "10.0.10.10", "end": "10.0.10.30"}],
        "host_roles": ["control_plane"],
    },
    {
        "name": "data",
        "role": "data",
        "cidr": "10.0.20.0/24",
        "ip_pools": [{"start": "10.0.20.10", "end": "10.0.20.30"}],
        "host_roles": ["worker", "storage"],
        "bond": {"name": "bond_data", "interfaces": ["ens2f0", "ens2f1"]},
    },
]

DPDK = {
    "name": "dpdk",
    "role": "ovs-dpdk",
    "host_roles": ["worker"],
    "bond": {"name": "bond_dpdk", "interfaces": ["ens1f0", "ens1f1"]},
    "pci_addresses": ["0000:3b:00.0", "0000:3b:00.1"],
    "ovs_dpdk": {"bridge_name": "br-dpdk", "hugepages_1g": 4, "cpu_cores": "2-5"},
    "driver_binding": "vfio-pci",
    "data_plane": "vfio-pci",
}

ROCE = {
    "name": "roce",
    "role": "roce-v2",
    "host_roles": ["worker"],
    "vlan": 203,
    "cidr": "10.253.0.0/24",
    "gateway": "10.253.0.1",
    "mtu": 9000,
    "ip_pools": [{"start": "10.253.0.10", "end": "10.253.0.30"}],
    "bond": {"name": "bond_roce", "interfaces": ["ens3f0", "ens3f1"]},
    "pci_addresses": ["0000:9c:00.0", "0000:9c:00.1"],
    "rdma": {
        "transport": "RoCEv2",
        "gid_index": 3,
        "pfc_enabled": True,
        "pfc_priority": 3,
        "ecn_enabled": True,
    },
    "driver_binding": "mlx5_core",
}


def test_business_data_alone_is_valid():
    plan = plan_infra_networks({"networks": BASE})
    assert [n["role"] for n in plan["networks"]] == ["control", "data"]


def test_dpdk_without_roce_is_valid():
    plan = plan_infra_networks({"networks": BASE + [DPDK]})
    assert [n["role"] for n in plan["networks"]] == ["control", "data", "ovs-dpdk"]
    assert plan["networks"][1]["bond"]["name"] == "bond-data"
    assert plan["networks"][2]["bond"]["name"] == "bond-dpdk"


def test_roce_without_dpdk_is_valid():
    plan = plan_infra_networks({"networks": BASE + [ROCE]})
    assert [n["role"] for n in plan["networks"]] == ["control", "data", "roce-v2"]


def test_dpdk_port_cannot_be_reused_by_roce():
    with pytest.raises(InfraNetworkError) as raised:
        reused = {**ROCE, "bond": {"name": "bond_roce", "interfaces": ["ens1f0", "ens3f1"]}}
        plan_infra_networks({"networks": BASE + [DPDK, reused]})
    assert raised.value.code == "INFRA_NETWORK_THREE_FABRIC_INTERFACE_CONFLICT"


def test_enabled_dpdk_must_declare_pci_devices():
    with pytest.raises(InfraNetworkError) as raised:
        plan_infra_networks(
            {"networks": BASE + [{**DPDK, "pci_addresses": []}]}
        )
    assert raised.value.code == "INFRA_NETWORK_OVS_DPDK_PCI_BINDING_REQUIRED"
