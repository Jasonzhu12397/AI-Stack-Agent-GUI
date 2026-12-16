"""Build one arbitrary offline Pod OCI image on an Agent host with buildah."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

_NAME = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
_TAG = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$")
_DIGEST = re.compile(r"^sha256:[a-f0-9]{64}$")
_INTERNAL_REGISTRY = re.compile(
    r"^(registry\.metal3\.local:5000|127\.0\.0\.1:5000|localhost:5000)/"
)
_BLOCKED = re.compile(
    r"(github\.com|ghcr\.io|docker\.io|quay\.io|registry\.k8s\.io|git\s+clone)",
    re.I,
)


class PodOciImageBuildError(ValueError):
    def __init__(self, code: str, *, side_effects: bool = False) -> None:
        super().__init__(code)
        self.code = code
        self.side_effects = side_effects


def _require_tool(name: str) -> None:
    if shutil.which(name) is None:
        raise PodOciImageBuildError(f"POD_OCI_BUILD_TOOL_MISSING:{name}")


def validate_request(payload: dict[str, Any]) -> dict[str, Any]:
    name = str(payload.get("name") or "").strip().lower()
    if not _NAME.match(name):
        raise PodOciImageBuildError("POD_OCI_BUILD_NAME_INVALID")
    version = str(payload.get("version") or "").strip()
    if not _TAG.match(version) or version == "latest":
        raise PodOciImageBuildError("POD_OCI_BUILD_TAG_INVALID")
    arch = str(payload.get("arch") or "amd64")
    if arch != "amd64":
        raise PodOciImageBuildError("POD_OCI_BUILD_ARCH_UNSUPPORTED")
    base_image = str(payload.get("base_image") or "").strip()
    if not _INTERNAL_REGISTRY.match(base_image):
        raise PodOciImageBuildError("POD_OCI_BUILD_BASE_NOT_INTERNAL")
    if _BLOCKED.search(base_image):
        raise PodOciImageBuildError("POD_OCI_BUILD_PUBLIC_SOURCE_BLOCKED")
    dockerfile = str(payload.get("dockerfile_content") or "").strip()
    if dockerfile and _BLOCKED.search(dockerfile):
        raise PodOciImageBuildError("POD_OCI_BUILD_PUBLIC_SOURCE_BLOCKED")
    packages = payload.get("packages") if isinstance(payload.get("packages"), list) else []
    packages = [str(item).strip() for item in packages if str(item).strip()][:16]
    ports = payload.get("ports") if isinstance(payload.get("ports"), list) else []
    ports = [int(p) for p in ports if isinstance(p, int) and 0 < int(p) <= 65535][:16]
    entrypoint = str(payload.get("entrypoint") or f"/usr/local/bin/{name}").strip()
    if not entrypoint.startswith("/") or "\n" in entrypoint:
        raise PodOciImageBuildError("POD_OCI_BUILD_ENTRYPOINT_INVALID")
    output_value = str(payload.get("output_dir") or "").strip()
    if not output_value:
        raise PodOciImageBuildError("POD_OCI_BUILD_OUTPUT_DIR_REQUIRED")
    output = Path(output_value)
    if not output.is_absolute() or not str(output).startswith("/opt/"):
        raise PodOciImageBuildError("POD_OCI_BUILD_OUTPUT_DIR_INVALID")
    offline_debs = str(payload.get("offline_debs_dir") or "").strip()
    if packages and not offline_debs:
        raise PodOciImageBuildError("POD_OCI_BUILD_PACKAGES_REQUIRE_OFFLINE_DEBS")
    if offline_debs and not Path(offline_debs).is_dir():
        raise PodOciImageBuildError("POD_OCI_BUILD_OFFLINE_DEBS_MISSING")
    return {
        "name": name,
        "version": version,
        "arch": arch,
        "base_image": base_image,
        "dockerfile_content": dockerfile,
        "packages": packages,
        "ports": ports,
        "entrypoint": entrypoint,
        "output_dir": output,
        "offline_debs_dir": offline_debs,
    }


def _containerfile(request: dict[str, Any], registry: str) -> str:
    custom = request["dockerfile_content"]
    if custom:
        return custom
    lines = [
        f"# Offline Pod OCI image {request['name']} ({request['version']} · {request['arch']})",
        f"FROM {request['base_image']}",
        f'LABEL org.opencontainers.image.title="{request["name"]}"',
        f'LABEL org.opencontainers.image.version="{request["version"]}"',
        'LABEL metal3.io/airgap="true"',
    ]
    if request["packages"]:
        lines.append("COPY offline-debs /tmp/offline-debs")
        lines.append("RUN dpkg -i /tmp/offline-debs/*.deb && rm -rf /tmp/offline-debs")
    for port in request["ports"]:
        lines.append(f"EXPOSE {port}")
    lines.append(f'ENTRYPOINT ["{request["entrypoint"]}"]')
    return "\n".join(lines) + "\n"


def _run(command: list[str], cwd: Path, timeout: int = 1800) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command,
        cwd=cwd,
        check=False,
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def execute_custom_pod_oci_build(payload: dict[str, Any]) -> dict[str, Any]:
    request = validate_request(payload)
    _require_tool("buildah")
    _require_tool("skopeo")
    raw_registry = (
        payload.get("registry")
        or os.environ.get("EPH_LOCAL_REGISTRY")
        or "registry.metal3.local:5000"
    )
    registry = str(raw_registry).strip().rstrip("/")
    if not _INTERNAL_REGISTRY.match(registry + "/"):
        raise PodOciImageBuildError("POD_OCI_BUILD_REGISTRY_NOT_INTERNAL")
    source_uri = f"{registry}/telco-cnf/{request['name']}:{request['version']}"
    output_dir: Path = request["output_dir"]
    output_dir.mkdir(parents=True, exist_ok=True)
    archive = output_dir / f"{request['name']}-{request['version']}-{request['arch']}.tar"
    digest_file = output_dir / f"{request['name']}-{request['version']}.digest"
    with tempfile.TemporaryDirectory(prefix="pod-oci-") as raw_work:
        work = Path(raw_work)
        (work / "Containerfile").write_text(_containerfile(request, registry), encoding="utf-8")
        if request["packages"]:
            debs = work / "offline-debs"
            debs.mkdir()
            for item in Path(request["offline_debs_dir"]).glob("*.deb"):
                shutil.copy2(item, debs / item.name)
            if not any(debs.iterdir()):
                raise PodOciImageBuildError("POD_OCI_BUILD_OFFLINE_DEBS_EMPTY")
        built = _run(
            [
                "buildah", "bud", "--isolation", "chroot", "--network=none",
                "--arch", request["arch"], "--tag", source_uri,
                "--file", str(work / "Containerfile"), str(work),
            ],
            cwd=work,
        )
        if built.returncode != 0:
            detail = (built.stderr or built.stdout or "").strip().splitlines()
            suffix = detail[-1][:200] if detail else "buildah failed"
            raise PodOciImageBuildError(f"POD_OCI_BUILD_FAILED:{suffix}", side_effects=True)
        exported = _run(
            [
                "buildah", "push", "--digestfile", str(digest_file),
                "--format", "oci", source_uri,
                f"oci-archive:{archive}:{request['name']}:{request['version']}",
            ],
            cwd=work,
        )
        if exported.returncode != 0 or not archive.is_file() or not digest_file.is_file():
            raise PodOciImageBuildError("POD_OCI_BUILD_EXPORT_FAILED", side_effects=True)
    digest = digest_file.read_text(encoding="utf-8").strip()
    if not _DIGEST.match(digest):
        raise PodOciImageBuildError("POD_OCI_BUILD_DIGEST_INVALID", side_effects=True)
    manifest = {
        "schema_version": 1,
        "name": request["name"],
        "version": request["version"],
        "arch": request["arch"],
        "registry": registry,
        "reference": f"{source_uri}@{digest}",
        "digest": digest,
        "archive": str(archive),
        "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
        "built_at": datetime.now(UTC).isoformat(),
        "packages": request["packages"],
        "ports": request["ports"],
        "entrypoint": request["entrypoint"],
        "airgap": True,
    }
    manifest_path = output_dir / f"{request['name']}.manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return {
        "available": True,
        "image": manifest,
        "manifest_path": str(manifest_path),
        "side_effects": True,
    }
