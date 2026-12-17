#!/usr/bin/env python3
"""Verify that the offline Metal3 source lock matches the active release lock.

The release lock is the single source of truth for what gets built. The source
lock records the immutable Git commit for each provider tag; a build must never
silently fall back to an older tag or to a mutable branch. This checker is run
by the offline source build before any Go compiler or container build starts.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any

RELEASE_FIELD_BY_COMPONENT = {
    "baremetal-operator": "bmo_version",
    "cluster-api-provider-metal3": "metal3_capm3_version",
    "ip-address-manager": "metal3_ipam_version",
    "ironic-image": "ironic_version",
}
COMMIT_SHA = re.compile(r"^[0-9a-f]{40}$")
PLACEHOLDER_SHAS = {
    "0" * 40,
    "f" * 40,
}


class SourceLockError(ValueError):
    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(code)
        self.code = code
        self.detail = detail


def _read_json(path: Path) -> dict[str, Any]:
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise SourceLockError("SOURCE_LOCK_FILE_MISSING", str(path)) from exc
    except ValueError as exc:
        raise SourceLockError("SOURCE_LOCK_JSON_INVALID", str(path)) from exc
    if not isinstance(document, dict):
        raise SourceLockError("SOURCE_LOCK_JSON_INVALID", str(path))
    return document


def _release_sha256(path: Path) -> str:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except FileNotFoundError as exc:
        raise SourceLockError("RELEASE_LOCK_FILE_MISSING", str(path)) from exc


def verify(
    release_lock_path: Path,
    source_lock_path: Path,
    *,
    verify_staged_sources: bool = False,
    vendor_src_dir: Path | None = None,
) -> dict[str, Any]:
    release = _read_json(release_lock_path)
    source = _read_json(source_lock_path)
    if source.get("schema_version") != "metal3-offline-source-lock/v2":
        raise SourceLockError(
            "SOURCE_LOCK_SCHEMA_INVALID",
            "expected metal3-offline-source-lock/v2",
        )
    expected_release_sha = _release_sha256(release_lock_path)
    if source.get("release_lock_sha256") != expected_release_sha:
        raise SourceLockError(
            "SOURCE_LOCK_RELEASE_SHA_MISMATCH",
            f"source lock has {source.get('release_lock_sha256')!r}, "
            f"release lock is {expected_release_sha}",
        )
    components = source.get("components")
    if not isinstance(components, list) or not components:
        raise SourceLockError("SOURCE_LOCK_COMPONENTS_MISSING")

    by_name = {
        item.get("name"): item
        for item in components
        if isinstance(item, dict) and isinstance(item.get("name"), str)
    }
    checked: dict[str, dict[str, str]] = {}
    for name, release_field in RELEASE_FIELD_BY_COMPONENT.items():
        expected_tag = release.get(release_field)
        if not isinstance(expected_tag, str) or not expected_tag:
            raise SourceLockError("RELEASE_LOCK_VERSION_MISSING", release_field)
        component = by_name.get(name)
        if component is None:
            raise SourceLockError("SOURCE_LOCK_COMPONENT_MISSING", name)
        pinned_tag = component.get("pinned_tag")
        if pinned_tag != expected_tag:
            raise SourceLockError(
                "SOURCE_LOCK_TAG_MISMATCH",
                f"{name}: source lock {pinned_tag!r}, release lock {expected_tag!r}",
            )
        sha = component.get("pinned_commit_sha")
        if not isinstance(sha, str) or not COMMIT_SHA.fullmatch(sha):
            raise SourceLockError("SOURCE_LOCK_COMMIT_SHA_INVALID", name)
        if sha in PLACEHOLDER_SHAS:
            raise SourceLockError("SOURCE_LOCK_COMMIT_SHA_PLACEHOLDER", name)
        for field in ("target_image", "tarball"):
            value = component.get(field)
            if isinstance(value, str) and expected_tag not in value:
                raise SourceLockError(
                    "SOURCE_LOCK_ARTIFACT_TAG_MISMATCH",
                    f"{name} {field}={value!r} does not carry {expected_tag!r}",
                )
        checked[name] = {"tag": expected_tag, "commit_sha": sha}

        if verify_staged_sources:
            if vendor_src_dir is None:
                raise SourceLockError("SOURCE_LOCK_VENDOR_DIR_REQUIRED")
            staged = vendor_src_dir / name / ".pinned-commit-sha"
            try:
                staged_sha = staged.read_text(encoding="utf-8").strip()
            except FileNotFoundError as exc:
                raise SourceLockError(
                    "STAGED_SOURCE_MISSING", str(staged)
                ) from exc
            if staged_sha != sha:
                raise SourceLockError(
                    "STAGED_SOURCE_SHA_MISMATCH",
                    f"{name}: staged {staged_sha!r}, locked {sha!r}",
                )

    return {
        "schema_version": "metal3.source-lock-verification/v1",
        "release_lock_sha256": expected_release_sha,
        "components": checked,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--release-lock",
        type=Path,
        default=Path("deploy/metal3-offline/release-lock.json"),
    )
    parser.add_argument(
        "--source-lock",
        type=Path,
        default=Path("deploy/metal3-offline/source-build/metal3-sources-lock.json"),
    )
    parser.add_argument(
        "--vendor-src-dir",
        type=Path,
        default=None,
        help="also compare each staged .pinned-commit-sha with the source lock",
    )
    args = parser.parse_args(argv)
    try:
        result = verify(
            args.release_lock,
            args.source_lock,
            verify_staged_sources=args.vendor_src_dir is not None,
            vendor_src_dir=args.vendor_src_dir,
        )
    except SourceLockError as exc:
        print(f"[ERROR] {exc.code}: {exc.detail}", file=sys.stderr)
        return 1
    for name, item in result["components"].items():
        print(f"[OK] {name} {item['tag']} {item['commit_sha']}")
    print(
        "[OK] Source lock matches release lock "
        f"sha256={result['release_lock_sha256']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
