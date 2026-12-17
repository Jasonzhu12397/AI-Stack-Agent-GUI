from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from tools.verify_metal3_source_lock import SourceLockError, verify

ROOT = Path(__file__).resolve().parents[2]
RELEASE = ROOT / "deploy/metal3-offline/release-lock.json"
SOURCE = ROOT / "deploy/metal3-offline/source-build/metal3-sources-lock.json"


def _copy_locks(tmp_path: Path) -> tuple[Path, Path]:
    release = tmp_path / "release-lock.json"
    source = tmp_path / "source-build/metal3-sources-lock.json"
    source.parent.mkdir(parents=True)
    shutil.copy(RELEASE, release)
    shutil.copy(SOURCE, source)
    return release, source


def _edit(path: Path, change) -> None:
    document = json.loads(path.read_text())
    change(document)
    path.write_text(json.dumps(document, indent=2) + "\n")


def test_active_release_lock_and_source_lock_agree():
    result = verify(RELEASE, SOURCE)
    assert set(result["components"]) == {
        "baremetal-operator",
        "cluster-api-provider-metal3",
        "ip-address-manager",
        "ironic-image",
    }
    assert result["components"]["cluster-api-provider-metal3"]["tag"] == "v1.14.3"


def test_source_lock_rejects_stale_provider_tag(tmp_path):
    release, source = _copy_locks(tmp_path)
    _edit(
        source,
        lambda document: document["components"][1].update({"pinned_tag": "v1.8.0"}),
    )
    with pytest.raises(SourceLockError) as raised:
        verify(release, source)
    assert raised.value.code == "SOURCE_LOCK_TAG_MISMATCH"


def test_source_lock_rejects_release_lock_drift(tmp_path):
    release, source = _copy_locks(tmp_path)
    _edit(release, lambda document: document.update({"bmo_version": "v0.15.0"}))
    with pytest.raises(SourceLockError) as raised:
        verify(release, source)
    assert raised.value.code == "SOURCE_LOCK_RELEASE_SHA_MISMATCH"


def test_source_lock_requires_commit_sha(tmp_path):
    release, source = _copy_locks(tmp_path)
    _edit(
        source,
        lambda document: document["components"][2].update(
            {"pinned_commit_sha": "not-a-sha"}
        ),
    )
    with pytest.raises(SourceLockError) as raised:
        verify(release, source)
    assert raised.value.code == "SOURCE_LOCK_COMMIT_SHA_INVALID"


def test_source_lock_checks_staged_source_commit(tmp_path):
    release, source = _copy_locks(tmp_path)
    vendor = tmp_path / "vendor-src/metal3"
    for name in (
        "baremetal-operator",
        "cluster-api-provider-metal3",
        "ip-address-manager",
        "ironic-image",
    ):
        directory = vendor / name
        directory.mkdir(parents=True)
        (directory / ".pinned-commit-sha").write_text("0" * 40)
    with pytest.raises(SourceLockError) as raised:
        verify(release, source, verify_staged_sources=True, vendor_src_dir=vendor)
    assert raised.value.code == "STAGED_SOURCE_SHA_MISMATCH"
