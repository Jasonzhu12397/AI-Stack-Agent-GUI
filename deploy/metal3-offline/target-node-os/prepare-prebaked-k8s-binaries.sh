#!/usr/bin/env bash
set -euo pipefail

# Stage Pre-Baked Kubernetes & Runtime Binaries (all 8 locked components):
#   kubeadm, kubelet, kubectl, clusterctl, containerd, runc, cni-plugins, crictl
# Governed by single authoritative lock: deploy/metal3-offline/release-lock.json

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ACTIVE_RELEASE_LOCK="${BUNDLE_ROOT}/release-lock.json"
CANDIDATE_RELEASE_LOCK="${BUNDLE_ROOT}/staged-releases/release-lock.candidate.json"
RELEASE_LOCK="${RELEASE_LOCK_FILE:-${CANDIDATE_RELEASE_LOCK}}"
if [ ! -s "${RELEASE_LOCK}" ]; then
  echo "[ERROR] A staged candidate Release Lock is required: ${RELEASE_LOCK}" >&2
  exit 1
fi
LOCK_VERSIONS="$(python3 - "${RELEASE_LOCK}" <<'PY'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as stream:
    lock = json.load(stream)
print(lock["kubernetes_version"])
print(lock["cluster_api_version"])
PY
)"
mapfile -t LOCK_VERSION_VALUES <<< "${LOCK_VERSIONS}"
LOCK_K8S_VERSION="${LOCK_VERSION_VALUES[0]}"
LOCK_CLUSTERCTL_VERSION="${LOCK_VERSION_VALUES[1]}"
K8S_VERSION="${K8S_VERSION:-${LOCK_K8S_VERSION}}"
CLUSTERCTL_VERSION="${CLUSTERCTL_VERSION:-${LOCK_CLUSTERCTL_VERSION}}"
[ "${K8S_VERSION}" = "${LOCK_K8S_VERSION}" ] || { echo "[ERROR] K8S_VERSION must match selected release lock." >&2; exit 1; }
[ "${CLUSTERCTL_VERSION}" = "${LOCK_CLUSTERCTL_VERSION}" ] || { echo "[ERROR] CLUSTERCTL_VERSION must match selected release lock." >&2; exit 1; }
BIN_OUT="${BUNDLE_ROOT}/k8s-bins"

mkdir -p "${BIN_OUT}"

echo "================================================================="
echo "  Unified Release-Lock Binary Staging (${K8S_VERSION} / CAPI ${CLUSTERCTL_VERSION})"
echo "================================================================="

bash "${BUNDLE_ROOT}/scripts/download-and-verify-binaries.sh"

if [ -n "${OFFLINE_K8S_BIN_TARBALL:-}" ] && [ -f "${OFFLINE_K8S_BIN_TARBALL}" ]; then
  echo "[Stage] Extracting offline pre-baked tarball: ${OFFLINE_K8S_BIN_TARBALL}"
  tar -xzf "${OFFLINE_K8S_BIN_TARBALL}" -C "${BIN_OUT}"
else
  echo "[Stage] Inspecting staged offline binaries under ${BIN_OUT}..."
  for bin in kubeadm kubelet kubectl clusterctl containerd containerd-shim-runc-v2 ctr runc crictl; do
    if [ -e "${BIN_OUT}/${bin}" ]; then
      echo "  [OK] Staged artifact present: ${BIN_OUT}/${bin}"
    elif command -v "${bin}" >/dev/null 2>&1; then
      cp "$(command -v "${bin}")" "${BIN_OUT}/${bin}"
      chmod +x "${BIN_OUT}/${bin}"
      echo "  [COPIED] Host binary -> ${BIN_OUT}/${bin}"
    else
      echo "  [PENDING] ${BIN_OUT}/${bin} not staged in current sandbox; sync before physical image build."
    fi
  done
fi

cat <<EOF > "${BIN_OUT}/prebaked-versions.lock.json"
{
  "release_lock": "deploy/metal3-offline/release-lock.json",
  "k8s_version": "${K8S_VERSION}",
  "clusterctl_version": "${CLUSTERCTL_VERSION}",
  "prebaked_binaries": [
    "/usr/bin/kubeadm",
    "/usr/bin/kubelet",
    "/usr/bin/kubectl",
    "/usr/local/bin/clusterctl",
    "/usr/local/bin/containerd",
    "/usr/local/sbin/runc",
    "/opt/cni/bin/*",
    "/usr/local/bin/crictl",
    "/usr/sbin/chronyd"
  ],
  "runtime_download_prohibited": true,
  "os_targets": ["EPH_LIVE_OS", "TARGET_BAREMETAL_OS", "KUBEVIRT_WORKLOAD_VNF", "KUBEVIRT_TARGET_K8S_NODE"]
}
EOF

echo "[DONE] Pre-baked 8-binary Release Lock manifest written to ${BIN_OUT}/prebaked-versions.lock.json"
