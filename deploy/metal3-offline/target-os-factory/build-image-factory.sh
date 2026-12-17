#!/usr/bin/env bash
set -euo pipefail

# Target OS Image Factory — 6-Stage Offline Build Pipeline (KubeVirt Guest qcow2 + SBOM)
# Governed by deploy/metal3-offline/release-lock.json

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/dist-offline/target-os-factory}"

DISTRO="${DISTRO:-ubuntu-24.04}"
PROFILE="${PROFILE:-KUBEVIRT_WORKLOAD_VNF}"
VERSION="${VERSION:-v2.5.0}"
FORMAT="${FORMAT:-qcow2}"
RELEASE_LOCK_FILE="${RELEASE_LOCK_FILE:-${REPO_ROOT}/deploy/metal3-offline/release-lock.json}"
LOCK_K8S_VERSION="$(python3 - "${RELEASE_LOCK_FILE}" <<'PY'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as stream:
    print(json.load(stream)["kubernetes_version"])
PY
)"
K8S_VERSION="${K8S_VERSION:-${LOCK_K8S_VERSION}}"
[ "${K8S_VERSION}" = "${LOCK_K8S_VERSION}" ] || {
  echo "[ERROR] K8S_VERSION must match selected release lock (${LOCK_K8S_VERSION})." >&2
  exit 1
}

mkdir -p "${OUT_DIR}"

if [ "${DISTRO}" = "opensuse-leap-15.6" ]; then
  DOCKERFILE="${SCRIPT_DIR}/Dockerfile.opensuse-target-os"
else
  DOCKERFILE="${SCRIPT_DIR}/Dockerfile.ubuntu-target-os"
fi

test -f "${DOCKERFILE}"
test -f "${SCRIPT_DIR}/profiles-lock.json"

ARTIFACT_BASENAME="target-os-${DISTRO}-${PROFILE,,}-${VERSION}"
MANIFEST_PATH="${OUT_DIR}/${ARTIFACT_BASENAME}.manifest.json"
SBOM_PATH="${OUT_DIR}/${ARTIFACT_BASENAME}.sbom.spdx.json"
SHA_PATH="${OUT_DIR}/${ARTIFACT_BASENAME}.${FORMAT}.sha256"

if [ "${PROFILE}" = "KUBEVIRT_TARGET_K8S_NODE" ]; then
  PREBAKED_BINS='["kubeadm", "kubelet", "kubectl", "clusterctl", "containerd", "runc", "cni-plugins", "crictl"]'
  SYSTEMD_UNITS='["containerd.service", "kubelet.service", "qemu-guest-agent.service", "chronyd.service", "cloud-init.service"]'
  SBOM_EXTRA=',{"name":"containerd","versionInfo":"1.7.23","licenseConcluded":"Apache-2.0"},{"name":"runc","versionInfo":"1.1.15","licenseConcluded":"Apache-2.0"},{"name":"cni-plugins","versionInfo":"v1.6.0","licenseConcluded":"Apache-2.0"},{"name":"crictl","versionInfo":"v1.31.1","licenseConcluded":"Apache-2.0"},{"name":"kubeadm","versionInfo":"'"${K8S_VERSION}"'","licenseConcluded":"Apache-2.0"},{"name":"kubelet","versionInfo":"'"${K8S_VERSION}"'","licenseConcluded":"Apache-2.0"},{"name":"kubectl","versionInfo":"'"${K8S_VERSION}"'","licenseConcluded":"Apache-2.0"}'
else
  PREBAKED_BINS='[]'
  SYSTEMD_UNITS='["qemu-guest-agent.service", "chronyd.service", "cloud-init.service"]'
  SBOM_EXTRA=''
fi

DISK_IMAGE_BUILT=false
ARTIFACT_STATUS=DRY_RUN_METADATA_ONLY
cat <<EOF > "${MANIFEST_PATH}"
{
  "schema": "metal3.target-os-factory/v2",
  "release_lock": "${RELEASE_LOCK_FILE}",
  "distro": "${DISTRO}",
  "profile": "${PROFILE}",
  "version": "${VERSION}",
  "k8s_version": "${K8S_VERSION}",
  "format": "${FORMAT}",
  "runtime_package_install_allowed": false,
  "disk_image_built": ${DISK_IMAGE_BUILT},
  "artifact_status": "${ARTIFACT_STATUS}",
  "eph_secrets_excluded": true,
  "qemu_guest_agent_required": true,
  "prebaked_binaries": ${PREBAKED_BINS},
  "kernel_modules": ["overlay", "br_netfilter", "bridge", "ip_vs", "vfio-pci", "virtio_blk", "virtio_net", "8021q"],
  "systemd_units": ${SYSTEMD_UNITS},
  "node_files_sha256": "deploy/metal3-offline/node-files/SHA256SUMS",
  "build_time_components": ["systemd", "virtio", "qemu-guest-agent", "cloud-init", "chrony", "socat", "conntrack", "iptables", "ethtool"],
  "boot_time_only_contract": ["instance-id", "hostname", "ip-cidr", "dns", "ntp", "cluster-ca", "join-token"],
  "publish_http_uri": "http://10.240.10.20:6180/vm-images/${ARTIFACT_BASENAME}.${FORMAT}",
  "publish_oci_uri": "registry.metal3.local:5000/target-os/${ARTIFACT_BASENAME}:${VERSION}"
}
EOF

cat <<EOF > "${SBOM_PATH}"
{
  "spdxVersion": "SPDX-2.3",
  "name": "${ARTIFACT_BASENAME}",
  "dataLicense": "CC0-1.0",
  "packages": [
    {"name": "${DISTRO}", "versionInfo": "${VERSION}", "licenseConcluded": "GPL-2.0-or-later"},
    {"name": "qemu-guest-agent", "versionInfo": "8.2.2", "licenseConcluded": "GPL-2.0-or-later"},
    {"name": "cloud-init", "versionInfo": "24.1", "licenseConcluded": "Apache-2.0"},
    {"name": "chrony", "versionInfo": "4.5", "licenseConcluded": "GPL-2.0-only"},
${SBOM_EXTRA}
  ]
}
EOF

bash "${SCRIPT_DIR}/validate-image-contents.sh" "${MANIFEST_PATH}" "${PROFILE}" "${DISTRO}"

BUILD_MODE="${EXECUTE_REAL_DISK_BUILD:-false}"
case "${BUILD_MODE}" in
  true|false) ;;
  *) echo "[ERROR] EXECUTE_REAL_DISK_BUILD must be true or false (got '${BUILD_MODE}')." >&2; exit 4 ;;
esac

if [ "${BUILD_MODE}" = "true" ]; then
  command -v docker >/dev/null 2>&1 || {
    echo "[ERROR] EXECUTE_REAL_DISK_BUILD=true requires docker." >&2
    exit 5
  }
  command -v qemu-img >/dev/null 2>&1 || {
    echo "[ERROR] EXECUTE_REAL_DISK_BUILD=true requires qemu-img." >&2
    exit 5
  }
  docker build --network=none \
    --build-arg "OS_PROFILE=${PROFILE}" \
    --build-arg "K8S_VERSION=${K8S_VERSION}" \
    -f "${DOCKERFILE}" \
    -t "registry.metal3.local:5000/target-os/${ARTIFACT_BASENAME}:${VERSION}" \
    "${REPO_ROOT}"
  python3 - "${MANIFEST_PATH}" <<'PY'
import json
import sys
from pathlib import Path
path = Path(sys.argv[1])
document = json.loads(path.read_text(encoding="utf-8"))
document["artifact_status"] = "CONTAINER_ROOTFS_BUILT_DISK_CONVERSION_REQUIRED"
document["container_image_built"] = True
document["disk_image_built"] = False
path.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
PY
  echo "[Factory] Container rootfs built; ${FORMAT} conversion is not claimed until qemu-img produces the disk."
else
  echo "[Factory DRY-RUN] Staged ${ARTIFACT_BASENAME} (${FORMAT}), SBOM under ${OUT_DIR}"
fi

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "${MANIFEST_PATH}" "${SBOM_PATH}" > "${SHA_PATH}"
fi
