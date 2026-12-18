"""Fixed physical bond bindings for the isolated data fabrics."""

from __future__ import annotations

import pytest

from packages.agent_contracts.network_fabric import (
    NetworkFabricError,
    _validate_fixed_bond_bindings,
)


def _planes(*, external="bond-data", dpdk="bond-dpdk", roce="bond-roce", service="bond-data"):
    return {
        "external_data": {"enabled": True, "interface": external},
        "ovs_dpdk": {
            "enabled": True,
            "interface": dpdk,
            "service_interface": service,
        },
        "roce_v2": {"enabled": True, "interface": roce},
    }


def test_three_fabrics_use_dedicated_fixed_bonds_and_dpdk_service_uses_data_bond():
    _validate_fixed_bond_bindings(_planes())


@pytest.mark.parametrize(
    ("planes", "error_code"),
    [
        (
            _planes(external="bond-control"),
            "NETWORK_FABRIC_PLANE_EXTERNAL_DATA_INTERFACE_MUST_BE_BOND_DATA",
        ),
        (_planes(dpdk="bond-data"), "NETWORK_FABRIC_PLANE_OVS_DPDK_INTERFACE_MUST_BE_BOND_DPDK"),
        (_planes(roce="bond-data"), "NETWORK_FABRIC_PLANE_ROCE_V2_INTERFACE_MUST_BE_BOND_ROCE"),
        (_planes(service="bond-dpdk"), "NETWORK_FABRIC_DPDK_SERVICE_INTERFACE_MUST_USE_BOND_DATA"),
        (_planes(service="bond-roce"), "NETWORK_FABRIC_DPDK_SERVICE_INTERFACE_MUST_USE_BOND_DATA"),
    ],
)
def test_invalid_physical_bond_bindings_fail_closed(planes, error_code):
    with pytest.raises(NetworkFabricError) as error:
        _validate_fixed_bond_bindings(planes)
    assert error.value.code == error_code


def test_disabled_dpdk_does_not_require_a_service_interface():
    planes = _planes()
    planes["ovs_dpdk"] = {"enabled": False}
    _validate_fixed_bond_bindings(planes)


def test_disabled_roce_does_not_require_a_roce_bond():
    planes = _planes(roce="unused-interface")
    planes["roce_v2"] = {"enabled": False}
    _validate_fixed_bond_bindings(planes)
