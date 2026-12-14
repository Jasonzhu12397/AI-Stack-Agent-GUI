import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { AiGatewayService } from './aiGateway';
import type { Principal } from '../contracts/types';

function principal(tenantId: string, actorId: string): Principal {
  return {
    actor_id: actorId,
    actor_name: actorId,
    actor_type: 'USER',
    tenant_id: tenantId,
    tenant_name: tenantId,
    project_ids: ['proj_default'],
    active_project_id: 'proj_default',
    role: 'PLATFORM_ADMIN',
    grants: ['*'],
    auth_context: {
      authenticated_at: new Date().toISOString(),
      auth_method: 'LOCAL_DEV_IDENTITY',
      ip_address: '127.0.0.1',
      session_id: 'sess_test',
    },
  };
}

function vaultPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-gateway-tenant-'));
  return path.join(dir, 'vault.json');
}

describe('AI Gateway tenant isolation', () => {
  test('tenant keys, models and provider lists are isolated', () => {
    const file = vaultPath();
    const service = new AiGatewayService(file);
    const tenantA = principal('tenant_alpha', 'actor_a');
    const tenantB = principal('tenant_beta', 'actor_b');

    const configuredA = service.configure(tenantA, 'openai', {
      api_key: 'sk-alpha-secret',
      model: 'gpt-4o-mini',
      base_url: 'https://api.openai.com/v1',
    });
    assert.equal(configuredA.ok, true);
    const configuredB = service.configure(tenantB, 'deepseek', {
      api_key: 'sk-beta-secret',
      model: 'deepseek-v4-pro',
      base_url: 'https://api.deepseek.com/v1',
    });
    assert.equal(configuredB.ok, true);

    assert.equal(service.getApiKey('openai', 'tenant_alpha'), 'sk-alpha-secret');
    assert.equal(service.getApiKey('openai', 'tenant_beta'), '');
    assert.equal(service.getApiKey('deepseek', 'tenant_beta'), 'sk-beta-secret');
    assert.equal(service.getApiKey('deepseek', 'tenant_alpha'), '');
    assert.equal(service.getApiKey('openai', 'tenant_gamma'), '');

    const statusA = service.getStatus('tenant_alpha');
    const statusB = service.getStatus('tenant_beta');
    assert.equal(statusA.tenant_id, 'tenant_alpha');
    assert.equal(statusB.tenant_id, 'tenant_beta');
    assert.equal(statusA.providers.find((p) => p.id === 'openai')?.configured, true);
    assert.equal(statusA.providers.find((p) => p.id === 'deepseek')?.configured, false);
    assert.equal(statusB.providers.find((p) => p.id === 'deepseek')?.configured, true);
    assert.equal(statusB.providers.find((p) => p.id === 'openai')?.configured, false);

    const serialized = JSON.stringify(statusA);
    assert.equal(serialized.includes('sk-alpha-secret'), false);
    assert.equal(serialized.includes('sk-beta-secret'), false);
  });

  test('environment provider keys never leak outside the bootstrap tenant', () => {
    const file = vaultPath();
    const service = new AiGatewayService(file);
    const previous = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'sk-platform-env-secret';
    const previousBootstrap = process.env.AI_GATEWAY_BOOTSTRAP_TENANT_ID;
    process.env.AI_GATEWAY_BOOTSTRAP_TENANT_ID = 'tenant_acme_corp';
    try {
      assert.equal(service.getStatus('tenant_acme_corp').providers.find((p) => p.id === 'openai')?.configured, true);
      assert.equal(service.getStatus('tenant_beta').providers.find((p) => p.id === 'openai')?.configured, false);
      assert.equal(service.getApiKey('openai', 'tenant_beta'), '');
    } finally {
      if (previous === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previous;
      if (previousBootstrap === undefined) delete process.env.AI_GATEWAY_BOOTSTRAP_TENANT_ID;
      else process.env.AI_GATEWAY_BOOTSTRAP_TENANT_ID = previousBootstrap;
    }
  });

  test('persisted vault keeps tenant separation after reload', () => {
    const file = vaultPath();
    const first = new AiGatewayService(file);
    first.configure(principal('tenant_alpha', 'actor_a'), 'openai', { api_key: 'sk-alpha-secret' });
    first.configure(principal('tenant_beta', 'actor_b'), 'openai', { api_key: 'sk-beta-secret' });

    const second = new AiGatewayService(file);
    assert.equal(second.getApiKey('openai', 'tenant_alpha'), 'sk-alpha-secret');
    assert.equal(second.getApiKey('openai', 'tenant_beta'), 'sk-beta-secret');
    assert.equal(second.getApiKey('openai', 'tenant_gamma'), '');
  });

  test('legacy global vault is visible only to the bootstrap tenant', () => {
    const file = vaultPath();
    fs.writeFileSync(file, JSON.stringify({
      saved_at: '2026-01-01T00:00:00.000Z',
      providers: { openai: { api_key: 'sk-legacy-secret', updated_at: '2026-01-01T00:00:00.000Z' } },
    }));
    const previous = process.env.AI_GATEWAY_BOOTSTRAP_TENANT_ID;
    process.env.AI_GATEWAY_BOOTSTRAP_TENANT_ID = 'tenant_acme_corp';
    try {
      const service = new AiGatewayService(file);
      assert.equal(service.getApiKey('openai', 'tenant_acme_corp'), 'sk-legacy-secret');
      assert.equal(service.getApiKey('openai', 'tenant_beta_labs'), '');
    } finally {
      if (previous === undefined) delete process.env.AI_GATEWAY_BOOTSTRAP_TENANT_ID;
      else process.env.AI_GATEWAY_BOOTSTRAP_TENANT_ID = previous;
    }
  });
});
