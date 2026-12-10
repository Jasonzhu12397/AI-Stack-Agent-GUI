#!/usr/bin/env bash
set -euo pipefail

# Unified Post-Build Validator for All 3 Offline OS Image Factory Profiles:
#   - EPH_LIVE_OS (Debian 12 Live RAM ISO)
#   - TARGET_BAREMETAL_OS (Physical Target Nodes via CAPI Machine Template)
#   - KUBEVIRT_WORKLOAD_VNF & KUBEVIRT_TARGET_K8S_NODE (KubeVirt Guest qcow2 via CDI PVC)
# Verifies:
#   1) Release-lock binary compatibility (kubeadm, kubelet, kubectl, clusterctl, containerd, runc, cni-plugins, crictl)
#   2) Required systemd services & kernel modules (overlay, br_netfilter, bridge, ip_vs)
#   3) Audited /node_files SHA-256 checksums
#   4) Prohibition of runtime package installs
#   5) Zero EPH identity / secret / kubeconfig leakage in Target OS images

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
MANIFEST_JSON="${1:-}"
PROFILE="${2:-KUBEVIRT_WORKLOAD_VNF}"
DISTRO="${3:-ubuntu-24.04}"

if [ -z "${MANIFEST_JSON}" ] || [ ! -f "${MANIFEST_JSON}" ]; then
  echo "[Validate] Missing manifest JSON path" >&2
  exit 1
fi

# Verify audited /node_files SHA256SUMS in repo
(cd "${BUNDLE_ROOT}/node-files" && sha256sum -c SHA256SUMS >/dev/null)

node -e "
const fs = require('fs');
const manifest = JSON.parse(fs.readFileSync('${MANIFEST_JSON}', 'utf8'));
const lock = JSON.parse(fs.readFileSync('${BUNDLE_ROOT}/release-lock.json', 'utf8'));
const profile = '${PROFILE}';

if (manifest.runtime_package_install_allowed !== false) {
  throw new Error('runtime_package_install_allowed must be false');
}

// Required kernel modules
const mods = manifest.kernel_modules || [];
for (const m of ['overlay', 'br_netfilter', 'bridge', 'ip_vs']) {
  if (!mods.includes(m)) throw new Error('Missing required kernel module: ' + m);
}

// K8s binaries check for EPH_LIVE_OS, TARGET_BAREMETAL_OS, KUBEVIRT_TARGET_K8S_NODE
if (profile === 'EPH_LIVE_OS' || profile === 'TARGET_BAREMETAL_OS' || profile === 'KUBEVIRT_TARGET_K8S_NODE') {
  const bins = manifest.prebaked_binaries || [];
  for (const b of ['kubeadm', 'kubelet', 'kubectl', 'clusterctl', 'containerd', 'runc', 'cni-plugins', 'crictl']) {
    if (!bins.includes(b)) throw new Error('Missing Release-Lock binary in ' + profile + ': ' + b);
  }
  if (manifest.k8s_version !== lock.kubernetes_version) {
    throw new Error('Kubernetes version mismatch vs release-lock.json: ' + manifest.k8s_version + ' != ' + lock.kubernetes_version);
  }
}

// Systemd unit checks
const units = manifest.systemd_units || [];
if (!units.some(u => u.startsWith('chrony')) || !units.includes('cloud-init.service')) {
  throw new Error('Missing chrony/cloud-init systemd service in ' + profile);
}
if (profile === 'KUBEVIRT_WORKLOAD_VNF' || profile === 'KUBEVIRT_TARGET_K8S_NODE') {
  if (!units.includes('qemu-guest-agent.service')) {
    throw new Error('KubeVirt guest profile requires qemu-guest-agent.service');
  }
}

// Python check on EPH_LIVE_OS
if (profile === 'EPH_LIVE_OS' && manifest.python_runtime !== true) {
  throw new Error('EPH_LIVE_OS requires python_runtime: true for EPH bootstrap');
}

// Zero EPH secret / identity leakage on any Target OS
if (profile !== 'EPH_LIVE_OS') {
  if (manifest.eph_secrets_excluded !== true) {
    throw new Error('Target OS profile ' + profile + ' MUST set eph_secrets_excluded: true');
  }
  const raw = JSON.stringify(manifest);
  if (/eph-bootstrap|eph_bootstrap_id_ed25519|\/bin\/eph-agent|eph-admin\.conf/i.test(raw)) {
    throw new Error('Forbidden EPH bootstrap identity detected inside Target OS manifest');
  }
}

console.log('[Validate] PASS distro=${DISTRO} profile=' + profile + ' k8s=' + lock.kubernetes_version + ' node_files=verified');
"
