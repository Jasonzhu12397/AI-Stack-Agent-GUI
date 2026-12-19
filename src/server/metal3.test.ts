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
import { apiRouter } from './api';
import { globalMetal3Engine } from '../domain/metal3';
import { globalDay2LifecycleEngine } from '../domain/day2LifecycleEngine';
import { globalStore } from './store';

process.env.NODE_ENV = 'test';
process.env.INFRA_AUTH_TEST_BYPASS = '1';
globalStore.currentPrincipalId = 'usr_platform_admin';

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  return app;
}

test('Metal3 API: /metal3/status and /metal3/eph-node return bootstrap node and agent state', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const statusRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.ok(statusBody.data);
    assert.equal(statusBody.data.eph_node.status, 'ONLINE');
    assert.equal(statusBody.data.eph_node.k8s_version, 'v1.35.0');
    assert.ok(statusBody.data.stats.total_bmh_hosts > 0);

    const ephRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/eph-node`);
    assert.equal(ephRes.status, 200);
    const ephBody = await ephRes.json();
    assert.equal(ephBody.data.role, 'SINGLE_NODE_BOOTSTRAP_K8S');
    assert.ok(ephBody.data.components.length >= 7);
    assert.equal(ephBody.data.agent_daemon.status, 'ACTIVE_AUTONOMOUS');
  } finally {
    server.close();
  }
});

test('Metal3 API: /metal3/bmh lists hosts and executes Redfish power actions', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const bmhRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/bmh`);
    assert.equal(bmhRes.status, 200);
    const bmhBody = await bmhRes.json();
    assert.ok(Array.isArray(bmhBody.data));
    assert.ok(bmhBody.data.length >= 10);

    const targetHost = bmhBody.data[0];
    const pwrRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/bmh/${targetHost.name}/power`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reboot' }),
    });
    assert.equal(pwrRes.status, 200);
    const pwrBody = await pwrRes.json();
    assert.equal(pwrBody.success, true);
    assert.equal(pwrBody.data.power_status, 'REBOOTING');
  } finally {
    server.close();
  }
});

test('Metal3 API: creates target cluster and dispatches autonomous agent command', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    // 1. Dispatch custom command to eph-node agent
    const cmdRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/agent/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: '巡检机房全部裸机 Redfish 带外硬件资产' }),
    });
    assert.equal(cmdRes.status, 200);
    const cmdBody = await cmdRes.json();
    assert.equal(cmdBody.success, true);
    assert.ok(cmdBody.data.decision);
    assert.ok(cmdBody.data.actions_taken.length > 0);

    // 2. Create target cluster
    const clRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'test-h100-cluster-auto',
        k8s_version: 'v1.31.2',
        cni: 'Multus + Calico + OVS-DPDK + Multi-SR-IOV/DPDK',
        scale: {
          control_plane_nodes: 3,
          worker_nodes: 16,
          gpu_nodes: 16,
        },
      }),
    });
    assert.equal(clRes.status, 200);
    const clBody = await clRes.json();
    assert.equal(clBody.success, true);
    assert.equal(clBody.data.name, 'test-h100-cluster-auto');
    assert.equal(clBody.data.scale.total_nodes, 19);

    // 3. Trigger pivot
    const pivRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/${clBody.data.id}/pivot`, {
      method: 'POST',
    });
    assert.equal(pivRes.status, 200);
    const pivBody = await pivRes.json();
    assert.equal(pivBody.success, true);
  } finally {
    server.close();
  }
});

test('Metal3 API: provides agent live status, stream-filtered logs and baremetal host telemetry', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    // 1. Agent status endpoint
    const agRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/agent/status`);
    assert.equal(agRes.status, 200);
    const agBody = await agRes.json();
    assert.ok(agBody.data);
    assert.equal(agBody.data.status, 'OFFLINE');
    assert.equal(agBody.data.cpu_usage_percent, null);
    assert.equal(agBody.data.memory_used_mb, null);
    assert.equal(agBody.data.mtls_state, 'UNKNOWN');
    assert.equal(agBody.data.registered, false);

    // 2. Stream-filtered logs: agent, k8s-install, ironic-redirect
    const streamAgentRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/logs?stream=agent`);
    assert.equal(streamAgentRes.status, 200);
    const streamAgentBody = await streamAgentRes.json();
    assert.ok(Array.isArray(streamAgentBody.data));
    assert.ok(streamAgentBody.data.length > 0);
    assert.ok(streamAgentBody.data.every((l: any) => l.stream === 'agent'));

    const streamK8sRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/logs?stream=k8s-install`);
    assert.equal(streamK8sRes.status, 200);
    const streamK8sBody = await streamK8sRes.json();
    assert.ok(Array.isArray(streamK8sBody.data));
    assert.ok(streamK8sBody.data.length > 0);
    assert.ok(streamK8sBody.data.every((l: any) => l.stream === 'k8s-install'));

    const streamIroRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/logs?stream=ironic-redirect`);
    assert.equal(streamIroRes.status, 200);
    const streamIroBody = await streamIroRes.json();
    assert.ok(Array.isArray(streamIroBody.data));
    assert.ok(streamIroBody.data.length > 0);
    assert.ok(streamIroBody.data.every((l: any) => l.stream === 'ironic-redirect'));

    // 3. Single host details with IP addresses, sensors, and SOL console logs
    const hostRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/bmh/bmh-gpu-supernode-01`);
    assert.equal(hostRes.status, 200);
    const hostBody = await hostRes.json();
    assert.ok(hostBody.data);
    assert.ok(hostBody.data.ip_addresses.bmc_ip);
    assert.ok(hostBody.data.ip_addresses.provisioning_ip);
    assert.ok(hostBody.data.sensors.cpu_temp_c > 0);
    assert.ok(hostBody.data.sensors.fan_speed_rpm > 0);
    assert.ok(Array.isArray(hostBody.data.serial_console_recent));
    assert.ok(hostBody.data.serial_console_recent.length > 0);
  } finally {
    server.close();
  }
});

test('Metal3 API: AI Agent orchestrates cluster scale up, scale down, and rolling version upgrade', async () => {
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const clusterId = 'cluster_ai_superpod_01';

    // 1. Scale Up: Expand worker nodes
    const scaleUpRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/${clusterId}/scale`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ worker_nodes: 72, gpu_nodes: 64 }),
    });
    assert.equal(scaleUpRes.status, 200);
    const scaleUpBody = await scaleUpRes.json();
    assert.equal(scaleUpBody.success, true);
    assert.equal(scaleUpBody.data.scale.worker_nodes, 72);
    assert.equal(scaleUpBody.data.scale.gpu_nodes, 64);
    assert.equal(scaleUpBody.data.scale.total_nodes, 75);

    // 2. Scale Down Single Node: Cordon & Drain
    const drainRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/${clusterId}/scale-down-node`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host_name: 'bmh-compute-worker-04' }),
    });
    assert.equal(drainRes.status, 200);
    const drainBody = await drainRes.json();
    assert.equal(drainBody.success, true);
    assert.equal(drainBody.data.host.provisioning_status, 'Available');
    assert.equal(drainBody.data.host.power_status, 'OFF');

    // 3. Cluster Version Rolling Upgrade
    const upgRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/${clusterId}/upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target_k8s_version: 'v1.36.0' }),
    });
    assert.equal(upgRes.status, 200);
    const upgBody = await upgRes.json();
    assert.equal(upgBody.success, true);
    assert.equal(upgBody.data.k8s_version, 'v1.36.0');
  } finally {
    server.close();
  }
});


test('Metal3 API: applies supported Kubernetes versions and rejects unsupported targets', async () => {
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const clusterId = 'cluster_ai_superpod_01';

    for (const targetVersion of ['v1.36.0']) {
      const response = await fetch('http://127.0.0.1:' + port + '/api/v1/metal3/clusters/' + clusterId + '/upgrade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_k8s_version: targetVersion }),
      });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.success, true);
      assert.equal(body.data.k8s_version, targetVersion);
    }

    const unsupportedResponse = await fetch(
      'http://127.0.0.1:' + port + '/api/v1/metal3/clusters/' + clusterId + '/upgrade',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_k8s_version: 'v1.34.0' }),
      }
    );
    assert.equal(unsupportedResponse.status, 400);
    const unsupportedBody = await unsupportedResponse.json();
    assert.equal(unsupportedBody.error.code, 'UNSUPPORTED_KUBERNETES_VERSION');

    const downgradeResponse = await fetch(
      'http://127.0.0.1:' + port + '/api/v1/metal3/clusters/' + clusterId + '/upgrade',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_k8s_version: 'v1.33.2' }),
      }
    );
    assert.equal(downgradeResponse.status, 400);
    const downgradeBody = await downgradeResponse.json();
    assert.equal(downgradeBody.error.code, 'INVALID_KUBERNETES_VERSION_TRANSITION');
  } finally {
    server.close();
  }
});

test('Metal3 API: Kubernetes Version Matrix & Fleet Node Version Selector (v1.33 ~ v1.36)', async () => {
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    // 1. GET /api/v1/metal3/k8s-versions
    const verRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/k8s-versions`);
    assert.equal(verRes.status, 200);
    const verBody = await verRes.json();
    assert.equal(verBody.success, true);
    assert.ok(Array.isArray(verBody.data));
    assert.ok(verBody.data.length >= 4);

    // Verify presence of bleeding-edge v1.36.0, production v1.35.0, enterprise v1.33.2
    const v136 = verBody.data.find((v: any) => v.version === 'v1.36.0');
    const v135 = verBody.data.find((v: any) => v.version === 'v1.35.0');
    const v133 = verBody.data.find((v: any) => v.version === 'v1.33.2');
    assert.ok(v136, 'Must support v1.36.0');
    assert.ok(v135, 'Must support v1.35.0');
    assert.ok(v136.dra_version);
    assert.ok(v135.roce_optimized);

    // 2. POST /api/v1/metal3/clusters/:id/upgrade to v1.35.0 with policy 'rolling'
    const clusterId = 'cluster_ai_superpod_01';
    const upgradeRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/${clusterId}/upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target_k8s_version: 'v1.36.0',
        policy: 'rolling',
        drain_timeout: 300,
      }),
    });
    assert.equal(upgradeRes.status, 200);
    const upgradeBody = await upgradeRes.json();
    assert.equal(upgradeBody.success, true);
    assert.equal(upgradeBody.data.k8s_version, 'v1.36.0');
    assert.equal(upgradeBody.policy, 'rolling');

    // 3. POST /api/v1/metal3/nodes/version-apply for single node v1.36.0
    const nodeApplyRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/nodes/version-apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        node_name: 'bmh-gpu-supernode-01',
        target_k8s_version: 'v1.36.0',
        policy: 'canary',
        drain_timeout: 180,
      }),
    });
    assert.equal(nodeApplyRes.status, 200);
    const nodeApplyBody = await nodeApplyRes.json();
    assert.equal(nodeApplyBody.success, true);
    assert.equal(nodeApplyBody.data.host.name, 'bmh-gpu-supernode-01');
    assert.equal(nodeApplyBody.data.host.k8s_version, 'v1.36.0');
    assert.equal(nodeApplyBody.data.host.upgrade_status, 'HEALTHY_VERIFIED');

    // 4. GET /api/v1/metal3/clusters/:id/upgrade-status
    const statusRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/${clusterId}/upgrade-status`);
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.success, true);
    assert.equal(statusBody.data.steps.length, 5);
    assert.equal(statusBody.data.current_version, 'v1.36.0');
  } finally {
    server.close();
  }
});

test('Metal3 API: KubeVirt for 3PP VNFs (CNIS 26 Oct 1.20) lifecycle, YAML manifest, simulation_baseline & RBAC', async () => {
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Overview with simulation_baseline disclosure
    const kvRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt`);
    assert.equal(kvRes.status, 200);
    const kvBody = await kvRes.json();
    assert.equal(kvBody.success, true);
    assert.equal(kvBody.simulation_baseline, true);
    assert.equal(kvBody.data.platform.release_milestone, 'CNIS 26 Oct (1.20)');
    assert.ok(kvBody.data.vms.some((vm: any) => vm.name === 'vnf-3pp-upf-01'));

    // 2. RBAC blocks non-operator / revoked principals
    for (const actor of ['usr_security_approver', 'usr_devon_revoked']) {
      const deniedRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Actor-ID': actor },
        body: JSON.stringify({ name: 'vnf-denied-01', vnf_role: '3PP_UPF' }),
      });
      assert.equal(deniedRes.status, 403);
    }

    // 3. Provision a new 3PP VNF VM as Platform Admin
    const createRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'vnf-3pp-bng-test',
        namespace: 'vnf-3pp-prod',
        vnf_vendor: 'Ericsson / 3PP BNG',
        vnf_role: '3PP_BNG',
        cpu_cores: 8,
        memory_gi: 16,
        hugepages_1gi: 8,
        attach_sriov: true,
        attach_ovs_dpdk: true,
      }),
    });
    assert.equal(createRes.status, 200);
    const createBody = await createRes.json();
    assert.equal(createBody.simulation_baseline, true);
    assert.equal(createBody.data.name, 'vnf-3pp-bng-test');
    assert.equal(createBody.data.status, 'Running');
    const initialNode = createBody.data.node_name;

    // 4. Live-migrate, stop, start
    const migRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms/vnf-3pp-bng-test/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ action: 'live-migrate' }),
    });
    assert.equal(migRes.status, 200);
    const migBody = await migRes.json();
    assert.notEqual(migBody.data.node_name, initialNode);

    const stopRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms/vnf-3pp-bng-test/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ action: 'stop' }),
    });
    assert.equal(stopRes.status, 200);
    assert.equal((await stopRes.json()).data.status, 'Stopped');

    const startRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms/vnf-3pp-bng-test/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ action: 'start' }),
    });
    assert.equal(startRes.status, 200);
    assert.equal((await startRes.json()).data.status, 'Running');

    // 5. YAML manifest export & deletion (verify Kube-OVN logical_switch annotation is injected)
    const yamlRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms/vnf-3pp-bng-test/manifest`);
    assert.equal(yamlRes.status, 200);
    const yamlBody = await yamlRes.json();
    assert.match(yamlBody.data.yaml, /apiVersion: kubevirt\.io\/v1/);
    assert.match(yamlBody.data.yaml, /kind: VirtualMachine/);
    assert.match(yamlBody.data.yaml, /ovn\.kubernetes\.io\/logical_switch: "vnf-underlay-vlan200"/);

    const delRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms/vnf-3pp-bng-test`, {
      method: 'DELETE',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).deleted_name, 'vnf-3pp-bng-test');
  } finally {
    server.close();
  }
});

test('Metal3 API: Kube-OVN SDN (VPC/Underlay VLAN), 5-CNI fleet drift/reconcile & packet simulation', async () => {
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Kube-OVN overview with simulation_baseline disclosure
    const ovnRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kube-ovn`);
    assert.equal(ovnRes.status, 200);
    const ovnBody = await ovnRes.json();
    assert.equal(ovnBody.success, true);
    assert.equal(ovnBody.simulation_baseline, true);
    assert.equal(ovnBody.data.version, 'v1.13.4');
    assert.ok(ovnBody.data.vpcs.some((v: any) => v.name === 'vpc-vnf-3pp-core'));
    assert.ok(ovnBody.data.subnets.some((s: any) => s.name === 'vnf-underlay-vlan200' && s.vlan_id === 200));

    // 2. RBAC blocks non-admin subnet creation, bad CIDR returns 400
    const revokedRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kube-ovn/subnets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_devon_revoked' },
      body: JSON.stringify({ name: 'vnf-denied', cidr: '10.99.0.0/24', vpc: 'vpc-vnf-3pp-core', network_type: 'geneve' }),
    });
    assert.equal(revokedRes.status, 403);

    const badCidrRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kube-ovn/subnets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ name: 'vnf-bad-cidr', cidr: 'not-a-cidr', vpc: 'vpc-vnf-3pp-core', network_type: 'geneve' }),
    });
    assert.equal(badCidrRes.status, 400);

    // 3. Create & delete Underlay VLAN subnet, protect default subnets
    const createSubRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kube-ovn/subnets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'vnf-vlan300-test',
        cidr: '172.21.30.0/24',
        vpc: 'vpc-vnf-3pp-core',
        network_type: 'vlan',
        vlan_id: 300,
        u2o_interconnection: true,
      }),
    });
    assert.equal(createSubRes.status, 200);
    const createSubBody = await createSubRes.json();
    assert.equal(createSubBody.simulation_baseline, true);
    assert.equal(createSubBody.data.name, 'vnf-vlan300-test');
    assert.equal(createSubBody.data.vlan_id, 300);

    const protectDefaultRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kube-ovn/subnets/ovn-default`, {
      method: 'DELETE',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(protectDefaultRes.status, 400);

    const delSubRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kube-ovn/subnets/vnf-vlan300-test`, {
      method: 'DELETE',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(delSubRes.status, 200);
    assert.equal((await delSubRes.json()).deleted_name, 'vnf-vlan300-test');

    // 4. 5-CNI Spec, Fleet State Machine, Kube-OVN drift injection, and cluster reconcile
    const specRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cni/spec`);
    assert.equal(specRes.status, 200);
    const specBody = await specRes.json();
    assert.equal(specBody.simulation_baseline, true);
    assert.equal(specBody.data.kube_ovn.version, 'v1.13.4');
    assert.ok(specBody.data.network_attachment_definitions.some((n: any) => n.name === 'kube-ovn-underlay-vlan200'));

    const driftRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cni/drift`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ host_name: 'bmh-worker-compute-01', plugin: 'kube-ovn', degraded: true }),
    });
    assert.equal(driftRes.status, 200);
    const driftBody = await driftRes.json();
    assert.equal(driftBody.data.overall_status, 'DRIFT_DETECTED');
    assert.ok(driftBody.data.hosts.some((h: any) => h.plugins['kube-ovn'].phase === 'DEGRADED'));

    const recRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cni/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ converge_all: true }),
    });
    assert.equal(recRes.status, 200);
    const recBody = await recRes.json();
    assert.equal(recBody.data.overall_status, 'CONVERGED');
    assert.equal(recBody.data.degraded_hosts, 0);
    assert.ok(recBody.data.hosts.every((h: any) => !h.plugins['kube-ovn'].drifted && h.plugins['kube-ovn'].phase !== 'DEGRADED'));

    // 5. Connectivity test + Kube-OVN Underlay Packet Simulation
    const testRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cni/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({}),
    });
    assert.equal(testRes.status, 200);
    const testBody = await testRes.json();
    assert.equal(testBody.simulation_baseline, true);
    assert.equal(testBody.results.kube_ovn.ovn_mode, 'Geneve + VLAN200 U2O');
    assert.ok(testBody.results.kube_ovn.active_subnets >= 4);

    const simRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cni/simulate-packet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ traffic_type: 'KUBE_OVN_VNF_UNDERLAY' }),
    });
    assert.equal(simRes.status, 200);
    const simBody = await simRes.json();
    assert.equal(simBody.simulation_baseline, true);
    assert.match(simBody.data.selected_path, /Kube-OVN.*VLAN 200/);
    assert.ok(simBody.data.hops.length >= 4);
  } finally {
    server.close();
  }
});

test('Metal3 API: Hybrid Node Pools (Pool1 KubeVirt VMs vs Pool2 CNF Pods), strict pool isolation & CNF lifecycle', async () => {
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Verify Pool overview (control-plane=3, pool1=4, pool2=8)
    const poolsRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/pools`);
    assert.equal(poolsRes.status, 200);
    const poolsBody = await poolsRes.json();
    assert.equal(poolsBody.success, true);
    assert.equal(poolsBody.simulation_baseline, true);
    assert.equal(poolsBody.data.summary.control_plane_hosts, 3);
    assert.equal(poolsBody.data.summary.pool1_hosts, 4);
    assert.equal(poolsBody.data.summary.pool2_hosts, 8);

    const pool1 = poolsBody.data.pools.find((p: any) => p.id === 'pool1');
    const pool2 = poolsBody.data.pools.find((p: any) => p.id === 'pool2');
    assert.ok(pool1.assigned_hosts.some((h: any) => h.name === 'bmh-compute-worker-01'));
    assert.ok(pool2.assigned_hosts.some((h: any) => h.name === 'bmh-gpu-supernode-01'));

    // 2. RBAC blocks non-admin pool assignment, control-plane cannot be reassigned
    const deniedAssign = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/pools/assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_security_approver' },
      body: JSON.stringify({ host_name: 'bmh-compute-worker-04', node_pool: 'pool2' }),
    });
    assert.equal(deniedAssign.status, 403);

    const cpAssign = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/pools/assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ host_name: 'bmh-cp-master-01', node_pool: 'pool1' }),
    });
    assert.equal(cpAssign.status, 400);

    // 3. Reassign a worker host from pool1 -> pool2 -> pool1
    const moveRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/pools/assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ host_name: 'bmh-compute-worker-04', node_pool: 'pool2' }),
    });
    assert.equal(moveRes.status, 200);
    const movedOverview = (await moveRes.json()).data;
    assert.ok(movedOverview.pools.find((p: any) => p.id === 'pool2').assigned_hosts.some((h: any) => h.name === 'bmh-compute-worker-04'));

    const moveBackRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/pools/assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ host_name: 'bmh-compute-worker-04', node_pool: 'pool1' }),
    });
    assert.equal(moveBackRes.status, 200);
    const movedBackOverview = (await moveBackRes.json()).data;
    assert.ok(movedBackOverview.pools.find((p: any) => p.id === 'pool1').assigned_hosts.some((h: any) => h.name === 'bmh-compute-worker-04'));

    // 4. Strict pool isolation: reject KubeVirt VM on pool2 and reject CNF Pod on pool1
    const wrongVmPool = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'vnf-wrong-pool',
        node_name: 'bmh-gpu-supernode-01',
        vnf_role: '3PP_UPF',
      }),
    });
    assert.equal(wrongVmPool.status, 400);

    const wrongCnfPool = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cnf-pods`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'cnf-wrong-pool',
        node_name: 'bmh-compute-worker-01',
        cnf_role: '5GC_AMF',
      }),
    });
    assert.equal(wrongCnfPool.status, 400);

    // 5. Pool 2 CNF Pod lifecycle (list -> create -> scale/stop/start -> YAML -> delete)
    const cnfListRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cnf-pods`);
    assert.equal(cnfListRes.status, 200);
    const cnfListBody = await cnfListRes.json();
    assert.equal(cnfListBody.simulation_baseline, true);
    assert.ok(cnfListBody.data.pods.some((c: any) => c.name === 'cnf-5gc-amf-01' && c.node_pool === 'pool2'));

    const cnfCreateRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cnf-pods`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'cnf-5gc-ausf-test',
        namespace: 'cnf-5gc-core',
        cnf_role: '5GC_AMF',
        node_name: 'bmh-gpu-supernode-02',
        replicas: 2,
        cpu_cores: 8,
        memory_gi: 16,
        rook_ceph_storage_class: 'rook-ceph-rbd-external',
      }),
    });
    assert.equal(cnfCreateRes.status, 200);
    const cnfCreateBody = await cnfCreateRes.json();
    assert.equal(cnfCreateBody.data.node_pool, 'pool2');
    assert.equal(cnfCreateBody.data.rook_ceph_pvc.storage_class, 'rook-ceph-rbd-external');

    const cnfScaleRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cnf-pods/cnf-5gc-ausf-test/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ action: 'scale', replicas: 4 }),
    });
    assert.equal(cnfScaleRes.status, 200);
    assert.equal((await cnfScaleRes.json()).data.replicas, 4);

    const cnfStopRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cnf-pods/cnf-5gc-ausf-test/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ action: 'stop' }),
    });
    assert.equal(cnfStopRes.status, 200);
    assert.equal((await cnfStopRes.json()).data.status, 'ScaledDown');

    const cnfStartRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cnf-pods/cnf-5gc-ausf-test/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ action: 'start' }),
    });
    assert.equal(cnfStartRes.status, 200);
    assert.equal((await cnfStartRes.json()).data.status, 'Running');

    const cnfYamlRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cnf-pods/cnf-5gc-ausf-test/manifest`);
    assert.equal(cnfYamlRes.status, 200);
    const cnfYamlBody = await cnfYamlRes.json();
    assert.match(cnfYamlBody.data.yaml, /metal3\.io\/node-pool: pool2/);
    assert.match(cnfYamlBody.data.yaml, /rook-ceph-rbd-external/);
    assert.match(cnfYamlBody.data.yaml, /kind: PersistentVolumeClaim/);

    const cnfDelRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cnf-pods/cnf-5gc-ausf-test`, {
      method: 'DELETE',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(cnfDelRes.status, 200);
  } finally {
    server.close();
  }
});

test('Metal3 API: Zero-GitHub Air-Gap, AI Agent Pods, pre-baked kubeadm/kubelet, chronyd hierarchy & Rook-Ceph 4-plane topology', async () => {
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Agent Pods daemon endpoint confirms EPH-Agent & Target-Agent run inside K8s Pods with zero GitHub
    const podsRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/agents/pod-daemons`);
    assert.equal(podsRes.status, 200);
    const podsBody = await podsRes.json();
    assert.equal(podsBody.data.agent_1_eph_node.agent_kind, 'AGENT_CONTROL_REGISTERED');
    assert.equal(podsBody.data.agent_1_eph_node.github_access_allowed, false);
    assert.ok(podsBody.data.agent_1_eph_node.prebaked_os_binaries.includes('/usr/bin/kubeadm'));
    assert.equal(podsBody.data.agent_2_target_capi.agent_kind, 'AGENT_CONTROL_REGISTERED');
    assert.equal(podsBody.data.agent_2_target_capi.github_access_allowed, false);
    assert.ok(podsBody.data.agent_2_target_capi.prebaked_os_binaries.includes('/usr/bin/kubelet'));

    // 2. Full airgap-chronyd-ceph topology endpoint
    const topoRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/airgap-chronyd-ceph`);
    assert.equal(topoRes.status, 200);
    const topoBody = await topoRes.json();
    assert.equal(topoBody.success, true);
    assert.equal(topoBody.simulation_baseline, true);
    assert.equal(topoBody.data.ai_agent_pods.length, 2);
    assert.ok(topoBody.data.ai_agent_pods.every((p: any) => p.kind === 'Pod'));
    assert.ok(topoBody.data.airgap_capi.blocked_domains.includes('github.com'));
    assert.ok(topoBody.data.prebaked_os_images.length >= 4);
    for (const img of topoBody.data.prebaked_os_images) {
      assert.ok(img.prebaked_binaries.some((b: string) => b.includes('kubeadm')));
      assert.ok(img.prebaked_binaries.some((b: string) => b.includes('kubelet')));
      assert.ok(img.prebaked_binaries.some((b: string) => b.includes('chronyd')));
    }

    // 3. Verify chronyd NTP hierarchy (EPH & Master -> upstream NTP; Pool1 & Pool2 -> 10.240.10.20)
    const rules = topoBody.data.chronyd_topology.rules;
    const ephRule = rules.find((r: any) => r.node_group === 'eph-node');
    const cpRule = rules.find((r: any) => r.node_group === 'control-plane');
    const p1Rule = rules.find((r: any) => r.node_group === 'pool1-worker');
    const p2Rule = rules.find((r: any) => r.node_group === 'pool2-worker');
    assert.equal(ephRule.sync_mode, 'UPSTREAM_EXTERNAL_NTP');
    assert.equal(cpRule.sync_mode, 'UPSTREAM_EXTERNAL_NTP');
    assert.equal(p1Rule.sync_mode, 'IRONIC_K8S_INIT_IP');
    assert.equal(p2Rule.sync_mode, 'IRONIC_K8S_INIT_IP');
    assert.ok(p1Rule.upstream_servers.includes('10.240.10.20'));
    assert.ok(p2Rule.upstream_servers.includes('10.240.10.20'));

    // 4. Verify 4-plane network including Rook-Ceph Init (cluster_network) & Rook-Ceph External (public_network)
    const planes = topoBody.data.network_planes;
    assert.equal(planes.length, 4);
    assert.ok(planes.some((p: any) => p.id === 'k8s-init' && p.cidr === '10.240.10.0/24'));
    assert.ok(planes.some((p: any) => p.id === 'external-data' && p.cidr === '10.250.0.0/16'));
    assert.ok(planes.some((p: any) => p.id === 'rook-ceph-init' && p.cidr === '10.242.20.0/24' && p.ceph_network_key === 'cluster_network'));
    assert.ok(planes.some((p: any) => p.id === 'rook-ceph-external' && p.cidr === '10.241.10.0/24' && p.ceph_network_key === 'public_network'));

    // 5. Interactive Zero-GitHub validation blocks github.com with 400 and allows local file:// + registry.metal3.local:5000
    const blockedRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/airgap/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider_url: 'https://github.com/metal3-io/cluster-api-provider-metal3/releases/download/v1.8.0/infrastructure-components.yaml',
        image_registry: 'ghcr.io/metal3-io',
      }),
    });
    assert.equal(blockedRes.status, 400);
    const blockedBody = await blockedRes.json();
    assert.equal(blockedBody.error.code, 'AIRGAP_GITHUB_BLOCKED');

    const localRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/airgap/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider_url: 'file:///opt/metal3/offline-repo/cluster-api/infrastructure-metal3/v1.8.0/infrastructure-components.yaml',
        image_registry: 'registry.metal3.local:5000',
      }),
    });
    assert.equal(localRes.status, 200);
    const localBody = await localRes.json();
    assert.equal(localBody.data.allowed, true);
    assert.equal(localBody.data.github_blocked, false);
  } finally {
    server.close();
  }
});

test('Metal3 Offline Source-Build (-mod=vendor/GOPROXY=off), 5 local file:// providers & verify-offline suite', async () => {
  const { execFileSync } = await import('child_process');
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Offline source-build plan
    const srcRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/deploy/source-build`);
    assert.equal(srcRes.status, 200);
    const srcBody = await srcRes.json();
    assert.equal(srcBody.success, true);
    assert.equal(srcBody.data.simulation_baseline, true);
    assert.equal(srcBody.data.go_build_flags, '-mod=vendor');
    assert.equal(srcBody.data.goproxy_offline, 'off');
    assert.equal(srcBody.data.local_clusterctl_repo, 'file:///opt/metal3/offline-repo/cluster-api');
    assert.equal(srcBody.data.clusterctl_providers.length, 5);
    assert.ok(srcBody.data.clusterctl_providers.every((p: any) => String(p.url).startsWith('file:///opt/metal3/offline-repo/cluster-api/')));

    // 2. Offline repo artifacts inventory (>= 25 files, zero git clone, includes Dockerfiles & 5 providers)
    const repoRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/deploy/offline-repo`);
    assert.equal(repoRes.status, 200);
    const repoBody = await repoRes.json();
    assert.equal(repoBody.data.bundle_summary.git_clone_required, false);
    assert.ok(repoBody.data.files.length >= 25);
    for (const reqId of [
      'dockerfile_eph_agent',
      'dockerfile_target_agent',
      'sync_vendor_src_sh',
      'capi_core_components',
      'capi_bootstrap_components',
      'capi_controlplane_components',
      'capi_ipam_components',
      'verify_offline_bundle_sh',
      'prepare_prebaked_k8s_bins_sh',
      'target_node_os_dockerfile',
      'target_node_os_build_sh',
    ]) {
      assert.ok(repoBody.data.files.some((f: any) => f.id === reqId), `Expected catalog entry ${reqId}`);
    }

    // Check cluster_api_os_targets on /airgap-chronyd-ceph covers BOTH eph-node OS & target OS with pre-baked kubeadm/kubelet
    const airgapTopoRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/airgap-chronyd-ceph`);
    assert.equal(airgapTopoRes.status, 200);
    const airgapTopoBody = await airgapTopoRes.json();
    const osTargets = airgapTopoBody.data.cluster_api_os_targets || [];
    assert.equal(osTargets.length, 2);
    assert.ok(osTargets.some((t: any) => t.os_target === 'eph-node-os' && t.prebaked_kubeadm.includes('/usr/bin/kubeadm')));
    assert.ok(osTargets.some((t: any) => t.os_target === 'target-node-os' && t.prebaked_kubelet.includes('/usr/bin/kubelet')));

    // 3. Verify-offline readiness API passes all checks with simulation_baseline disclosed
    const verifyRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/deploy/verify-offline`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({}),
    });
    assert.equal(verifyRes.status, 200);
    const verifyBody = await verifyRes.json();
    assert.equal(verifyBody.data.verified, true);
    assert.equal(verifyBody.data.simulation_baseline, true);
    assert.equal(verifyBody.data.git_clone_found, false);
    assert.ok(verifyBody.data.checks.length >= 9);
    assert.ok(verifyBody.data.checks.every((c: any) => c.passed === true));

    // 4. Execute the real validator. Without a staged upstream candidate lock the
    // validator must fail loudly instead of certifying the legacy fixed bundle.
    let scriptOutput = '';
    let scriptFailed = false;
    try {
      scriptOutput = execFileSync('bash', ['deploy/metal3-offline/scripts/verify-offline-bundle.sh'], {
        cwd: process.cwd(),
        encoding: 'utf8',
      });
    } catch (error: any) {
      scriptFailed = true;
      scriptOutput = `${error?.stdout || ''}${error?.stderr || ''}`;
    }
    if (scriptFailed) {
      assert.match(scriptOutput, /staged Metal3 candidate Release Lock is required/i);
    } else {
      assert.match(scriptOutput, /\[PASS\] All offline Metal3 source-build/);
    }
  } finally {
    server.close();
  }
});

test('Unified K8s Node OS, Pod OCI & VM Golden Disk Image Management Center CRUD, Preheat & Zero-GitHub Guard', async () => {
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Overview returns all 3 categories (K8S_NODE_OS=4, POD_CONTAINER=6, VM_DISK=4)
    const listRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images`);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.simulation_baseline, false);
    assert.equal(listBody.data.github_access_allowed, false);
    assert.ok(listBody.data.summary.total_images >= 14);
    assert.equal(listBody.data.summary.k8s_node_os_count, 4);
    assert.ok(listBody.data.summary.pod_container_count >= 6);
    assert.equal(listBody.data.summary.vm_disk_count, 4);

    // 2. Category & search filters
    const vmRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images?category=VM_DISK&search=upf`);
    assert.equal(vmRes.status, 200);
    const vmBody = await vmRes.json();
    assert.equal(vmBody.data.items.length, 1);
    assert.equal(vmBody.data.items[0].id, 'vm-3pp-upf-dpdk');
    assert.equal(vmBody.data.items[0].storage_class, 'rook-ceph-rbd-external');

    // 3. RBAC blocks non-operator principals
    const forbiddenRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_security_approver' },
      body: JSON.stringify({ name: 'custom-vm.qcow2', category: 'VM_DISK' }),
    });
    assert.equal(forbiddenRes.status, 403);

    // 4. Zero-GitHub policy rejects external registries
    const blockedRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'external-bad-image',
        category: 'POD_CONTAINER',
        source_uri: 'ghcr.io/external/bad-image:latest',
      }),
    });
    assert.equal(blockedRes.status, 400);
    const blockedBody = await blockedRes.json();
    assert.equal(blockedBody.error.code, 'IMAGE_POLICY_ERROR');

    // 5. Register custom VM_DISK and POD_CONTAINER images cleanly
    const createVmRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: '3pp-bng-edge-vnf-v2.qcow2',
        category: 'VM_DISK',
        target_pool: 'pool1',
        storage_class: 'rook-ceph-rbd-external',
        hugepages_required: true,
      }),
    });
    assert.equal(createVmRes.status, 200);
    const createdVm = (await createVmRes.json()).data;
    assert.equal(createdVm.category, 'VM_DISK');
    assert.equal(createdVm.sync_progress_percent, 25);
    assert.equal(createdVm.image_pull_policy, 'CDIDataVolume');

    const createPodRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'telco-cnf/5gc-smf:v2.3.0',
        category: 'POD_CONTAINER',
        target_pool: 'pool2',
      }),
    });
    assert.equal(createPodRes.status, 200);
    const createdPod = (await createPodRes.json()).data;
    assert.equal(createdPod.image_pull_policy, 'Never');
    assert.equal(createdPod.source_uri, 'registry.metal3.local:5000/telco-cnf/5gc-smf:v2.3.0');

    // 6. Preheat & verify actions reach 100%
    const preheatRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images/${createdVm.id}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ action: 'preheat' }),
    });
    assert.equal(preheatRes.status, 200);
    const preheated = (await preheatRes.json()).data;
    assert.equal(preheated.sync_progress_percent, 100);
    assert.equal(preheated.preheated_nodes, preheated.total_target_nodes);
    assert.equal(preheated.status, 'Preheated');

    const verifyRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images/${createdPod.id}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ action: 'verify' }),
    });
    assert.equal(verifyRes.status, 200);
    assert.equal((await verifyRes.json()).data.checksum_verified, true);

    // 7. Protected baseline image cannot be deleted; custom images can be deleted
    const delProtected = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images/k8s-os-master-prebaked`, {
      method: 'DELETE',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(delProtected.status, 400);
    assert.equal((await delProtected.json()).error.code, 'IMAGE_PROTECTED');

    const delCustom = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images/${createdVm.id}`, {
      method: 'DELETE',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(delCustom.status, 200);

    const delMissing = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/images/does-not-exist`, {
      method: 'DELETE',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(delMissing.status, 404);
  } finally {
    server.close();
  }
});

test('Metal3 Pool 1 KubeVirt VM & Pool 2 CNF Pod bind VM_DISK / POD_CONTAINER images and emit air-gapped manifests', async () => {
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;
  try {
    // 1. Deploying Pool 1 KubeVirt VM bound to vm_image_id renders CDI DataVolume in manifest
    const createVmResp = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'vnf-3pp-sbc-bound-01',
        vnf_vendor: '3PP-SBC-Core',
        vm_image_id: 'vm-3pp-sbc-ims',
        node_name: 'bmh-compute-worker-02',
        cpu_cores: 4,
        memory_gi: 16,
      }),
    });
    assert.equal(createVmResp.status, 200);
    const createdVmBody = await createVmResp.json();
    assert.equal(createdVmBody.data.vm_image_id, 'vm-3pp-sbc-ims');
    assert.equal(createdVmBody.data.vm_image_uri, 'http://10.240.10.20:6180/vm-images/3pp-sbc-ims-vnf-v7.1.qcow2');
    assert.equal(createdVmBody.data.storage_class, 'rook-ceph-rbd-external');

    const vmManifestResp = await fetch(
      `http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms/vnf-3pp-sbc-bound-01/manifest`,
      { headers: { 'X-Actor-ID': 'usr_platform_admin' } },
    );
    assert.equal(vmManifestResp.status, 200);
    const vmManifestBody = await vmManifestResp.json();
    assert.ok(vmManifestBody.data.yaml.includes('cdi.kubevirt.io/v1beta1'));
    assert.ok(vmManifestBody.data.yaml.includes('http://10.240.10.20:6180/vm-images/3pp-sbc-ims-vnf-v7.1.qcow2'));
    assert.ok(vmManifestBody.data.yaml.includes('rook-ceph-rbd-external'));

    // 2. Category mismatch / GitHub URI rejection on VM deploy returns 400
    const badVmCat = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'vnf-bad-cat',
        vendor: '3PP',
        vm_image_id: 'pod-5gc-amf-cnf',
      }),
    });
    assert.equal(badVmCat.status, 400);

    const badVmGithub = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/kubevirt/vms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'vnf-bad-uri',
        vendor: '3PP',
        vm_image_uri: 'https://github.com/evil/vnf.qcow2',
      }),
    });
    assert.equal(badVmGithub.status, 400);

    // 3. Deploying Pool 2 CNF Pod bound to pod_image_id enforces imagePullPolicy: Never in manifest
    const createPodResp = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cnf-pods`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'cnf-5gc-amf-bound-02',
        namespace: 'telco-5gc',
        pod_image_id: 'pod-5gc-amf-cnf',
        node_name: 'bmh-gpu-supernode-02',
        replicas: 2,
      }),
    });
    assert.equal(createPodResp.status, 200);
    const createdPodBody = await createPodResp.json();
    assert.equal(createdPodBody.data.pod_image_id, 'pod-5gc-amf-cnf');
    assert.equal(createdPodBody.data.image_uri, 'registry.metal3.local:5000/telco-cnf/5gc-amf:v2.1.0');
    assert.equal(createdPodBody.data.image_pull_policy, 'Never');

    const podManifestResp = await fetch(
      `http://127.0.0.1:${port}/api/v1/metal3/cnf-pods/cnf-5gc-amf-bound-02/manifest`,
      { headers: { 'X-Actor-ID': 'usr_platform_admin' } },
    );
    assert.equal(podManifestResp.status, 200);
    const podManifestBody = await podManifestResp.json();
    assert.ok(podManifestBody.data.yaml.includes('image: registry.metal3.local:5000/telco-cnf/5gc-amf:v2.1.0'));
    assert.ok(podManifestBody.data.yaml.includes('imagePullPolicy: Never'));

    // 4. Category mismatch / GitHub URI rejection on CNF Pod deploy returns 400
    const badPodCat = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cnf-pods`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'cnf-bad-cat',
        pod_image_id: 'vm-3pp-upf-dpdk',
      }),
    });
    assert.equal(badPodCat.status, 400);

    const badPodGithub = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/cnf-pods`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'cnf-bad-uri',
        image_uri: 'ghcr.io/external/cnf:latest',
      }),
    });
    assert.equal(badPodGithub.status, 400);
  } finally {
    server.close();
  }
});

test('Metal3 BareMetalHost onboarding/decommission & Site LLD sync into Cloud-Init and Omni manifests', async () => {
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Import custom Site Network LLD
    const lldRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/network/lld/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        site_name: 'sz-dc-lld-test',
        pod_cidr: '10.233.0.0/16',
        service_cidr: '10.97.0.0/12',
        sriov_vlan_id: 215,
        ntp_servers: ['ntp-dc1.corp.local'],
        planes: {
          k8s_init: { vlan_id: 214, cidr: '10.245.10.0/24', gateway: '10.245.10.1', mtu: 1500 },
          external_data: { vlan_id: 215, cidr: '10.251.20.0/24', gateway: '10.251.20.1', mtu: 9000 },
        },
      }),
    });
    assert.equal(lldRes.status, 200);

    // 2. Enroll a new BareMetalHost via POST /api/v1/metal3/bmh & verify LLD IP derivation
    const enrollRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/bmh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'bmh-edge-unit-09',
        bmc_address: '192.168.100.79',
        boot_mac_address: '52:54:00:e1:00:79',
        assigned_role: 'worker-compute',
        cores: 64,
        ram_gb: 512,
      }),
    });
    assert.equal(enrollRes.status, 201);
    const enrolled = (await enrollRes.json()).data;
    assert.equal(enrolled.name, 'bmh-edge-unit-09');
    assert.equal(enrolled.provisioning_status, 'Available');
    assert.ok(enrolled.ip_addresses.target_ip.startsWith('10.245.10.'));

    // Reject duplicate hostname & prevent deletion of ActiveInCluster host
    const dupRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/bmh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'bmh-edge-unit-09',
        bmc_address: '192.168.100.80',
        boot_mac_address: '52:54:00:e1:00:80',
      }),
    });
    assert.equal(dupRes.status, 409);

    const activeDelRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/bmh/bmh-cp-master-01`, {
      method: 'DELETE',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(activeDelRes.status, 409);

    // 3. Verify Cloud-Init render consumes Site LLD (chronyd bindaddress/allow & node-bootstrap.env)
    const ciRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/deploy/cloud-init/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ node_name: 'bmh-cp-test-01', role: 'control-plane' }),
    });
    assert.equal(ciRes.status, 200);
    const ciBundle = (await ciRes.json()).data;
    assert.equal(ciBundle.network_mode, 'SITE_LLD');
    assert.equal(ciBundle.site_name, 'sz-dc-lld-test');
    assert.match(ciBundle.user_data_yaml, /allow 10\.245\.10\.0\/24/);
    assert.match(ciBundle.user_data_yaml, /bindaddress 10\.245\.10\.20/);
    assert.match(ciBundle.user_data_yaml, /server ntp-dc1\.corp\.local iburst/);
    assert.match(ciBundle.user_data_yaml, /POD_CIDR=10\.233\.0\.0\/16/);

    // 4. Verify Omni CAPI manifests consume Site LLD & reset reverts to SYSTEM_DEFAULT
    const omniRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/omni/manifests?cluster_name=sz-gpu&k8s_version=v1.31.2`);
    assert.equal(omniRes.status, 200);
    const omniBody = await omniRes.json();
    assert.equal(omniBody.network_design.mode, 'SITE_LLD');
    assert.equal(omniBody.manifests.length, 4);
    assert.ok(omniBody.manifests[0].content.includes('10.233.0.0/16'));
    assert.ok(omniBody.manifests[2].content.includes('"vlan": 215'));
    assert.ok(omniBody.manifests[2].content.includes('10.251.20.0/24'));
    assert.ok(omniBody.manifests[3].content.includes('k8s-init-vlan-214'));

    // 5. Decommission enrolled non-active BMH
    const delRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/bmh/bmh-edge-unit-09`, {
      method: 'DELETE',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).deleted, 'bmh-edge-unit-09');
  } finally {
    globalMetal3Engine.resetSiteNetworkLld();
    server.close();
  }
});

test('Metal3 Proactive Alerting & AI Agent Autonomous Self-Healing (Real Host, Determinism, Execution Report & RBAC)', async () => {
  globalMetal3Engine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Seeded alert references a real host in fleet (bmh-gpu-supernode-08)
    const [alertsRes, hostsRes] = await Promise.all([
      fetch(`http://127.0.0.1:${port}/api/v1/metal3/alerts`),
      fetch(`http://127.0.0.1:${port}/api/v1/metal3/bmh`),
    ]);
    assert.equal(alertsRes.status, 200);
    assert.equal(hostsRes.status, 200);
    const alertsBody = await alertsRes.json();
    const hostsBody = await hostsRes.json();
    const seededAlert = alertsBody.data.find((a: any) => a.id === 'alt_bmh_failed_08');
    assert.ok(seededAlert, 'Seeded alert alt_bmh_failed_08 should exist');
    assert.equal(seededAlert.host_name, 'bmh-gpu-supernode-08');
    assert.equal(seededAlert.error_code, 'E_IRONIC_IPXE_TIMEOUT');
    assert.ok(
      hostsBody.data.some((h: any) => h.name === seededAlert.host_name),
      'Seeded alert host_name must exist in BMH fleet'
    );

    // 2. RBAC blocks non-operator principal from remediate & simulate
    const deniedRem = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/alerts/alt_bmh_failed_08/remediate`, {
      method: 'POST',
      headers: { 'X-Actor-ID': 'usr_security_approver' },
    });
    assert.equal(deniedRem.status, 403);

    const deniedSim = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/alerts/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_security_approver' },
      body: JSON.stringify({ rule: 'NODE_DEGRADED' }),
    });
    assert.equal(deniedSim.status, 403);

    // 3. Remediate seeded IPXE timeout alert -> restores host & attaches report
    const remRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/alerts/alt_bmh_failed_08/remediate`, {
      method: 'POST',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(remRes.status, 200);
    const remBody = await remRes.json();
    assert.equal(remBody.success, true);
    assert.equal(remBody.data.alert.status, 'RESOLVED');
    assert.equal(remBody.data.host.name, 'bmh-gpu-supernode-08');
    assert.equal(remBody.data.host.provisioning_status, 'Available');
    assert.equal(remBody.data.host.sensors.system_health, 'OK');
    assert.equal(remBody.data.host.sensors.cpu_temp_c, 39);
    assert.equal(remBody.data.remediation_report.strategy, 'IPXE_TFTP_REDFISH_PXE_RECOVERY');
    assert.equal(remBody.data.remediation_report.verification_passed, true);
    assert.equal(remBody.data.remediation_report.steps.length, 3);
    assert.ok(remBody.data.host.serial_console_recent.some((line: string) => line.includes('ironic-inspector')));

    // 4. Deterministic NODE_DEGRADED drill -> thermal throttle 86°C -> self-heals back to ActiveInCluster
    const degSimRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/alerts/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ rule: 'NODE_DEGRADED' }),
    });
    assert.equal(degSimRes.status, 200);
    const degAlert = (await degSimRes.json()).data;
    assert.equal(degAlert.rule, 'NODE_DEGRADED');
    assert.equal(degAlert.error_code, 'E_HARDWARE_THERMAL_THROTTLE');
    assert.equal(degAlert.diagnostics.temperature_c, 86);

    const degRemRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/alerts/${degAlert.id}/remediate`, {
      method: 'POST',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(degRemRes.status, 200);
    const degRemBody = await degRemRes.json();
    assert.equal(degRemBody.data.remediation_report.strategy, 'THERMAL_COOLING_AND_SMART_MITIGATION');
    assert.equal(degRemBody.data.host.provisioning_status, 'ActiveInCluster');
    assert.equal(degRemBody.data.host.sensors.fan_speed_rpm, 15400);
    assert.equal(degRemBody.data.host.sensors.cpu_temp_c, 39);

    // 5. Deterministic PROVISIONING_FAILED drill -> E_IRONIC_CLEAN_STEP_FAIL
    const failSimRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/alerts/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ rule: 'PROVISIONING_FAILED' }),
    });
    assert.equal(failSimRes.status, 200);
    const failAlert = (await failSimRes.json()).data;
    assert.equal(failAlert.rule, 'PROVISIONING_FAILED');
    assert.equal(failAlert.error_code, 'E_IRONIC_CLEAN_STEP_FAIL');
  } finally {
    globalMetal3Engine.reset();
    server.close();
  }
});

test('Ported Upstream AI-Agent-Stack OS-Layer Runtime: Python os_image_factory, /node_files SHA-256, Contracts & API', async () => {
  const { getUpstreamOsRuntimeSnapshot, executeUpstreamOsRuntimeAction } = await import('../domain/upstreamOsAgentRuntime');

  // 1. Direct runtime snapshot verification
  const snapshot = getUpstreamOsRuntimeSnapshot(process.cwd());
  assert.equal(snapshot.source_repository, 'https://github.com/Jasonzhu12397/AI-Agent-Stack');
  assert.equal(snapshot.os_image_profiles.length, 4);
  assert.deepEqual(
    snapshot.os_image_profiles.map((p) => p.profile),
    ['eph-live', 'target-node', 'kubevirt-node', 'kubevirt-guest'],
  );
  for (const prof of snapshot.os_image_profiles) {
    assert.equal(prof.profile_sha256.length, 64);
    assert.equal(prof.boot_installs_packages, false);
    if (prof.profile === 'kubevirt-guest') {
      assert.equal(prof.binary_locks.length, 0);
    } else {
      assert.ok(prof.binary_locks.length >= 6);
    }
  }
  assert.equal(snapshot.node_files_bundles.eph.all_checksums_verified, true);
  assert.equal(snapshot.node_files_bundles.eph.total_scripts, 10);
  assert.equal(snapshot.node_files_bundles.target.all_checksums_verified, true);
  assert.equal(snapshot.node_files_bundles.target.total_scripts, 7);
  assert.ok(snapshot.contracts.eph_commands.length >= 25);
  assert.ok(snapshot.contracts.target_commands.length >= 35);
  assert.ok(snapshot.contracts.phase_order.length >= 12);
  assert.ok(snapshot.inventory.eph_agent_files.includes('apps/eph_agent/main.py'));
  assert.ok(snapshot.inventory.target_agent_files.includes('apps/target_agent/main.py'));
  assert.ok(snapshot.inventory.eph_iso_files.includes('eph-iso/bootstrap.py'));

  // Direct action execution checks
  const nfVerify = executeUpstreamOsRuntimeAction('node_files.verify', { bundle: 'both' }, process.cwd());
  assert.equal(nfVerify.verified, true);
  const ephIsoAudit = executeUpstreamOsRuntimeAction('eph_iso.audit', {}, process.cwd());
  assert.equal(ephIsoAudit.verified, true);
  const postflightRes = executeUpstreamOsRuntimeAction('os_image_factory.postflight', { profile: 'eph-live' }, process.cwd());
  assert.ok(String(postflightRes.script).includes('os-image-postflight:start'));
  assert.ok(String(postflightRes.script).includes('kubeadm'));

  // 2. HTTP endpoint & RBAC verification
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    const [plansRes, rtRes, repoRes] = await Promise.all([
      fetch(`http://127.0.0.1:${port}/api/v1/metal3/os-factory/upstream-plans`),
      fetch(`http://127.0.0.1:${port}/api/v1/metal3/agents/os-runtime`),
      fetch(`http://127.0.0.1:${port}/api/v1/metal3/deploy/offline-repo`),
    ]);
    assert.equal(plansRes.status, 200);
    assert.equal(rtRes.status, 200);
    assert.equal(repoRes.status, 200);

    const plansBody = await plansRes.json();
    assert.equal(plansBody.data.profiles.length, 4);
    assert.equal(plansBody.data.node_files_bundles.eph.all_checksums_verified, true);

    const rtBody = await rtRes.json();
    assert.ok(rtBody.data.inventory.eph_agent_files.length >= 5);
    assert.ok(rtBody.data.inventory.target_agent_files.length >= 5);

    const repoBody = await repoRes.json();
    const pythonArtifacts = repoBody.data.files.filter((f: any) => f.language === 'python');
    assert.ok(pythonArtifacts.length >= 6);

    // Non-operator blocked from executing runtime action
    const deniedRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/agents/os-runtime/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_security_approver' },
      body: JSON.stringify({ action: 'node_files.verify', payload: { bundle: 'both' } }),
    });
    assert.equal(deniedRes.status, 403);

    // Operator succeeds on node_files.verify, eph_iso.audit & os_image_factory.plan
    const okVerifyRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/agents/os-runtime/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ action: 'node_files.verify', payload: { bundle: 'both' } }),
    });
    assert.equal(okVerifyRes.status, 200);
    assert.equal((await okVerifyRes.json()).data.verified, true);

    const okPlanRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/agents/os-runtime/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ action: 'os_image_factory.plan', payload: { profile: 'target-node' } }),
    });
    assert.equal(okPlanRes.status, 200);
    assert.equal((await okPlanRes.json()).data.profile, 'target-node');
  } finally {
    server.close();
  }
});

test('SQLite Agent Experience Memory: seeding, diagnosis, learned fix recall, forget & HTTP RBAC', async () => {
  const {
    getAgentMemoryOverview,
    diagnoseAndLearnAgentFailure,
    pruneOrForgetAgentMemory,
  } = await import('../domain/upstreamOsAgentRuntime');

  const tmpMemDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mem-test-'));
  try {
    const ephOverview = getAgentMemoryOverview('eph', tmpMemDir);
    assert.equal(ephOverview.agent, 'eph');
    assert.ok(ephOverview.stats.experiences >= 2);
    assert.ok(ephOverview.stats.learned_fixes >= 1);

    const diagRes = diagnoseAndLearnAgentFailure(
      'eph',
      {
        script: '03-configure-registry.sh',
        phase: 'prekubeadm',
        error_code: 'NTP_CLOCK_SKEW_HIGH',
        error_output: 'chronyc tracking offset 1420ms exceeds 500ms threshold',
        fix_action: 'force-chronyc-makestep.sh',
        outcome: 'succeeded',
      },
      tmpMemDir,
    );
    assert.ok(diagRes.diagnosis.signature);
    assert.ok(diagRes.overview.stats.experiences >= 3);
    const addedExp = diagRes.overview.experiences.find(
      (e) => e.fix_applied === 'force-chronyc-makestep.sh',
    );
    assert.ok(addedExp);

    const forgetRes = pruneOrForgetAgentMemory(
      'eph',
      'forget',
      { experience_id: addedExp!.experience_id },
      tmpMemDir,
    );
    assert.equal(forgetRes.result.status, 'succeeded');
    assert.equal(forgetRes.result.deleted, true);
    assert.ok(
      !forgetRes.overview.experiences.some(
        (e) => e.experience_id === addedExp!.experience_id,
      ),
    );
  } finally {
    fs.rmSync(tmpMemDir, { recursive: true, force: true });
  }

  // HTTP API verification with cleanup
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;
  let createdExpId: string | undefined;

  try {
    const memGet = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/agents/memory?agent=target`);
    assert.equal(memGet.status, 200);
    const memBody = await memGet.json();
    assert.equal(memBody.data.agent, 'target');
    assert.ok(memBody.data.stats.experiences >= 2);

    const deniedDiag = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/agents/memory/diagnose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_security_approver' },
      body: JSON.stringify({ agent: 'target', error_output: 'unit-test-denied' }),
    });
    assert.equal(deniedDiag.status, 403);

    const okDiag = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/agents/memory/diagnose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        agent: 'target',
        script: '04-configure-runtime.sh',
        phase: 'postkubeadm',
        error_code: 'UNIT_TEST_OVS_TIMEOUT',
        error_output: 'ovs-vsctl list-br timed out during test',
        fix_action: 'restart-ovsdb-server.sh',
        outcome: 'succeeded',
      }),
    });
    assert.equal(okDiag.status, 200);
    const diagJson = await okDiag.json();
    createdExpId = diagJson.data.diagnosis?.recorded_experience?.id;
    assert.ok(diagJson.data.diagnosis.signature);

    if (createdExpId) {
      const cleanup = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/agents/memory/prune`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
        body: JSON.stringify({
          agent: 'target',
          op: 'forget',
          experience_id: createdExpId,
        }),
      });
      assert.equal(cleanup.status, 200);
    }
  } finally {
    server.close();
  }
});

test('Day-2 Lifecycle API: Etcd Backups, Safe Rollback, Worker Repair, Offline Addons, Multi-CNI Rollback & Acceptance Gate', async () => {
  globalMetal3Engine.reset();
  globalDay2LifecycleEngine.reset();
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Etcd Backups listing & Python retention assessment
    const bkListRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/cluster_ai_superpod_01/etcd-backups`);
    assert.equal(bkListRes.status, 200);
    const bkList = (await bkListRes.json()).data;
    assert.ok(bkList.snapshots.length >= 3);
    assert.equal(bkList.assessment.ok, true);
    assert.ok(bkList.assessment.restore_point);
    assert.equal(bkList.disk_verdict.ok, true);

    // Confirm cluster mismatch rejected (400)
    const badSnapRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/cluster_ai_superpod_01/etcd-backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'execute', confirm_cluster_name: 'wrong-cluster' }),
    });
    assert.equal(badSnapRes.status, 400);

    // Operator RBAC check
    const deniedSnapRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/cluster_ai_superpod_01/etcd-backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_security_approver' },
      body: JSON.stringify({ execution_mode: 'execute', confirm_cluster_name: 'ai-superpod-h100-prod' }),
    });
    assert.equal(deniedSnapRes.status, 403);

    // Execute new snapshot
    const okSnapRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/cluster_ai_superpod_01/etcd-backups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        execution_mode: 'execute',
        confirm_cluster_name: 'ai-superpod-h100-prod',
        kind: 'pre_upgrade',
      }),
    });
    assert.equal(okSnapRes.status, 200);
    const okSnapBody = (await okSnapRes.json()).data;
    assert.ok(okSnapBody.created_snapshot);
    assert.equal(okSnapBody.snapshots.length, bkList.snapshots.length + 1);

    // 2. Safe Kubernetes Rollback (simulation -> bad confirm -> execute)
    const preSnap = bkList.snapshots.find((s: any) => s.kind === 'pre_upgrade') || bkList.snapshots[0];
    const simRb = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/cluster_ai_superpod_01/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ snapshot_path: preSnap.path, execution_mode: 'simulation' }),
    });
    assert.equal(simRb.status, 200);
    assert.equal((await simRb.json()).data.plan.steps.length, 5);

    const badRb = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/cluster_ai_superpod_01/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        snapshot_path: preSnap.path,
        execution_mode: 'execute',
        confirm_cluster_name: 'mismatch-name',
      }),
    });
    assert.equal(badRb.status, 400);

    const okRb = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/cluster_ai_superpod_01/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        snapshot_path: preSnap.path,
        execution_mode: 'execute',
        confirm_cluster_name: 'ai-superpod-h100-prod',
      }),
    });
    assert.equal(okRb.status, 200);
    assert.equal((await okRb.json()).data.rolled_back, true);

    // 3. Day-2 Readiness & CAPI Worker Repair
    const readinessRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/cluster_ai_superpod_01/day2-readiness`);
    assert.equal(readinessRes.status, 200);
    assert.equal((await readinessRes.json()).data.etcd_backup_ok, true);

    // Simulate a degraded worker node, then repair via CAPI worker-repair endpoint
    const simAlertRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/alerts/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ rule: 'NODE_DEGRADED' }),
    });
    assert.equal(simAlertRes.status, 200);

    const repairRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/cluster_ai_superpod_01/repair-worker`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ execution_mode: 'execute', reason: 'CAPI worker test drill' }),
    });
    assert.equal(repairRes.status, 200);
    const repairData = (await repairRes.json()).data;
    assert.equal(repairData.repair_performed, true);
    assert.ok(repairData.repaired_host);

    // 4. Offline Control-Stack & Addons (deploy/offline/addons/*)
    const addonsRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/addons/offline`);
    assert.equal(addonsRes.status, 200);
    const addonsBody = (await addonsRes.json()).data;
    assert.ok(addonsBody.total_bundles >= 5);
    assert.ok(addonsBody.total_yaml_files >= 15);

    const dryAddonRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/addons/offline/control-stack/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ mode: 'dry-run' }),
    });
    assert.equal(dryAddonRes.status, 200);
    assert.equal((await dryAddonRes.json()).data.addon.status, 'DRY_RUN_VERIFIED');

    const applyAddonRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/addons/offline/kube-ovn/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({ mode: 'apply' }),
    });
    assert.equal(applyAddonRes.status, 200);
    assert.equal((await applyAddonRes.json()).data.addon.status, 'RECONCILED');

    // 5. Multi-CNI Upgrade & ConfigMap Revision Rollback
    const cniRevRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/network/cni-revisions`);
    assert.equal(cniRevRes.status, 200);
    assert.equal((await cniRevRes.json()).data.active_versions.ovs, '1.12.1');

    const cniUpRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/network/cni-upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        plugin: 'ovs',
        target_version: '1.13.0',
        execution_mode: 'execute',
      }),
    });
    assert.equal(cniUpRes.status, 200);
    const cniUpData = (await cniUpRes.json()).data;
    assert.equal(cniUpData.revisions.active_versions.ovs, '1.13.0');
    assert.ok(cniUpData.captured_revision.revision);

    const cniRbRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/network/cni-rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        plugin: 'ovs',
        revision: cniUpData.captured_revision.revision,
        execution_mode: 'execute',
      }),
    });
    assert.equal(cniRbRes.status, 200);
    assert.equal((await cniRbRes.json()).data.revisions.active_versions.ovs, '1.12.1');

    // 6. Unified Metal3 Acceptance Gate (6 checks):
    // Initially catches the seeded open critical alert (alt_bmh_failed_08), then passes 6/6 once remediated
    const accBeforeRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/acceptance/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(accBeforeRes.status, 200);
    const accBeforeData = (await accBeforeRes.json()).data;
    assert.equal(accBeforeData.verdict, 'FAIL');
    assert.equal(accBeforeData.passed_count, 5);
    assert.equal(accBeforeData.total_count, 6);

    const remSeededRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/alerts/alt_bmh_failed_08/remediate`, {
      method: 'POST',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
    assert.equal(remSeededRes.status, 200);

    const accRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/acceptance/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(accRes.status, 200);
    const accData = (await accRes.json()).data;
    assert.equal(accData.verdict, 'PASS');
    assert.equal(accData.passed_count, 6);
    assert.equal(accData.total_count, 6);
  } finally {
    globalDay2LifecycleEngine.reset();
    globalMetal3Engine.reset();
    server.close();
  }
});











test('Site Network LLD separates workload, OVS-DPDK and RoCEv2 NIC/PCI assignments', () => {
  globalMetal3Engine.reset();
  const shared = {
    site_name: 'three-fabric-network-test',
    planes: {
      external_data: { interfaces: ['ens4f0'], pci_addresses: ['0000:04:00.0'] },
      ovs_dpdk: { interfaces: ['ens5f0'], pci_addresses: ['0000:05:00.0'] },
      roce_v2: { interfaces: ['ens6f0'], pci_addresses: ['0000:06:00.0'] },
    },
  };
  const active = globalMetal3Engine.importSiteNetworkLld(shared);
  assert.deepEqual(active.planes.external_data.interfaces, ['ens4f0']);
  assert.deepEqual(active.planes.ovs_dpdk.interfaces, ['ens5f0']);
  assert.deepEqual(active.planes.roce_v2.interfaces, ['ens6f0']);
  assert.equal(active.planes.ovs_dpdk.driver_binding, 'vfio-pci');
  assert.equal(active.planes.roce_v2.driver_binding, 'mlx5_core');
  assert.equal(active.planes.roce_v2.rdma?.transport, 'RoCEv2');

  assert.throws(
    () => globalMetal3Engine.importSiteNetworkLld({
      ...shared,
      planes: {
        ...shared.planes,
        roce_v2: { interfaces: ['ens5f0'], pci_addresses: ['0000:05:00.0'] },
      },
    }),
    /assigned to both/,
  );
  globalMetal3Engine.reset();
});


test('Metal3 Site LLD: OVS-DPDK is L2-only and retains VLAN/MTU on its dedicated NIC', () => {
  try {
    const imported = globalMetal3Engine.importSiteNetworkLld({
      site_name: 'three-fabric-l2-test',
      planes: {
        external_data: {
          vlan_id: 200,
          cidr: '10.250.0.0/16',
          gateway: '10.250.0.1',
          mtu: 9000,
          interfaces: ['ens4f0'],
          pci_addresses: ['0000:04:00.0'],
          driver_binding: 'kernel',
        },
        ovs_dpdk: {
          vlan_id: 202,
          cidr: '',
          gateway: '',
          mtu: 9000,
          interfaces: ['ens5f0'],
          pci_addresses: ['0000:05:00.0'],
          driver_binding: 'vfio-pci',
          ovs_dpdk: {
            bridge_name: 'br-dpdk',
            hugepages_1g: 4,
            cpu_cores: '2-5',
          },
        },
        roce_v2: {
          vlan_id: 203,
          cidr: '10.253.0.0/24',
          gateway: '10.253.0.1',
          mtu: 9000,
          interfaces: ['ens6f0'],
          pci_addresses: ['0000:06:00.0'],
          driver_binding: 'mlx5_core',
          rdma: {
            transport: 'RoCEv2',
            gid_index: 3,
            pfc_enabled: true,
            pfc_priority: 3,
            ecn_enabled: true,
          },
        },
      },
    });
    assert.equal(imported.planes.ovs_dpdk.cidr, '');
    assert.equal(imported.planes.ovs_dpdk.gateway, '');
    assert.equal(imported.planes.ovs_dpdk.vlan_id, 202);
    assert.equal(imported.planes.ovs_dpdk.mtu, 9000);
  } finally {
    globalMetal3Engine.resetSiteNetworkLld();
  }
});

test('Metal3 Site LLD: reject CIDR and gateway on OVS-DPDK', () => {
  try {
    assert.throws(
      () => globalMetal3Engine.importSiteNetworkLld({
        site_name: 'invalid-dpdk-l3-test',
        planes: {
          ovs_dpdk: {
            cidr: '10.252.0.0/24',
          },
        },
      }),
      /OVS-DPDK is an L2-only fabric/,
    );
  } finally {
    globalMetal3Engine.resetSiteNetworkLld();
  }
});

test('Data fabrics are independent: OVS-DPDK can be enabled without RoCEv2', () => {
  try {
    const imported = globalMetal3Engine.importSiteNetworkLld({
      site_name: 'dpdk-only-test',
      planes: {
        external_data: { interfaces: ['ens4f0'], pci_addresses: ['0000:04:00.0'], driver_binding: 'kernel' },
        ovs_dpdk: {
          enabled: true,
          interfaces: ['ens5f0'],
          pci_addresses: ['0000:05:00.0'],
          driver_binding: 'vfio-pci',
          service_interface: 'bond-data',
          ovs_dpdk: { bridge_name: 'br-dpdk', hugepages_1g: 4, cpu_cores: '2-5' },
        },
        roce_v2: { enabled: false, interfaces: [], pci_addresses: [] },
      },
    });
    assert.equal(imported.planes.ovs_dpdk.enabled, true);
    assert.equal(imported.planes.ovs_dpdk.service_interface, 'bond-data');
    assert.equal(imported.planes.roce_v2.enabled, false);
    assert.deepEqual(imported.planes.roce_v2.interfaces, []);
  } finally {
    globalMetal3Engine.resetSiteNetworkLld();
  }
});

test('Data fabrics are independent: RoCEv2 can be enabled without OVS-DPDK', () => {
  try {
    const imported = globalMetal3Engine.importSiteNetworkLld({
      site_name: 'roce-only-test',
      planes: {
        external_data: { interfaces: ['ens4f0'], pci_addresses: ['0000:04:00.0'], driver_binding: 'kernel' },
        ovs_dpdk: { enabled: false, interfaces: [], pci_addresses: [] },
        roce_v2: {
          enabled: true,
          interfaces: ['ens6f0'],
          pci_addresses: ['0000:06:00.0'],
          driver_binding: 'mlx5_core',
          rdma: { transport: 'RoCEv2', gid_index: 3, pfc_enabled: true, pfc_priority: 3, ecn_enabled: true },
        },
      },
    });
    assert.equal(imported.planes.ovs_dpdk.enabled, false);
    assert.equal(imported.planes.roce_v2.enabled, true);
    assert.equal(imported.planes.roce_v2.driver_binding, 'mlx5_core');
  } finally {
    globalMetal3Engine.resetSiteNetworkLld();
  }
});

test('OVS-DPDK service_interface must stay on bond-data', () => {
  assert.throws(
    () => globalMetal3Engine.importSiteNetworkLld({
      site_name: 'dpdk-service-iface-test',
      planes: {
        external_data: { interfaces: ['ens4f0'], pci_addresses: ['0000:04:00.0'], driver_binding: 'kernel' },
        ovs_dpdk: {
          enabled: true,
          interfaces: ['ens5f0'],
          pci_addresses: ['0000:05:00.0'],
          driver_binding: 'vfio-pci',
          service_interface: 'bond-dpdk',
          ovs_dpdk: { bridge_name: 'br-dpdk', hugepages_1g: 4, cpu_cores: '2-5' },
        },
        roce_v2: { enabled: false, interfaces: [], pci_addresses: [] },
      },
    }),
    /service_interface must be 'bond-data'/,
  );
  globalMetal3Engine.resetSiteNetworkLld();
});

test('Provisioning uses bond-control with the pxe-br bridge instead of eth0.101', () => {
  try {
    const imported = globalMetal3Engine.importSiteNetworkLld({
      site_name: 'provisioning-test',
      planes: {
        external_data: { interfaces: ['ens4f0'], pci_addresses: ['0000:04:00.0'], driver_binding: 'kernel' },
        pxe_provisioning: { vlan_id: 101, cidr: '172.22.0.0/24', interfaces: ['bond-control'] },
      },
    });
    assert.deepEqual(imported.planes.pxe_provisioning.interfaces, ['bond-control']);
    assert.equal(imported.planes.pxe_provisioning.vlan_id, 101);
  } finally {
    globalMetal3Engine.resetSiteNetworkLld();
  }
});
