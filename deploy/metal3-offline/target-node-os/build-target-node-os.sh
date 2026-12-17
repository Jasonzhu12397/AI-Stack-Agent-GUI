#!/usr/bin/env bash
set -euo pipefail

# Build Pre-Baked Target Bare-Metal Node OS Images (control-plane, pool1 VM VNF, pool2 CNF Pod)
# Aligned to unified deploy/metal3-offline/release-lock.json
# Boot-time identity & join injected via CAPI Machine Template (Metal3DataTemplate + KubeadmConfigTemplate)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
BUNDLE_ROOT="${REPO_ROOT}/deploy/metal3-offline"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/dist-offline/target-node-os}"
RELEASE_LOCK_FILE="${RELEASE_LOCK_FILE:-${BUNDLE_ROOT}/release-lock.json}"
K8S_VERSION="$(python3 - "${RELEASE_LOCK_FILE}" <<'PY'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as stream:
    lock = json.load(stream)
print(lock["kubernetes_version"])
PY
)"
BUILD_MODE="${EXECUTE_REAL_DISK_BUILD:-true}"
case "${BUILD_MODE}" in
  true|false) ;;
  *) echo "[ERROR] EXECUTE_REAL_DISK_BUILD must be true or false (got '${BUILD_MODE}')." >&2; exit 4 ;;
esac
TARGET_OS_BUILD_NETWORK="${TARGET_OS_BUILD_NETWORK:-default}"
case "${TARGET_OS_BUILD_NETWORK}" in
  default|host) ;;
  none)
    echo "[ERROR] TARGET_OS_BUILD_NETWORK=none is unsupported: the target OS Dockerfile installs pinned OS packages with apt. Use default or host for the connected build stage; the exported image tar remains deployable offline." >&2
    exit 6
    ;;
  *)
    echo "[ERROR] TARGET_OS_BUILD_NETWORK must be default or host (got '${TARGET_OS_BUILD_NETWORK}')." >&2
    exit 6
    ;;
esac

mkdir -p "${OUT_DIR}"
RELEASE_LOCK_FILE="${RELEASE_LOCK_FILE}" bash "${SCRIPT_DIR}/prepare-prebaked-k8s-binaries.sh"

for role in control-plane pool1 pool2; do
  img_tag="registry.metal3.local:5000/metal3/target-node-os-${role}:${K8S_VERSION}"
  meta_path="${OUT_DIR}/target-node-os-${role}.metadata.json"
  echo "[Target Bare-Metal OS Builder] Staging metadata & CAPI offline layout for role=${role}..."
  cat <<EOF > "${meta_path}"
{
  "schema": "metal3.offline-os-factory/v2",
  "profile": "TARGET_BAREMETAL_OS",
  "distro": "ubuntu-24.04",
  "role": "${role}",
  "k8s_version": "${K8S_VERSION}",
  "format": "qcow2",
  "image": "${img_tag}",
  "build_mode": "$([ "${BUILD_MODE}" = "true" ] && echo "REAL" || echo "STAGE_ONLY")",
  "artifact_status": "$([ "${BUILD_MODE}" = "true" ] && echo "PENDING_REAL_BUILD" || echo "DRY_RUN_METADATA_ONLY")",
  "disk_image_built": false,
  "runtime_package_install_allowed": false,
  "eph_secrets_excluded": true,
  "boot_config_mode": "CAPI Machine Template",
  "qemu_guest_agent_required": false,
  "prebaked_binaries": ["kubeadm", "kubelet", "kubectl", "clusterctl", "containerd", "runc", "cni-plugins", "crictl"],
  "kernel_modules": ["overlay", "br_netfilter", "bridge", "ip_vs", "vfio-pci", "8021q"],
  "systemd_units": ["containerd.service", "kubelet.service", "chrony.service", "cloud-init.service"],
  "node_files_sha256": "deploy/metal3-offline/node-files/SHA256SUMS",
  "cluster_api_repo": "file:///opt/metal3/offline-repo/cluster-api",
  "clusterctl_config": "/etc/cluster-api/clusterctl.yaml",
  "chronyd_policy": "$([ "${role}" = "control-plane" ] && echo "upstream-external-ntp + bind 10.240.10.20" || echo "server 10.240.10.20 iburst prefer")"
}
EOF

  bash "${BUNDLE_ROOT}/target-os-factory/validate-image-contents.sh" "${meta_path}" "TARGET_BAREMETAL_OS" "ubuntu-24.04"

  if [ "${BUILD_MODE}" = "true" ]; then
    command -v docker >/dev/null 2>&1 || {
      echo "[ERROR] EXECUTE_REAL_DISK_BUILD=true requires docker; refusing to report a staged image as built." >&2
      exit 5
    }
    for binary in kubeadm kubelet clusterctl; do
      test -x "${BUNDLE_ROOT}/k8s-bins/${binary}" || {
        echo "[ERROR] Missing locked binary ${BUNDLE_ROOT}/k8s-bins/${binary}; cannot build a real target image." >&2
        exit 4
      }
    done
    echo "[Target OS Builder] Building ${img_tag} with staging network=${TARGET_OS_BUILD_NETWORK}; exported image tar is offline. K8S_VERSION=${K8S_VERSION}..."
    docker build --network="${TARGET_OS_BUILD_NETWORK}" \
      --build-arg "TARGET_ROLE=${role}" \
      --build-arg "K8S_VERSION=${K8S_VERSION}" \
      -f "${SCRIPT_DIR}/Dockerfile.target-node-os" \
      -t "${img_tag}" "${REPO_ROOT}"
    docker save -o "${OUT_DIR}/ubuntu-24.04-${role}-prebaked.tar" "${img_tag}"
    python3 - "${meta_path}" <<'PY'
import json
import sys
from pathlib import Path
path = Path(sys.argv[1])
document = json.loads(path.read_text(encoding="utf-8"))
document["artifact_status"] = "REAL_CONTAINER_ROOTFS_BUILT_NOT_YET_DISK_CONVERTED"
document["container_image_built"] = True
document["disk_image_built"] = False
path.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
PY
  else
    echo "[DRY-RUN] Staged & validated Target Bare-Metal OS metadata for ${role} at ${meta_path}"
  fi
done

(cd "${OUT_DIR}" && find . -maxdepth 2 -type f ! -name 'SHA256SUMS' -exec sha256sum {} + > SHA256SUMS)
echo "[DONE] Target Bare-Metal Node OS build layout ready at ${OUT_DIR}"
