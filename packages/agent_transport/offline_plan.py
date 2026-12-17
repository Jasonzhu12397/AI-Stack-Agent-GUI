"""Operator-driven deployment plan for Agents without an AI/control plane.

The cloud control plane coordinates Agents and supplies policy decisions. It is
not required to install or configure infrastructure: an operator can hand either
Agent a local, deterministic plan and run it on the host. This module turns that
plan into the same command envelopes the Agent executes online, while keeping a
local checkpoint so a failed step can be fixed and resumed without replaying
completed work.

Errors are classified so an operator can immediately tell a network problem
from a configuration, credential, hardware or generic execution failure.
"""

from __future__ import annotations

import json
import os
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any
from uuid import uuid4

PLAN_SCHEMA = "agent.offline-plan/v1"
STATE_SCHEMA = "agent.offline-plan-state/v1"
MAX_STEPS = 512
MAX_PAYLOAD_BYTES = 8 * 1024 * 1024

# Exit codes are part of the operator contract. Automation may branch on these
# values instead of parsing free-form text.
EXIT_CODES = {
    "NETWORK": 3,
    "CONFIG": 4,
    "HARDWARE": 5,
    "PERMISSION": 6,
    "EXECUTION": 7,
}

MANUAL_ACTIONS = {
    "NETWORK": (
        "check the control URL reachability, DNS, firewall, proxy, mTLS certificate "
        "and upstream port; restore connectivity and rerun the same plan"
    ),
    "CONFIG": (
        "inspect the plan fields, Kubernetes/Ironic configuration, file paths and "
        "release lock versions; correct them before rerunning"
    ),
    "HARDWARE": (
        "inspect BMC/Redfish or IPMI reachability, power state, PXE network, disk, "
        "and /dev/kvm or virtualization flags on the host"
    ),
    "PERMISSION": (
        "inspect RBAC, credentials, certificate identity and token scope; fix the "
        "authorization before rerunning"
    ),
    "EXECUTION": (
        "read error_code and detail, fix the reported condition, then rerun; "
        "completed steps are not repeated"
    ),
}

_NETWORK_MARKERS = (
    "NETWORK",
    "TIMEOUT",
    "TIMED_OUT",
    "CONNECT",
    "CONNECTION",
    "DNS",
    "UNREACHABLE",
    "REFUSED",
    "HTTP",
    "TLS",
    "SOCKET",
    "NO ROUTE",
    "UNRESOLVED",
)
_CONFIG_MARKERS = (
    "CONFIG",
    "CONFIGURATION",
    "INVALID",
    "MISSING",
    "REQUIRED",
    "VALIDATION",
    "SCHEMA",
    "CHECKPOINT",
    "VERSION",
    "NOT_FOUND",
    "PATH",
    "MANIFEST",
    "FILE",
    "KUBECTL",
    "CLUSTERCTL",
    "KUBECONFIG",
    "BINARY",
    "COMMAND_NOT_FOUND",
)
_HARDWARE_MARKERS = (
    "BMC",
    "REDFISH",
    "IPMI",
    "PXE",
    "DISK",
    "KVM",
    "/DEV/KVM",
    "IOMMU",
    "HARDWARE",
)
_PERMISSION_MARKERS = (
    "AUTH",
    "PERMISSION",
    "RBAC",
    "FORBIDDEN",
    "UNAUTHORIZED",
    "TOKEN",
    "CERTIFICATE",
    "CREDENTIAL",
)


class OfflinePlanError(ValueError):
    def __init__(self, category: str, code: str, detail: str) -> None:
        super().__init__(code)
        self.category = category
        self.code = code
        self.detail = detail


def classify_error_code(error_code: str, detail: str = "") -> str:
    """Classify an Agent outcome into an operator-actionable category."""
    signal = f"{error_code} {detail}".upper()
    for category, markers in (
        ("PERMISSION", _PERMISSION_MARKERS),
        ("NETWORK", _NETWORK_MARKERS),
        ("HARDWARE", _HARDWARE_MARKERS),
        ("CONFIG", _CONFIG_MARKERS),
    ):
        if any(marker in signal for marker in markers):
            return category
    return "EXECUTION"


def _classify_exception(exc: BaseException) -> str:
    if isinstance(exc, (TimeoutError, ConnectionError, OSError)):
        return "NETWORK"
    if isinstance(exc, (ValueError, KeyError, TypeError, AttributeError)):
        return "CONFIG"
    if isinstance(exc, PermissionError):
        return "PERMISSION"
    return classify_error_code(type(exc).__name__, str(exc))


def _load_json(path: Path, category: str, code: str) -> dict[str, Any]:
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise OfflinePlanError(category, code, f"{path} does not exist") from exc
    except (OSError, ValueError) as exc:
        raise OfflinePlanError(category, code, f"{path} is not valid JSON: {exc}") from exc
    if not isinstance(document, dict):
        raise OfflinePlanError(category, code, "top-level document must be an object")
    return document


def _state_path(plan_path: Path) -> Path:
    configured = os.environ.get("AGENT_OFFLINE_STATE")
    if configured:
        return Path(configured)
    return plan_path.with_suffix(plan_path.suffix + ".state.json")


def _read_state(path: Path, deployment_id: str) -> dict[str, Any]:
    if not path.exists():
        return {
            "schema_version": STATE_SCHEMA,
            "deployment_id": deployment_id,
            "completed_steps": 0,
            "phase": "OFFLINE_PLAN_START",
            "sequence": 0,
            "updated_at": None,
        }
    document = _load_json(path, "CONFIG", "OFFLINE_STATE_INVALID")
    if document.get("schema_version") != STATE_SCHEMA:
        raise OfflinePlanError("CONFIG", "OFFLINE_STATE_SCHEMA_INVALID", "unsupported state schema")
    if document.get("deployment_id") != deployment_id:
        raise OfflinePlanError(
            "CONFIG",
            "OFFLINE_STATE_DEPLOYMENT_MISMATCH",
            "state file belongs to a different deployment",
        )
    return document


def _write_state(path: Path, state: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(state, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def load_offline_plan(path: str, role: str) -> dict[str, Any]:
    plan_path = Path(path)
    plan = _load_json(plan_path, "CONFIG", "OFFLINE_PLAN_NOT_FOUND")
    if plan.get("schema_version") != PLAN_SCHEMA:
        raise OfflinePlanError("CONFIG", "OFFLINE_PLAN_SCHEMA_INVALID", PLAN_SCHEMA)
    deployment_id = plan.get("deployment_id")
    if not isinstance(deployment_id, str) or not deployment_id.strip():
        raise OfflinePlanError("CONFIG", "OFFLINE_PLAN_DEPLOYMENT_ID_REQUIRED", "deployment_id")
    steps = plan.get("steps")
    if not isinstance(steps, list) or not steps or len(steps) > MAX_STEPS:
        raise OfflinePlanError("CONFIG", "OFFLINE_PLAN_STEPS_INVALID", "1..512 steps required")
    allowed_roles = plan.get("roles")
    if allowed_roles is not None and (
        not isinstance(allowed_roles, list) or role not in allowed_roles
    ):
        raise OfflinePlanError("CONFIG", "OFFLINE_PLAN_ROLE_NOT_ALLOWED", role)
    for index, step in enumerate(steps):
        if not isinstance(step, dict):
            raise OfflinePlanError("CONFIG", "OFFLINE_PLAN_STEP_INVALID", str(index))
        action = step.get("action")
        if not isinstance(action, str) or not action:
            raise OfflinePlanError("CONFIG", "OFFLINE_PLAN_ACTION_REQUIRED", str(index))
        payload = step.get("payload", {})
        if not isinstance(payload, dict):
            raise OfflinePlanError("CONFIG", "OFFLINE_PLAN_PAYLOAD_INVALID", str(index))
        encoded = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        if len(encoded) > MAX_PAYLOAD_BYTES:
            raise OfflinePlanError("CONFIG", "OFFLINE_PLAN_PAYLOAD_TOO_LARGE", str(index))
    plan["_path"] = str(plan_path)
    return plan


def run_offline_plan(
    plan: dict[str, Any],
    role: str,
    execute: Callable[[dict[str, Any], Any], dict[str, Any]],
    *,
    state_path: Path | None = None,
) -> dict[str, Any]:
    """Execute a plan in order and stop at the first failed step.

    ``execute`` is the Agent's normal action dispatcher. No AgentControlClient,
    lease or LLM is involved. The return value is a machine-readable summary.
    """
    deployment_id = str(plan["deployment_id"])
    steps = plan["steps"]
    path = state_path or _state_path(Path(plan["_path"]))
    state = _read_state(path, deployment_id)
    completed = int(state.get("completed_steps", 0))
    if completed < 0 or completed > len(steps):
        raise OfflinePlanError("CONFIG", "OFFLINE_STATE_STEP_OUT_OF_RANGE", str(completed))
    started = time.time()
    executed = 0
    for index in range(completed, len(steps)):
        step = steps[index]
        action = str(step["action"])
        checkpoint = {
            "phase": str(step.get("checkpoint_phase", state.get("phase", "OFFLINE_PLAN_START"))),
            "sequence": int(state.get("sequence", 0)),
        }
        command = {
            "schema_version": "v1",
            "command_id": f"offline-{uuid4()}",
            "deployment_id": deployment_id,
            "required_role": role,
            "action": action,
            "payload": step.get("payload", {}),
            "deployment_checkpoint": checkpoint,
        }
        try:
            outcome = execute(command, None)
        except BaseException as exc:  # The dispatcher normally converts errors to outcomes.
            category = _classify_exception(exc)
            detail = f"{type(exc).__name__}: {exc}"
            raise OfflinePlanError(category, "OFFLINE_UNHANDLED_EXCEPTION", detail) from exc
        executed += 1
        if not isinstance(outcome, dict):
            raise OfflinePlanError(
                "EXECUTION", "OFFLINE_OUTCOME_INVALID", "dispatcher returned non-object"
            )
        status = outcome.get("status")
        if status != "succeeded":
            error_code = str(outcome.get("error_code") or "OFFLINE_STEP_FAILED")
            detail = json.dumps(outcome.get("output", {}), sort_keys=True, default=str)
            category = classify_error_code(error_code, detail)
            raise OfflinePlanError(category, error_code, detail[:1200])
        state.update(
            {
                "completed_steps": index + 1,
                "phase": str(step.get("next_phase", checkpoint["phase"])),
                "sequence": checkpoint["sequence"] + 1,
                "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            }
        )
        _write_state(path, state)
    return {
        "schema_version": "agent.offline-plan-result/v1",
        "deployment_id": deployment_id,
        "state_path": str(path),
        "completed_steps": len(steps),
        "total_steps": len(steps),
        "executed_this_run": executed,
        "duration_seconds": round(time.time() - started, 3),
        "status": "SUCCEEDED_WITHOUT_CONTROL_PLANE",
    }


def emit_failure(error: OfflinePlanError) -> int:
    payload = {
        "event": "OFFLINE_DEPLOYMENT_FAILED",
        "error_category": error.category,
        "error_code": error.code,
        "detail": error.detail,
        "manual_action": MANUAL_ACTIONS[error.category],
        "ai_required": False,
        "resume_command": "rerun the same offline plan; completed steps are skipped",
    }
    print(json.dumps(payload, ensure_ascii=False), flush=True)
    return EXIT_CODES[error.category]
