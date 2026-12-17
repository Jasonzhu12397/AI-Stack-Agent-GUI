import pytest

from packages.agent_contracts.infra_networks import (
    InfraNetworkError,
    _network,
    plan_infra_networks,
    render_sriov_node_policies,
    role_links,
)

_PCI = "0000:3b:00.0"


def _network_payload(**overrides):
    payload = {
        "name": "data",
        "role": "sriov",
        "pci_addresses": [_PCI],
        "num_vfs": 8,
        "interface": "ens1f0",
        "cidr": "10.20.0.0/24",
        "ip_pools": [{"start": "10.20.0.10", "end": "10.20.0.30"}],
        "host_roles": ["worker"],
    }
    payload.update(overrides)
    return payload


def test_dpdk_normalizes_to_vfio_pci_policy():
    network = _network(_network_payload(data_plane="dpdk"), 0)
    assert network["data_plane"] == "vfio-pci"
    policy = render_sriov_node_policies({"networks": [network]})[0]
    assert policy["spec"]["deviceType"] == "vfio-pci"
    assert policy["spec"]["nicSelector"]["rootDevices"] == [_PCI]


def test_plain_sriov_stays_on_netdevice():
    network = _network(_network_payload(), 0)
    assert network["data_plane"] == "netdevice"
    policy = render_sriov_node_policies({"networks": [network]})[0]
    assert policy["spec"]["deviceType"] == "netdevice"


def test_dpdk_requires_the_sriov_role():
    with pytest.raises(InfraNetworkError) as error:
        _network(_network_payload(role="control", data_plane="dpdk"), 0)
    assert error.value.args[0] == "INFRA_NETWORK_DATA_PLANE_REQUIRES_SRIOV"


def test_unknown_data_plane_is_rejected():
    with pytest.raises(InfraNetworkError) as error:
        _network(_network_payload(data_plane="userspace"), 0)
    assert error.value.args[0] == "INFRA_NETWORK_DATA_PLANE_INVALID"


def test_ovs_dpdk_uses_host_reconciler_not_sriov_node_policy():
    network = _network(
        _network_payload(
            role="ovs-dpdk",
            data_plane="dpdk",
            cidr=None,
            ip_pools=[],
        ),
        0,
    )
    assert network["role"] == "ovs-dpdk"
    assert network["data_plane"] == "vfio-pci"
    assert render_sriov_node_policies({"networks": [network]}) == []


def test_rocev2_requires_rdma_metadata_and_kernel_driver():
    network = _network(
        _network_payload(
            role="roce-v2",
            rdma={
                "transport": "RoCEv2",
                "gid_index": 3,
                "pfc_enabled": True,
                "pfc_priority": 3,
                "ecn_enabled": True,
            },
        ),
        0,
    )
    assert network["rdma"]["transport"] == "RoCEv2"
    assert network["data_plane"] == "netdevice"


def test_rocev2_rejects_missing_rdma_metadata():
    with pytest.raises(InfraNetworkError) as error:
        _network(_network_payload(role="roce-v2"), 0)
    assert error.value.args[0] == "INFRA_NETWORK_ROCE_V2_BINDING_REQUIRED"


def test_three_fabrics_reject_reused_physical_nic():
    control = {
        "name": "control",
        "role": "control",
        "interface": "eno1",
        "cidr": "10.10.0.0/24",
        "ip_pools": [{"start": "10.10.0.10", "end": "10.10.0.20"}],
        "host_roles": ["control_plane", "worker", "storage"],
    }
    data = _network_payload(name="workload-data", role="data", interface="ens4f0")
    dpdk = _network_payload(
        name="ovs-dpdk",
        role="ovs-dpdk",
        interface="ens5f0",
        data_plane="dpdk",
        pci_addresses=["0000:05:00.0"],
        cidr=None,
        ip_pools=[],
    )
    roce = _network_payload(
        name="roce-v2",
        role="roce-v2",
        interface="ens5f0",
        pci_addresses=["0000:06:00.0"],
        rdma={
            "transport": "RoCEv2",
            "gid_index": 3,
            "pfc_enabled": True,
            "pfc_priority": 3,
            "ecn_enabled": True,
        },
    )
    with pytest.raises(InfraNetworkError) as error:
        plan_infra_networks({"networks": [control, data, dpdk, roce]})
    assert error.value.args[0] == "INFRA_NETWORK_THREE_FABRIC_INTERFACE_CONFLICT"


def test_rocev2_requires_real_boolean_pfc_and_ecn_flags():
    payload = _network_payload(
        role="roce-v2",
        rdma={
            "transport": "RoCEv2",
            "gid_index": 3,
            "pfc_enabled": "false",
            "pfc_priority": 3,
            "ecn_enabled": True,
        },
    )
    with pytest.raises(InfraNetworkError) as error:
        _network(payload, 0)
    assert error.value.args[0] == "INFRA_NETWORK_ROCE_V2_LOSSLESS_CONFIG_INVALID"


def test_ovs_dpdk_requires_valid_bridge_hugepages_and_cpu_set():
    network = _network(
        _network_payload(
            role="ovs-dpdk",
            data_plane="dpdk",
            cidr=None,
            ip_pools=[],
            ovs_dpdk={
                "bridge_name": "br-dpdk",
                "hugepages_1g": 2,
                "cpu_cores": "2-5,10-13",
            },
        ),
        0,
    )
    assert network["driver_binding"] == "vfio-pci"
    assert network["ovs_dpdk"]["hugepages_1g"] == 2


def test_ovs_dpdk_rejects_zero_hugepages():
    with pytest.raises(InfraNetworkError) as error:
        _network(
            _network_payload(
                role="ovs-dpdk",
                data_plane="dpdk",
                cidr=None,
                ip_pools=[],
                ovs_dpdk={
                    "bridge_name": "br-dpdk",
                    "hugepages_1g": 0,
                    "cpu_cores": "2-5",
                },
            ),
            0,
        )
    assert error.value.args[0] == "INFRA_NETWORK_OVS_DPDK_HUGEPAGES_INVALID"


def test_ovs_dpdk_vlan_is_applied_as_an_ovs_port_tag():
    network = _network(
        _network_payload(
            role="ovs-dpdk",
            data_plane="dpdk",
            cidr=None,
            ip_pools=[],
            vlan=201,
            mtu=9000,
            ovs_dpdk={
                "bridge_name": "br-dpdk",
                "hugepages_1g": 2,
                "cpu_cores": "2-5",
            },
        ),
        0,
    )
    assert network["vlan"] == 201
    assert network["ovs_dpdk"]["vlan_id"] == 201
    assert network["ovs_dpdk"]["mtu"] == 9000
    assert render_sriov_node_policies({"networks": [network]}) == []
    assert role_links({"networks": [network]}, "worker")["ethernets"] == []


def test_ovs_dpdk_rejects_ip_and_default_route_configuration():
    with pytest.raises(InfraNetworkError) as error:
        _network(
            _network_payload(
                role="ovs-dpdk",
                data_plane="dpdk",
                cidr="10.20.0.0/24",
                ip_pools=[],
            ),
            0,
        )
    assert error.value.args[0] == "INFRA_NETWORK_OVS_DPDK_L3_CONFIG_FORBIDDEN"


def test_data_fabric_cannot_own_the_default_route():
    with pytest.raises(InfraNetworkError) as error:
        plan_infra_networks(
            {
                "networks": [
                    {
                        "name": "control",
                        "role": "control",
                        "interface": "eno1",
                        "cidr": "10.10.0.0/24",
                        "ip_pools": [
                            {"start": "10.10.0.10", "end": "10.10.0.20"}
                        ],
                        "gateway_ipv4": "10.10.0.1",
                        "host_roles": ["control_plane", "worker", "storage"],
                    },
                    {
                        "name": "data",
                        "role": "data",
                        "interface": "ens4f0",
                        "cidr": "10.20.0.0/24",
                        "ip_pools": [
                            {"start": "10.20.0.10", "end": "10.20.0.20"}
                        ],
                        "gateway_ipv4": "10.20.0.1",
                        "default_route": True,
                        "host_roles": ["worker"],
                    },
                ]
            }
        )
    assert error.value.args[0] == "INFRA_NETWORK_DEFAULT_ROUTE_ROLE_INVALID"
