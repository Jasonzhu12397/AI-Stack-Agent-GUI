#!/usr/bin/env bash
set -euo pipefail

# Generate Unified Release Manifest binding:
#   1. All 3 OS Image Factory profiles (Debian 12 EPH ISO, Target Bare-Metal OS, KubeVirt Guest qcow2)
#   2. Single Release Lock (8 pre-baked binaries + versions)
#   3. Agent OCI images (eph-agent, target-agent)
#   4. Kubernetes / Metal3 / KubeVirt / Kube-OVN / Rook-Ceph control-plane container images
#   5. Audited /node_files SHA-256 index

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
BUNDLE_ROOT="${REPO_ROOT}/deploy/metal3-offline"
DIST_ROOT="${DIST_ROOT:-${REPO_ROOT}/dist-offline}"
OUT_MANIFEST="${OUT_MANIFEST:-${DIST_ROOT}/release-manifest.json}"

mkdir -p "${DIST_ROOT}"

node -e "
const fs = require('fs');
const crypto = require('crypto');
const lockPath = '${BUNDLE_ROOT}/release-lock.json';
const sourceLockPath = '${BUNDLE_ROOT}/source-build/metal3-sources-lock.json';
const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
const sourceLock = JSON.parse(fs.readFileSync(sourceLockPath, 'utf8'));
const imgManifest = JSON.parse(fs.readFileSync('${BUNDLE_ROOT}/offline-images-manifest.json', 'utf8'));
const requireReal = process.env.REQUIRE_REAL_OS_ARTIFACTS !== 'false';
const targetArtifacts = [];
for (const file of fs.readdirSync('${DIST_ROOT}/target-node-os').filter(f => f.endsWith('.metadata.json'))) {
  targetArtifacts.push(JSON.parse(fs.readFileSync('${DIST_ROOT}/target-node-os/' + file, 'utf8')));
}
const factoryArtifacts = [];
for (const file of fs.readdirSync('${DIST_ROOT}/target-os-factory').filter(f => f.endsWith('.manifest.json'))) {
  factoryArtifacts.push(JSON.parse(fs.readFileSync('${DIST_ROOT}/target-os-factory/' + file, 'utf8')));
}
const unbuiltArtifacts = [...targetArtifacts, ...factoryArtifacts]
  .filter(item => item.disk_image_built !== true)
  .map(item => item.role || item.profile || item.artifact || 'unknown');
if (requireReal && unbuiltArtifacts.length) {
  throw new Error('real OS artifacts are required but these are staged only: ' + unbuiltArtifacts.join(', '));
}
const ephIso = fs.existsSync('${DIST_ROOT}/eph-live-os/eph-live-os.manifest.json')
  ? JSON.parse(fs.readFileSync('${DIST_ROOT}/eph-live-os/eph-live-os.manifest.json', 'utf8'))
  : {};
const allReal = targetArtifacts.every(item => item.disk_image_built === true)
  && factoryArtifacts.every(item => item.disk_image_built === true)
  && ['BUILT', 'REAL'].includes(ephIso.artifact_status || '')
  && ephIso.disk_image_built === true;
const nodeSums = fs.readFileSync('${BUNDLE_ROOT}/node-files/SHA256SUMS', 'utf8')
  .trim()
  .split(/\r?\n/)
  .filter(Boolean)
  .map(line => {
    const [sha256, file] = line.trim().split(/\s+/);
    return { file, sha256 };
  });

const agentImages = (imgManifest.images || []).filter(i => i.name === 'eph-agent' || i.name === 'target-agent');
const controlPlaneImages = (imgManifest.images || []).filter(i => i.name !== 'eph-agent' && i.name !== 'target-agent');

const releaseManifest = {
  schema_version: 'metal3.unified-release-manifest/v2',
  generated_at: new Date().toISOString(),
  simulation_baseline: !allReal,
  release_id: lock.release_id,
  kubernetes_version: lock.kubernetes_version,
  cluster_api_version: lock.cluster_api_version,
  metal3_capm3_version: lock.metal3_capm3_version,
  bmo_version: lock.bmo_version,
  ironic_version: lock.ironic_version,
  single_release_lock_path: 'deploy/metal3-offline/release-lock.json',
  release_lock_sha256: crypto.createHash('sha256').update(fs.readFileSync(lockPath)).digest('hex'),
  source_build_lock: {
    path: 'deploy/metal3-offline/source-build/metal3-sources-lock.json',
    release_lock_sha256: sourceLock.release_lock_sha256,
    components: sourceLock.components.map(item => ({
      name: item.name,
      tag: item.pinned_tag,
      commit_sha: item.pinned_commit_sha || null
    }))
  },
  prebaked_binaries: lock.binaries,
  os_images: [
    {
      profile: 'EPH_LIVE_OS',
      distro: 'debian-12-bookworm',
      artifact: 'dist-offline/eph-live-os/eph-live-os-v2.4.0-amd64.iso',
      boot_config_mode: 'NoCloud Seed + iPXE toram',
      k8s_version: lock.kubernetes_version,
      eph_secrets_excluded: false
    },
    {
      profile: 'TARGET_BAREMETAL_OS',
      distro: 'ubuntu-24.04',
      artifacts: [
        'dist-offline/target-node-os/target-node-os-control-plane.metadata.json',
        'dist-offline/target-node-os/target-node-os-pool1.metadata.json',
        'dist-offline/target-node-os/target-node-os-pool2.metadata.json'
      ],
      boot_config_mode: 'CAPI Machine Template',
      k8s_version: lock.kubernetes_version,
      eph_secrets_excluded: true
    },
    {
      profile: 'KUBEVIRT_WORKLOAD_VNF',
      distro: 'ubuntu-24.04 / opensuse-leap-15.6',
      artifact: 'dist-offline/target-os-factory/target-os-ubuntu-24.04-kubevirt_workload_vnf-v2.5.0.manifest.json',
      boot_config_mode: 'CDI DataVolume / PVC + cloudInitNoCloud',
      k8s_version: null,
      eph_secrets_excluded: true
    },
    {
      profile: 'KUBEVIRT_TARGET_K8S_NODE',
      distro: 'ubuntu-24.04 / opensuse-leap-15.6',
      artifact: 'dist-offline/target-os-factory/target-os-ubuntu-24.04-kubevirt_target_k8s_node-' + lock.kubernetes_version + '.manifest.json',
      boot_config_mode: 'CDI DataVolume / PVC + cloudInitNoCloud',
      k8s_version: lock.kubernetes_version,
      eph_secrets_excluded: true
    }
  ],
  agent_images: agentImages,
  kubernetes_control_plane_images: controlPlaneImages,
  audited_node_files: nodeSums,
  os_artifact_evidence: {
    require_real: requireReal,
    all_real: allReal,
    target_baremetal: targetArtifacts.map(item => ({
      role: item.role,
      status: item.artifact_status,
      disk_image_built: item.disk_image_built === true
    })),
    kubevirt: factoryArtifacts.map(item => ({
      profile: item.profile,
      distro: item.distro,
      status: item.artifact_status,
      disk_image_built: item.disk_image_built === true
    }))
  }
};

fs.writeFileSync('${OUT_MANIFEST}', JSON.stringify(releaseManifest, null, 2) + '\n');
console.log('[Release-Manifest] Generated unified Release Manifest at ${OUT_MANIFEST} (OS profiles=4, binaries=' + releaseManifest.prebaked_binaries.length + ', agent_images=' + agentImages.length + ', cp_images=' + controlPlaneImages.length + ')');
"
