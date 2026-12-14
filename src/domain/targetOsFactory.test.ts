/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { apiRouter } from '../server/api';
import { Metal3Engine, globalMetal3Engine } from './metal3';
import {
  TargetOsFactoryEngine,
  globalTargetOsFactoryEngine,
  validateBootTimeNoCloudConfig,
  SUPPORTED_OS_DISTROS,
  OS_PROFILE_SPECS,
} from './targetOsFactory';

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  return app;
}

test('Target OS Factory: Distro specs default to Ubuntu 24.04 LTS with openSUSE Leap 15.6 fallback & decoupled profiles', () => {
  const ubuntu = SUPPORTED_OS_DISTROS.find((d) => d.id === 'ubuntu-24.04');
  const opensuse = SUPPORTED_OS_DISTROS.find((d) => d.id === 'opensuse-leap-15.6');
  assert.ok(ubuntu && ubuntu.default_recommended);
  assert.ok(opensuse && !opensuse.default_recommended);

  const vnfProfile = OS_PROFILE_SPECS.find((p) => p.id === 'KUBEVIRT_WORKLOAD_VNF');
  const k8sProfile = OS_PROFILE_SPECS.find((p) => p.id === 'KUBEVIRT_TARGET_K8S_NODE');
  assert.ok(vnfProfile && !vnfProfile.k8s_components_preinstalled);
  assert.ok(k8sProfile && k8sProfile.k8s_components_preinstalled);
  assert.ok(k8sProfile.build_time_packages.includes('kubeadm'));
  assert.ok(k8sProfile.build_time_packages.includes('kubelet'));
  assert.ok(k8sProfile.build_time_packages.includes('containerd'));
  assert.ok(k8sProfile.build_time_packages.includes('target-agent'));
});

test('NoCloud Boot-Time validator enforces unique identity and rejects EPH secret/token leakage', () => {
  const validSpec = validateBootTimeNoCloudConfig({
    vm_name: 'target-vm-k8s-01',
    profile: 'KUBEVIRT_TARGET_K8S_NODE',
    distro: 'ubuntu-24.04',
    ip_cidr: '10.250.10.91/24',
    ntp_server: '10.240.10.20',
  });
  assert.equal(validSpec.eph_identity_isolated, true);
  assert.equal(validSpec.copied_from_eph, false);
  assert.equal(validSpec.secret_name, 'cloudinit-target-vm-k8s-01-nocloud');
  assert.ok(validSpec.userdata.includes('systemctl enable --now containerd kubelet'));
  assert.ok(validSpec.networkdata.includes('10.250.10.91/24'));

  for (const forbidden of [
    'eph_secret=xyz',
    'eph-token: abc',
    'cat /etc/eph-bootstrap/token',
    '/bin/eph-agent --join',
    'eph-admin.conf',
    'eph_bootstrap_id=node0',
  ]) {
    assert.throws(
      () =>
        validateBootTimeNoCloudConfig({
          vm_name: 'bad-vm-01',
          profile: 'KUBEVIRT_WORKLOAD_VNF',
          distro: 'ubuntu-24.04',
          ip_cidr: '10.250.10.92/24',
          custom_cloud_init_extra: forbidden,
        }),
      /Security Policy Violation/,
    );
  }
});

test('TargetOsFactoryEngine: builds Debian 12 EPH ISO, Target Bare-Metal OS & KubeVirt qcow2 with 8 locked binaries and Release Manifest', () => {
  const engine = new TargetOsFactoryEngine();
  const overview = engine.getOverview();
  assert.equal(overview.simulation_baseline, true);
  assert.equal(overview.default_distro, 'ubuntu-24.04');
  assert.ok(overview.artifacts.length >= 6);
  assert.equal(overview.release_lock.binaries.length, 8);
  for (const bin of ['kubeadm', 'kubelet', 'kubectl', 'clusterctl', 'containerd', 'runc', 'cni-plugins', 'crictl']) {
    assert.ok(overview.release_lock.binaries.some((b: any) => b.name === bin), `Missing Release-Lock binary ${bin}`);
  }
  assert.ok(overview.audited_node_files.length >= 3);
  assert.ok(overview.component_matrix.length >= 14);

  // Build Profile 1: Debian 12 EPH Live OS (ISO + Python3, no qemu-guest-agent)
  const ephIso = engine.triggerBuild({
    profile: 'EPH_LIVE_OS',
    distro: 'debian-12-bookworm',
    version: 'v2.4.1-eph',
    k8s_version: 'v1.31.2',
  }).artifact;
  assert.equal(ephIso.format, 'iso');
  assert.equal(ephIso.distro, 'debian-12-bookworm');
  assert.equal(ephIso.eph_secrets_excluded, false);
  assert.ok(ephIso.sbom_packages.some((p) => p.name === 'python3'));
  assert.ok(ephIso.sbom_packages.some((p) => p.name === 'cni-plugins'));

  // Build Profile 2: Target Bare-Metal OS (zero EPH secrets)
  const bareMetal = engine.triggerBuild({
    profile: 'TARGET_BAREMETAL_OS',
    distro: 'ubuntu-24.04',
    version: 'v1.31.2-bm2',
  }).artifact;
  assert.equal(bareMetal.eph_secrets_excluded, true);
  assert.equal(bareMetal.post_build_checks.zero_eph_identity_leaked, true);
  assert.equal(bareMetal.post_build_checks.node_files_sha256_verified, true);

  // Build Profile 3B on Ubuntu 24.04
  const builtK8s = engine.triggerBuild({
    distro: 'ubuntu-24.04',
    profile: 'KUBEVIRT_TARGET_K8S_NODE',
    version: 'v1.31.3-node',
    k8s_version: 'v1.31.3',
    format: 'qcow2',
  }).artifact;
  assert.equal(builtK8s.channel, 'active');
  assert.equal(builtK8s.eph_secrets_excluded, true);
  assert.equal(builtK8s.stages.length, 9);
  assert.equal(builtK8s.stages.filter((s) => s.layer === 'build-time').length, 6);
  assert.equal(builtK8s.stages.filter((s) => s.layer === 'boot-time').length, 3);
  assert.ok(builtK8s.sbom_packages.some((p) => p.name === 'kubeadm' && p.version === 'v1.31.3'));

  // Validate SBOM & Rollback back to seeded v1.31.2
  const sbomCheck = engine.performArtifactAction(builtK8s.id, 'validate-sbom');
  assert.ok(sbomCheck.message.includes('zero EPH secret leakage'));

  const rolled = engine.performArtifactAction(builtK8s.id, 'rollback');
  assert.equal(rolled.artifact.id, 'fact-ubuntu-k8s-v1.31.2');
  assert.equal(rolled.artifact.channel, 'active');
  assert.equal(engine.getArtifactById(builtK8s.id)?.channel, 'superseded');

  // Build openSUSE Leap 15.6 fallback in raw format
  const suseRaw = engine.triggerBuild({
    distro: 'opensuse-leap-15.6',
    profile: 'KUBEVIRT_WORKLOAD_VNF',
    version: 'v15.6.2',
    format: 'raw',
  }).artifact;
  assert.equal(suseRaw.distro, 'opensuse-leap-15.6');
  assert.equal(suseRaw.format, 'raw');
  assert.equal(suseRaw.eph_secrets_excluded, true);

  // Unified Release Manifest binds OS images, 8 binaries, Agent OCI images, K8s CP images & /node_files
  const rm = engine.buildUnifiedReleaseManifest(process.cwd());
  assert.equal(rm.prebaked_binaries.length, 8);
  assert.ok(rm.os_images.some((o) => o.profile === 'EPH_LIVE_OS'));
  assert.ok(rm.os_images.some((o) => o.profile === 'TARGET_BAREMETAL_OS'));
  assert.ok(rm.os_images.some((o) => o.profile === 'KUBEVIRT_TARGET_K8S_NODE'));
  assert.ok(rm.agent_images.length >= 2);
  assert.ok(rm.kubernetes_control_plane_images.length >= 6);
  assert.ok(rm.audited_node_files.length >= 3);
});

test('Metal3 OS Factory & KubeVirt CDI Persistent VM + Postflight REST API end-to-end', async () => {
  globalTargetOsFactoryEngine.reset();
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Capability status, OS factory overview & Unified Release Manifest
    const capRes = await fetch(`http://127.0.0.1:${port}/api/v1/platform/capability-status`);
    assert.equal(capRes.status, 200);
    const capBody = await capRes.json();
    assert.equal(capBody.simulation_baseline, true);
    assert.equal(capBody.default_os_distro, 'ubuntu-24.04');
    assert.equal(capBody.eph_os_distro, 'debian-12-bookworm');

    const ovRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/overview`);
    assert.equal(ovRes.status, 200);
    const ovBody = await ovRes.json();
    assert.equal(ovBody.data.default_distro, 'ubuntu-24.04');
    assert.equal(ovBody.data.release_lock.binaries.length, 8);

    const rmRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/release-manifest`);
    assert.equal(rmRes.status, 200);
    const rmBody = await rmRes.json();
    assert.equal(rmBody.data.prebaked_binaries.length, 8);
    assert.ok(rmBody.data.os_images.length >= 4);

    // 2. RBAC enforcement on build trigger
    const deniedBuild = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/builds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_security_approver' },
      body: JSON.stringify({ distro: 'ubuntu-24.04', profile: 'KUBEVIRT_TARGET_K8S_NODE', version: 'v1.31.9' }),
    });
    assert.equal(deniedBuild.status, 403);

    // 3. Build & auto-publish into Image Center
    const buildRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/builds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        distro: 'ubuntu-24.04',
        profile: 'KUBEVIRT_TARGET_K8S_NODE',
        version: 'v1.31.5-ci',
        k8s_version: 'v1.31.5',
        format: 'qcow2',
      }),
    });
    assert.equal(buildRes.status, 200);
    const buildBody = await buildRes.json();
    const publishedImageId = buildBody.data.published_image.id;
    assert.ok(publishedImageId);
    assert.equal(buildBody.data.artifact.eph_secrets_excluded, true);

    // Confirm Image Center catalog received it
    const imgsRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images`);
    const imgsBody = await imgsRes.json();
    assert.ok(imgsBody.data.items.some((i: any) => i.id === publishedImageId));

    // 4. Reject VM provisioning attempting EPH secret leakage
    const badVmRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'vm-eph-leak-test',
        os_profile: 'KUBEVIRT_TARGET_K8S_NODE',
        os_distro: 'ubuntu-24.04',
        custom_cloud_init_extra: 'copy /etc/eph-bootstrap/eph_secret',
      }),
    });
    assert.equal(badVmRes.status, 400);

    // 5. Provision persistent KubeVirt Target K8s VM backed by built OS image + CDI + NoCloud
    const vmRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'vm-target-k8s-worker-09',
        vnf_vendor: 'Target K8s Node',
        vnf_role: '3PP_UPF',
        os_profile: 'KUBEVIRT_TARGET_K8S_NODE',
        os_distro: 'ubuntu-24.04',
        vm_image_id: publishedImageId,
        ip_cidr: '10.250.10.99/24',
        ntp_server: '10.240.10.20',
      }),
    });
    assert.equal(vmRes.status, 200);
    const vmBody = await vmRes.json();
    assert.equal(vmBody.data.eph_identity_isolated, true);
    assert.equal(vmBody.data.pvc_name, 'dv-vm-target-k8s-worker-09-root');
    assert.equal(vmBody.data.cloud_init_secret, 'cloudinit-vm-target-k8s-worker-09-nocloud');

    // 6. Inspect YAML manifest: MUST use CDI DataVolume + cloudInitNoCloud Secret, NEVER containerDisk
    const yamlRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms/vm-target-k8s-worker-09/manifest`);
    assert.equal(yamlRes.status, 200);
    const yamlBody = await yamlRes.json();
    const yaml: string = yamlBody.data.yaml;
    assert.ok(yaml.includes('kind: VirtualMachine'));
    assert.ok(yaml.includes('kind: DataVolume'));
    assert.ok(yaml.includes('cloudInitNoCloud:'));
    assert.ok(yaml.includes('kind: Secret'));
    assert.ok(yaml.includes('metal3.io/eph-secrets-excluded: "true"'));
    assert.ok(!yaml.includes('containerDisk:'), 'Persistent VM manifest must not fall back to containerDisk');

    // 7. Execute Postflight health verification
    const pfRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms/vm-target-k8s-worker-09/postflight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(pfRes.status, 200);
    const pfBody = await pfRes.json();
    assert.equal(pfBody.data.postflight_health.guest_agent_ready, true);
    assert.equal(pfBody.data.postflight_health.pvc_bound, true);
    assert.equal(pfBody.data.postflight_health.chrony_synced, true);
    assert.equal(pfBody.data.postflight_health.containerd_active, true);
    assert.equal(pfBody.data.postflight_health.kubelet_ready, true);
    assert.equal(pfBody.data.postflight_health.k8s_node_ready, true);
    assert.equal(pfBody.data.postflight_health.eph_secret_clean, true);

    // 8. Execute upgrade-image & rollback-image lifecycle
    const upgRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms/vm-target-k8s-worker-09/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ action: 'upgrade-image' }),
    });
    assert.equal(upgRes.status, 200);
    const upgBody = await upgRes.json();
    assert.ok(upgBody.data.vm_image_uri.includes('v2.5.0'));

    const rbRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms/vm-target-k8s-worker-09/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ action: 'rollback-image' }),
    });
    assert.equal(rbRes.status, 200);
    const rbBody = await rbRes.json();
    assert.ok(rbBody.data.vm_image_uri.includes('v2.4.2'));

    // Cleanup
    const delRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms/vm-target-k8s-worker-09`, {
      method: 'DELETE',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(delRes.status, 200);
  } finally {
    server.close();
  }
});

test('Full-Auto UI Build-All, Pod OCI Build & One-Click 3-Target Deployment (BareMetal OS, VM, Pod) APIs', async () => {
  const engine = new TargetOsFactoryEngine();
  const suite = engine.triggerFullAutoBuildSuite({ version: 'v2.9.0', k8s_version: 'v1.31.2' });
  assert.equal(suite.artifacts.length, 4);
  assert.ok(suite.artifacts.some((a) => a.profile === 'EPH_LIVE_OS' && a.format === 'iso'));
  assert.ok(suite.artifacts.some((a) => a.profile === 'TARGET_BAREMETAL_OS'));
  assert.ok(suite.artifacts.some((a) => a.profile === 'KUBEVIRT_WORKLOAD_VNF'));
  assert.ok(suite.artifacts.some((a) => a.profile === 'KUBEVIRT_TARGET_K8S_NODE'));

  globalTargetOsFactoryEngine.reset();
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Full-Auto Build-All (OS + Pod OCI)
    const autoRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/auto-build-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ version: 'v2.9.1', k8s_version: 'v1.31.2' }),
    });
    assert.equal(autoRes.status, 200);
    const autoData = (await autoRes.json()).data;
    assert.equal(autoData.os_artifacts.length, 4);
    assert.equal(autoData.pod_oci_images.length, 3);
    assert.equal(autoData.stages.length, 5);

    // 2. Build custom Pod OCI image
    const podBuildRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images/build-pod-oci`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ name: 'upf-fastpath', target_pool: 'pool2', version: 'v2.9.1' }),
    });
    assert.equal(podBuildRes.status, 200);
    const builtPodImg = (await podBuildRes.json()).data;
    assert.equal(builtPodImg.category, 'POD_CONTAINER');
    assert.equal(builtPodImg.image_pull_policy, 'Never');
    assert.equal(builtPodImg.sync_progress_percent, 100);

    // 3. One-Click Deploy BareMetal OS, KubeVirt VM, and Pool 2 Pod
    const bmDeployRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/deploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ target_type: 'BAREMETAL_OS', artifact_id: autoData.os_artifacts[1].id }),
    });
    assert.equal(bmDeployRes.status, 200);
    const bmData = (await bmDeployRes.json()).data;
    assert.equal(bmData.target_type, 'BAREMETAL_OS');
    assert.equal(bmData.status, 'DEPLOYED');
    assert.equal(bmData.cluster.status, 'HEALTHY_OPERATIONAL');
    assert.equal(bmData.cluster.progress_percent, 100);
    assert.ok(bmData.cluster.stages.every((s: any) => s.status === 'COMPLETED'));

    const [bmhRes, logsRes] = await Promise.all([
      fetch(`http://127.0.0.1:${port}/api/v1/metal3/bmh`),
      fetch(`http://127.0.0.1:${port}/api/v1/metal3/logs`),
    ]);
    assert.equal(bmhRes.status, 200);
    assert.equal(logsRes.status, 200);
    const bmhList = (await bmhRes.json()).data;
    const logsList = (await logsRes.json()).data;
    assert.ok(
      bmhList.some(
        (h: any) =>
          h.target_cluster_id === bmData.cluster.id &&
          h.provisioning_status === 'ActiveInCluster' &&
          h.boot_image === bmData.artifact_name,
      ),
    );
    assert.ok(logsList.some((l: any) => l.raw_output?.includes('clusterctl move completed')));

    const vmDeployRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/deploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ target_type: 'KUBEVIRT_VM', artifact_id: autoData.os_artifacts[2].id }),
    });
    assert.equal(vmDeployRes.status, 200);
    const vmData = (await vmDeployRes.json()).data;
    assert.equal(vmData.target_type, 'KUBEVIRT_VM');
    assert.equal(vmData.status, 'Running');

    const podDeployRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/deploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ target_type: 'POD_OCI', image_id: builtPodImg.id }),
    });
    assert.equal(podDeployRes.status, 200);
    const podData = (await podDeployRes.json()).data;
    assert.equal(podData.target_type, 'POD_OCI');
    assert.equal(podData.status, 'Running');
  } finally {
    server.close();
  }
});

test('Site Network LLD Import, Validation, Dual-Spec Sync & System Default VLAN Fallback', async () => {
  globalTargetOsFactoryEngine.reset();
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Default state is SYSTEM_DEFAULT with VLANs 100/101/200/300/301
    const initLldRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/network/lld`);
    assert.equal(initLldRes.status, 200);
    const initLld = (await initLldRes.json()).data;
    assert.equal(initLld.active.mode, 'SYSTEM_DEFAULT');
    assert.equal(initLld.active.planes.k8s_init.vlan_id, 100);
    assert.equal(initLld.active.planes.pxe_provisioning.vlan_id, 101);
    assert.equal(initLld.active.planes.external_data.vlan_id, 200);
    assert.equal(initLld.active.planes.rook_ceph_external.vlan_id, 300);

    // 2. Deploying a cluster before LLD import uses SYSTEM_DEFAULT
    const defaultClusterRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'default-net-cluster',
        k8s_version: 'v1.31.2',
        cni: 'Multus + Calico + OVS-DPDK',
        boot_image: 'ubuntu-24.04-metal3-master-prebaked.qcow2',
        scale: { control_plane_nodes: 3, worker_nodes: 4, gpu_nodes: 0 },
      }),
    });
    assert.equal(defaultClusterRes.status, 200);
    const defaultCluster = (await defaultClusterRes.json()).data;
    assert.equal(defaultCluster.network_design.mode, 'SYSTEM_DEFAULT');
    assert.equal(defaultCluster.network_design.planes.k8s_init.vlan_id, 100);
    assert.equal(defaultCluster.network_design.planes.external_data.vlan_id, 200);

    // 3. Invalid LLD (VLAN > 4094 or overlapping CIDR) must be rejected with 400
    const badVlanRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/network/lld/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        site_name: 'bad-vlan-site',
        planes: { k8s_init: { vlan_id: 5000 } },
      }),
    });
    assert.equal(badVlanRes.status, 400);

    const overlapRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/network/lld/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        site_name: 'overlap-site',
        planes: {
          k8s_init: { vlan_id: 120, cidr: '10.251.1.0/24', gateway: '10.251.1.1' },
          external_data: { vlan_id: 220, cidr: '10.251.0.0/16', gateway: '10.251.0.1' },
        },
      }),
    });
    assert.equal(overlapRes.status, 400);

    // 4. Import valid CSV Site Network LLD
    const csvPayload = [
      'plane_id,vlan_id,cidr,gateway,mtu,interfaces',
      'bmc_oob,110,192.168.110.0/24,192.168.110.1,1500,bmc0',
      'pxe_provisioning,111,172.24.0.0/24,172.24.0.1,1500,eth0',
      'k8s_init,112,10.240.112.0/24,10.240.112.1,1500,eno1|eno2',
      'external_data,210,10.251.0.0/16,10.251.0.1,9000,ens1f0|ens1f1',
      'rook_ceph_external,310,10.241.110.0/24,10.241.110.1,9000,ens2f0|ens2f1',
      'rook_ceph_init,311,10.242.120.0/24,10.242.120.1,9000,bond0.311',
    ].join('\n');

    const importCsvRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/network/lld/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        raw_content: csvPayload,
        format: 'csv',
        site_name: 'shanghai-dc2-csv',
      }),
    });
    assert.equal(importCsvRes.status, 200);
    const csvImported = (await importCsvRes.json()).data;
    assert.equal(csvImported.active.mode, 'SITE_LLD');
    assert.equal(csvImported.active.planes.k8s_init.vlan_id, 112);
    assert.equal(csvImported.active.planes.external_data.vlan_id, 210);

    // Dual-network spec must dynamically reflect the imported LLD
    const specRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/network/spec`);
    assert.equal(specRes.status, 200);
    const specData = (await specRes.json()).data;
    assert.equal(specData.control_network.vlan, 112);
    assert.equal(specData.control_network.cidr, '10.240.112.0/24');
    assert.equal(specData.data_network.vlan, 210);
    assert.equal(specData.data_network.cidr, '10.251.0.0/16');

    // 5. BareMetal OS deploy automatically uses active SITE_LLD unless overridden
    const bmLldDeployRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/deploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ target_type: 'BAREMETAL_OS', name: 'lld-bm-cluster' }),
    });
    assert.equal(bmLldDeployRes.status, 200);
    const bmLldData = (await bmLldDeployRes.json()).data;
    assert.equal(bmLldData.network_design.mode, 'SITE_LLD');
    assert.equal(bmLldData.network_design.planes.k8s_init.vlan_id, 112);
    assert.equal(bmLldData.network_design.planes.external_data.vlan_id, 210);

    // Explicit use_system_default_network=true falls back to defaults even when LLD active
    const forceDefaultRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'forced-default-cluster',
        use_system_default_network: true,
        scale: { control_plane_nodes: 3, worker_nodes: 2, gpu_nodes: 0 },
      }),
    });
    assert.equal(forceDefaultRes.status, 200);
    const forcedCluster = (await forceDefaultRes.json()).data;
    assert.equal(forcedCluster.network_design.mode, 'SYSTEM_DEFAULT');
    assert.equal(forcedCluster.network_design.planes.k8s_init.vlan_id, 100);

    // 6. Reset restores SYSTEM_DEFAULT
    const resetRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/network/lld/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(resetRes.status, 200);
    const resetData = (await resetRes.json()).data;
    assert.equal(resetData.active.mode, 'SYSTEM_DEFAULT');
    assert.equal(resetData.active.planes.k8s_init.vlan_id, 100);
    assert.equal(resetData.dual_spec.data_network.vlan, 200);
  } finally {
    server.close();
  }
});

test('TargetOsFactoryEngine & Metal3Engine persist built artifacts, build jobs, and managed images across Disk WAL reload', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-os-factory-'));
  const osFactoryWal = path.join(tmpDir, 'target-os-factory-wal.json');
  const metal3Wal = path.join(tmpDir, 'metal3-wal.json');

  try {
    const f1 = new TargetOsFactoryEngine(osFactoryWal);
    const { artifact, build_job } = f1.triggerBuild({
      distro: 'ubuntu-24.04',
      profile: 'KUBEVIRT_TARGET_K8S_NODE',
      version: 'v1.31.8-wal',
      k8s_version: 'v1.31.8',
      format: 'qcow2',
      extra_packages: ['chrony', 'jq'],
    });
    assert.equal(f1.getStorageStatus().backend, 'file_wal');
    assert.ok(artifact.sbom_packages.some((p) => p.name === 'jq'));

    const m1 = new Metal3Engine(metal3Wal);
    const podImg = m1.registerManagedImage({
      name: 'wal-custom-pod-oci',
      category: 'POD_CONTAINER',
      format: 'oci-tar',
      version: 'v2.9.9',
      arch: 'amd64',
      size_display: '220 MB',
      source_uri: 'registry.metal3.local:5000/telco-cnf/wal-custom-pod:v2.9.9',
      target_pool: 'pool2',
      storage_class: 'none',
      hugepages_required: true,
      build_recipe: {
        kind: 'POD_OCI',
        base_image: 'registry.metal3.local:5000/base/ubuntu-24.04-minimal:24.04',
        dockerfile_content: 'FROM registry.metal3.local:5000/base/ubuntu-24.04-minimal:24.04\nEXPOSE 8080',
        build_command: 'buildah bud --network=none -t registry.metal3.local:5000/telco-cnf/wal-custom-pod:v2.9.9 .',
        packages: ['iproute2'],
        ports: [8080],
        entrypoint: '/usr/local/bin/wal-custom-pod',
      },
    });
    m1.performManagedImageAction(podImg.id, 'preheat');

    // Reload from Disk WAL
    const f2 = new TargetOsFactoryEngine(osFactoryWal);
    assert.equal(f2.getStorageStatus().backend, 'file_wal');
    const reloadedArt = f2.getArtifactById(artifact.id);
    assert.ok(reloadedArt, 'OS Factory artifact should reload from WAL');
    assert.equal(reloadedArt.version, 'v1.31.8-wal');
    const reloadedJob = f2.getBuildJobById(build_job.id);
    assert.ok(reloadedJob, 'OS Factory build job should reload from WAL');
    assert.equal(reloadedJob.status, 'PASSED');

    const bundle = f2.buildArtifactOfflineBundle(artifact.id, process.cwd());
    assert.equal(bundle.schema_version, 'metal3.os-artifact-bundle/v1');
    assert.equal(bundle.sbom_spdx_json.spdxVersion, 'SPDX-2.3');
    assert.ok(bundle.dockerfile_content.includes('FROM '));
    assert.ok(bundle.checksums_sha256.includes(artifact.sha256));

    const m2 = new Metal3Engine(metal3Wal);
    assert.equal(m2.getStorageStatus().backend, 'file_wal');
    const reloadedPod = m2.managedImages.get(podImg.id);
    assert.ok(reloadedPod, 'Managed Pod OCI image should reload from WAL');
    assert.equal(reloadedPod.status, 'Preheated');
    assert.equal(reloadedPod.build_recipe?.ports?.[0], 8080);

    const podBundle = m2.buildManagedImageOfflineBundle(podImg.id);
    assert.equal(podBundle.schema_version, 'metal3.image-offline-bundle/v1');
    assert.equal(podBundle.zero_github_verified, true);
    assert.ok(podBundle.deployment_yaml.includes('imagePullPolicy: Never'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('OS Factory Build Jobs, Offline Artifact/Image Bundles, Pod OCI Air-Gap Guard & NoCloud REST APIs', async () => {
  globalTargetOsFactoryEngine.reset();
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Health endpoint reports target_os_factory_wal
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
    assert.equal(healthRes.status, 200);
    const healthBody = await healthRes.json();
    assert.ok(healthBody.components?.storage?.target_os_factory_wal);

    // 2. Trigger OS Factory build -> verifies build_job & published_image_id linking
    const buildRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/builds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        distro: 'ubuntu-24.04',
        profile: 'TARGET_BAREMETAL_OS',
        version: 'v1.31.6-api',
        k8s_version: 'v1.31.6',
        format: 'qcow2',
        extra_packages: ['chrony', 'nvme-cli'],
      }),
    });
    assert.equal(buildRes.status, 200);
    const buildBody = await buildRes.json();
    const artifactId = buildBody.data.artifact.id;
    const jobId = buildBody.data.build_job.id;
    const publishedImageId = buildBody.data.published_image.id;
    assert.equal(buildBody.data.artifact.published_image_id, publishedImageId);
    assert.equal(buildBody.data.build_job.kind, 'OS_IMAGE');

    // 3. List & inspect build jobs (+ 404 unknown job)
    const jobsRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/builds?limit=25`);
    assert.equal(jobsRes.status, 200);
    const jobsBody = await jobsRes.json();
    assert.ok(jobsBody.data.items.some((j: any) => j.id === jobId));

    const singleJobRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/builds/${jobId}`);
    assert.equal(singleJobRes.status, 200);
    const singleJobBody = await singleJobRes.json();
    assert.equal(singleJobBody.data.id, jobId);
    assert.ok(Array.isArray(singleJobBody.data.logs) && singleJobBody.data.logs.length > 0);

    const missingJobRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/builds/job-nonexistent-999`);
    assert.equal(missingJobRes.status, 404);

    // 4. Download OS Factory Artifact Offline Bundle & Image Center Bundle
    const artBundleRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/artifacts/${artifactId}/bundle`);
    assert.equal(artBundleRes.status, 200);
    const artBundleBody = await artBundleRes.json();
    assert.equal(artBundleBody.data.sbom_spdx_json.spdxVersion, 'SPDX-2.3');
    assert.ok(artBundleBody.data.checksums_sha256.includes(buildBody.data.artifact.sha256));

    const imgBundleRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images/${publishedImageId}/bundle`);
    assert.equal(imgBundleRes.status, 200);
    const imgBundleBody = await imgBundleRes.json();
    assert.equal(imgBundleBody.data.zero_github_verified, true);
    assert.ok(imgBundleBody.data.deployment_yaml.includes('kind: Metal3MachineTemplate'));

    // 5. Build custom Pod OCI image & verify Air-Gap block on public registries
    const badPodRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images/build-pod-oci`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'bad-public-pod',
        base_image: 'docker.io/library/nginx:latest',
      }),
    });
    assert.equal(badPodRes.status, 400);
    const badPodBody = await badPodRes.json();
    assert.equal(badPodBody.error.code, 'AIRGAP_GITHUB_BLOCKED');

    const goodPodRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images/build-pod-oci`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'quantum-edge-worker',
        target_pool: 'pool2',
        version: 'v2.7.0',
        base_image: 'registry.metal3.local:5000/base/ubuntu-24.04-minimal:24.04',
        packages: ['iproute2', 'ethtool', 'jq'],
        ports: [8080, 9443],
      }),
    });
    assert.equal(goodPodRes.status, 200);
    const goodPodBody = await goodPodRes.json();
    assert.equal(goodPodBody.data.category, 'POD_CONTAINER');
    assert.equal(goodPodBody.data.build_recipe.ports[1], 9443);
    assert.equal(goodPodBody.build_job.kind, 'POD_OCI');

    const podBundleRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images/${goodPodBody.data.id}/bundle`);
    assert.equal(podBundleRes.status, 200);
    const podBundleBody = await podBundleRes.json();
    assert.ok(podBundleBody.data.deployment_yaml.includes('imagePullPolicy: Never'));

    // 6. NoCloud Boot-Time validator REST API (valid + EPH leak violation)
    const validNoCloudRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/nocloud/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vm_name: 'vnf-node-08',
        profile: 'KUBEVIRT_TARGET_K8S_NODE',
        distro: 'ubuntu-24.04',
        ip_cidr: '10.250.10.88/24',
        ntp_server: '10.240.10.20',
      }),
    });
    assert.equal(validNoCloudRes.status, 200);
    const validNoCloudBody = await validNoCloudRes.json();
    assert.equal(validNoCloudBody.data.eph_identity_isolated, true);
    assert.equal(validNoCloudBody.data.secret_name, 'cloudinit-vnf-node-08-nocloud');

    const badNoCloudRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/nocloud/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vm_name: 'vnf-leak-test',
        profile: 'KUBEVIRT_WORKLOAD_VNF',
        distro: 'ubuntu-24.04',
        ip_cidr: '10.250.10.89/24',
        custom_cloud_init_extra: 'cat /etc/eph-bootstrap/eph-admin.conf',
      }),
    });
    assert.equal(badNoCloudRes.status, 400);
    const badNoCloudBody = await badNoCloudRes.json();
    assert.equal(badNoCloudBody.error.code, 'NOCLOUD_POLICY_VIOLATION');
  } finally {
    server.close();
  }
});



