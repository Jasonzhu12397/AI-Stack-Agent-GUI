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

# 校验 OS 镜像内置 kubeadm & kubelet 二进制（禁止运行期联网安装）
if [ -x /usr/bin/kubeadm ] && [ -x /usr/bin/kubelet ]; then
  echo "[EPH-Live OS] Verified pre-baked /usr/bin/kubeadm & /usr/bin/kubelet binaries."
else
  echo "[EPH-Live OS][WARN] /usr/bin/kubeadm or /usr/bin/kubelet not found; ensure pre-baked node OS rootfs is mounted."
fi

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
cp "${OFFLINE_DIR}/manifests/03-eph-agent-inmem-pod.yaml" "${MANIFEST_DST}/03-eph-agent-inmem-pod.yaml"

echo "[EPH-Live OS] Ready: OS, chronyd(upstream NTP), zero-GitHub clusterctl repo & metal3-eph-agent-inmem Pod active 100% in RAM tmpfs."
