#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
RELEASE_LOCK="${RELEASE_LOCK:-${BUNDLE_ROOT}/staged-releases/release-lock.candidate.json}"
BIN_OUT="${BIN_OUT:-${BUNDLE_ROOT}/k8s-bins}"
CHECK_ONLY="${CHECK_ONLY:-false}"
DOWNLOAD_MODE="${DOWNLOAD_MODE:-false}"

if [[ ! -s "${RELEASE_LOCK}" ]]; then
  echo "[ERROR] Candidate Release Lock is required: ${RELEASE_LOCK}" >&2
  exit 1
fi
mkdir -p "${BIN_OUT}"

python3 - "${RELEASE_LOCK}" "${BIN_OUT}" "${BUNDLE_ROOT}/node-files" "${CHECK_ONLY}" "${DOWNLOAD_MODE}" <<'PY'
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request
from pathlib import Path, PurePosixPath
from typing import Any

lock_path, bin_dir, node_files_dir, check_only, download_mode = sys.argv[1:]
lock_file = Path(lock_path)
binary_dir = Path(bin_dir)
node_files = Path(node_files_dir)
lock = json.loads(lock_file.read_text(encoding="utf-8"))
if lock.get("schema_version") != "metal3.release-lock-candidate/v1":
    raise SystemExit("[ERROR] Binary staging requires a candidate Release Lock.")

required = {
    "kubeadm",
    "kubelet",
    "kubectl",
    "clusterctl",
    "containerd",
    "runc",
    "cni-plugins",
    "crictl",
}
entries = {item.get("name"): item for item in lock.get("binaries", [])}
missing_definitions = sorted(required - entries.keys())
if missing_definitions:
    raise SystemExit(
        "[ERROR] Candidate Release Lock is missing binary definitions: "
        + ", ".join(missing_definitions)
    )

def digest_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()

def request_bytes(url: str, limit: int = 1024 * 1024) -> bytes:
    headers = {"User-Agent": "AI-Agent-Stack-Metal3-Binary-Stager"}
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token and "api.github.com" in url:
        headers["Authorization"] = f"Bearer {token}"
        headers["Accept"] = "application/vnd.github+json"
    request = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(request, timeout=45) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise RuntimeError(f"upstream metadata exceeds size limit: {url}")
    return data

def github_asset(repo: str, tag: str, name: str) -> tuple[str, str]:
    url = f"https://api.github.com/repos/{repo}/releases/tags/{tag}"
    release = json.loads(request_bytes(url).decode("utf-8"))
    for asset in release.get("assets", []):
        if asset.get("name") == name:
            digest = asset.get("digest")
            if not isinstance(digest, str) or not digest.startswith("sha256:"):
                raise RuntimeError(f"GitHub did not publish a SHA256 digest for {repo}/{tag}/{name}")
            return asset["browser_download_url"], digest.split(":", 1)[1]
    raise RuntimeError(f"upstream release asset not found: {repo}/{tag}/{name}")

def upstream_source(item: dict[str, Any]) -> tuple[str, str]:
    name = item["name"]
    version = item["version"]
    if name in {"kubeadm", "kubelet", "kubectl"}:
        url = item["transit_source"]
        checksum = request_bytes(url + ".sha256").decode("ascii").strip()
        match = re.search(r"\b([0-9a-fA-F]{64})\b", checksum)
        if not match:
            raise RuntimeError(f"invalid Kubernetes SHA256 sidecar for {name}")
        return url, match.group(1).lower()
    if name == "clusterctl":
        return github_asset(
            "kubernetes-sigs/cluster-api",
            version,
            "clusterctl-linux-amd64",
        )
    if name == "containerd":
        return github_asset(
            "containerd/containerd",
            version,
            item["archive_name"],
        )
    if name == "runc":
        return github_asset("opencontainers/runc", version, "runc.amd64")
    if name == "cni-plugins":
        asset = f"cni-plugins-linux-amd64-{version}.tgz"
        return github_asset("containernetworking/plugins", version, asset)
    if name == "crictl":
        return github_asset(
            "kubernetes-sigs/cri-tools",
            version,
            item["archive_name"],
        )
    raise RuntimeError(f"unsupported binary definition: {name}")

def download(url: str, destination: Path) -> str:
    destination.parent.mkdir(parents=True, exist_ok=True)
    headers = {"User-Agent": "AI-Agent-Stack-Metal3-Binary-Stager"}
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token and "github.com" in url:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    digest = hashlib.sha256()
    total = 0
    try:
        with urllib.request.urlopen(request, timeout=180) as response, destination.open("wb") as output:
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > 1024 * 1024 * 1024:
                    raise RuntimeError(f"binary asset exceeds 1 GiB: {url}")
                digest.update(chunk)
                output.write(chunk)
    except Exception:
        destination.unlink(missing_ok=True)
        raise
    return digest.hexdigest()

def extract_member(archive: Path, member_name: str, destination: Path) -> None:
    with tarfile.open(archive, "r:*") as tar:
        candidates = []
        for member in tar.getmembers():
            normalized = str(PurePosixPath(member.name))
            if normalized == member_name and member.isfile():
                candidates.append(member)
        if len(candidates) != 1:
            raise RuntimeError(f"expected one regular {member_name} member in {archive.name}")
        source = tar.extractfile(candidates[0])
        if source is None:
            raise RuntimeError(f"cannot read {member_name} from {archive.name}")
        destination.parent.mkdir(parents=True, exist_ok=True)
        with source, destination.open("wb") as output:
            shutil.copyfileobj(source, output)
        destination.chmod(0o755)

def stage_one(name: str, item: dict[str, Any]) -> dict[str, Any]:
    relative = Path(item["staged_path"]).name
    destination = binary_dir / relative
    expected_staged_digest = item.get("sha256_expected", "")
    if destination.is_file() and expected_staged_digest:
        current_digest = digest_file(destination)
        if current_digest == expected_staged_digest:
            return {
                "name": name,
                "version": item["version"],
                "staged_path": relative,
                "sha256": current_digest,
                "source_sha256": item.get("source_sha256_expected", ""),
                "source": item.get("transit_source", ""),
                "status": "verified-existing",
            }
    if check_only == "true":
        raise RuntimeError(f"binary is missing or has an unexpected digest: {relative}")
    if download_mode != "true":
        raise RuntimeError(f"binary is not staged and verified: {relative}; run with DOWNLOAD_MODE=true")
    url, upstream_digest = upstream_source(item)
    with tempfile.TemporaryDirectory(prefix="metal3-binary-") as temp_dir:
        temporary = Path(temp_dir) / "asset"
        downloaded_digest = download(url, temporary)
        if downloaded_digest != upstream_digest:
            raise RuntimeError(
                f"upstream SHA256 mismatch for {name}: expected {upstream_digest}, got {downloaded_digest}"
            )
        if name == "containerd":
            extract_member(temporary, "bin/containerd", destination)
            extract_member(
                temporary,
                "bin/containerd-shim-runc-v2",
                binary_dir / "containerd-shim-runc-v2",
            )
            extract_member(temporary, "bin/ctr", binary_dir / "ctr")
        elif name == "crictl":
            extract_member(temporary, "crictl", destination)
        elif name == "cni-plugins":
            shutil.copy2(temporary, destination)
        else:
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(temporary, destination)
            destination.chmod(0o755)
    staged_digest = digest_file(destination)
    item["sha256_expected"] = staged_digest
    item["source_sha256_expected"] = upstream_digest
    item["sha256_mode"] = "upstream-release-digest-verified"
    return {
        "name": name,
        "version": item["version"],
        "staged_path": relative,
        "sha256": staged_digest,
        "source_sha256": upstream_digest,
        "source": url,
        "status": "downloaded-and-verified",
    }

if not (node_files / "SHA256SUMS").is_file():
    raise SystemExit("[ERROR] node-files/SHA256SUMS is missing.")
subprocess.run(
    ["sha256sum", "-c", "SHA256SUMS"],
    cwd=node_files,
    check=True,
    stdout=subprocess.DEVNULL,
)

results = []
try:
    for name in sorted(required):
        results.append(stage_one(name, entries[name]))
except (OSError, RuntimeError, urllib.error.URLError, TimeoutError, tarfile.TarError) as exc:
    raise SystemExit(f"[ERROR] Binary staging failed: {exc}") from exc

extra_files = ["containerd-shim-runc-v2", "ctr"]
for name in extra_files:
    path = binary_dir / name
    if not path.is_file() or not os.access(path, os.X_OK):
        raise SystemExit(f"[ERROR] containerd runtime helper is missing: {name}")

manifest = {
    "schema_version": "metal3-kubernetes-binaries/v1",
    "kubernetes_version": lock["kubernetes_version"],
    "cluster_api_version": lock["cluster_api_version"],
    "binaries": results,
    "runtime_helpers": [
        {"name": name, "sha256": digest_file(binary_dir / name)}
        for name in extra_files
    ],
}
manifest_path = binary_dir / "binary-manifest.json"
Path(manifest_path).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
for item in results:
    entries[item["name"]]["sha256_expected"] = item["sha256"]
    entries[item["name"]]["source_sha256_expected"] = item["source_sha256"]
    entries[item["name"]]["sha256_mode"] = "upstream-release-digest-verified"

lock.setdefault("offline_bundle", {})["kubernetes_binaries_verified"] = True
lock["offline_bundle"]["binary_manifest_sha256"] = digest_file(manifest_path)
lock["offline_bundle"]["binary_files_verified"] = True
Path(lock_path).write_text(json.dumps(lock, indent=2) + "\n", encoding="utf-8")

checksums = []
for path in sorted(binary_dir.iterdir()):
    if path.is_file() and path.name not in {"SHA256SUMS", "binary-manifest.json"}:
        checksums.append(f"{digest_file(path)}  {path.name}")
(binary_dir / "SHA256SUMS").write_text("\n".join(checksums) + "\n", encoding="utf-8")
print(f"[Binary-Lock][PASS] Verified {len(results)} upstream binary artifacts and {len(extra_files)} runtime helpers.")
PY
