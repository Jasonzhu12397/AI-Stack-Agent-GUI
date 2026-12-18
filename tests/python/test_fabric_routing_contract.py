import pytest

from packages.agent_contracts.fabric_routing import (
    FabricRoutingContractError,
    validate_calico_bgp,
    validate_fabric_topology,
)


def topology_payload():
    return {
        "enabled": True,
        "underlay_cidr": "10.254.0.0/16",
        "loopback_cidr": "10.255.0.0/16",
        "ibgp_mode": "spine_route_reflector",
        "devices": [
            {"id": "spine-01", "role": "spine", "loopback": "10.255.0.1/32"},
            {"id": "leaf-01", "role": "leaf", "loopback": "10.255.0.11/32"},
            {"id": "border-leaf-01", "role": "border_leaf", "loopback": "10.255.0.21/32"},
        ],
        "links": [
            {
                "id": "spine-leaf-01",
                "cidr": "10.254.0.0/31",
                "endpoints": [
                    {"device_id": "spine-01", "ip": "10.254.0.0", "interface": "Ethernet1/1"},
                    {"device_id": "leaf-01", "ip": "10.254.0.1", "interface": "Ethernet1/1"},
                ],
            },
            {
                "id": "spine-border-01",
                "cidr": "10.254.0.2/31",
                "endpoints": [
                    {"device_id": "spine-01", "ip": "10.254.0.2", "interface": "Ethernet1/2"},
                    {
                        "device_id": "border-leaf-01",
                        "ip": "10.254.0.3",
                        "interface": "Ethernet1/1",
                    },
                ],
            },
        ],
    }


def calico_payload():
    return {
        "local_asn": 64512,
        "mode": "node_mesh",
        "expected_node_names": ["control-1", "worker-1", "worker-2"],
        "nodes": [
            {
                "name": "control-1",
                "role": "control_plane",
                "router_id": "192.0.2.101",
                "transport_ip": "172.20.0.1",
            },
            {
                "name": "worker-1",
                "role": "worker",
                "router_id": "192.0.2.102",
                "transport_ip": "172.20.0.2",
            },
            {
                "name": "worker-2",
                "role": "worker",
                "router_id": "192.0.2.103",
                "transport_ip": "172.20.0.3",
            },
        ],
    }


def test_reserved_switch_address_plan_is_fixed():
    topology = validate_fabric_topology(topology_payload())
    assert topology["underlay_cidr"] == "10.254.0.0/16"
    assert topology["loopback_cidr"] == "10.255.0.0/16"
    assert topology["ibgp_mode"] == "spine_route_reflector"
    assert topology["route_reflectors"] == ["spine-01"]
    assert all(link["cidr"].endswith("/31") for link in topology["links"])


@pytest.mark.parametrize(
    ("field", "value", "code"),
    [
        ("underlay_cidr", "10.20.0.0/16", "NETWORK_FABRIC_UNDERLAY_CIDR_RESERVED"),
        ("loopback_cidr", "10.21.0.0/16", "NETWORK_FABRIC_LOOPBACK_CIDR_RESERVED"),
    ],
)
def test_non_product_ranges_are_rejected(field, value, code):
    payload = topology_payload()
    payload[field] = value
    with pytest.raises(FabricRoutingContractError) as error:
        validate_fabric_topology(payload)
    assert error.value.args[0] == code


def test_link_must_be_a_slash31_inside_the_reserved_underlay():
    payload = topology_payload()
    payload["links"][0]["cidr"] = "10.254.0.0/30"
    with pytest.raises(FabricRoutingContractError) as error:
        validate_fabric_topology(payload)
    assert error.value.args[0] == "NETWORK_FABRIC_UNDERLAY_LINK_OUTSIDE_RESERVED_RANGE"


def test_duplicate_loopback_and_endpoint_addresses_are_rejected():
    payload = topology_payload()
    payload["devices"][1]["loopback"] = "10.255.0.1/32"
    with pytest.raises(FabricRoutingContractError) as error:
        validate_fabric_topology(payload)
    assert error.value.args[0] == "NETWORK_FABRIC_LOOPBACK_DUPLICATE"

    payload = topology_payload()
    payload["links"][0]["endpoints"][1]["ip"] = "10.254.0.2"
    with pytest.raises(FabricRoutingContractError) as error:
        validate_fabric_topology(payload)
    assert error.value.args[0] == "NETWORK_FABRIC_UNDERLAY_ENDPOINT_OUTSIDE_LINK"


def test_spine_route_reflector_is_mandatory():
    payload = topology_payload()
    payload["devices"][0]["role"] = "leaf"
    with pytest.raises(FabricRoutingContractError) as error:
        validate_fabric_topology(payload)
    assert error.value.args[0] == "NETWORK_FABRIC_SPINE_ROUTE_REFLECTOR_REQUIRED"


def test_calico_is_an_independent_all_node_domain():
    calico = validate_calico_bgp(calico_payload())
    assert calico["session_class"] == "calico_ibgp"
    assert calico["local_asn"] == 64512
    assert {node["name"] for node in calico["nodes"]} == {
        "control-1",
        "worker-1",
        "worker-2",
    }


def test_calico_rejects_missing_cluster_node():
    payload = calico_payload()
    payload["nodes"].pop()
    with pytest.raises(FabricRoutingContractError) as error:
        validate_calico_bgp(payload)
    assert error.value.args[0] == "NETWORK_FABRIC_CALICO_NODE_COVERAGE_MISMATCH"


def test_calico_route_reflector_must_be_control_plane():
    payload = calico_payload()
    payload["mode"] = "route_reflector"
    payload["route_reflectors"] = ["worker-1"]
    with pytest.raises(FabricRoutingContractError) as error:
        validate_calico_bgp(payload)
    assert error.value.args[0] == "NETWORK_FABRIC_CALICO_ROUTE_REFLECTOR_REQUIRED"

def test_leaf_and_border_leaf_must_have_spine_underlay_adjacency():
    payload = topology_payload()
    payload["links"] = payload["links"][:1]
    with pytest.raises(FabricRoutingContractError) as error:
        validate_fabric_topology(payload)
    assert error.value.args[0] == "NETWORK_FABRIC_TOPOLOGY_DEVICE_ISOLATED"


def test_underlay_link_requires_both_addresses_of_its_slash31():
    payload = topology_payload()
    payload["links"][0]["endpoints"][1]["ip"] = "10.254.0.0"
    with pytest.raises(FabricRoutingContractError) as error:
        validate_fabric_topology(payload)
    assert error.value.args[0] == "NETWORK_FABRIC_UNDERLAY_ENDPOINT_DUPLICATE"


def test_underlay_interface_cannot_be_reused_by_two_links_on_same_device():
    payload = topology_payload()
    payload["links"][1]["endpoints"][0]["interface"] = "Ethernet1/1"
    with pytest.raises(FabricRoutingContractError) as error:
        validate_fabric_topology(payload)
    assert error.value.args[0] == "NETWORK_FABRIC_UNDERLAY_INTERFACE_DUPLICATE"


def test_underlay_link_must_connect_spine_to_leaf_or_border_leaf():
    payload = topology_payload()
    payload["devices"][2]["role"] = "spine"
    with pytest.raises(FabricRoutingContractError) as error:
        validate_fabric_topology(payload)
    assert error.value.args[0] == "NETWORK_FABRIC_UNDERLAY_LINK_MUST_CONNECT_SPINE_TO_LEAF"

