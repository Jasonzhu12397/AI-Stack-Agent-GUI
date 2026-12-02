import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import {
  listVendoredOfflineArtifacts,
  getVendoredOfflineArtifactById,
  verifyOfflineDeploymentReadiness,
  renderCloudInitForNode,
} from './metal3OfflineRepo';
import { apiRouter } from '../server/api';

function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  return new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/api/v1` });
    });
  });
}

test('Vendored Metal3 offline repo contains EPH-Live OS, cloud-init templates, in-memory Pod YAML, and zero git clone scripts', () => {
  const catalog = listVendoredOfflineArtifacts(process.cwd());
  assert.equal(catalog.bundle_summary.git_clone_required, false);
  assert.equal(catalog.bundle_summary.air_gapped_ready, true);
  assert.ok(catalog.files.length >= 17, `Expected >= 17 vendored files, got ${catalog.files.length}`);

  for (const file of catalog.files) {
    assert.equal(file.zero_git_clone_verified, true, `Unexpected git clone in ${file.relative_path}`);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
  }

  const inMemPod = getVendoredOfflineArtifactById('eph_inmem_pod_yaml', process.cwd());
  assert.ok(inMemPod);
  assert.equal(inMemPod.in_memory_pod_verified, true);
  assert.ok(inMemPod.content.includes('medium: Memory'));
  assert.ok(inMemPod.content.includes('imagePullPolicy: Never'));
  assert.ok(inMemPod.content.includes('RAM_TMPFS'));

  const ephCloudInit = getVendoredOfflineArtifactById('eph_node_cloud_init', process.cwd());
  assert.ok(ephCloudInit);
  assert.ok(ephCloudInit.content.startsWith('#cloud-config'));
  assert.ok(ephCloudInit.content.includes('write_files:'));

  assert.equal(getVendoredOfflineArtifactById('../package.json', process.cwd()), null);
});

test('verifyOfflineDeploymentReadiness validates all 5 checks including EPH-Live OS, in-memory AI Agent Pod, and cloud-init', () => {
  const report = verifyOfflineDeploymentReadiness(process.cwd());
  assert.equal(report.verified, true);
  assert.equal(report.git_clone_found, false);
  assert.equal(report.in_memory_pod_tmpfs_verified, true);
  assert.equal(report.eph_live_os_ready, true);
  assert.ok(report.manifests_using_image_pull_never >= 4);
  assert.equal(report.checks.length, 5);
  assert.ok(report.checks.every((c) => c.passed));
});

test('renderCloudInitForNode embeds in-memory pod YAML via #cloud-config write_files and rejects invalid hostnames', () => {
  const bundle = renderCloudInitForNode(
    { node_name: 'eph-bootstrap-node-01', role: 'eph-node' },
    process.cwd(),
  );
  assert.equal(bundle.delivery_channel, 'IRONIC_CONFIGDRIVE');
  assert.ok(bundle.user_data_yaml.startsWith('#cloud-config'));
  assert.ok(bundle.user_data_yaml.includes('/etc/kubernetes/manifests/03-eph-agent-inmem-pod.yaml'));
  assert.ok(bundle.user_data_yaml.includes('medium: Memory'));
  assert.ok(bundle.user_data_yaml.includes('imagePullPolicy: Never'));
  assert.ok(bundle.user_data_yaml.includes('mount -t tmpfs'));
  assert.match(bundle.sha256, /^[0-9a-f]{64}$/);

  const workerBundle = renderCloudInitForNode(
    { node_name: 'bmh-worker-gpu-01', role: 'worker-gpu' },
    process.cwd(),
  );
  assert.equal(workerBundle.delivery_channel, 'CAPM3_METAL3DATA');
  assert.ok(workerBundle.pushed_paths.includes('/opt/metal3-offline/manifests/04-target-agent-offline-ds.yaml'));

  assert.throws(
    () => renderCloudInitForNode({ node_name: 'bad;node', role: 'eph-node' }, process.cwd()),
    /Invalid node hostname/,
  );
});

test('Metal3 offline deployment API endpoints, cloud-init render/push, and RBAC checks work end-to-end', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const repoRes = await fetch(`${baseUrl}/metal3/deploy/offline-repo`);
    assert.equal(repoRes.status, 200);
    const repoJson: any = await repoRes.json();
    assert.equal(repoJson.success, true);
    assert.equal(repoJson.data.bundle_summary.git_clone_required, false);
    assert.ok(repoJson.data.files.length >= 17);

    const fileRes = await fetch(`${baseUrl}/metal3/deploy/offline-repo/file?id=eph_live_ipxe`);
    assert.equal(fileRes.status, 200);
    const fileJson: any = await fileRes.json();
    assert.ok(fileJson.data.content.includes('toram'));
    assert.ok(fileJson.data.content.includes('rd.live.ram=1'));

    const verifyRes = await fetch(`${baseUrl}/metal3/deploy/verify-offline`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(verifyRes.status, 200);
    const verifyJson: any = await verifyRes.json();
    assert.equal(verifyJson.data.verified, true);
    assert.equal(verifyJson.data.checks.length, 5);

    const renderRes = await fetch(`${baseUrl}/metal3/deploy/cloud-init/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        node_name: 'eph-bootstrap-node-01',
        role: 'eph-node',
        manifest_ids: ['eph_inmem_pod_yaml', 'ironic_offline_yaml'],
      }),
    });
    assert.equal(renderRes.status, 200);
    const renderJson: any = await renderRes.json();
    assert.equal(renderJson.success, true);
    assert.ok(renderJson.data.user_data_yaml.startsWith('#cloud-config'));
    assert.equal(renderJson.data.delivery_channel, 'IRONIC_CONFIGDRIVE');

    const badRenderRes = await fetch(`${baseUrl}/metal3/deploy/cloud-init/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ node_name: 'bad;host', role: 'eph-node' }),
    });
    assert.equal(badRenderRes.status, 400);

    const deniedPushRes = await fetch(`${baseUrl}/metal3/deploy/cloud-init/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Actor-ID': 'usr_security_approver',
      },
      body: JSON.stringify({ node_names: ['eph-bootstrap-node-01'], role: 'eph-node' }),
    });
    assert.equal(deniedPushRes.status, 403);
    const deniedJson: any = await deniedPushRes.json();
    assert.equal(deniedJson.error.code, 'FORBIDDEN');

    const pushRes = await fetch(`${baseUrl}/metal3/deploy/cloud-init/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Actor-ID': 'usr_platform_admin',
      },
      body: JSON.stringify({
        node_names: ['eph-bootstrap-node-01', 'eph-bootstrap-node-02'],
        role: 'eph-node',
        manifest_ids: ['eph_inmem_pod_yaml'],
      }),
    });
    assert.equal(pushRes.status, 200);
    const pushJson: any = await pushRes.json();
    assert.equal(pushJson.success, true);
    assert.equal(pushJson.data.targets.length, 2);
    assert.equal(pushJson.data.targets[0].status, 'STAGED_ON_CONFIGDRIVE');

    const ephRes = await fetch(`${baseUrl}/metal3/eph-node`);
    assert.equal(ephRes.status, 200);
    const ephJson: any = await ephRes.json();
    assert.ok(ephJson.data.eph_live_os);
    assert.equal(ephJson.data.eph_live_os.disk_write_bytes, 0);
    assert.equal(ephJson.data.eph_live_os.git_clone_required, false);
  } finally {
    server.close();
  }
});
