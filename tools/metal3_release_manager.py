#!/usr/bin/env python3
"""Discover, validate, stage, and lock upstream Metal3/CAPI releases.

The active offline release lock is never modified by discovery or planning.
A candidate bundle must be staged and verified before an operator promotes it.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import os
import re
import sys
import tarfile
import urllib.error
import urllib.request
from datetime import UTC, datetime
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = ROOT / "deploy" / "metal3-offline"
DEFAULT_STAGE = BUNDLE / "staged-releases"

CALICO_K8S_COMPATIBILITY = {"3.33": {"1.35", "1.36", "1.37"}}

REPOSITORIES = {
    "capi": "kubernetes-sigs/cluster-api",
    "capm3": "metal3-io/cluster-api-provider-metal3",
    "ipam": "metal3-io/ip-address-manager",
    "bmo": "metal3-io/baremetal-operator",
    "ironic": "metal3-io/ironic-image",
    "calico": "projectcalico/calico",
}
ASSETS = {
    "capi": {
        "core-components.yaml": "core-components.yaml",
        "bootstrap-components.yaml": "bootstrap-components.yaml",
        "control-plane-components.yaml": "control-plane-components.yaml",
        "metadata.yaml": "metadata.yaml",
        "clusterctl-linux-amd64": "clusterctl-linux-amd64",
    },
    "capm3": {
        "infrastructure-components.yaml": "infrastructure-components.yaml",
        "metadata.yaml": "metadata.yaml",
    },
    "ipam": {
        "ipam-components.yaml": "ipam-components.yaml",
        "metadata.yaml": "metadata.yaml",
    },
    "bmo": {"baremetal-operator.yaml": "baremetal-operator.yaml"},
}
SEMVER = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$")


class ReleaseError(RuntimeError):
    pass


def version_tuple(value: str) -> tuple[int, int, int]:
    match = SEMVER.fullmatch(value.strip())
    if not match:
        raise ReleaseError(f"invalid semantic version: {value}")
    return tuple(int(match.group(i)) for i in (1, 2, 3))


def version_minor(value: str) -> str:
    major, minor, _ = version_tuple(value)
    return f"{major}.{minor}"


def version_at_least(value: str, minimum: str) -> bool:
    return version_tuple(value) >= version_tuple(minimum)


def api_json(url: str) -> Any:
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "AI-Agent-Stack-Metal3-Release-Manager",
    }
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise ReleaseError(f"GitHub API request failed for {url}: {exc}") from exc


def download(url: str, destination: Path) -> str:
    destination.parent.mkdir(parents=True, exist_ok=True)
    headers = {"User-Agent": "AI-Agent-Stack-Metal3-Release-Manager"}
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token and "api.github.com" in url:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    digest = hashlib.sha256()
    try:
        with urllib.request.urlopen(request, timeout=120) as response, destination.open("wb") as output:  # noqa: E501
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
                output.write(chunk)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        destination.unlink(missing_ok=True)
        raise ReleaseError(f"download failed for {url}: {exc}") from exc
    if destination.stat().st_size == 0:
        destination.unlink(missing_ok=True)
        raise ReleaseError(f"upstream asset is empty: {url}")
    return digest.hexdigest()


def list_releases(component: str) -> list[dict[str, Any]]:
    repo = REPOSITORIES[component]
    data = api_json(f"https://api.github.com/repos/{repo}/releases?per_page=100")
    releases = []
    for item in data:
        tag = item.get("tag_name", "")
        if not SEMVER.fullmatch(tag):
            continue
        releases.append({
            "component": component,
            "repository": repo,
            "tag": tag,
            "stable": not item.get("prerelease", False) and not item.get("draft", False),
            "published_at": item.get("published_at"),
            "html_url": item.get("html_url"),
            "assets": {asset["name"]: asset["browser_download_url"] for asset in item.get("assets", [])},  # noqa: E501
            "target_commitish": item.get("target_commitish"),
        })
    return releases


def latest_stable(releases: list[dict[str, Any]], minor: str | None = None) -> dict[str, Any]:
    candidates = [r for r in releases if r["stable"] and (minor is None or version_minor(r["tag"]) == minor)]  # noqa: E501
    if not candidates:
        raise ReleaseError(f"no stable release found for minor {minor or 'any'}")
    return max(candidates, key=lambda item: version_tuple(item["tag"]))


def latest_release_for_minor(
    releases: list[dict[str, Any]], minor: str, allow_prerelease: bool
) -> dict[str, Any]:
    candidates = [
        item for item in releases
        if version_minor(item["tag"]) == minor
        and (item["stable"] or allow_prerelease)
    ]
    if not candidates:
        raise ReleaseError(f"no release found for minor {minor}")
    return max(candidates, key=lambda item: version_tuple(item["tag"]))


def find_release(releases: list[dict[str, Any]], tag: str, allow_prerelease: bool) -> dict[str, Any]:  # noqa: E501
    for release in releases:
        if release["tag"] == tag:
            if not release["stable"] and not allow_prerelease:
                raise ReleaseError(f"{tag} is a prerelease/draft; pass --allow-prerelease for evaluation only")  # noqa: E501
            return release
    raise ReleaseError(f"release {tag} was not found in upstream GitHub Releases")



class ReleaseTableParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.tables: list[list[list[str]]] = []
        self._table: list[list[str]] | None = None
        self._row: list[str] | None = None
        self._cell: list[str] | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "table":
            self._table = []
        elif tag == "tr" and self._table is not None:
            self._row = []
        elif tag in {"td", "th"} and self._row is not None:
            self._cell = []

    def handle_data(self, data: str) -> None:
        if self._cell is not None:
            self._cell.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag in {"td", "th"} and self._cell is not None and self._row is not None:
            self._row.append(" ".join(" ".join(self._cell).split()))
            self._cell = None
        elif tag == "tr" and self._row is not None and self._table is not None:
            self._table.append(self._row)
            self._row = None
        elif tag == "table" and self._table is not None:
            self.tables.append(self._table)
            self._table = None


def get_capi_k8s_matrix() -> dict[str, dict[str, str]]:
    url = "https://cluster-api.sigs.k8s.io/reference/versions"
    try:
        with urllib.request.urlopen(url, timeout=30) as response:
            document = response.read().decode("utf-8")
    except (urllib.error.URLError, TimeoutError) as exc:
        raise ReleaseError(f"cannot refresh CAPI/Kubernetes compatibility matrix from {url}: {exc}") from exc  # noqa: E501

    parser = ReleaseTableParser()
    parser.feed(document)
    matrix: dict[str, dict[str, str]] = {}
    for rows in parser.tables:
        if not rows:
            continue
        headers = rows[0]
        capi_columns: dict[int, str] = {}
        for index, header in enumerate(headers[1:], start=1):
            match = re.search(r"v(1\.\d+)", header)
            if match:
                capi_columns[index] = match.group(1)
        if not capi_columns:
            continue
        for row in rows[1:]:
            if not row:
                continue
            k8s_match = re.search(r"Kubernetes\s+v(1\.\d+)", row[0])
            if not k8s_match:
                continue
            supported: dict[str, str] = {}
            for index, capi_minor in capi_columns.items():
                if index >= len(row):
                    continue
                cell = row[index]
                if "only workload" in cell.lower() or "✓" not in cell:
                    continue
                minimum_match = re.search(r">=\s*v(\d+\.\d+\.\d+)", cell)
                supported[capi_minor] = (
                    f"v{minimum_match.group(1)}"
                    if minimum_match
                    else f"v{capi_minor}.0"
                )
            if supported:
                matrix[k8s_match.group(1)] = supported
    if not matrix:
        raise ReleaseError("CAPI compatibility matrix parser found no Kubernetes support rows")
    return matrix


def get_support_windows() -> dict[str, set[str]]:
    policy_url = "https://book.metal3.io/version_support.html"
    try:
        with urllib.request.urlopen(policy_url, timeout=30) as response:
            raw = response.read().decode("utf-8")
    except (urllib.error.URLError, TimeoutError) as exc:
        raise ReleaseError(f"cannot refresh Metal3 support policy from {policy_url}: {exc}") from exc  # noqa: E501
    plain = html.unescape(re.sub(r"<[^>]+>", " ", raw))
    plain = re.sub(r"\s+", " ", plain)

    def section(start: str, end: str) -> str:
        if start not in plain or end not in plain:
            raise ReleaseError(f"Metal3 support policy format changed around section: {start}")
        return plain.split(start, 1)[1].split(end, 1)[0]

    capm3 = set(re.findall(r"v(1\.\d+)\s+v1beta\d+\s+Supported", section("Cluster API Provider Metal3", "IP Address Manager")))  # noqa: E501
    ipam = set(re.findall(r"v(1\.\d+)\s+v1beta\d+\s+Supported", section("IP Address Manager", "Baremetal Operator")))  # noqa: E501
    bmo = set(re.findall(r"v(0\.\d+)\s+Supported", section("Baremetal Operator", "Ironic-image")))
    ironic = set(re.findall(r"v(\d+\.0)\s+Supported", section("Ironic-image", "Ironic Standalone Operator")))  # noqa: E501
    if not all((capm3, ipam, bmo, ironic)):
        raise ReleaseError("Metal3 support policy parser found an empty component support window")
    return {"capm3": capm3, "ipam": ipam, "bmo": bmo, "ironic": ironic}


def latest_in_supported_window(
    releases: list[dict[str, Any]], supported_minors: set[str]
) -> dict[str, Any]:
    candidates = [
        item for item in releases
        if item["stable"] and version_minor(item["tag"]) in supported_minors
    ]
    if not candidates:
        raise ReleaseError("no stable release found in the upstream supported window")
    return max(candidates, key=lambda item: version_tuple(item["tag"]))


def discover() -> dict[str, Any]:
    support_windows = get_support_windows()
    result = {
        "schema_version": "metal3.release-catalog/v1",
        "discovered_at": datetime.now(UTC).isoformat(),
        "policy_source": "https://book.metal3.io/version_support.html",
        "support_windows": {key: sorted(value, reverse=True) for key, value in support_windows.items()},  # noqa: E501
        "capi_kubernetes_compatibility": get_capi_k8s_matrix(),
        "components": {},
    }
    all_releases = {
        component: list_releases(component) for component in REPOSITORIES
    }
    capm3_train = version_minor(
        latest_in_supported_window(
            all_releases["capm3"], support_windows["capm3"]
        )["tag"]
    )
    for component in REPOSITORIES:
        releases = all_releases[component]
        stable = [item for item in releases if item["stable"]]
        supported_minor = support_windows.get(component)
        supported = [
            item for item in stable
            if supported_minor is None or version_minor(item["tag"]) in supported_minor
        ]
        compatible_capi = [
            item for item in stable
            if version_minor(item["tag"]) == capm3_train
        ] if component == "capi" else []
        result["components"][component] = {
            "repository": REPOSITORIES[component],
            "latest_stable": max(stable, key=lambda x: version_tuple(x["tag"]))["tag"] if stable else None,  # noqa: E501
            "latest_supported_stable": max(supported, key=lambda x: version_tuple(x["tag"]))["tag"] if supported else None,  # noqa: E501
            "latest_capm3_train_compatible_stable": (
                max(compatible_capi, key=lambda x: version_tuple(x["tag"]))["tag"]
                if compatible_capi else None
            ),
            "releases": [
                {k: item[k] for k in ("tag", "stable", "published_at", "html_url", "assets")}
                for item in sorted(releases, key=lambda x: version_tuple(x["tag"]), reverse=True)
            ],
        }
    stable_k8s = urllib.request.urlopen("https://dl.k8s.io/release/stable.txt", timeout=20).read().decode().strip()  # noqa: E501
    result["kubernetes"] = {"latest_stable": stable_k8s, "source": "https://dl.k8s.io/release/stable.txt"}  # noqa: E501
    return result


def make_plan(args: argparse.Namespace) -> dict[str, Any]:
    all_releases = {component: list_releases(component) for component in REPOSITORIES}
    support_windows = get_support_windows()
    capi_k8s_matrix = get_capi_k8s_matrix()
    capm3_default = latest_in_supported_window(
        all_releases["capm3"], support_windows["capm3"]
    )
    calico_stable = [item for item in all_releases["calico"] if item["stable"]]
    if not calico_stable:
        raise ReleaseError("no stable Calico release found")
    calico_default = max(calico_stable, key=lambda item: version_tuple(item["tag"]))
    capm3_tag = args.capm3 or capm3_default["tag"]
    capm3_minor = version_minor(capm3_tag)
    bmo_minor = f"0.{version_tuple(capm3_tag)[1]}"
    defaults = {
        "capm3": capm3_tag,
        "ipam": latest_release_for_minor(
            all_releases["ipam"], capm3_minor, args.allow_prerelease
        )["tag"],
        "bmo": latest_release_for_minor(
            all_releases["bmo"], bmo_minor, args.allow_prerelease
        )["tag"],
        "capi": latest_release_for_minor(
            all_releases["capi"], capm3_minor, args.allow_prerelease
        )["tag"],
        "ironic": latest_in_supported_window(
            all_releases["ironic"], support_windows["ironic"]
        )["tag"],
        "calico": calico_default["tag"],
    }
    selected = {key: getattr(args, key) or value for key, value in defaults.items()}
    releases = {
        key: find_release(all_releases[key], tag, args.allow_prerelease)
        for key, tag in selected.items()
    }
    k8s = args.kubernetes
    if not k8s:
        with urllib.request.urlopen("https://dl.k8s.io/release/stable.txt", timeout=20) as response:
            k8s = response.read().decode().strip()
    k8s_minor = version_minor(k8s)
    capm3_minor = version_minor(selected["capm3"])
    if capm3_minor not in support_windows["capm3"] and not args.allow_unsupported:
        raise ReleaseError(f"CAPM3 {capm3_minor} is not in the upstream supported release window")
    if version_minor(selected["ipam"]) != capm3_minor:
        raise ReleaseError("CAPM3 and IPAM must use the same release minor (upstream compatibility contract)")  # noqa: E501
    if version_minor(selected["capi"]) != capm3_minor:
        raise ReleaseError("CAPI and CAPM3 must use the matching release minor for the documented Metal3 integration")  # noqa: E501
    expected_bmo_minor = f"0.{version_tuple(selected['capm3'])[1]}"
    if version_minor(selected["bmo"]) != expected_bmo_minor:
        raise ReleaseError(f"CAPM3 {capm3_minor} requires the matching BMO release line {expected_bmo_minor}")  # noqa: E501
    if (
        version_minor(selected["ironic"]) not in support_windows["ironic"]
        and not args.allow_unsupported
    ):
        raise ReleaseError(f"Ironic {selected['ironic']} is outside the upstream supported window")
    capi_minor = version_minor(selected["capi"])
    minimum = capi_k8s_matrix.get(k8s_minor, {}).get(capi_minor)
    if minimum is None or not version_at_least(selected["capi"], minimum):
        raise ReleaseError(f"CAPI {selected['capi']} has no verified Kubernetes {k8s_minor} compatibility entry in the release policy")  # noqa: E501
    calico_supported_k8s = CALICO_K8S_COMPATIBILITY.get(
        version_minor(selected["calico"]), set()
    )
    if k8s_minor not in calico_supported_k8s and not args.allow_unsupported:
        raise ReleaseError(
            f"Calico {selected['calico']} has no verified compatibility entry "
            f"for Kubernetes {k8s_minor}"
        )
    if not args.allow_unsupported:
        for component in ("ipam", "bmo"):
            if version_minor(selected[component]) not in support_windows[component]:
                raise ReleaseError(f"{component.upper()} {selected[component]} is outside the upstream supported window")  # noqa: E501
    active_lock = json.loads((BUNDLE / "release-lock.json").read_text(encoding="utf-8"))
    binary_entries = [dict(item) for item in active_lock.get("binaries", [])]
    for binary in binary_entries:
        name = binary.get("name")
        if name in {"kubeadm", "kubelet", "kubectl"}:
            binary["version"] = k8s
            binary["transit_source"] = (
                f"https://dl.k8s.io/release/{k8s}/bin/linux/amd64/{name}"
            )
        elif name == "clusterctl":
            binary["version"] = selected["capi"]
            binary["transit_source"] = (
                f"https://github.com/kubernetes-sigs/cluster-api/releases/download/"
                f"{selected['capi']}/clusterctl-linux-amd64"
            )
        if name == "containerd":
            binary["transit_source"] = (
                f"https://github.com/containerd/containerd/releases/download/"
                f"{binary['version']}/containerd-{binary['version'].removeprefix('v')}-linux-amd64.tar.gz"
            )
            binary["archive_name"] = (
                f"containerd-{binary['version'].removeprefix('v')}-linux-amd64.tar.gz"
            )
        elif name == "runc":
            binary["transit_source"] = (
                f"https://github.com/opencontainers/runc/releases/download/"
                f"{binary['version']}/runc.amd64"
            )
        elif name == "cni-plugins":
            binary["transit_source"] = (
                f"https://github.com/containernetworking/plugins/releases/download/"
                f"{binary['version']}/cni-plugins-linux-amd64-{binary['version']}.tgz"
            )
        elif name == "crictl":
            binary["transit_source"] = (
                f"https://github.com/kubernetes-sigs/cri-tools/releases/download/"
                f"{binary['version']}/crictl-{binary['version']}-linux-amd64.tar.gz"
            )
            binary["archive_name"] = (
                f"crictl-{binary['version']}-linux-amd64.tar.gz"
            )
        binary["sha256_expected"] = ""
        binary["sha256_mode"] = "upstream-checksum-required"

    return {
        "schema_version": "metal3.release-lock-candidate/v1",
        "release_id": (
            f"metal3-k8s-{k8s}-{selected['capi']}-{selected['capm3']}"
            f"-calico-{selected['calico']}"
        ),
        "generated_at": datetime.now(UTC).isoformat(),
        "state": "CANDIDATE_NOT_STAGED",
        "kubernetes_version": k8s,
        "cluster_api_version": selected["capi"],
        "clusterctl_version": selected["capi"],
        "metal3_capm3_version": selected["capm3"],
        "ipam_version": selected["ipam"],
        "bmo_version": selected["bmo"],
        "ironic_version": selected["ironic"],
        "calico_version": selected["calico"],
        "binaries": binary_entries,
        "compatibility": {
            "status": "POLICY_VALIDATED_NOT_E2E_TESTED",
            "kubernetes_minor": k8s_minor,
            "capi_minimum_for_kubernetes": minimum,
            "capm3_ipam_release_minor_match": True,
            "capi_capm3_release_minor_match": True,
            "bmo_capm3_release_line_match": True,
            "ironic_upstream_supported": version_minor(selected["ironic"]) in support_windows["ironic"],  # noqa: E501
            "bmo_ironic_integration_test": "PENDING",
            "calico_kubernetes_supported": k8s_minor in calico_supported_k8s,
        },
        "upstream": {
            component: {
                "repository": release["repository"],
                "tag": release["tag"],
                "published_at": release["published_at"],
                "release_url": release["html_url"],
                "target_commitish": release["target_commitish"],
            }
            for component, release in releases.items()
        },
        "offline_bundle": {
            "manifests_staged": False,
            "oci_digests_pinned": False,
            "kubernetes_binaries_verified": False,
            "hardware_e2e_passed": False,
        },
    }


def stage_kubernetes_binaries(plan: dict[str, Any], stage_root: Path) -> list[dict[str, Any]]:
    """Download the node binaries used by the OS image build and pin real checksums."""
    bundle_root = stage_root.parent
    bin_dir = bundle_root / "k8s-bins"
    bin_dir.mkdir(parents=True, exist_ok=True)
    version = plan["kubernetes_version"]
    updated = []
    for entry in plan.get("binaries", []):
        name = entry["name"]
        if name not in ("kubeadm", "kubelet", "kubectl"):
            continue
        url = f"https://dl.k8s.io/release/{version}/bin/linux/amd64/{name}"
        checksum_url = url + ".sha256"
        with urllib.request.urlopen(checksum_url, timeout=120) as response:
            expected = response.read().decode("utf-8").split()[0]
        destination = bin_dir / name
        actual = download(url, destination)
        if actual != expected:
            destination.unlink(missing_ok=True)
            raise ReleaseError(
                f"Kubernetes binary checksum mismatch for {name}: "
                f"expected {expected}, got {actual}"
            )
        destination.chmod(0o755)
        entry["version"] = version
        entry["staged_path"] = str(destination.relative_to(bundle_root.parent))
        entry["sha256_mode"] = "verified-from-upstream-checksum"
        entry["sha256_expected"] = actual
        entry["transit_source"] = url
        updated.append(entry)
    clusterctl_source = (
        stage_root
        / "clusterctl-repo"
        / "providers"
        / "core-cluster-api"
        / plan["cluster_api_version"]
        / "clusterctl-linux-amd64"
    )
    clusterctl_destination = bin_dir / "clusterctl"
    clusterctl_destination.write_bytes(clusterctl_source.read_bytes())
    clusterctl_destination.chmod(0o755)
    clusterctl_sha = hashlib.sha256(clusterctl_destination.read_bytes()).hexdigest()
    for entry in plan.get("binaries", []):
        if entry["name"] == "clusterctl":
            entry["version"] = plan["cluster_api_version"]
            entry["staged_path"] = str(clusterctl_destination.relative_to(bundle_root.parent))
            entry["sha256_mode"] = "verified-from-upstream-release-asset"
            entry["sha256_expected"] = clusterctl_sha
            updated.append(entry)
    return updated


SUPPORT_BINARIES = {
    "containerd": (
        "containerd/containerd",
        "v1.7.23",
        "containerd-1.7.23-linux-amd64.tar.gz",
        "containerd-1.7.23-linux-amd64.tar.gz.sha256sum",
    ),
    "runc": ("opencontainers/runc", "v1.1.15", "runc.amd64", "runc.sha256sum"),
    "cni-plugins": (
        "containernetworking/plugins",
        "v1.6.0",
        "cni-plugins-linux-amd64-v1.6.0.tgz",
        "cni-plugins-linux-amd64-v1.6.0.tgz.sha256",
    ),
    "crictl": (
        "kubernetes-sigs/cri-tools",
        "v1.31.1",
        "crictl-v1.31.1-linux-amd64.tar.gz",
        "crictl-v1.31.1-linux-amd64.tar.gz.sha256",
    ),
}


def stage_support_binaries(plan: dict[str, Any], stage_root: Path) -> list[dict[str, Any]]:
    bundle_root = stage_root.parent
    bin_dir = bundle_root / "k8s-bins"
    updated = []
    for entry in plan.get("binaries", []):
        key = entry["name"]
        if key not in SUPPORT_BINARIES:
            continue
        repo, tag, asset_name, checksum_suffix = SUPPORT_BINARIES[key]
        release = api_json(f"https://api.github.com/repos/{repo}/releases/tags/{tag}")
        assets = {asset["name"]: asset for asset in release.get("assets", [])}
        if asset_name not in assets or checksum_suffix not in assets:
            raise ReleaseError(f"{repo} {tag} is missing {asset_name} or its checksum")
        destination = bin_dir / ("runc" if key == "runc" else asset_name)
        actual = download(assets[asset_name]["browser_download_url"], destination)
        destination.chmod(0o755)
        download(assets[checksum_suffix]["browser_download_url"], bin_dir / checksum_suffix)
        checksum_text = (bin_dir / checksum_suffix).read_text(encoding="utf-8")
        if key == "runc":
            match = re.search(r"(?m)^([0-9a-f]{64})\s+\*?runc\.amd64", checksum_text)
            if not match:
                raise ReleaseError("runc.sha256sum does not contain a runc.amd64 digest")
            expected = match.group(1)
        else:
            expected = checksum_text.split()[0]
        if actual != expected:
            destination.unlink(missing_ok=True)
            raise ReleaseError(f"checksum mismatch for {key}: expected {expected}, got {actual}")
        entry["version"] = tag
        entry["staged_path"] = str(destination.relative_to(bundle_root.parent))
        entry["sha256_mode"] = "verified-from-upstream-checksum"
        entry["sha256_expected"] = actual
        entry["transit_source"] = assets[asset_name]["browser_download_url"]
        if key == "containerd":
            with tarfile.open(destination) as archive:
                for member in archive.getmembers():
                    if member.name.startswith("bin/") and member.isfile():
                        target = bin_dir / member.name.split("/")[-1]
                        target.write_bytes(archive.extractfile(member).read())
                        target.chmod(0o755)
        elif key == "crictl":
            with tarfile.open(destination) as archive:
                for member in archive.getmembers():
                    if member.name == "crictl" and member.isfile():
                        target = bin_dir / "crictl"
                        target.write_bytes(archive.extractfile(member).read())
                        target.chmod(0o755)
        updated.append(entry)
    return updated


def stage_plan(plan_path: Path, stage_root: Path) -> dict[str, Any]:
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    component_paths = {
        "capi": f"clusterctl-repo/providers/core-cluster-api/{plan['cluster_api_version']}",
        "capm3": f"clusterctl-repo/providers/infrastructure-metal3/{plan['metal3_capm3_version']}",
        "ipam": f"clusterctl-repo/providers/ipam-metal3/{plan['ipam_version']}",
        "bmo": f"manifests/releases/bmo-{plan['bmo_version']}",
        "calico": f"manifests/calico/{plan['calico_version']}",
    }
    files: list[dict[str, str]] = []
    for component, relative_dir in component_paths.items():
        release = api_json(f"https://api.github.com/repos/{REPOSITORIES[component]}/releases/tags/{plan['upstream'][component]['tag']}")  # noqa: E501
        if component == "calico":
            target_dir = stage_root / relative_dir
            target_dir.mkdir(parents=True, exist_ok=True)
            tag = plan["calico_version"]
            operator_url = (
                f"https://raw.githubusercontent.com/projectcalico/calico/{tag}/manifests/tigera-operator.yaml"
            )
            with urllib.request.urlopen(operator_url, timeout=45) as response:
                operator_manifest = response.read().decode("utf-8")
            operator_match = re.search(r"quay.io/tigera/operator:(v[0-9.]+)", operator_manifest)
            if not operator_match:
                raise ReleaseError(f"cannot determine Tigera operator version from {operator_url}")
            plan["tigera_operator_version"] = operator_match.group(1)
            operator_manifest = operator_manifest.replace(
                "quay.io/tigera/operator:",
                "registry.metal3.local:5000/tigera/operator:",
            )
            operator_path = target_dir / "tigera-operator.yaml"
            operator_path.write_text(operator_manifest, encoding="utf-8")
            custom_template = BUNDLE / "manifests" / "calico" / "custom-resources-template.yaml"
            custom_path = target_dir / "custom-resources.yaml"
            custom_path.write_bytes(custom_template.read_bytes())
            for path, source in (
                (operator_path, operator_url),
                (custom_path, str(custom_template)),
            ):
                files.append({
                    "path": str(path.relative_to(stage_root)),
                    "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                    "source": source,
                })
            continue
        assets = {asset["name"]: asset for asset in release.get("assets", [])}
        for asset_name, output_name in ASSETS[component].items():
            if asset_name not in assets:
                raise ReleaseError(
                    f"{component} {release['tag_name']} has no required release asset {asset_name}"
                )
            asset = assets[asset_name]
            target = stage_root / relative_dir / output_name
            digest = download(asset["browser_download_url"], target)
            upstream_digest = asset.get("digest")
            if upstream_digest and upstream_digest != f"sha256:{digest}":
                target.unlink(missing_ok=True)
                raise ReleaseError(f"upstream SHA256 mismatch for {component}/{asset_name}")
            files.append({
                "path": str(target.relative_to(stage_root)),
                "sha256": digest,
                "upstream_digest": upstream_digest,
                "source": asset["browser_download_url"],
            })
        if component == "capi":
            for provider, source_name, target_name in (
                ("bootstrap-kubeadm", "bootstrap-components.yaml", "bootstrap-components.yaml"),
                ("control-plane-kubeadm", "control-plane-components.yaml", "control-plane-components.yaml"),  # noqa: E501
            ):
                provider_dir = stage_root / "clusterctl-repo" / "providers" / provider / plan["cluster_api_version"]  # noqa: E501
                provider_dir.mkdir(parents=True, exist_ok=True)
                for source_file, destination_name in (
                    (source_name, target_name),
                    ("metadata.yaml", "metadata.yaml"),
                ):
                    source = stage_root / relative_dir / source_file
                    destination = provider_dir / destination_name
                    destination.write_bytes(source.read_bytes())
                    files.append({"path": str(destination.relative_to(stage_root)), "sha256": hashlib.sha256(destination.read_bytes()).hexdigest(), "source": "copied from CAPI release asset"})  # noqa: E501
    ironic = plan["upstream"]["ironic"]
    manifest = {
        "schema_version": "metal3.staged-release-bundle/v1",
        "release_id": plan["release_id"],
        "generated_at": datetime.now(UTC).isoformat(),
        "selected_versions": {key: plan[key] for key in ("kubernetes_version", "cluster_api_version", "metal3_capm3_version", "ipam_version", "bmo_version", "ironic_version", "calico_version")},  # noqa: E501
        "files": files,
        "oci_images_pending": [
            f"quay.io/metal3-io/cluster-api-provider-metal3:{plan['metal3_capm3_version']}",
            f"quay.io/metal3-io/ip-address-manager:{plan['ipam_version']}",
            f"quay.io/metal3-io/baremetal-operator:{plan['bmo_version']}",
            f"quay.io/metal3-io/ironic:{plan['ironic_version']}",
            "quay.io/tigera/operator:"
            f"{plan.get('tigera_operator_version', 'resolve-during-stage')}",
            f"docker.io/calico/node:{plan['calico_version']}",
            f"docker.io/calico/cni:{plan['calico_version']}",
            f"docker.io/calico/kube-controllers:{plan['calico_version']}",
            f"docker.io/calico/pod2daemon-flexvol:{plan['calico_version']}",
        ],
        "ironic_upstream": ironic,
    }
    staged_binaries = stage_kubernetes_binaries(plan, stage_root)
    staged_binaries += stage_support_binaries(plan, stage_root)
    active_lock_path = stage_root.parent / "release-lock.json"
    if active_lock_path.is_file():
        active = json.loads(active_lock_path.read_text(encoding="utf-8"))
        active["binaries"] = plan["binaries"]
        active_lock_path.write_text(json.dumps(active, indent=2) + "\n", encoding="utf-8")

    manifest_path = stage_root / "staged-release-manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
    )
    plan["state"] = "CANDIDATE_MANIFESTS_STAGED"
    plan["offline_bundle"]["manifests_staged"] = True
    plan["offline_bundle"]["staged_manifest_sha256"] = hashlib.sha256(
        manifest_path.read_bytes()
    ).hexdigest()
    plan_path.write_text(json.dumps(plan, indent=2) + "\n", encoding="utf-8")
    return manifest


def verify_stage(manifest_path: Path) -> None:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    root = manifest_path.parent
    failures = []
    for item in manifest.get("files", []):
        path = root / item["path"]
        if not path.is_file() or path.stat().st_size == 0:
            failures.append(f"missing/empty: {item['path']}")
            continue
        actual = hashlib.sha256(path.read_bytes()).hexdigest()
        if actual != item["sha256"]:
            failures.append(f"checksum mismatch: {item['path']}")
    candidate_lock = manifest_path.parent / "release-lock.candidate.json"
    if candidate_lock.is_file():
        lock = json.loads(candidate_lock.read_text(encoding="utf-8"))
        expected_manifest_sha = lock.get("offline_bundle", {}).get("staged_manifest_sha256")
        actual_manifest_sha = hashlib.sha256(manifest_path.read_bytes()).hexdigest()
        if expected_manifest_sha != actual_manifest_sha:
            failures.append("candidate release lock does not match staged release manifest")
    if failures:
        raise ReleaseError("staged bundle verification failed: " + "; ".join(failures))
    print(f"Verified {len(manifest.get('files', []))} upstream release assets for {manifest['release_id']}")  # noqa: E501
    print("NOTE: OCI image digests, Kubernetes binary checksums, and hardware E2E are separate mandatory gates.")  # noqa: E501


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("discover", help="list latest upstream stable, supported, and prerelease tags")
    plan_parser = sub.add_parser("plan", help="validate a selectable version combination and write a candidate lock")  # noqa: E501
    for option in ("kubernetes", "capi", "capm3", "ipam", "bmo", "ironic", "calico"):
        plan_parser.add_argument(f"--{option}", help=f"select exact {option} release tag")
    plan_parser.add_argument("--allow-prerelease", action="store_true")
    plan_parser.add_argument("--allow-unsupported", action="store_true")
    plan_parser.add_argument("--output", type=Path, default=DEFAULT_STAGE / "release-lock.candidate.json")  # noqa: E501
    stage_parser = sub.add_parser("stage", help="download versioned upstream manifests for a candidate lock")  # noqa: E501
    stage_parser.add_argument("--plan", type=Path, default=DEFAULT_STAGE / "release-lock.candidate.json")  # noqa: E501
    stage_parser.add_argument("--output", type=Path, default=DEFAULT_STAGE)
    verify_parser = sub.add_parser("verify", help="verify staged manifest SHA256 checksums")
    verify_parser.add_argument("--manifest", type=Path, default=DEFAULT_STAGE / "staged-release-manifest.json")  # noqa: E501
    args = parser.parse_args()
    try:
        if args.command == "discover":
            result = discover()
            print(json.dumps(result, indent=2))
        elif args.command == "plan":
            result = make_plan(args)
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
            print(json.dumps(result, indent=2))
        elif args.command == "stage":
            result = stage_plan(args.plan, args.output)
            print(json.dumps(result, indent=2))
        elif args.command == "verify":
            verify_stage(args.manifest)
        return 0
    except (ReleaseError, OSError, KeyError, ValueError, json.JSONDecodeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
