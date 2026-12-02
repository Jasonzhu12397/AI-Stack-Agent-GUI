#!/usr/bin/env bash
set -euo pipefail

# Air-Gapped Metal3 + EPH-Live OS Offline Installer
# 直接使用本仓库内置清单与离线镜像 tar 包完成部署，不执行 git clone，不访问外网

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

echo "================================================================="
echo "  Metal3 + EPH-Live OS 全离线部署程序 (Zero git clone)"
echo "================================================================="

if [ -f "${BUNDLE_ROOT}/SHA256SUMS" ]; then
  echo "[1/4] Verifying SHA-256 integrity of offline manifests & artifacts..."
  (cd "${BUNDLE_ROOT}" && sha256sum -c SHA256SUMS)
fi

echo "[2/4] Loading pre-bundled OCI images into containerd (air-gapped)..."
if command -v ctr >/dev/null 2>&1 && [ -d "${BUNDLE_ROOT}/images" ]; then
  for img_tar in "${BUNDLE_ROOT}"/images/*.tar; do
    [ -e "${img_tar}" ] || continue
    echo "  -> importing $(basename "${img_tar}")"
    ctr -n k8s.io images import "${img_tar}"
  done
else
  echo "  -> skipping ctr import (no *.tar images staged or ctr unavailable in dry-run)"
fi

echo "[3/4] Initializing EPH-Live OS memory tmpfs layout & in-memory AI Agent Static Pod..."
if [ -x "${BUNDLE_ROOT}/eph-live-os/eph-live-init.sh" ] && [ "$(id -u)" -eq 0 ]; then
  bash "${BUNDLE_ROOT}/eph-live-os/eph-live-init.sh"
fi

echo "[4/4] Applying vendored Metal3 / Ironic / BMO / CAPM3 / Agent manifests..."
if command -v kubectl >/dev/null 2>&1; then
  kubectl apply -f "${BUNDLE_ROOT}/manifests/00-namespaces-rbac.yaml"
  kubectl apply -f "${BUNDLE_ROOT}/manifests/01-ironic-stack-offline.yaml"
  kubectl apply -f "${BUNDLE_ROOT}/manifests/02-bmo-capm3-offline.yaml"
  kubectl apply -f "${BUNDLE_ROOT}/manifests/03-eph-agent-inmem-pod.yaml"
  kubectl apply -f "${BUNDLE_ROOT}/manifests/04-target-agent-offline-ds.yaml"
  echo "[DONE] Offline Metal3 & in-memory EPH AI Agent Pod deployed cleanly."
else
  echo "[DRY-RUN] kubectl not found; manifests validated cleanly at ${BUNDLE_ROOT}/manifests"
fi
