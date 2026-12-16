from __future__ import annotations

import base64
import json
import stat
import subprocess
from pathlib import Path
from unittest.mock import Mock

import pytest

from apps.target_agent import capi_pivot


def test_target_kubeconfig_is_loaded_from_capi_cluster_secret(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kubeconfig = b"apiVersion: v1\nkind: Config\nclusters: []\n"
    secret = {
        "data": {
            "value": base64.b64encode(kubeconfig).decode("ascii"),
        }
    }
    completed = subprocess.CompletedProcess(
        args=["kubectl"],
        returncode=0,
        stdout=json.dumps(secret),
        stderr="",
    )
    run = Mock(return_value=completed)
    target_path = tmp_path / "target-agent.kubeconfig"
    monkeypatch.setattr(capi_pivot.subprocess, "run", run)
    monkeypatch.setattr(capi_pivot, "TARGET_KUBECONFIG_PATH", target_path)
    monkeypatch.setenv("KUBECONFIG", "/run/eph/source.kubeconfig")
    monkeypatch.delenv("CAPI_PIVOT_TARGET_KUBECONFIG", raising=False)
    monkeypatch.delenv("CAPI_PIVOT_TARGET_KUBECONFIG_SECRET", raising=False)

    result = capi_pivot._ensure_target_kubeconfig({
        "cluster_name": "hybrid-telco-ai-prod",
        "namespace": "capi-system",
    })

    assert result == str(target_path)
    assert target_path.read_bytes() == kubeconfig
    assert stat.S_IMODE(target_path.stat().st_mode) == 0o600
    command = run.call_args.args[0]
    assert command[command.index("-n") + 1] == "capi-system"
    assert command[command.index("secret") + 1] == "hybrid-telco-ai-prod-kubeconfig"
    assert "--kubeconfig" in command
    assert "/run/eph/source.kubeconfig" in command


def test_target_kubeconfig_never_falls_back_to_the_source_in_cluster_api(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    run = Mock(
        return_value=subprocess.CompletedProcess(
            args=["kubectl"],
            returncode=1,
            stdout="",
            stderr="NotFound",
        )
    )
    monkeypatch.setattr(capi_pivot.subprocess, "run", run)
    monkeypatch.setenv("KUBECONFIG", "/run/eph/source.kubeconfig")
    monkeypatch.delenv("CAPI_PIVOT_TARGET_KUBECONFIG", raising=False)
    monkeypatch.delenv("CAPI_PIVOT_TARGET_KUBECONFIG_SECRET", raising=False)

    with pytest.raises(
        capi_pivot.CapiPivotError,
        match="CAPI_PIVOT_TARGET_KUBECONFIG_SECRET_NOT_READY",
    ):
        capi_pivot._ensure_target_kubeconfig({
            "cluster_name": "hybrid-telco-ai-prod",
            "namespace": "capi-system",
        })
