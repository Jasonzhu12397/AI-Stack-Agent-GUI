import test from 'node:test';
import assert from 'node:assert/strict';
import { Day2LifecycleEngine } from './day2LifecycleEngine';
import { globalMetal3Engine } from './metal3';

test('Day2LifecycleEngine CNI upgrade and rollback emit valid calico-multus-cni logs and track revisions', () => {
  const engine = new Day2LifecycleEngine();

  const simResult = engine.executeCniUpgrade({
    plugin: 'calico',
    target_version: 'v3.28.2',
    execution_mode: 'simulation',
    documents: 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: calico-config\n',
  });
  assert.equal(simResult.execution_mode, 'simulation');
  assert.equal(simResult.plan.upgrade_simulated, true);
  assert.equal(simResult.captured_revision, null);

  const execResult = engine.executeCniUpgrade({
    plugin: 'calico',
    target_version: 'v3.28.2',
    execution_mode: 'execute',
    documents: 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: calico-config\n',
  });
  assert.equal(execResult.execution_mode, 'execute');
  assert.equal(execResult.plan.upgrade_performed, true);
  assert.ok(execResult.captured_revision);
  assert.equal(execResult.captured_revision.plugin, 'calico');
  assert.equal(execResult.captured_revision.version, 'v3.28.2');

  const revId = execResult.captured_revision.revision;
  const upgradeLog = globalMetal3Engine.logs.find(
    (entry) => entry.message.includes('Multi-CNI Upgrade (calico)') && entry.message.includes(revId),
  );
  assert.ok(upgradeLog);
  assert.equal(upgradeLog.source, 'calico-multus-cni');

  const rollbackResult = engine.rollbackCniUpgrade({
    plugin: 'calico',
    revision: revId,
    execution_mode: 'execute',
  });
  assert.equal(rollbackResult.execution_mode, 'execute');
  assert.equal(rollbackResult.plan.rollback_performed, true);

  const rollbackLog = globalMetal3Engine.logs.find(
    (entry) => entry.message.includes('Multi-CNI Rollback (calico)') && entry.message.includes(revId),
  );
  assert.ok(rollbackLog);
  assert.equal(rollbackLog.source, 'calico-multus-cni');
});

test('Day2LifecycleEngine runAcceptanceAudit iterates NetworkPlaneLLD planes map with typed planeKey:VLAN evidence', () => {
  const engine = new Day2LifecycleEngine();
  const report = engine.runAcceptanceAudit(process.cwd());

  assert.equal(report.total_count, 6);
  const lldCheck = report.checks.find((c) => c.id === 'site_network_lld');
  assert.ok(lldCheck);
  assert.equal(lldCheck.passed, true);
  assert.ok(lldCheck.evidence.includes(':VLAN'));
  assert.match(lldCheck.evidence, /management:VLAN|pxe_provisioning:VLAN|bmc_ipmi:VLAN/);
});
