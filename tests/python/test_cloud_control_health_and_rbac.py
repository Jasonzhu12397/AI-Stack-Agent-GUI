from __future__ import annotations

import json
from pathlib import Path

from apps.cloud_control_agent import main as cc_main
from apps.dev_agent import cli as dev_cli


def test_cloud_control_liveness_and_readiness_separation(tmp_path, monkeypatch) -> None:
    missing_root = tmp_path / "does-not-exist"
    monkeypatch.setenv("AGENT_SOFTWARE_WORKSPACE", str(missing_root))
    assert cc_main.main(["--healthcheck"]) == 0
    assert cc_main.main(["--readiness-check"]) == 1
    assert cc_main.main(["--functional-health"]) == 1

    workspace_dir = missing_root / "workspace"
    workspace_dir.mkdir(parents=True)
    (workspace_dir / "bad.json").write_text("{not-json", encoding="utf-8")
    assert cc_main.main(["--healthcheck"]) == 0
    assert cc_main.main(["--readiness-check"]) == 1

    (workspace_dir / "bad.json").unlink()
    (workspace_dir / "good.json").write_text(
        json.dumps(
            {
                "name": "bmh-sync",
                "version": "1.0.0",
                "entrypoint": "skills/bmh.py",
                "actions": ["bmh.inspect"],
            }
        ),
        encoding="utf-8",
    )
    assert cc_main.main(["--readiness-check"]) == 0
    assert cc_main.main(["--functional-health"]) == 0


def test_dev_agent_cli_blocks_unsafe_code_on_error(tmp_path) -> None:
    (tmp_path / "unsafe.py").write_text(
        "import urllib.request\n"
        "def run():\n"
        "    urllib.request.urlopen('https://example.com')\n",
        encoding="utf-8",
    )
    assert dev_cli.main(["--root", str(tmp_path), "--fail-on", "error"]) == 1
    assert dev_cli.main(["--root", str(tmp_path), "--fail-on", "none"]) == 0


def test_metal3_offline_rbac_isolates_eph_target_and_cleanup() -> None:
    manifest = Path("deploy/metal3-offline/manifests/00-namespaces-rbac.yaml").read_text(
        encoding="utf-8"
    )
    assert "metal3-offline-operator-role" not in manifest
    assert "name: metal3-eph-agent-role" in manifest
    assert "name: capm3-target-agent-role" in manifest
    assert "name: metal3-eph-cleanup-sa" in manifest
    assert "name: metal3-eph-secrets-role" in manifest
    assert "name: capm3-target-secrets-role" in manifest
