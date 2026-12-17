from __future__ import annotations

import json
from pathlib import Path

import pytest

from packages.agent_transport.offline_plan import (
    EXIT_CODES,
    OfflinePlanError,
    classify_error_code,
    emit_failure,
    load_offline_plan,
    run_offline_plan,
)


def _write_plan(path: Path, steps: list[dict]) -> Path:
    path.write_text(
        json.dumps(
            {
                "schema_version": "agent.offline-plan/v1",
                "deployment_id": "offline-test",
                "roles": ["eph", "target"],
                "steps": steps,
            }
        ),
        encoding="utf-8",
    )
    return path


def _dispatcher(seen: list[str], failure: dict | None = None):
    def execute(command: dict, _lease):
        seen.append(command["action"])
        if failure and command["action"] == failure["action"]:
            return failure["outcome"]
        return {
            "status": "succeeded",
            "error_code": None,
            "output": {"action": command["action"]},
            "side_effects": False,
        }

    return execute


def test_offline_plan_runs_without_control_client_and_resumes(tmp_path):
    plan = _write_plan(
        tmp_path / "plan.json",
        [
            {"action": "eph.preflight", "payload": {}, "next_phase": "PREFLIGHT_OK"},
            {"action": "eph.bootstrap", "payload": {}},
        ],
    )
    state = tmp_path / "state.json"
    seen: list[str] = []
    result = run_offline_plan(
        load_offline_plan(str(plan), "eph"),
        "eph",
        _dispatcher(seen),
        state_path=state,
    )
    assert result["status"] == "SUCCEEDED_WITHOUT_CONTROL_PLANE"
    assert seen == ["eph.preflight", "eph.bootstrap"]
    persisted = json.loads(state.read_text())
    assert persisted["completed_steps"] == 2
    assert persisted["phase"] == "PREFLIGHT_OK"

    # A rerun must not replay completed steps.
    seen.clear()
    rerun = run_offline_plan(
        load_offline_plan(str(plan), "eph"),
        "eph",
        _dispatcher(seen),
        state_path=state,
    )
    assert seen == []
    assert rerun["executed_this_run"] == 0


def test_offline_plan_stops_on_network_error_and_keeps_checkpoint(tmp_path):
    plan = _write_plan(
        tmp_path / "plan.json",
        [
            {"action": "eph.preflight", "payload": {}},
            {"action": "eph.ironic.enroll", "payload": {}},
            {"action": "eph.bootstrap", "payload": {}},
        ],
    )
    state = tmp_path / "state.json"
    seen: list[str] = []
    failure = {
        "action": "eph.ironic.enroll",
        "outcome": {
            "status": "failed",
            "error_code": "IRONIC_NETWORK_TIMEOUT",
            "output": {"endpoint": "10.240.10.20"},
            "side_effects": False,
        },
    }
    with pytest.raises(OfflinePlanError) as raised:
        run_offline_plan(
            load_offline_plan(str(plan), "eph"),
            "eph",
            _dispatcher(seen, failure),
            state_path=state,
        )
    assert raised.value.category == "NETWORK"
    assert seen == ["eph.preflight", "eph.ironic.enroll"]
    assert json.loads(state.read_text())["completed_steps"] == 1


def test_offline_plan_classifies_config_and_emits_manual_action(tmp_path, capsys):
    error = OfflinePlanError("CONFIG", "OFFLINE_PLAN_PAYLOAD_INVALID", "step 2 payload")
    assert emit_failure(error) == EXIT_CODES["CONFIG"]
    payload = json.loads(capsys.readouterr().out)
    assert payload["error_category"] == "CONFIG"
    assert payload["ai_required"] is False
    assert "configuration" in payload["manual_action"]

    assert classify_error_code("TLS_CERTIFICATE_INVALID") in {"NETWORK", "PERMISSION"}
    assert classify_error_code("KUBECONFIG_PATH_MISSING") == "CONFIG"
    assert classify_error_code("BMC_POWER_STATE_UNKNOWN") == "HARDWARE"


def test_offline_plan_classifies_permission_exception(tmp_path):
    plan = _write_plan(tmp_path / "plan.json", [{"action": "target.kubevirt.deploy"}])

    def execute(_command: dict, _lease):
        raise PermissionError("kubeconfig is not readable")

    with pytest.raises(OfflinePlanError) as raised:
        run_offline_plan(
            load_offline_plan(str(plan), "target"),
            "target",
            execute,
            state_path=tmp_path / "state.json",
        )
    assert raised.value.category == "PERMISSION"
    assert raised.value.code == "OFFLINE_UNHANDLED_EXCEPTION"


def test_offline_plan_rejects_role_mismatch(tmp_path):
    plan = _write_plan(tmp_path / "plan.json", [{"action": "eph.preflight"}])
    document = json.loads(plan.read_text())
    document["roles"] = ["eph"]
    plan.write_text(json.dumps(document))
    with pytest.raises(OfflinePlanError) as raised:
        load_offline_plan(str(plan), "target")
    assert raised.value.code == "OFFLINE_PLAN_ROLE_NOT_ALLOWED"
