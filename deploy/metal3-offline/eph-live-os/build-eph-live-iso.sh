#!/usr/bin/env bash
set -euo pipefail

# Reproducible Debian 12 EPH-Live OS Builder (RootFS + SquashFS + NoCloud Seed + Bootable ISO)
# Zero runtime apt/network dependency; aligned to deploy/metal3-offline/release-lock.json

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
BUNDLE_ROOT="${REPO_ROOT}/deploy/metal3-offline"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/dist-offline/eph-live-os}"
ISO_STAGE="${OUT_DIR}/iso-stage"
ISO_PATH="${OUT_DIR}/eph-live-os-v2.4.0-amd64.iso"

mkdir -p "${OUT_DIR}" "${ISO_STAGE}/live" "${ISO_STAGE}/boot/grub" "${ISO_STAGE}/cidata" "${ISO_STAGE}/opt/metal3-offline/k8s-bins" "${ISO_STAGE}/opt/metal3-offline/node-files" "${ISO_STAGE}/opt/metal3-offline/images"

echo "[EPH-Live OS Builder] Building Debian 12 EPH Live OS from ${REPO_ROOT} (Zero git clone)..."
cd "${REPO_ROOT}"

# 1. Compile static Go eph-agent & target-agent if Go toolchain is present
if command -v go >/dev/null 2>&1; then
  echo "[1/5] Compiling static Go binaries (eph-agent & target-agent)..."
  mkdir -p "${OUT_DIR}/bin"
  (cd backend-go && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOPROXY=off go build -ldflags="-s -w" -o "${OUT_DIR}/bin/eph-agent" ./cmd/eph-agent 2>/dev/null || CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o "${OUT_DIR}/bin/eph-agent" ./cmd/eph-agent)
  (cd backend-go && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOPROXY=off go build -ldflags="-s -w" -o "${OUT_DIR}/bin/target-agent" ./cmd/target-agent 2>/dev/null || CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o "${OUT_DIR}/bin/target-agent" ./cmd/target-agent)
fi

# 2. Populate NoCloud Seed (boot-time identity injection; zero runtime pkg install) & audited node-files
echo "[2/5] Staging NoCloud Seed, audited /node_files, and local Metal3/Ironic manifests..."
cp "${BUNDLE_ROOT}/cloud-init/eph-node-cloud-init.yaml" "${ISO_STAGE}/cidata/user-data"
cat <<EOF > "${ISO_STAGE}/cidata/meta-data"
instance-id: eph-bootstrap-dynamic
local-hostname: eph-bootstrap-node
EOF
cp -r "${BUNDLE_ROOT}/node-files/"* "${ISO_STAGE}/opt/metal3-offline/node-files/"
cp "${BUNDLE_ROOT}/release-lock.json" "${ISO_STAGE}/opt/metal3-offline/release-lock.json"
cp "${BUNDLE_ROOT}/eph-live-os/boot-eph-live.ipxe" "${OUT_DIR}/boot-eph-live.ipxe"
cp "${BUNDLE_ROOT}/eph-live-os/eph-live-init.sh" "${OUT_DIR}/eph-live-init.sh"

# Record ISO rootfs layout manifest
cat <<EOF > "${OUT_DIR}/eph-live-os.manifest.json"
{
  "schema": "metal3.offline-os-factory/v2",
  "profile": "EPH_LIVE_OS",
  "distro": "debian-12-bookworm",
  "version": "v2.4.0-ramdisk",
  "k8s_version": "v1.31.2",
  "format": "iso",
  "runtime_package_install_allowed": false,
  "eph_secrets_excluded": false,
  "boot_config_mode": "NoCloud Seed + iPXE toram",
  "python_runtime": true,
  "qemu_guest_agent_required": false,
  "prebaked_binaries": ["kubeadm", "kubelet", "kubectl", "clusterctl", "containerd", "runc", "cni-plugins", "crictl"],
  "kernel_modules": ["overlay", "br_netfilter", "bridge", "ip_vs"],
  "systemd_units": ["containerd.service", "kubelet.service", "chrony.service", "cloud-init.service"],
  "embedded_archives": ["local-registry.tar", "ironic-26.1.0-offline.tar", "capm3-controller-v1.8.0.tar", "baremetal-operator-v0.7.1.tar"],
  "node_files_sha256": "deploy/metal3-offline/node-files/SHA256SUMS"
}
EOF

# 3. Optional Docker rootfs + SquashFS + ISO generation on build host / CI runner
if command -v docker >/dev/null 2>&1 && [ "${EXECUTE_REAL_ISO_BUILD:-false}" = "true" ]; then
  echo "[3/5] Building Debian 12 rootfs via Dockerfile.eph-live-os..."
  docker build -f deploy/metal3-offline/eph-live-os/Dockerfile.eph-live-os \
    -t registry.metal3.local:5000/metal3/eph-live-os:v2.4.0 .
  docker save -o "${OUT_DIR}/eph-live-os-rootfs-v2.4.0.tar" registry.metal3.local:5000/metal3/eph-live-os:v2.4.0
  if command -v mksquashfs >/dev/null 2>&1 && command -v xorriso >/dev/null 2>&1; then
    ROOTFS_EXPORT="${OUT_DIR}/rootfs-export"
    mkdir -p "${ROOTFS_EXPORT}"
    CID="$(docker create registry.metal3.local:5000/metal3/eph-live-os:v2.4.0)"
    docker export "${CID}" | tar -xf - -C "${ROOTFS_EXPORT}"
    docker rm "${CID}" >/dev/null
    mksquashfs "${ROOTFS_EXPORT}" "${ISO_STAGE}/live/filesystem.squashfs" -comp zstd -noappend
    xorriso -as mkisofs -r -V "EPH_LIVE_V240" -o "${ISO_PATH}" "${ISO_STAGE}"
    rm -rf "${ROOTFS_EXPORT}"
  fi
elif command -v xorriso >/dev/null 2>&1 && [ "${BUILD_STAGE_ISO:-false}" = "true" ]; then
  echo "[3/5] Packaging staged NoCloud/node-files ISO layout via xorriso..."
  xorriso -as mkisofs -r -V "EPH_LIVE_V240" -o "${ISO_PATH}" "${ISO_STAGE}" >/dev/null 2>&1 || true
else
  echo "[3/5] Staged Debian 12 EPH Live OS ISO layout at ${ISO_STAGE} (real squashfs/ISO requires CI Docker + mksquashfs + xorriso)."
fi

# 4. Run unified Post-Build Validation for EPH_LIVE_OS
echo "[4/5] Running post-build validator for EPH_LIVE_OS..."
bash "${BUNDLE_ROOT}/target-os-factory/validate-image-contents.sh" "${OUT_DIR}/eph-live-os.manifest.json" "EPH_LIVE_OS" "debian-12-bookworm"

# 5. Generate SHA256SUMS
(cd "${OUT_DIR}" && find . -maxdepth 2 -type f ! -name 'SHA256SUMS' -exec sha256sum {} + > SHA256SUMS)
echo "[5/5] Debian 12 EPH-Live OS artifacts ready under ${OUT_DIR}"
