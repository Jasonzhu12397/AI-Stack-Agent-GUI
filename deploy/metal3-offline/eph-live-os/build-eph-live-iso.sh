#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
BUNDLE_ROOT="${BUNDLE_ROOT:-${REPO_ROOT}/dist-offline/metal3-offline-bundle}"
OUT_DIR="${OUT_DIR:-${REPO_ROOT}/dist-offline/eph-live-os}"
IMAGE_TAG="${IMAGE_TAG:-registry.metal3.local:5000/metal3/eph-live-os:candidate}"
ISO_STAGE="${OUT_DIR}/iso-stage"
ROOTFS_EXPORT="${OUT_DIR}/rootfs-export"

[[ -s "${BUNDLE_ROOT}/release-lock.json" ]] || {
  echo "[ERROR] Packaged candidate bundle is required: ${BUNDLE_ROOT}" >&2
  exit 1
}
[[ -s "${BUNDLE_ROOT}/staged-releases/release-lock.candidate.json" ]] || {
  echo "[ERROR] Candidate release lock is missing from the packaged bundle." >&2
  exit 1
}

readarray -t RELEASE_VALUES < <(python3 - "${BUNDLE_ROOT}/release-lock.json" <<'PY'
import json
import sys
lock = json.load(open(sys.argv[1], encoding="utf-8"))
print(lock["kubernetes_version"])
print(lock["cluster_api_version"])
print(lock["metal3_capm3_version"])
print(lock["bmo_version"])
print(lock["ironic_version"])
PY
)
K8S_VERSION="${RELEASE_VALUES[0]}"
CAPI_VERSION="${RELEASE_VALUES[1]}"
CAPM3_VERSION="${RELEASE_VALUES[2]}"
BMO_VERSION="${RELEASE_VALUES[3]}"
IRONIC_VERSION="${RELEASE_VALUES[4]}"
ISO_PATH="${OUT_DIR}/eph-live-os-${K8S_VERSION}-amd64.iso"

for binary in kubeadm kubelet kubectl clusterctl containerd containerd-shim-runc-v2 ctr crictl runc; do
  [[ -x "${BUNDLE_ROOT}/k8s-bins/${binary}" ]] || {
    echo "[ERROR] Candidate bundle is missing pre-baked binary: ${binary}" >&2
    exit 1
  }
done
[[ -s "${BUNDLE_ROOT}/manifests/eph-cni.yaml" ]] || {
  echo "[ERROR] Offline EPH CNI manifest is missing; refusing to build a non-functional bootstrap ISO." >&2
  exit 1
}
[[ -d "${BUNDLE_ROOT}/images" ]] || {
  echo "[ERROR] Candidate OCI image archives are missing." >&2
  exit 1
}
command -v docker >/dev/null 2>&1 || { echo "[ERROR] Docker is required to build the EPH rootfs." >&2; exit 1; }

rm -rf "${ISO_STAGE}" "${ROOTFS_EXPORT}"
mkdir -p "${ISO_STAGE}/live" "${ISO_STAGE}/boot/grub" "${ISO_STAGE}/cidata" "${ROOTFS_EXPORT}" "${OUT_DIR}"

cp "${BUNDLE_ROOT}/cloud-init/eph-node-cloud-init.yaml" "${ISO_STAGE}/cidata/user-data"
cat > "${ISO_STAGE}/cidata/meta-data" <<EOF
instance-id: eph-bootstrap-${K8S_VERSION}
local-hostname: eph-bootstrap-node
EOF
cat > "${ISO_STAGE}/boot/grub/grub.cfg" <<'EOF'
set default=0
set timeout=5

menuentry "Metal3 EPH Live Bootstrap" {
    linux /boot/vmlinuz boot=live components toram quiet ds=nocloud;s=/cdrom/cidata/
    initrd /boot/initrd.img
}
EOF

echo "[1/6] Building EPH root filesystem from the staged candidate bundle."
docker build \
  --build-arg "K8S_VERSION=${K8S_VERSION}" \
  --build-arg "EPH_LIVE_VERSION=${K8S_VERSION}" \
  -f "${BUNDLE_ROOT}/eph-live-os/Dockerfile.eph-live-os" \
  -t "${IMAGE_TAG}" "${BUNDLE_ROOT}"

echo "[2/6] Exporting the root filesystem."
container_id="$(docker create "${IMAGE_TAG}")"
docker export "${container_id}" | tar -xf - -C "${ROOTFS_EXPORT}"
docker rm "${container_id}" >/dev/null

kernel="$(find "${ROOTFS_EXPORT}/boot" -maxdepth 1 -type f -name 'vmlinuz-*' | sort -V | tail -n 1)"
initrd="$(find "${ROOTFS_EXPORT}/boot" -maxdepth 1 -type f -name 'initrd.img-*' | sort -V | tail -n 1)"
[[ -s "${kernel}" && -s "${initrd}" ]] || {
  echo "[ERROR] Rootfs does not contain a bootable Linux kernel and initramfs." >&2
  exit 1
}
cp "${kernel}" "${ISO_STAGE}/boot/vmlinuz"
cp "${initrd}" "${ISO_STAGE}/boot/initrd.img"

echo "[3/6] Creating RAM-bootable SquashFS."
docker run --rm -v "${ROOTFS_EXPORT}:/rootfs:ro" -v "${ISO_STAGE}/live:/live" "${IMAGE_TAG}" \
  mksquashfs /rootfs /live/filesystem.squashfs -comp zstd -noappend

echo "[4/6] Creating hybrid BIOS/UEFI bootable ISO."
docker run --rm -v "${ISO_STAGE}:/iso" -v "${OUT_DIR}:/out" "${IMAGE_TAG}" \
  grub-mkrescue -o "/out/$(basename "${ISO_PATH}")" /iso

[[ -s "${ISO_PATH}" ]] || { echo "[ERROR] Bootable ISO was not produced." >&2; exit 1; }
docker run --rm -v "${ISO_PATH}:/iso/eph.iso:ro" "${IMAGE_TAG}" \
  xorriso -indev /iso/eph.iso -report_el_torito plain > "${OUT_DIR}/el-torito.txt" 2>&1
grep -q "El Torito" "${OUT_DIR}/el-torito.txt"

cat > "${OUT_DIR}/eph-live-os.manifest.json" <<EOF
{
  "schema": "metal3.offline-os-factory/v3",
  "profile": "EPH_LIVE_OS",
  "distro": "debian-12-bookworm",
  "kubernetes_version": "${K8S_VERSION}",
  "cluster_api_version": "${CAPI_VERSION}",
  "capm3_version": "${CAPM3_VERSION}",
  "bmo_version": "${BMO_VERSION}",
  "ironic_version": "${IRONIC_VERSION}",
  "format": "hybrid-iso",
  "artifact_status": "BUILT",
  "disk_image_built": true,
  "bootable": true,
  "ram_rootfs": true,
  "runtime_package_install_allowed": false,
  "agent_model_api_keys_embedded": false,
  "shared_inference_transport": "HTTPS+mTLS",
  "offline_cni_manifest": "manifests/eph-cni.yaml",
  "prebaked_binaries": ["kubeadm", "kubelet", "kubectl", "clusterctl", "containerd", "containerd-shim-runc-v2", "ctr", "runc", "crictl", "cni-plugins"],
  "embedded_oci_archives": "images/*.tar",
  "node_files_sha256": "node-files/SHA256SUMS",
  "iso": "$(basename "${ISO_PATH}")"
}
EOF

echo "[5/6] Validating rootfs and ISO contents."
docker run --rm -v "${ROOTFS_EXPORT}:/rootfs:ro" "${IMAGE_TAG}" \
  bash -lc 'test -x /rootfs/usr/bin/kubeadm && test -x /rootfs/usr/bin/kubelet && test -x /rootfs/usr/bin/kubectl && test -x /rootfs/usr/local/bin/containerd && test -x /rootfs/usr/local/bin/clusterctl'
[[ -s "${ISO_STAGE}/live/filesystem.squashfs" ]]
sha256sum "${ISO_PATH}" > "${ISO_PATH}.sha256"

echo "[6/6] EPH Live OS candidate built: ${ISO_PATH}"
