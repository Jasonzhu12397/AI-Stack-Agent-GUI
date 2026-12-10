#!/usr/bin/env bash
set -euo pipefail

# Audited Node Pre-Flight, Network, NTP & Offline Diagnostics Script (/node_files)
# Runs during OS validation or boot-time sanity checks without touching external network.

echo "[Node-Diag] Checking pre-baked binaries & runtime tools..."
for req_cmd in kubeadm kubelet kubectl crictl containerd runc chronyd ip ethtool conntrack socat iptables; do
  if command -v "${req_cmd}" >/dev/null 2>&1 || [ -x "/usr/bin/${req_cmd}" ] || [ -x "/usr/local/bin/${req_cmd}" ] || [ -x "/usr/local/sbin/${req_cmd}" ]; then
    echo "  [OK] ${req_cmd}"
  else
    echo "  [WARN] ${req_cmd} missing on host PATH"
  fi
done

echo "[Node-Diag] Checking CNI plugins under /opt/cni/bin..."
if [ -d /opt/cni/bin ] && [ "$(ls -A /opt/cni/bin 2>/dev/null | wc -l)" -gt 0 ]; then
  echo "  [OK] /opt/cni/bin populated"
else
  echo "  [WARN] /opt/cni/bin empty"
fi

echo "[Node-Diag] Checking NTP / chrony synchronization..."
if command -v chronyc >/dev/null 2>&1; then
  chronyc tracking 2>/dev/null || true
fi

echo "[Node-Diag] Checking kernel modules (overlay, br_netfilter, bridge, ip_vs)..."
for mod in overlay br_netfilter bridge ip_vs; do
  if lsmod 2>/dev/null | grep -q "^${mod}\b" || modprobe -n "${mod}" >/dev/null 2>&1; then
    echo "  [OK] module ${mod}"
  else
    echo "  [INFO] module ${mod} pending kernel/container runtime"
  fi
done
