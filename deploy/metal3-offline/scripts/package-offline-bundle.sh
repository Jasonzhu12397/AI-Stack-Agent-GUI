#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
METAL3_ROOT="${REPO_ROOT}/deploy/metal3-offline"
BUILD_DIR="${BUILD_DIR:-${REPO_ROOT}/dist-offline/metal3-offline-build}"
BUNDLE_DIR="${BUNDLE_DIR:-${REPO_ROOT}/dist-offline/metal3-offline-bundle}"
ARCHIVE_PATH="${ARCHIVE_PATH:-${REPO_ROOT}/dist-offline/metal3-offline-bundle.tar.gz}"
IMAGE_STAGE_DIR="${METAL3_ROOT}/images"
BIN_STAGE_DIR="${METAL3_ROOT}/k8s-bins"
CANDIDATE_LOCK="${METAL3_ROOT}/staged-releases/release-lock.candidate.json"

if [[ ! -s "${BUILD_DIR}/offline-images-manifest.json" ]]; then
  echo "[ERROR] Source-built image manifest is missing: ${BUILD_DIR}/offline-images-manifest.json" >&2
  echo "Run source-build/build-metal3-from-source.sh before packaging." >&2
  exit 1
fi
if [[ ! -d "${BUILD_DIR}/images" ]]; then
  echo "[ERROR] Source-built image archive directory is missing: ${BUILD_DIR}/images" >&2
  exit 1
fi

if [[ ! -s "${CANDIDATE_LOCK}" ]]; then
  echo "[ERROR] Staged candidate Release Lock is missing: ${CANDIDATE_LOCK}" >&2
  echo "Run metal3_release_manager.py plan and stage before packaging." >&2
  exit 1
fi
python3 - "${CANDIDATE_LOCK}" "${BIN_STAGE_DIR}" <<'PY'
import json
import sys
from pathlib import Path

lock = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
binary_dir = Path(sys.argv[2])
missing = []
for item in lock.get("binaries", []):
    staged = Path(item["staged_path"]).name
    if not (binary_dir / staged).is_file():
        missing.append(staged)
if missing:
    raise SystemExit(
        "[ERROR] Offline bundle is missing pre-baked runtime binaries: "
        + ", ".join(sorted(set(missing)))
        + ". Run download-and-verify-binaries.sh and verify all eight artifacts."
    )
PY

rm -rf "${BUNDLE_DIR}"
mkdir -p "${BUNDLE_DIR}"/{manifests,eph-live-os,cloud-init,source-build,clusterctl-repo,scripts,images,artifacts,bin,k8s-bins,node-files,target-node-os,target-os-factory}

echo "[Packager] Copying Metal3 manifests, EPH/Target OS profiles, source locks, and deployment scripts."
cp -a "${METAL3_ROOT}/manifests/." "${BUNDLE_DIR}/manifests/"
cp -a "${METAL3_ROOT}/eph-live-os/." "${BUNDLE_DIR}/eph-live-os/"
cp -a "${METAL3_ROOT}/cloud-init/." "${BUNDLE_DIR}/cloud-init/"
cp -a "${METAL3_ROOT}/source-build/." "${BUNDLE_DIR}/source-build/"
cp -a "${METAL3_ROOT}/clusterctl-repo/." "${BUNDLE_DIR}/clusterctl-repo/"
cp -a "${METAL3_ROOT}/scripts/." "${BUNDLE_DIR}/scripts/"
cp -a "${METAL3_ROOT}/k8s-bins/." "${BUNDLE_DIR}/k8s-bins/"
cp -a "${METAL3_ROOT}/node-files/." "${BUNDLE_DIR}/node-files/"
cp -a "${METAL3_ROOT}/target-node-os/." "${BUNDLE_DIR}/target-node-os/"
if [[ -d "${METAL3_ROOT}/target-os-factory" ]]; then
  cp -a "${METAL3_ROOT}/target-os-factory/." "${BUNDLE_DIR}/target-os-factory/"
fi
cp "${CANDIDATE_LOCK}" "${BUNDLE_DIR}/release-lock.json"
cp "${METAL3_ROOT}/release-catalog.json" "${BUNDLE_DIR}/release-catalog.json"
cp "${METAL3_ROOT}/README.md" "${BUNDLE_DIR}/README.md"
cp "${BUILD_DIR}/offline-images-manifest.json" "${BUNDLE_DIR}/source-built-images-manifest.json"
cp -a "${BUILD_DIR}/images/." "${BUNDLE_DIR}/images/"
if [[ -d "${IMAGE_STAGE_DIR}" ]]; then
  cp -an "${IMAGE_STAGE_DIR}/." "${BUNDLE_DIR}/images/"
fi
if [[ -d "${METAL3_ROOT}/staged-releases" ]]; then
  mkdir -p "${BUNDLE_DIR}/staged-releases"
  cp -a "${METAL3_ROOT}/staged-releases/." "${BUNDLE_DIR}/staged-releases/"
fi

python3 - "${METAL3_ROOT}/offline-images-manifest.json" "${BUNDLE_DIR}/source-built-images-manifest.json" "${BUNDLE_DIR}" "${BUNDLE_DIR}/offline-images-manifest.json" <<'PY'
import json
import sys
from pathlib import Path

base_path, built_path, bundle_path, output_path = map(Path, sys.argv[1:])
base = json.loads(base_path.read_text(encoding="utf-8"))
built = json.loads(built_path.read_text(encoding="utf-8"))
versions = built.get("versions", {})
mapping = {
    "baremetal-operator": ("bmo", "metal3-io/baremetal-operator", "baremetal-operator"),
    "cluster-api-provider-metal3": ("capm3", "metal3-io/cluster-api-provider-metal3", "capm3-controller"),
    "ip-address-manager": ("ipam", "metal3-io/ip-address-manager", "ipam-controller"),
    "ironic-all-in-one": ("ironic", "metal3-io/ironic", "ironic"),
}
for image in base.get("images", []):
    item = mapping.get(image.get("name"))
    if not item:
        continue
    key, image_path, archive_prefix = item
    version = versions.get(key)
    if not version:
        raise SystemExit(f"[ERROR] Built image manifest is missing version for {key}")
    image["image"] = f"registry.metal3.local:5000/{image_path}:{version}"
    image["tarball"] = f"images/{archive_prefix}-{version}.tar"

missing = []
for image in base.get("images", []):
    archive = bundle_path / image["tarball"]
    if not archive.is_file() or archive.stat().st_size == 0:
        missing.append(image["tarball"])
if missing:
    raise SystemExit(
        "[ERROR] Offline bundle is incomplete; required OCI archives are missing: "
        + ", ".join(missing)
    )

for binary in base.get("binaries", []):
    name = binary.get("name")
    if name in {"kubeadm", "kubelet", "kubectl"}:
        binary["version"] = versions.get("kubernetes", binary.get("version"))
    elif name == "clusterctl":
        binary["version"] = versions.get("capi", binary.get("version"))

base["images"] = base.get("images", [])
base["air_gapped_ready"] = True
base["release_lock"] = "release-lock.json"
base["source_built_image_manifest"] = "source-built-images-manifest.json"
output_path.write_text(json.dumps(base, indent=2) + "\n", encoding="utf-8")
PY

if [[ -x "${BUNDLE_DIR}/scripts/verify-offline-bundle.sh" ]]; then
  (cd "${BUNDLE_DIR}" && bash scripts/verify-offline-bundle.sh)
fi

(cd "${BUNDLE_DIR}" && find . -type f ! -name 'SHA256SUMS' -exec sha256sum {} + > SHA256SUMS)
mkdir -p "$(dirname "${ARCHIVE_PATH}")"
tar -czf "${ARCHIVE_PATH}" -C "$(dirname "${BUNDLE_DIR}")" "$(basename "${BUNDLE_DIR}")"
sha256sum "${ARCHIVE_PATH}" > "${ARCHIVE_PATH}.sha256"

echo "[Packager] Verified offline bundle ready: ${ARCHIVE_PATH}"
