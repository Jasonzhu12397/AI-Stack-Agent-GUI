"""Workspace manifest reconciler shipped with the Cloud Control Agent image.

Deployment command leases and checkpoints are owned by the Go Cloud Control
process. This Python entry point validates the software workspace manifests that
Agents consume, and supports the readiness/health probes used by deployments.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import signal
import sys
import time
from pathlib import Path
from typing import Any

from apps.cloud_control_agent.workspace import (
    WorkspaceError,
    normalize_plugin,
    normalize_skill,
    version_matches,
)

LOGGER = logging.getLogger("cloud-control-workspace")
STOP = False


def _stop(_signum: int, _frame: object) -> None:
    global STOP
    STOP = True


def _workspace() -> Path:
    return Path(os.environ.get("AGENT_SOFTWARE_WORKSPACE", "/workspace/repo"))


def _read_manifests(
    directory: Path,
) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    if not directory.is_dir():
        return [], []
    documents: list[dict[str, Any]] = []
    unreadable: list[dict[str, str]] = []
    for path in sorted(directory.glob("*.json")):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            LOGGER.warning("manifest %s is unreadable: %s", path, exc)
            unreadable.append({"source": str(path), "error": type(exc).__name__})
            continue
        if isinstance(payload, dict):
            payload["_source"] = str(path)
            documents.append(payload)
        else:
            unreadable.append({"source": str(path), "error": "MANIFEST_NOT_OBJECT"})
    return documents, unreadable


def reconcile_once(root: Path) -> dict[str, Any]:
    directory = root / "workspace"
    accepted: list[dict[str, Any]] = []
    rejected: list[dict[str, str]] = []
    documents, unreadable = _read_manifests(directory)
    for payload in documents:
        source = str(payload.get("_source", ""))
        try:
            kind = str(payload.get("kind") or "skill")
            if kind == "plugin":
                record = normalize_plugin(
                    str(payload.get("name") or ""),
                    str(payload.get("version") or ""),
                    str(payload.get("plugin_kind") or "connector"),
                )
            else:
                record = normalize_skill(
                    str(payload.get("name") or ""),
                    str(payload.get("version") or ""),
                    payload.get("manifest")
                    if isinstance(payload.get("manifest"), dict)
                    else payload,
                    payload.get("allowed_roles"),
                )
            accepted.append({"source": source, "record": record})
        except WorkspaceError as exc:
            rejected.append({"source": source, "error": str(exc)})
    return {
        "accepted": accepted,
        "rejected": rejected,
        "unreadable": unreadable,
        "root": str(root),
    }


def _reconcile_interval() -> float:
    raw = os.environ.get("RECONCILE_SECONDS", "60")
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError("RECONCILE_SECONDS_INVALID") from exc
    if not 1.0 <= value <= 3600.0:
        raise ValueError("RECONCILE_SECONDS_OUT_OF_RANGE")
    return max(10.0, min(600.0, value))


def _liveness_check() -> dict[str, Any]:
    _reconcile_interval()
    skill = normalize_skill(
        "healthcheck-probe",
        "1.0.0",
        {"entrypoint": "skills/probe.py", "actions": ["probe.ping"]},
    )
    plugin = normalize_plugin("healthcheck-plugin", "1.0.0", "connector")
    if not version_matches(skill["version"], "^1.0.0") or plugin["version"] != "1.0.0":
        raise WorkspaceError("WORKSPACE_VALIDATOR_SELF_TEST_FAILED")
    return {"service": "cloud-control-workspace", "status": "healthy", "validator_ok": True}


def _readiness_check(root: Path) -> tuple[bool, dict[str, Any]]:
    _liveness_check()
    readable = root.is_dir() and os.access(root, os.R_OK)
    if not readable:
        return False, {
            "service": "cloud-control-workspace",
            "status": "not_ready",
            "reason": "WORKSPACE_UNAVAILABLE",
            "root": str(root),
        }
    summary = reconcile_once(root)
    healthy_manifests = not summary["rejected"] and not summary["unreadable"]
    payload = {
        "service": "cloud-control-workspace",
        "status": "ready" if healthy_manifests else "not_ready",
        "root": str(root),
        "accepted_count": len(summary["accepted"]),
        "rejected_count": len(summary["rejected"]),
        "unreadable_count": len(summary["unreadable"]),
    }
    return healthy_manifests, payload


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="cloud-control-workspace")
    parser.add_argument("--readiness-check", action="store_true")
    parser.add_argument("--healthcheck", action="store_true")
    parser.add_argument("--functional-health", action="store_true")
    parser.add_argument("--reconcile-once", action="store_true")
    arguments = parser.parse_args(argv)

    root = _workspace()
    if arguments.healthcheck:
        try:
            payload = _liveness_check()
        except (WorkspaceError, ValueError) as exc:
            print(
                json.dumps(
                    {
                        "service": "cloud-control-workspace",
                        "status": "unhealthy",
                        "error": str(exc),
                    }
                )
            )
            return 1
        print(json.dumps(payload))
        return 0
    if arguments.readiness_check or arguments.functional_health:
        try:
            ok, payload = _readiness_check(root)
        except (WorkspaceError, ValueError) as exc:
            print(
                json.dumps(
                    {
                        "service": "cloud-control-workspace",
                        "status": "not_ready",
                        "error": str(exc),
                    }
                )
            )
            return 1
        print(json.dumps(payload, sort_keys=True))
        return 0 if ok else 1
    if arguments.reconcile_once:
        summary = reconcile_once(root)
        print(json.dumps(summary, indent=2, sort_keys=True))
        return 0 if not summary["rejected"] and not summary["unreadable"] else 1

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    interval = _reconcile_interval()
    LOGGER.info("workspace reconciler started root=%s", root)
    while not STOP:
        result = reconcile_once(root)
        report = Path(
            os.environ.get("WORKSPACE_REPORT_PATH", "/tmp/workspace-reconcile.json")
        )
        try:
            report.parent.mkdir(parents=True, exist_ok=True)
            report.write_text(json.dumps(result, indent=2, sort_keys=True), encoding="utf-8")
        except OSError as exc:
            LOGGER.warning("report write failed: %s", exc)
        deadline = time.monotonic() + interval
        while not STOP and time.monotonic() < deadline:
            time.sleep(0.5)
    return 0


if __name__ == "__main__":
    sys.exit(main())
