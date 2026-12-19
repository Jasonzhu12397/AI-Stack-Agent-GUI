import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MCPRegistry } from './telemetryAndMcp';

test('MCP tool invocation fails closed when no endpoint is configured', async () => {
  delete process.env.MCP_SERVER_ENDPOINTS;
  delete process.env.MCP_MCP_K8S_CLUSTER_API_ENDPOINT;
  delete process.env.MCP_STDIO_SERVERS;
  const registry = new MCPRegistry(null);
  await assert.rejects(
    registry.invokeTool('mcp_k8s_cluster_api', 'capi_list_machine_conditions', { cluster_id: 'prod' }, ['CLUSTER_MANAGE']),
    /MCP_SERVER_NOT_CONNECTED/,
  );
});

test('MCP tool invocation performs a real JSON-RPC tools/call round trip', async () => {
  const received: any[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(body);
      received.push(payload);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: payload.id,
        result: { content: [{ type: 'text', text: 'machine conditions: Ready' }] },
      }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as any;
  process.env.MCP_SERVER_ENDPOINTS = JSON.stringify({
    mcp_k8s_cluster_api: `http://127.0.0.1:${address.port}/mcp`,
  });

  try {
    const registry = new MCPRegistry(null);
    const result = await registry.invokeTool(
      'mcp_k8s_cluster_api',
      'capi_list_machine_conditions',
      { cluster_id: 'prod' },
      ['CLUSTER_MANAGE'],
    );
    assert.equal(result.decision, 'ALLOW');
    assert.equal(result.untrusted_output, true);
    assert.deepEqual((result.result as any).content[0].text, 'machine conditions: Ready');
    assert.equal(received.length, 1);
    assert.equal(received[0].method, 'tools/call');
    assert.equal(received[0].params.name, 'capi_list_machine_conditions');
    assert.equal(received[0].params.arguments.cluster_id, 'prod');
  } finally {
    delete process.env.MCP_SERVER_ENDPOINTS;
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('knowledge retrieval reports lexical mode when no embedding endpoint exists', async () => {
  delete process.env.EMBEDDING_ENDPOINT;
  const registry = new MCPRegistry(null);
  const result = await registry.searchKnowledgeSemantic('tenant_acme_corp', 'proj_prod_infra', 'metal3 cni');
  assert.equal(result.retrieval_mode, 'lexical');
  assert.ok(result.degraded_reason?.includes('EMBEDDING_ENDPOINT'));
});

test('knowledge retrieval ranks documents with real embedding cosine similarity', async () => {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(body);
      const text = String(payload.input);
      // Deterministic toy embeddings: dimension 0 tracks "metal3", dimension 1 tracks "security".
      const vector = [text.toLowerCase().includes('metal3') ? 1 : 0.1, text.toLowerCase().includes('security') ? 1 : 0.1];
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ embedding: vector }] }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as any;
  process.env.EMBEDDING_ENDPOINT = `http://127.0.0.1:${address.port}/v1/embeddings`;
  process.env.EMBEDDING_MODEL = 'test-embedding';

  try {
    const registry = new MCPRegistry(null);
    registry.addKnowledgeDoc({
      id: 'doc_metal3_only',
      tenant_id: 'tenant_acme_corp',
      project_id: 'proj_prod_infra',
      title: 'Metal3 provisioning runbook',
      source_uri: 'kb://test/metal3.md',
      content: 'metal3 ironic provisioning workflow',
      tags: ['metal3'],
      acl_groups: ['PLATFORM_ADMIN'],
    });
    registry.addKnowledgeDoc({
      id: 'doc_security_only',
      tenant_id: 'tenant_acme_corp',
      project_id: 'proj_prod_infra',
      title: 'Security hardening',
      source_uri: 'kb://test/security.md',
      content: 'security certificates and permissions',
      tags: ['security'],
      acl_groups: ['PLATFORM_ADMIN'],
    });
    const result = await registry.searchKnowledgeSemantic('tenant_acme_corp', 'proj_prod_infra', 'metal3');
    assert.equal(result.retrieval_mode, 'vector');
    assert.equal(result.embedding_model, 'test-embedding');
    assert.equal(result.hits[0].document_id, 'doc_metal3_only');
    assert.ok(result.hits[0].relevance_score > result.hits[1].relevance_score);
  } finally {
    delete process.env.EMBEDDING_ENDPOINT;
    delete process.env.EMBEDDING_MODEL;
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('MCP tool invocation uses a configured stdio server and validates the response', async () => {
  delete process.env.MCP_SERVER_ENDPOINTS;
  delete process.env.MCP_MCP_K8S_CLUSTER_API_ENDPOINT;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-stdio-'));
  const script = path.join(dir, 'server.sh');
  fs.writeFileSync(
    script,
    '#!/bin/sh\nread line\nprintf \'%s\\n\' \'{"jsonrpc":"2.0","result":{"content":[{"type":"text","text":"stdio ok"}]}}\'\n',
    { mode: 0o755 },
  );
  process.env.MCP_STDIO_SERVERS = JSON.stringify({
    mcp_k8s_cluster_api: { command: [script] },
  });
  try {
    const registry = new MCPRegistry(null);
    const result = await registry.invokeTool(
      'mcp_k8s_cluster_api',
      'capi_list_machine_conditions',
      { cluster_id: 'prod' },
      ['CLUSTER_MANAGE'],
    );
    assert.equal(result.decision, 'ALLOW');
    assert.equal((result.result as any).content[0].text, 'stdio ok');
  } finally {
    delete process.env.MCP_STDIO_SERVERS;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP stdio transport fails closed on malformed output', async () => {
  delete process.env.MCP_SERVER_ENDPOINTS;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-stdio-bad-'));
  const script = path.join(dir, 'server.sh');
  fs.writeFileSync(script, '#!/bin/sh\nread line\nprintf \'not-json\\n\'\n', { mode: 0o755 });
  process.env.MCP_STDIO_SERVERS = JSON.stringify({
    mcp_k8s_cluster_api: { command: [script] },
  });
  try {
    const registry = new MCPRegistry(null);
    await assert.rejects(
      registry.invokeTool('mcp_k8s_cluster_api', 'capi_list_machine_conditions', {}, ['CLUSTER_MANAGE']),
      /MCP_RESPONSE_INVALID/,
    );
  } finally {
    delete process.env.MCP_STDIO_SERVERS;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP HTTP transport parses text/event-stream JSON-RPC frames', async () => {
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.end('event: message\ndata: {"jsonrpc":"2.0","result":{"content":[{"type":"text","text":"sse ok"}]}}\n\n');
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as any;
  process.env.MCP_SERVER_ENDPOINTS = JSON.stringify({
    mcp_k8s_cluster_api: `http://127.0.0.1:${address.port}/mcp`,
  });
  try {
    const registry = new MCPRegistry(null);
    const result = await registry.invokeTool(
      'mcp_k8s_cluster_api',
      'capi_list_machine_conditions',
      {},
      ['CLUSTER_MANAGE'],
    );
    assert.equal(result.decision, 'ALLOW');
    assert.equal((result.result as any).content[0].text, 'sse ok');
  } finally {
    delete process.env.MCP_SERVER_ENDPOINTS;
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('approved high-risk MCP call executes instead of returning a second approval gate', async () => {
  const server = http.createServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', result: { power: 'reset' } }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as any;
  process.env.MCP_SERVER_ENDPOINTS = JSON.stringify({
    mcp_ironic_redfish: `http://127.0.0.1:${address.port}/mcp`,
  });
  try {
    const registry = new MCPRegistry(null);
    const gated = await registry.invokeTool(
      'mcp_ironic_redfish',
      'redfish_bmc_power_reset',
      { host_name: 'bmh-1' },
      ['HOST_MANAGE'],
    );
    assert.equal(gated.decision, 'REQUIRE_APPROVAL');

    const approved = await registry.invokeTool(
      'mcp_ironic_redfish',
      'redfish_bmc_power_reset',
      { host_name: 'bmh-1' },
      ['HOST_MANAGE'],
      true,
    );
    assert.equal(approved.decision, 'ALLOW');
    assert.equal((approved.result as any).power, 'reset');
  } finally {
    delete process.env.MCP_SERVER_ENDPOINTS;
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
