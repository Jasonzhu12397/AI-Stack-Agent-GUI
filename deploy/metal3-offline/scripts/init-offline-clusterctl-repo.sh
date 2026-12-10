#!/usr/bin/env bash
set -euo pipefail

# Initialize Local Air-Gapped clusterctl Provider Repository (/opt/metal3/offline-repo/cluster-api)
# 将仓库内置 5 大 CAPI/Metal3 Provider 组件清单、CRD 与 metadata.yaml 安装为本地 file:// 源，彻底隔离 github.com

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
OFFLINE_REPO_ROOT="${OFFLINE_REPO_ROOT:-/opt/metal3/offline-repo/cluster-api}"
CLUSTERCTL_CONF_DIR="${CLUSTERCTL_CONF_DIR:-/etc/cluster-api}"
PROVIDERS_SRC="${BUNDLE_ROOT}/clusterctl-repo/providers"

echo "[clusterctl-offline] Staging air-gapped CAPI / Metal3 providers into ${OFFLINE_REPO_ROOT}..."

mkdir -p \
  "${OFFLINE_REPO_ROOT}/core-cluster-api/v1.8.4" \
  "${OFFLINE_REPO_ROOT}/bootstrap-kubeadm/v1.8.4" \
  "${OFFLINE_REPO_ROOT}/control-plane-kubeadm/v1.8.4" \
  "${OFFLINE_REPO_ROOT}/infrastructure-metal3/v1.8.0" \
  "${OFFLINE_REPO_ROOT}/ipam-metal3/v1.8.0" \
  "${CLUSTERCTL_CONF_DIR}"

# 渲染 clusterctl.yaml 到目标配置目录（支持自定义 OFFLINE_REPO_ROOT 前缀替换）
sed "s|file:///opt/metal3/offline-repo/cluster-api|file://${OFFLINE_REPO_ROOT}|g" \
  "${BUNDLE_ROOT}/clusterctl-repo/clusterctl.yaml" > "${CLUSTERCTL_CONF_DIR}/clusterctl.yaml"

# 安装 5 个离线 Provider 组件清单
cp "${PROVIDERS_SRC}/core-cluster-api/v1.8.4/core-components.yaml" \
   "${OFFLINE_REPO_ROOT}/core-cluster-api/v1.8.4/core-components.yaml"
cp "${PROVIDERS_SRC}/bootstrap-kubeadm/v1.8.4/bootstrap-components.yaml" \
   "${OFFLINE_REPO_ROOT}/bootstrap-kubeadm/v1.8.4/bootstrap-components.yaml"
cp "${PROVIDERS_SRC}/control-plane-kubeadm/v1.8.4/control-plane-components.yaml" \
   "${OFFLINE_REPO_ROOT}/control-plane-kubeadm/v1.8.4/control-plane-components.yaml"
cp "${BUNDLE_ROOT}/manifests/02-bmo-capm3-offline.yaml" \
   "${OFFLINE_REPO_ROOT}/infrastructure-metal3/v1.8.0/infrastructure-components.yaml"
cp "${PROVIDERS_SRC}/ipam-metal3/v1.8.0/ipam-components.yaml" \
   "${OFFLINE_REPO_ROOT}/ipam-metal3/v1.8.0/ipam-components.yaml"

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

# 强校验：clusterctl.yaml 中的每个 file:// URL 均在本地存在
for url in $(grep -E '^[[:space:]]*url:[[:space:]]*"file://' "${CLUSTERCTL_CONF_DIR}/clusterctl.yaml" | sed -E 's/.*"file:\/\/([^"]+)".*/\1/'); do
  if [ ! -s "${url}" ]; then
    echo "[ERROR] Missing staged clusterctl provider manifest: ${url}" >&2
    exit 1
  fi
done

echo "[clusterctl-offline] Verified all 5 file:// providers in ${CLUSTERCTL_CONF_DIR}/clusterctl.yaml (Zero GitHub Access)"
