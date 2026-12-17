#!/usr/bin/env bash
set -euo pipefail

# Metal3 Source-to-Offline-Bundle Compiler (Zero GitHub at Build & Deploy Time)
# 从本地预先镜像好的源码包 (vendor-src/metal3/*.tar.gz 或解压目录) 编译 BMO / CAPM3 / IPAM / Ironic
# 并同步编译本仓库 backend-go 的 EPH-Agent 与 Target-Agent，基于 scratch Dockerfile (--network=none) 打包全量 OCI 镜像 .tar

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
VENDOR_SRC_DIR="${VENDOR_SRC_DIR:-${REPO_ROOT}/vendor-src/metal3}"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/dist-offline/metal3-offline-build}"
LOCAL_REGISTRY="${LOCAL_REGISTRY:-registry.metal3.local:5000}"
RELEASE_LOCK_FILE="${RELEASE_LOCK_FILE:-${REPO_ROOT}/deploy/metal3-offline/release-lock.json}"
SOURCE_LOCK_FILE="${SOURCE_LOCK_FILE:-${SCRIPT_DIR}/metal3-sources-lock.json}"
readarray -t RELEASE_VALUES < <(python3 - "${RELEASE_LOCK_FILE}" <<'PY'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as stream:
    lock = json.load(stream)
for key in (
    "bmo_version",
    "metal3_capm3_version",
    "metal3_ipam_version",
    "ironic_version",
    "kubernetes_version",
    "cluster_api_version",
):
    value = lock.get(key)
    if not value:
        raise SystemExit(f"release lock is missing {key}")
    print(value)
PY
)
python3 "${REPO_ROOT}/tools/verify_metal3_source_lock.py" \
  --release-lock "${RELEASE_LOCK_FILE}" \
  --source-lock "${SOURCE_LOCK_FILE}"
BMO_VERSION="${RELEASE_VALUES[0]}"
CAPM3_VERSION="${RELEASE_VALUES[1]}"
IPAM_VERSION="${RELEASE_VALUES[2]}"
IRONIC_VERSION="${RELEASE_VALUES[3]}"
KUBERNETES_VERSION="${RELEASE_VALUES[4]}"
CAPI_VERSION="${RELEASE_VALUES[5]}"

export CGO_ENABLED=0
export GOOS=linux
export GOARCH=amd64
export GOPROXY=off
export GOFLAGS="-mod=vendor"

mkdir -p "${OUT_DIR}/bin" "${OUT_DIR}/images" "${OUT_DIR}/crds" "${OUT_DIR}/agent-ctx"

echo "================================================================="
echo "  Metal3 源码全离线编译与 OCI 镜像打包流水线 (GOPROXY=off / --network=none)"
echo "================================================================="

if [ -f "${VENDOR_SRC_DIR}/SHA256SUMS" ]; then
  echo "[Source] Verifying pre-staged vendor-src/metal3 SHA256SUMS..."
  (cd "${VENDOR_SRC_DIR}" && sha256sum -c SHA256SUMS >/dev/null)
fi

extract_if_tarball() {
  local name="$1"
  local target_dir="${VENDOR_SRC_DIR}/${name}"
  local tarball="${VENDOR_SRC_DIR}/${name}.tar.gz"
  if [ ! -d "${target_dir}" ] && [ -f "${tarball}" ]; then
    echo "[Source] Extracting local vendored source tarball: ${tarball}"
    mkdir -p "${target_dir}"
    tar -xzf "${tarball}" -C "${target_dir}" --strip-components=1
  fi
}

build_go_metal3_component() {
  local name="$1"
  local pkg="$2"
  local img="$3"
  local tar_name="$4"
  local src_dir="${VENDOR_SRC_DIR}/${name}"

  extract_if_tarball "${name}"

  if [ -d "${src_dir}" ]; then
    expected_sha="$(python3 - "${SOURCE_LOCK_FILE}" "${name}" <<'PY'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as stream:
    lock = json.load(stream)
for item in lock["components"]:
    if item.get("name") == sys.argv[2]:
        print(item.get("pinned_commit_sha", ""))
        break
PY
)"
    staged_sha="$(cat "${src_dir}/.pinned-commit-sha" 2>/dev/null || true)"
    if [ -z "${expected_sha}" ] || [ "${staged_sha}" != "${expected_sha}" ]; then
      echo "[ERROR] Staged ${name} does not match the source lock commit: staged='${staged_sha}' locked='${expected_sha}'." >&2
      exit 1
    fi
    echo "[Source] Verified ${name} commit ${staged_sha} against source lock."
    echo "[Build] Compiling ${name} from offline vendor source (${src_dir})..."
    if [ ! -d "${src_dir}/vendor" ]; then
      echo "[ERROR] Missing ${src_dir}/vendor directory; air-gapped build requires pre-vendored Go modules." >&2
      exit 1
    fi
    (
      cd "${src_dir}"
      GOPROXY=off GOFLAGS="-mod=vendor" go build -trimpath -ldflags="-s -w" -o "${OUT_DIR}/bin/${name}" "${pkg}"
    )
    if [ -d "${src_dir}/config/crd/bases" ]; then
      cp -r "${src_dir}/config/crd/bases/." "${OUT_DIR}/crds/"
    fi
    if command -v docker >/dev/null 2>&1 && [ -f "${src_dir}/Dockerfile" ]; then
      echo "[Image] Building OCI image ${img} from offline source (--network=none)..."
      docker build --network=none -t "${img}" -f "${src_dir}/Dockerfile" "${src_dir}"
      docker save -o "${OUT_DIR}/images/${tar_name}" "${img}"
    fi
  else
    echo "[ERROR] Required upstream source '${src_dir}' is not staged. Run sync-metal3-vendor-src.sh with the selected Release Lock first." >&2
    exit 1
  fi
}

# 1. Build the Python EPH/Target Agents that use the shared Control Plane inference gateway.
# Model-provider API keys remain exclusively in the Control Plane. Agent pods receive
# only their own mTLS identity and short-lived work leases.
AGENT_ASSET_DIR="${REPO_ROOT}/deploy/offline/assets"
test -s "${AGENT_ASSET_DIR}/SHA256SUMS" || {
  echo "[ERROR] Offline Python Agent assets are missing. Run prepare-python-agent-image-inputs.sh on the transit build host." >&2
  exit 1
}
(
  cd "${AGENT_ASSET_DIR}"
  sha256sum -c SHA256SUMS
)
for binary in kubectl clusterctl; do
  test -x "${AGENT_ASSET_DIR}/bin/${binary}" || {
    echo "[ERROR] Missing offline Agent runtime binary: ${AGENT_ASSET_DIR}/bin/${binary}" >&2
    exit 1
  }
done
command -v docker >/dev/null 2>&1 || {
  echo "[ERROR] Docker is required to build the Python EPH/Target Agent images." >&2
  exit 1
}
docker image inspect python:3.12-slim >/dev/null 2>&1 || {
  echo "[ERROR] python:3.12-slim base image must be preloaded before the air-gapped build." >&2
  exit 1
}
EPH_AGENT_IMAGE="${LOCAL_REGISTRY}/ai-agent-stack/eph-ai-agent-python:v2.5.0"
TARGET_AGENT_IMAGE="${LOCAL_REGISTRY}/ai-agent-stack/target-ai-agent-python:v2.5.0"
echo "[Image] Building shared-inference Python EPH Agent: ${EPH_AGENT_IMAGE}"
docker build --network=none -t "${EPH_AGENT_IMAGE}" -f "${REPO_ROOT}/deploy/offline/Dockerfile.eph-agent" "${REPO_ROOT}"
docker save -o "${OUT_DIR}/images/eph-agent-v2.5.0-python.tar" "${EPH_AGENT_IMAGE}"
echo "[Image] Building shared-inference Python Target Agent: ${TARGET_AGENT_IMAGE}"
docker build --network=none -t "${TARGET_AGENT_IMAGE}" -f "${REPO_ROOT}/deploy/offline/Dockerfile.target-agent" "${REPO_ROOT}"
docker save -o "${OUT_DIR}/images/target-agent-v2.5.0-python.tar" "${TARGET_AGENT_IMAGE}"

# 2. 编译 Metal3 核心控制器源码 (BMO + CAPM3 + IPAM)
build_go_metal3_component "baremetal-operator" "./main.go" "${LOCAL_REGISTRY}/metal3-io/baremetal-operator:${BMO_VERSION}" "baremetal-operator-${BMO_VERSION}.tar"
build_go_metal3_component "cluster-api-provider-metal3" "./main.go" "${LOCAL_REGISTRY}/metal3-io/cluster-api-provider-metal3:${CAPM3_VERSION}" "capm3-controller-${CAPM3_VERSION}.tar"
build_go_metal3_component "ip-address-manager" "./main.go" "${LOCAL_REGISTRY}/metal3-io/ip-address-manager:${IPAM_VERSION}" "ipam-controller-${IPAM_VERSION}.tar"

# 3. 本地构建 Ironic 离线镜像 (使用本地 wheel/rpm 缓存，--network=none)
extract_if_tarball "ironic-image"
if [ ! -d "${VENDOR_SRC_DIR}/ironic-image" ]; then
  echo "[ERROR] Required Ironic source is missing: ${VENDOR_SRC_DIR}/ironic-image" >&2
  exit 1
fi
echo "[Image] Building offline ironic image from ${VENDOR_SRC_DIR}/ironic-image (--network=none)..."
docker build --network=none -t "${LOCAL_REGISTRY}/metal3-io/ironic:${IRONIC_VERSION}" "${VENDOR_SRC_DIR}/ironic-image"
docker save -o "${OUT_DIR}/images/ironic-${IRONIC_VERSION}.tar" "${LOCAL_REGISTRY}/metal3-io/ironic:${IRONIC_VERSION}"

# 4. 为所有编译产出生成校验和，并可选推送至本地私有 OCI Mirror (registry.metal3.local:5000)
if [ -n "$(ls -A "${OUT_DIR}/images" 2>/dev/null || true)" ]; then
  (cd "${OUT_DIR}/images" && find . -maxdepth 1 -type f -name '*.tar' -exec sha256sum {} + | sort -k2 > SHA256SUMS)
fi

python3 - "${OUT_DIR}" "${BMO_VERSION}" "${CAPM3_VERSION}" "${IPAM_VERSION}" "${IRONIC_VERSION}" "${KUBERNETES_VERSION}" "${CAPI_VERSION}" "${SOURCE_LOCK_FILE}" <<'PY'
import hashlib
import json
import sys
from pathlib import Path

out = Path(sys.argv[1])
source_lock_path = Path(sys.argv[8])
versions = {
    "bmo": sys.argv[2],
    "capm3": sys.argv[3],
    "ipam": sys.argv[4],
    "ironic": sys.argv[5],
    "kubernetes": sys.argv[6],
    "capi": sys.argv[7],
}
images = []
for archive in sorted((out / "images").glob("*.tar")):
    images.append({
        "archive": archive.name,
        "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
    })
expected = {
    f"baremetal-operator-{versions['bmo']}.tar",
    f"capm3-controller-{versions['capm3']}.tar",
    f"ipam-controller-{versions['ipam']}.tar",
    f"ironic-{versions['ironic']}.tar",
    "eph-agent-v2.5.0-python.tar",
    "target-agent-v2.5.0-python.tar",
}
actual = {item["archive"] for item in images}
missing = sorted(expected - actual)
if missing:
    raise SystemExit("offline image build is incomplete; missing: " + ", ".join(missing))

source_lock = json.loads(source_lock_path.read_text(encoding="utf-8"))
sources = [
    {
        "name": item["name"],
        "tag": item["pinned_tag"],
        "commit_sha": item["pinned_commit_sha"],
    }
    for item in source_lock["components"]
    if item.get("pinned_commit_sha")
]
crd_dir = out / "crds"
missing_crds = sorted(
    crd
    for item in source_lock["components"]
    for crd in item.get("crds", [])
    if not any(
        f"name: {crd}" in path.read_text(encoding="utf-8", errors="ignore")
        for path in crd_dir.glob("*.yaml")
    )
)
if missing_crds:
    raise SystemExit(
        "offline source build did not emit the locked CRDs: " + ", ".join(missing_crds)
    )
release_lock_path = source_lock_path.parents[1] / "release-lock.json"
document = {
    "schema_version": "metal3-offline-image-manifest/v3",
    "release_lock_sha256": hashlib.sha256(release_lock_path.read_bytes()).hexdigest(),
    "versions": versions,
    "sources": sources,
    "images": images,
}
(out / "offline-images-manifest.json").write_text(
    json.dumps(document, indent=2) + "\n", encoding="utf-8"
)
PY

if [ "${PUSH_LOCAL_REGISTRY:-false}" = "true" ] && command -v docker >/dev/null 2>&1; then
  for img_tar in "${OUT_DIR}"/images/*.tar; do
    [ -e "${img_tar}" ] || continue
    loaded_tag="$(docker load -i "${img_tar}" | awk '/Loaded image:/ {print $3}')"
    if [ -n "${loaded_tag}" ]; then
      docker push "${loaded_tag}"
    fi
  done
fi

echo "[DONE] Offline Metal3 source build artifacts written to ${OUT_DIR}"
