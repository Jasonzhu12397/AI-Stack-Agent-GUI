#!/usr/bin/env bash
set -euo pipefail

# EPH-Live OS Boot-Time RAM Initialization Script
# 将 OS、containerd 容器层与 eph-agent AI Agent Pod 全部运行在物理内存 tmpfs 中（零本地磁盘写入）
# 同步检查预置 kubeadm/kubelet、启动上游 NTP 对时、初始化本地零 GitHub clusterctl 仓库

RAM_ROOT="/run/eph-live"
OFFLINE_DIR="/opt/metal3-offline"
MANIFEST_DST="/etc/kubernetes/manifests"
CONTAINERD_RAM_STATE="/run/containerd/state"
CONTAINERD_RAM_ROOT="/run/containerd/root"

echo "[EPH-Live OS] Initializing pure in-memory rootfs (tmpfs + overlayfs)..."
mkdir -p "${RAM_ROOT}/upper" "${RAM_ROOT}/work" "${CONTAINERD_RAM_STATE}" "${CONTAINERD_RAM_ROOT}" "${MANIFEST_DST}" "/etc/chrony" "/etc/cluster-api"

if ! mountpoint -q "${RAM_ROOT}"; then
  mount -t tmpfs -o size=70%,mode=0755 tmpfs "${RAM_ROOT}"
fi

# 确保容器镜像和运行时全部落在内存 tmpfs，不触碰裸金属本地 NVMe/HDD
mkdir -p /run/eph-agent /var/lib/dnsmasq /tftpboot /var/log/eph-agent
mountpoint -q /run/eph-agent || mount -t tmpfs -o size=128M tmpfs /run/eph-agent
mountpoint -q /var/lib/dnsmasq || mount -t tmpfs -o size=64M tmpfs /var/lib/dnsmasq
mountpoint -q /tftpboot || mount -t tmpfs -o size=256M tmpfs /tftpboot

# 校验 OS 镜像内置 kubeadm & kubelet & clusterctl 二进制（禁止运行期联网安装）
for req_bin in /usr/bin/kubeadm /usr/bin/kubelet /usr/bin/kubectl /usr/local/bin/clusterctl; do
  if [ -x "${req_bin}" ]; then
    echo "[EPH-Live OS] Verified pre-baked binary: ${req_bin}"
  else
    echo "[EPH-Live OS][WARN] Pre-baked binary missing: ${req_bin}; ensure pre-baked EPH OS rootfs is mounted."
  fi
done

# 启动 EPH-Live OS chronyd（强制同步外部上游 NTP）
if [ ! -f /etc/chrony/chrony.conf ]; then
  cat <<'EOF' > /etc/chrony/chrony.conf
server ntp1.upstream.corp iburst
server ntp2.upstream.corp iburst
makestep 1.0 3
rtcsync
EOF
fi
if command -v systemctl >/dev/null 2>&1; then
  systemctl enable --now chronyd || systemctl restart chrony || true
fi

# 初始化零 GitHub 本地 clusterctl offline-repo
if [ -x "${OFFLINE_DIR}/scripts/init-offline-clusterctl-repo.sh" ]; then
  bash "${OFFLINE_DIR}/scripts/init-offline-clusterctl-repo.sh"
fi

# 离线导入仓库内置 OCI 镜像 tar 包到内存 containerd（无需外网与私有仓库）
if command -v ctr >/dev/null 2>&1 && [ -d "${OFFLINE_DIR}/images" ]; then
  for tar_file in "${OFFLINE_DIR}"/images/*.tar; do
    [ -e "${tar_file}" ] || continue
    echo "[EPH-Live OS] Importing offline OCI image into RAM containerd: ${tar_file}"
    ctr -n k8s.io images import "${tar_file}"
  done
fi

# 投放内存态 AI Agent Static Pod 清单（Kubelet 自动在内存中拉起 eph-agent Pod）
# The static Pod is started only after the control-plane ConfigMap and agent identity Secrets exist.

# 在 EPH-Live OS 控制面节点离线初始化 Cluster API (Zero GitHub, file:// local repo)
if ! command -v clusterctl >/dev/null 2>&1 || ! command -v kubectl >/dev/null 2>&1; then
  echo "[EPH-Live OS][ERROR] kubectl and clusterctl are required." >&2
  exit 1
fi
if [ ! -s /etc/kubernetes/admin.conf ]; then
  echo "[EPH-Live OS][ERROR] EPH kubeadm admin kubeconfig is missing; bootstrap is incomplete." >&2
  exit 1
fi

LOCK_FILE="${OFFLINE_DIR}/release-lock.json"
RELEASE_JSON="$(python3 - "${LOCK_FILE}" <<'PY'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as stream:
    lock = json.load(stream)
for value in (
    lock["cluster_api_version"],
    lock["metal3_capm3_version"],
    lock.get("ipam_version", lock["metal3_capm3_version"]),
):
    print(value)
PY
)" || {
  echo "[EPH-Live OS][ERROR] Release Lock is invalid." >&2
  exit 1
}
mapfile -t RELEASE_VALUES <<< "${RELEASE_JSON}"
CAPI_VERSION="${RELEASE_VALUES[0]}"
CAPM3_VERSION="${RELEASE_VALUES[1]}"
IPAM_VERSION="${RELEASE_VALUES[2]}"

echo "[EPH-Live OS] Initializing Cluster API + Metal3 providers from the selected offline Release Lock..."
clusterctl init \
  --kubeconfig=/etc/kubernetes/admin.conf \
  --config=/etc/cluster-api/clusterctl.yaml \
  --core "cluster-api:${CAPI_VERSION}" \
  --bootstrap "kubeadm:${CAPI_VERSION}" \
  --control-plane "kubeadm:${CAPI_VERSION}" \
  --infrastructure "metal3:${CAPM3_VERSION}" \
  --ipam "metal3:${IPAM_VERSION}"

kubectl --kubeconfig=/etc/kubernetes/admin.conf get --raw=/readyz >/dev/null
kubectl --kubeconfig=/etc/kubernetes/admin.conf apply -f "${OFFLINE_DIR}/manifests/02-agent-control-plane-config.yaml"
for secret in eph-agent-identity eph-agent-mtls eph-agent-kubeconfig; do
  kubectl --kubeconfig=/etc/kubernetes/admin.conf -n metal3-system get secret "${secret}" >/dev/null || {
    echo "[EPH-Live OS][ERROR] Required enrollment Secret metal3-system/${secret} is missing; refusing to start an unauthenticated Agent." >&2
    exit 1
  }
done

cp "${OFFLINE_DIR}/manifests/03-eph-agent-inmem-pod.yaml" "${MANIFEST_DST}/03-eph-agent-inmem-pod.yaml"
echo "[EPH-Live OS] Waiting for EPH Agent readiness through the shared Control Plane..."
for attempt in $(seq 1 30); do
  if kubectl --kubeconfig=/etc/kubernetes/admin.conf -n metal3-system get pod metal3-eph-agent-inmem -o jsonpath='{.status.containerStatuses[0].ready}' 2>/dev/null | grep -q true; then
    echo "[EPH-Live OS][READY] EPH Agent authenticated to the shared Control Plane."
    exit 0
  fi
  sleep 5
done
echo "[EPH-Live OS][ERROR] EPH Agent did not become Ready; inspect pod events and mTLS enrollment." >&2
exit 1
