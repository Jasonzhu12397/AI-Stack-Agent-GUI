#!/usr/bin/env bash
set -euo pipefail

# Offline Air-Gapped Bundle Verification & Dry-Run Validator
# Validates all 3 Unified Offline OS Image Factory profiles, single Release Lock (8 binaries),
# audited /node_files SHA256SUMS, clusterctl file:// repo, NTP, Pool1/Pool2, and Unified Release Manifest.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${BUNDLE_ROOT}/../.." && pwd)"
TMP_STAGE="$(mktemp -d)"
trap 'rm -rf "${TMP_STAGE}"' EXIT

echo "[Verify 1/10] Checking clusterctl.yaml for zero GitHub references..."
if grep -vE '^[[:space:]]*#' "${BUNDLE_ROOT}/clusterctl-repo/clusterctl.yaml" | grep -qi 'github\.com'; then
  echo "[FAIL] Found github.com reference inside clusterctl.yaml" >&2
  exit 1
fi

echo "[Verify 2/10] Staging local file:// clusterctl repo into temporary sandbox and validating all 5 providers..."
OFFLINE_REPO_ROOT="${TMP_STAGE}/offline-repo/cluster-api" \
CLUSTERCTL_CONF_DIR="${TMP_STAGE}/etc-cluster-api" \
  bash "${SCRIPT_DIR}/init-offline-clusterctl-repo.sh" >/dev/null

echo "[Verify 3/10] Verifying source build lock (-mod=vendor, GOPROXY=off, --network=none)..."
grep -q '"-mod=vendor"' "${BUNDLE_ROOT}/source-build/metal3-sources-lock.json"
grep -q 'GOPROXY=off' "${BUNDLE_ROOT}/source-build/build-metal3-from-source.sh"
grep -q -- '--network=none' "${BUNDLE_ROOT}/source-build/build-metal3-from-source.sh"
test -f "${BUNDLE_ROOT}/source-build/Dockerfile.eph-agent"
test -f "${BUNDLE_ROOT}/source-build/Dockerfile.target-agent"

echo "[Verify 4/10] Checking Master upstream NTP vs Worker 10.240.10.20 NTP & pre-baked kubeadm/kubelet checks..."
grep -q 'bindaddress 10.240.10.20' "${BUNDLE_ROOT}/manifests/05-capi-hybrid-pools-cluster.yaml"
grep -q 'server 10.240.10.20 iburst prefer' "${BUNDLE_ROOT}/manifests/05-capi-hybrid-pools-cluster.yaml"
grep -q 'test -x /usr/bin/kubeadm && test -x /usr/bin/kubelet' "${BUNDLE_ROOT}/manifests/05-capi-hybrid-pools-cluster.yaml"
grep -q 'IRONIC_K8S_INIT_IP: "10.240.10.20"' "${BUNDLE_ROOT}/manifests/01-ironic-stack-offline.yaml"

echo "[Verify 5/10] Checking EPH in-memory Pod (medium: Memory + imagePullPolicy: Never)..."
grep -q 'medium: Memory' "${BUNDLE_ROOT}/manifests/03-eph-agent-inmem-pod.yaml"
grep -q 'imagePullPolicy: Never' "${BUNDLE_ROOT}/manifests/03-eph-agent-inmem-pod.yaml"
grep -q 'imagePullPolicy: Never' "${BUNDLE_ROOT}/manifests/04-target-agent-offline-ds.yaml"

echo "[Verify 6/10] Checking Pool1(KubeVirt)/Pool2(CNF), Kube-OVN VLAN 200 & Rook-Ceph Init/External planes..."
grep -q 'metal3.io/node-pool: pool1' "${BUNDLE_ROOT}/manifests/06-kubevirt-kubeovn-rookceph-planes.yaml"
grep -q 'metal3.io/node-pool: pool2' "${BUNDLE_ROOT}/manifests/06-kubevirt-kubeovn-rookceph-planes.yaml"
grep -q 'id: 200' "${BUNDLE_ROOT}/manifests/06-kubevirt-kubeovn-rookceph-planes.yaml"
grep -q '10.250.0.0/16' "${BUNDLE_ROOT}/manifests/06-kubevirt-kubeovn-rookceph-planes.yaml"
grep -q '10.242.20.0/24' "${BUNDLE_ROOT}/manifests/06-kubevirt-kubeovn-rookceph-planes.yaml"
grep -q '10.241.10.0/24' "${BUNDLE_ROOT}/manifests/06-kubevirt-kubeovn-rookceph-planes.yaml"

echo "[Verify 7/10] Checking Unified Release Lock (all 8 binaries) & audited /node_files SHA256SUMS..."
test -f "${BUNDLE_ROOT}/release-lock.json"
test -f "${REPO_ROOT}/deploy/offline/images.json"
CHECK_ONLY=true bash "${SCRIPT_DIR}/download-and-verify-binaries.sh" >/dev/null
for bname in kubeadm kubelet kubectl clusterctl containerd runc cni-plugins crictl; do
  grep -q "\"${bname}\"" "${BUNDLE_ROOT}/offline-images-manifest.json"
  grep -q "\"${bname}\"" "${REPO_ROOT}/deploy/offline/images.json"
done

echo "[Verify 8/10] Running Profile 1 (Debian 12 EPH Live OS) & Profile 2 (Target Bare-Metal OS) builders + post-build checks..."
OUT_DIR="${TMP_STAGE}/eph-live-os" bash "${BUNDLE_ROOT}/eph-live-os/build-eph-live-iso.sh" >/dev/null
OUT_DIR="${TMP_STAGE}/target-node-os" EXECUTE_REAL_DISK_BUILD=false bash "${BUNDLE_ROOT}/target-node-os/build-target-node-os.sh" >/dev/null
grep -q 'k8s-bins/kubeadm /usr/bin/kubeadm' "${BUNDLE_ROOT}/eph-live-os/Dockerfile.eph-live-os"
grep -q 'k8s-bins/kubelet /usr/bin/kubelet' "${BUNDLE_ROOT}/eph-live-os/Dockerfile.eph-live-os"
grep -q 'python3' "${BUNDLE_ROOT}/eph-live-os/Dockerfile.eph-live-os"
grep -q 'k8s-bins/kubeadm /usr/bin/kubeadm' "${BUNDLE_ROOT}/target-node-os/Dockerfile.target-node-os"
grep -q 'k8s-bins/kubelet /usr/bin/kubelet' "${BUNDLE_ROOT}/target-node-os/Dockerfile.target-node-os"

echo "[Verify 9/10] Running Profile 3 (KubeVirt Guest OS qcow2) builders & KubeVirt CDI NoCloud template..."
test -f "${BUNDLE_ROOT}/target-os-factory/profiles-lock.json"
test -f "${BUNDLE_ROOT}/cloud-init/kubevirt-nocloud-template.yaml"
grep -q 'cloudInitNoCloud' "${BUNDLE_ROOT}/cloud-init/kubevirt-nocloud-template.yaml"
grep -q 'DataVolume' "${BUNDLE_ROOT}/cloud-init/kubevirt-nocloud-template.yaml"
if grep -vE '^[[:space:]]*#' "${BUNDLE_ROOT}/cloud-init/kubevirt-nocloud-template.yaml" | grep -q 'containerDisk'; then
  echo "[FAIL] Found volatile containerDisk inside kubevirt-nocloud-template.yaml" >&2
  exit 1
fi
OUT_DIR="${TMP_STAGE}/target-os-factory" DISTRO="ubuntu-24.04" PROFILE="KUBEVIRT_TARGET_K8S_NODE" VERSION="v1.31.2" \
  bash "${BUNDLE_ROOT}/target-os-factory/build-image-factory.sh" >/dev/null
OUT_DIR="${TMP_STAGE}/target-os-factory" DISTRO="opensuse-leap-15.6" PROFILE="KUBEVIRT_WORKLOAD_VNF" VERSION="v15.6.0" \
  bash "${BUNDLE_ROOT}/target-os-factory/build-image-factory.sh" >/dev/null

echo "[Verify 10/10] Generating & verifying Unified Release Manifest..."
DIST_ROOT="${TMP_STAGE}" OUT_MANIFEST="${TMP_STAGE}/release-manifest.json" \
  bash "${SCRIPT_DIR}/generate-release-manifest.sh" >/dev/null
test -f "${TMP_STAGE}/release-manifest.json"
grep -q '"EPH_LIVE_OS"' "${TMP_STAGE}/release-manifest.json"
grep -q '"TARGET_BAREMETAL_OS"' "${TMP_STAGE}/release-manifest.json"
grep -q '"KUBEVIRT_TARGET_K8S_NODE"' "${TMP_STAGE}/release-manifest.json"

echo "[PASS] All offline Metal3 source-build, 3-Profile Offline OS Image Factory, Single Release Lock (8 Binaries), Unified Release Manifest, EPH/Target OS pre-baked kubeadm/kubelet, NTP, Pool1/Pool2 & 4-Plane checks succeeded."
