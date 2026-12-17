from __future__ import annotations

import pytest

from apps.target_agent.network_plugins import NetworkStackError, plan_network_stack


def _roce_config():
    return {
        "interfaces": ["ens6f0"],
        "pci_addresses": ["0000:06:00.0"],
        "driver_binding": "mlx5_core",
        "transport": "RoCEv2",
        "gid_index": 3,
        "pfc_enabled": True,
        "pfc_priority": 3,
        "ecn_enabled": True,
    }


def test_rocev2_plugin_requires_dedicated_rdma_nic_and_lossless_settings():
    plan = plan_network_stack(
        {
            "plugins": {
                "roce_v2": {
                    "enabled": True,
                    "version": "v1.0.0",
                    "config": _roce_config(),
                }
            }
        }
    )
    roce = next(plugin for plugin in plan if plugin.name == "roce_v2")
    assert roce.enabled is True
    assert roce.role == "rdma"
    assert roce.config["driver_binding"] == "mlx5_core"
    assert roce.config["transport"] == "RoCEv2"


def test_rocev2_plugin_rejects_missing_pfc_or_ecn():
    config = _roce_config()
    config["pfc_enabled"] = False
    with pytest.raises(NetworkStackError) as error:
        plan_network_stack(
            {
                "plugins": {
                    "roce_v2": {
                        "enabled": True,
                        "version": "v1.0.0",
                        "config": config,
                    }
                }
            }
        )
    assert error.value.code == "NETWORK_STACK_ROCE_V2_LOSSLESS_CONFIG_REQUIRED"


def test_rocev2_plugin_rejects_mismatched_interface_and_pci_lists():
    config = _roce_config()
    config["pci_addresses"] = []
    with pytest.raises(NetworkStackError) as error:
        plan_network_stack(
            {
                "plugins": {
                    "roce_v2": {
                        "enabled": True,
                        "version": "v1.0.0",
                        "config": config,
                    }
                }
            }
        )
    assert error.value.code == "NETWORK_STACK_ROCE_V2_PCI_BINDING_REQUIRED"
