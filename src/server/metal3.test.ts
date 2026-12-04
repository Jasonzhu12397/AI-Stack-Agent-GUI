/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { apiRouter } from './api';
import { globalMetal3Engine } from '../domain/metal3';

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
    assert.equal(statusBody.data.eph_node.k8s_version, 'v1.31.2');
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
    assert.equal(agBody.data.status, 'ACTIVE_AUTONOMOUS');
    assert.ok(agBody.data.cpu_usage_percent > 0);
    assert.ok(agBody.data.memory_used_mb > 0);
    assert.equal(agBody.data.mtls_state, 'TLS_AES_256_GCM_SHA384_VERIFIED');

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
      body: JSON.stringify({ target_k8s_version: 'v1.33.0' }),
    });
    assert.equal(upgRes.status, 200);
    const upgBody = await upgRes.json();
    assert.equal(upgBody.success, true);
    assert.equal(upgBody.data.k8s_version, 'v1.33.0');
  } finally {
    server.close();
  }
});


test('Metal3 API: applies supported Kubernetes versions and rejects unsupported targets', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const clusterId = 'cluster_ai_superpod_01';

    for (const targetVersion of ['v1.35.0', 'v1.36.0']) {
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
        body: JSON.stringify({ target_k8s_version: 'v1.33.0' }),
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
    assert.ok(verBody.data.length >= 7);

    // Verify presence of bleeding-edge v1.36.0-dev, production v1.35.0, enterprise v1.33.2
    const v136 = verBody.data.find((v: any) => v.version === 'v1.36.0-dev');
    const v135 = verBody.data.find((v: any) => v.version === 'v1.35.0');
    const v133 = verBody.data.find((v: any) => v.version === 'v1.33.2');
    assert.ok(v136, 'Must support v1.36.0-dev');
    assert.ok(v135, 'Must support v1.35.0');
    assert.ok(v136.dra_version);
    assert.ok(v135.roce_optimized);

    // 2. POST /api/v1/metal3/clusters/:id/upgrade to v1.35.0 with policy 'rolling'
    const clusterId = 'cluster_ai_superpod_01';
    const upgradeRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/${clusterId}/upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target_k8s_version: 'v1.35.0',
        policy: 'rolling',
        drain_timeout: 300,
      }),
    });
    assert.equal(upgradeRes.status, 200);
    const upgradeBody = await upgradeRes.json();
    assert.equal(upgradeBody.success, true);
    assert.equal(upgradeBody.data.k8s_version, 'v1.35.0');
    assert.equal(upgradeBody.policy, 'rolling');

    // 3. POST /api/v1/metal3/nodes/version-apply for single node v1.36.0-dev
    const nodeApplyRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/nodes/version-apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        node_name: 'bmh-gpu-supernode-01',
        target_k8s_version: 'v1.36.0-dev',
        policy: 'canary',
        drain_timeout: 180,
      }),
    });
    assert.equal(nodeApplyRes.status, 200);
    const nodeApplyBody = await nodeApplyRes.json();
    assert.equal(nodeApplyBody.success, true);
    assert.equal(nodeApplyBody.data.host.name, 'bmh-gpu-supernode-01');
    assert.equal(nodeApplyBody.data.host.k8s_version, 'v1.36.0-dev');
    assert.equal(nodeApplyBody.data.host.upgrade_status, 'HEALTHY_VERIFIED');

    // 4. GET /api/v1/metal3/clusters/:id/upgrade-status
    const statusRes = await fetch(`http://127.0.0.1:${port}/api/v1/metal3/clusters/${clusterId}/upgrade-status`);
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.success, true);
    assert.equal(statusBody.data.steps.length, 5);
    assert.equal(statusBody.data.current_version, 'v1.35.0');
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
    assert.equal(podsBody.data.agent_1_eph_node.agent_kind, 'AI_AGENT_INSIDE_POD');
    assert.equal(podsBody.data.agent_1_eph_node.github_access_allowed, false);
    assert.ok(podsBody.data.agent_1_eph_node.prebaked_os_binaries.includes('/usr/bin/kubeadm'));
    assert.equal(podsBody.data.agent_2_target_capi.agent_kind, 'AI_AGENT_INSIDE_POD');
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



