from __future__ import annotations

import json
import os
import stat
import tempfile
import threading
from pathlib import Path

from apps.eph_agent import main as eph_main
from apps.target_agent import eph_cleanup


def _fake_kubectl(directory: str, body: str) -> None:
    path = Path(directory) / "kubectl"
    path.write_text("#!/bin/bash\n" + body, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def test_eph_run_kubectl_enforces_output_limit_mid_stream(monkeypatch) -> None:
    with tempfile.TemporaryDirectory() as directory:
        _fake_kubectl(
            directory,
            'exec python3 -c \'import sys; sys.stdout.buffer.write(b"x" * 2000000)\'\n',
        )
        monkeypatch.setenv("PATH", f"{directory}:{os.environ['PATH']}")
        result = eph_main._run_kubectl(["get", "pods"], timeout=30, max_output_bytes=32 * 1024)
        assert result["available"] is False
        assert result["error"] == "KUBECTL_OUTPUT_LIMIT_EXCEEDED"


def test_eph_run_kubectl_cancels_on_lease_loss(monkeypatch) -> None:
    with tempfile.TemporaryDirectory() as directory:
        _fake_kubectl(directory, "sleep 10\n")
        monkeypatch.setenv("PATH", f"{directory}:{os.environ['PATH']}")
        lost = threading.Event()
        timer = threading.Timer(0.2, lost.set)
        timer.start()
        try:
            result = eph_main._run_kubectl(
                ["get", "pods"],
                timeout=30,
                max_output_bytes=4096,
                lease_lost_event=lost,
            )
        finally:
            timer.cancel()
        assert result["available"] is False
        assert result["error"] == "COMMAND_LEASE_LOST"


def test_eph_run_kubectl_preserves_nonzero_returncode_with_available_true(monkeypatch) -> None:
    with tempfile.TemporaryDirectory() as directory:
        _fake_kubectl(directory, "echo 'not found' >&2\nexit 1\n")
        monkeypatch.setenv("PATH", f"{directory}:{os.environ['PATH']}")
        result = eph_main._run_kubectl(["get", "bmh"], timeout=5, max_output_bytes=4096)
        assert result["available"] is True
        assert result["returncode"] == 1
        assert "not found" in result["stderr"]


def test_eph_cleanup_forwards_lease_lost_event_to_runner(tmp_path) -> None:
    kubeconfig = tmp_path / "source.kubeconfig"
    kubeconfig.write_text("apiVersion: v1\nkind: Config\n", encoding="utf-8")
    lost = threading.Event()
    observed_events: list[object] = []

    def runner(arguments, timeout=60, max_output_bytes=0, kubeconfig=None, lease_lost_event=None):
        observed_events.append(lease_lost_event)
        return {"available": True, "returncode": 0, "stdout": json.dumps({"items": []})}

    context = {
        "eph_pivot_attestation": {
            "source_cluster_uid": "src-uid",
            "target_cluster_uid": "dst-uid",
            "source_bmh_digest": "a" * 64,
            "target_bmh_digest": "a" * 64,
            "source_agent_id": "agent-src",
            "command_id": "cmd-1",
            "attested_at": "2026-12-01T00:00:00Z",
        }
    }
    payload = {
        "namespace": "ai-agent-system",
        "deployment_id": "dep-1",
        "confirm_source_cluster_uid": "src-uid",
        "confirm_target_cluster_uid": "dst-uid",
    }
    result = eph_cleanup.execute_eph_cleanup(
        payload,
        context,
        runner,
        lease_lost_event=lost,
        environ={"CAPI_PIVOT_SOURCE_KUBECONFIG": str(kubeconfig)},
    )
    assert result["eph_cleanup_verified"] is True
    assert observed_events
    assert all(ev is lost for ev in observed_events)
