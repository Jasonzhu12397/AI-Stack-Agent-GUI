from __future__ import annotations

from apps.target_agent import main as target_main


def _command(execution_mode):
    return {
        "action": "target.network.host.reconcile",
        "deployment_id": "network-reconcile-test-001",
        "payload": {
            "execution_mode": execution_mode,
            "network_profile": {"site_name": "test"},
            "change_approval_id": "maintenance-2026-12-17-003",
        },
    }


def test_execute_host_network_command_is_blocked_when_deployment_gate_fails(monkeypatch):
    monkeypatch.setenv("TARGET_HOST_NETWORK_MUTATIONS_ENABLED", "true")
    monkeypatch.setattr(target_main.os, "geteuid", lambda: 0)
    monkeypatch.setattr(
        target_main,
        "collect_local_host_networks",
        lambda runner: {"nics": []},
    )
    monkeypatch.setattr(
        target_main,
        "reconcile_host_networks",
        lambda *args, **kwargs: {
            "deployment_gate_ready": False,
            "side_effects": True,
        },
    )

    result = target_main.execute(_command("execute"))

    assert result["status"] == "blocked"
    assert result["error_code"] == "HOST_NETWORK_DEPLOYMENT_GATE_NOT_READY"
    assert result["side_effects"] is True


def test_plan_host_network_command_returns_evidence_without_opening_gate(monkeypatch):
    monkeypatch.delenv("TARGET_HOST_NETWORK_MUTATIONS_ENABLED", raising=False)
    monkeypatch.setattr(
        target_main,
        "collect_local_host_networks",
        lambda runner: {"nics": []},
    )
    monkeypatch.setattr(
        target_main,
        "reconcile_host_networks",
        lambda *args, **kwargs: {
            "deployment_gate_ready": False,
            "side_effects": False,
        },
    )

    result = target_main.execute(_command("plan"))

    assert result["status"] == "succeeded"
    assert result["error_code"] is None
    assert result["output"]["deployment_gate_ready"] is False
    assert result["side_effects"] is False
