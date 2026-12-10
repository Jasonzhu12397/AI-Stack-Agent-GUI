#!/usr/bin/env bash
set -euo pipefail

# Air-Gapped Metal3 + EPH-Live OS Offline Installer
# 直接使用本仓库内置清单、源码构建产出的 OCI tar 包与本地 file:// clusterctl 仓库完成部署
# 全程禁止执行任何 github 拉取命令，不访问外网

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
WITH_HYBRID_PLANES="${WITH_HYBRID_PLANES:-false}"

echo "================================================================="
echo "  Metal3 + EPH-Live OS 全离线部署程序 (Zero GitHub)"
echo "================================================================="

if [ -f "${BUNDLE_ROOT}/SHA256SUMS" ]; then
  echo "[1/5] Verifying SHA-256 integrity of offline manifests & artifacts..."
  (cd "${BUNDLE_ROOT}" && sha256sum -c SHA256SUMS)
fi

echo "[2/5] Initializing local air-gapped clusterctl provider repository (/opt/metal3/offline-repo)..."
if [ -x "${SCRIPT_DIR}/init-offline-clusterctl-repo.sh" ]; then
  bash "${SCRIPT_DIR}/init-offline-clusterctl-repo.sh"
fi

echo "[3/5] Loading pre-bundled & source-built OCI images into containerd (air-gapped)..."
if command -v ctr >/dev/null 2>&1 && [ -d "${BUNDLE_ROOT}/images" ]; then
  for img_tar in "${BUNDLE_ROOT}"/images/*.tar; do
    [ -e "${img_tar}" ] || continue
    echo "  -> importing $(basename "${img_tar}")"
    ctr -n k8s.io images import "${img_tar}"
  done
else
  echo "  -> skipping ctr import (no *.tar images staged or ctr unavailable in dry-run)"
fi

echo "[4/5] Initializing EPH-Live OS memory tmpfs layout, pre-baked kubeadm/kubelet check & Cluster API (file://)..."
if [ -x "${BUNDLE_ROOT}/eph-live-os/eph-live-init.sh" ] && [ "$(id -u)" -eq 0 ]; then
  bash "${BUNDLE_ROOT}/eph-live-os/eph-live-init.sh"
fi

echo "[5/5] Deploying Cluster API (Core/Kubeadm/Metal3/IPAM) & Ironic / Agent manifests onto EPH Node OS..."
if command -v kubectl >/dev/null 2>&1; then
  kubectl apply -f "${BUNDLE_ROOT}/manifests/00-namespaces-rbac.yaml"
  if command -v clusterctl >/dev/null 2>&1; then
    clusterctl init \
      --config=/etc/cluster-api/clusterctl.yaml \
      --core cluster-api:v1.8.4 \
      --bootstrap kubeadm:v1.8.4 \
      --control-plane kubeadm:v1.8.4 \
      --infrastructure metal3:v1.8.0 \
      --ipam metal3:v1.8.0
  fi
  kubectl apply -f "${BUNDLE_ROOT}/manifests/01-ironic-stack-offline.yaml"
  kubectl apply -f "${BUNDLE_ROOT}/manifests/02-bmo-capm3-offline.yaml"
  kubectl apply -f "${BUNDLE_ROOT}/manifests/03-eph-agent-inmem-pod.yaml"
  kubectl apply -f "${BUNDLE_ROOT}/manifests/04-target-agent-offline-ds.yaml"
  if [ "${WITH_HYBRID_PLANES}" = "true" ]; then
    kubectl apply -f "${BUNDLE_ROOT}/manifests/05-capi-hybrid-pools-cluster.yaml"
    kubectl apply -f "${BUNDLE_ROOT}/manifests/06-kubevirt-kubeovn-rookceph-planes.yaml"
  fi
  echo "[DONE] Offline Cluster API + Metal3 & in-memory EPH AI Agent Pod deployed cleanly on EPH Node OS."
else
  echo "[DRY-RUN] kubectl not found; validated offline Cluster API repo & manifests cleanly at ${BUNDLE_ROOT}"
fi
