#!/usr/bin/env python3
"""Fetch the exact offline assets required by the three Agent images.

This is a focused subset of ``tools/offline_images.py fetch``: it downloads only
the kubectl/clusterctl binaries and the Python wheels installed into the Agent
images. It does not require Docker or Skopeo, so it can run on a lightweight
build machine before a buildx job starts.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_MANIFEST = ROOT / "deploy" / "offline" / "images.json"
DEFAULT_ASSETS = ROOT / "deploy" / "offline" / "assets"
AGENT_BINARIES = ("kubectl", "clusterctl")
PLATFORM_ARGS = (
    "--only-binary=:all:",
    "--platform",
    "manylinux2014_x86_64",
    "--python-version",
    "3.12",
    "--implementation",
    "cp",
    "--abi",
    "cp312",
)


class AssetError(RuntimeError):
    pass


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _download(url: str, destination: Path) -> None:
    temporary = destination.with_suffix(destination.suffix + ".part")
    try:
        with urllib.request.urlopen(url, timeout=180) as response, temporary.open("wb") as output:
            shutil.copyfileobj(response, output)
        temporary.replace(destination)
    except (OSError, ValueError) as exc:
        temporary.unlink(missing_ok=True)
        raise AssetError(f"AGENT_ASSET_DOWNLOAD_FAILED: {url}") from exc


def fetch_binaries(manifest: dict, assets: Path, verify_only: bool) -> dict[str, str]:
    binary_dir = assets / "bin"
    binary_dir.mkdir(parents=True, exist_ok=True)
    result: dict[str, str] = {}
    for name in AGENT_BINARIES:
        spec = manifest["binaries"].get(name)
        if not isinstance(spec, dict):
            raise AssetError(f"AGENT_ASSET_BINARY_NOT_LOCKED: {name}")
        destination = binary_dir / name
        expected = str(spec.get("sha256") or "")
        if len(expected) != 64:
            raise AssetError(f"AGENT_ASSET_BINARY_SHA256_INVALID: {name}")
        if not verify_only and (not destination.is_file() or sha256_file(destination) != expected):
            _download(str(spec["url"]), destination)
        if not destination.is_file() or sha256_file(destination) != expected:
            raise AssetError(f"AGENT_ASSET_BINARY_HASH_MISMATCH: {name}")
        destination.chmod(0o755)
        result[name] = expected
    return result


def fetch_wheels(manifest: dict, assets: Path, verify_only: bool) -> dict[str, str]:
    wheels = assets / "wheels"
    wheels.mkdir(parents=True, exist_ok=True)
    requirements = manifest.get("python_requirements")
    if not isinstance(requirements, list) or not requirements:
        raise AssetError("AGENT_ASSET_REQUIREMENTS_MISSING")
    existing = sorted(wheels.glob("*.whl"))
    if not verify_only:
        command = [
            os.environ.get("PYTHON", sys.executable),
            "-m",
            "pip",
            "download",
            "--dest",
            str(wheels),
            *PLATFORM_ARGS,
            *requirements,
        ]
        completed = subprocess.run(command, check=False, capture_output=True, text=True)
        if completed.returncode != 0:
            raise AssetError(
                "AGENT_ASSET_WHEEL_DOWNLOAD_FAILED: " + completed.stderr.strip()[:300]
            )
    existing = sorted(wheels.glob("*.whl"))
    if not existing:
        raise AssetError("AGENT_ASSET_WHEELS_MISSING")
    return {path.name: sha256_file(path) for path in existing}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--assets-dir", type=Path, default=DEFAULT_ASSETS)
    parser.add_argument("--verify-only", action="store_true")
    arguments = parser.parse_args(argv)
    try:
        manifest = json.loads(arguments.manifest.read_text(encoding="utf-8"))
        binaries = fetch_binaries(manifest, arguments.assets_dir, arguments.verify_only)
        wheels = fetch_wheels(manifest, arguments.assets_dir, arguments.verify_only)
    except (OSError, ValueError, AssetError) as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print(
        json.dumps(
            {
                "status": "ok",
                "assets_dir": str(arguments.assets_dir),
                "binaries": binaries,
                "wheels": wheels,
            },
            indent=2,
            sort_keys=True,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
