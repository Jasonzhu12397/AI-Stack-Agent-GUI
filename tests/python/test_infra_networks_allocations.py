"""Static per-host addresses and bond-name aliases in the flat network profile."""

from __future__ import annotations

import pytest

from packages.agent_contracts.infra_networks import (
    InfraNetworkError,
    plan_infra_networks,
    render_host_network_data,
)

PROFILE = {
    "networks": [
        {
            "name": "my-control",
            "role": "control",
            "cidr": "10.0.10.0/24",
            "ip_pools": [{"start": "10.0.10.10", "end": "10.0.10.30"}],
            "bond": {"name": "bond_control", "interfaces": ["eno1", "eno2"]},
            "host_roles": ["control_plane"],
            "allocations": {"node-1": {"ipv4": "10.0.10.12"}},
        },
        {
            "name": "my-data",
            "role": "data",
            "cidr": "10.0.20.0/24",
            "ip_pools": [{"start": "10.0.20.10", "end": "10.0.20.30"}],
            "host_roles": ["worker", "storage"],
        },
    ]
}


def test_bond_alias_is_canonicalized():
    plan = plan_infra_networks(PROFILE)
    assert plan["networks"][0]["bond"]["name"] == "bond-control"


def test_static_allocation_replaces_pool_claim():
    plan = plan_infra_networks(PROFILE)
    assert plan["networks"][0]["allocations"] == {"node-1": "10.0.10.12"}
    data = render_host_network_data(plan, "control_plane", "node-1")
    control = [item for item in data["networks"]["ipv4"] if item["id"] == "my-control"][0]
    assert control["ipAddress"] == "10.0.10.12"
    assert "ipAddressFromIPPool" not in control


def test_other_host_keeps_pool_claim():
    plan = plan_infra_networks(PROFILE)
    data = render_host_network_data(plan, "control_plane", "node-2")
    control = [item for item in data["networks"]["ipv4"] if item["id"] == "my-control"][0]
    assert control["ipAddressFromIPPool"] == "my-control"


def test_allocation_accepts_plain_string_form():
    profile = {**PROFILE}
    profile["networks"] = [
        {**PROFILE["networks"][0], "allocations": {"node-1": "10.0.10.13"}},
        PROFILE["networks"][1],
    ]
    plan = plan_infra_networks(profile)
    assert plan["networks"][0]["allocations"] == {"node-1": "10.0.10.13"}


@pytest.mark.parametrize(
    ("allocations", "code"),
    [
        ({"node-1": {"ipv4": "10.0.11.12"}}, "INFRA_NETWORK_ALLOCATION_OUTSIDE_CIDR"),
        ({"node-1": {"ipv4": "10.0.10.40"}}, "INFRA_NETWORK_ALLOCATION_OUTSIDE_POOL"),
        ({"Bad_Host": {"ipv4": "10.0.10.12"}}, "INFRA_NETWORK_ALLOCATIONS_INVALID"),
        ({"node-1": {"ipv4": "not-an-ip"}}, "INFRA_NETWORK_ALLOCATIONS_INVALID"),
    ],
)
def test_invalid_allocations_are_refused(allocations, code):
    profile = {**PROFILE}
    profile["networks"] = [
        {**PROFILE["networks"][0], "allocations": allocations},
        PROFILE["networks"][1],
    ]
    with pytest.raises(InfraNetworkError) as raised:
        plan_infra_networks(profile)
    assert raised.value.code == code
