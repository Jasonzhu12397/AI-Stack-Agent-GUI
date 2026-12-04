#!/usr/bin/env bash
set -euo pipefail

# Initialize Local Air-Gapped clusterctl Provider Repository (/opt/metal3/offline-repo/cluster-api)
# 将仓库内置离线清单与编译产生的 CRD 安装为本地 clusterctl Provider 源，彻底隔离 github.com

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
OFFLINE_REPO_ROOT="${OFFLINE_REPO_ROOT:-/opt/metal3/offline-repo/cluster-api}"

echo "[clusterctl-offline] Staging air-gapped CAPI / Metal3 providers into ${OFFLINE_REPO_ROOT}..."

mkdir -p \
  "${OFFLINE_REPO_ROOT}/core-cluster-api/v1.8.4" \
  "${OFFLINE_REPO_ROOT}/bootstrap-kubeadm/v1.8.4" \
  "${OFFLINE_REPO_ROOT}/control-plane-kubeadm/v1.8.4" \
  "${OFFLINE_REPO_ROOT}/infrastructure-metal3/v1.8.0" \
  "${OFFLINE_REPO_ROOT}/ipam-metal3/v1.8.0" \
  /etc/cluster-api

cp "${BUNDLE_ROOT}/clusterctl-repo/clusterctl.yaml" /etc/cluster-api/clusterctl.yaml
cp "${BUNDLE_ROOT}/manifests/02-bmo-capm3-offline.yaml" "${OFFLINE_REPO_ROOT}/infrastructure-metal3/v1.8.0/infrastructure-components.yaml"

if [ -d "${BUNDLE_ROOT}/crds" ]; then
  cat "${BUNDLE_ROOT}/crds"/*.yaml > "${OFFLINE_REPO_ROOT}/infrastructure-metal3/v1.8.0/crds-bundle.yaml" 2>/dev/null || true
fi

# 写入本地 metadata.yaml 供 clusterctl 离线解析契约版本（无任何外网请求）
for pdir in \
  "${OFFLINE_REPO_ROOT}/core-cluster-api/v1.8.4" \
  "${OFFLINE_REPO_ROOT}/bootstrap-kubeadm/v1.8.4" \
  "${OFFLINE_REPO_ROOT}/control-plane-kubeadm/v1.8.4" \
  "${OFFLINE_REPO_ROOT}/infrastructure-metal3/v1.8.0" \
  "${OFFLINE_REPO_ROOT}/ipam-metal3/v1.8.0"; do
  cat > "${pdir}/metadata.yaml" <<'EOF'
apiVersion: clusterctl.cluster.x-k8s.io/v1alpha3
kind: Metadata
releaseSeries:
  - major: 1
    minor: 8
    contract: v1beta1
EOF
done

echo "[clusterctl-offline] Ready: /etc/cluster-api/clusterctl.yaml (Zero GitHub Access)"
