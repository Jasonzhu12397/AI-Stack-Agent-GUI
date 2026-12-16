#!/usr/bin/env bash
set -euo pipefail

# EPH-Live OS boot-time RAM initialization script.
# Verify preinstalled Kubernetes binaries, configure NTP, and prepare the offline clusterctl repository.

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

# Keep ephemeral runtime state on tmpfs.
mkdir -p /run/eph-agent /var/lib/dnsmasq /tftpboot /var/log/eph-agent
mountpoint -q /run/eph-agent || mount -t tmpfs -o size=128M tmpfs /run/eph-agent
mountpoint -q /var/lib/dnsmasq || mount -t tmpfs -o size=64M tmpfs /var/lib/dnsmasq
mountpoint -q /tftpboot || mount -t tmpfs -o size=256M tmpfs /tftpboot

# Verify that required Kubernetes binaries are preinstalled in the OS image.
for req_bin in /usr/bin/kubeadm /usr/bin/kubelet /usr/bin/kubectl /usr/local/bin/clusterctl; do
  if [ -x "${req_bin}" ]; then
    echo "[EPH-Live OS] Verified pre-baked binary: ${req_bin}"
  else
    echo "[EPH-Live OS][WARN] Pre-baked binary missing: ${req_bin}; ensure pre-baked EPH OS rootfs is mounted."
  fi
done

# Configure the EPH node time source.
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

# Prepare the local offline clusterctl repository.
if [ -x "${OFFLINE_DIR}/scripts/init-offline-clusterctl-repo.sh" ]; then
  bash "${OFFLINE_DIR}/scripts/init-offline-clusterctl-repo.sh"
fi

# Import bundled OCI images into the in-memory containerd store.
if command -v ctr >/dev/null 2>&1 && [ -d "${OFFLINE_DIR}/images" ]; then
  for tar_file in "${OFFLINE_DIR}"/images/*.tar; do
    [ -e "${tar_file}" ] || continue
    echo "[EPH-Live OS] Importing offline OCI image into RAM containerd: ${tar_file}"
    ctr -n k8s.io images import "${tar_file}"
  done
fi

# The deployment orchestrator installs providers, Ironic, BMO, and Agents
# after namespaces, shared-control configuration, and enrollment Secrets are validated.
if ! command -v clusterctl >/dev/null 2>&1 || ! command -v kubectl >/dev/null 2>&1; then
  echo "[EPH-Live OS][ERROR] kubectl and clusterctl are required." >&2
  exit 1
fi
if [ ! -s /etc/kubernetes/admin.conf ]; then
  echo "[EPH-Live OS][ERROR] EPH kubeadm admin kubeconfig is missing; bootstrap is incomplete." >&2
  exit 1
fi
kubectl --kubeconfig=/etc/kubernetes/admin.conf get --raw=/readyz >/dev/null
echo "[EPH-Live OS][READY] EPH Kubernetes API is ready; continuing with the Metal3 deployment orchestrator."
