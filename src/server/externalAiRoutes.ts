import { Router, Request, Response } from 'express';
import { Principal } from '../contracts/types';
import { createRequestId } from '../domain/chatWorkspace';
import { globalExternalAiGateway } from '../domain/externalAiGateway';
import { globalStore } from './store';
import { DataSanitizer } from '../domain/sanitizer';

export const externalAiRouter = Router();

function getPrincipal(req: Request): Principal {
  return (req as any).principal || globalStore.getCurrentPrincipal();
}

function sendError(res: Response, status: number, code: string, message: string, requestId: string) {
  return res.status(status).json({
    error: { code, message, request_id: requestId },
  });
}

externalAiRouter.get('/external-agents', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const projectId = typeof req.query.project_id === 'string' && req.query.project_id ? req.query.project_id : undefined;
  const items = globalExternalAiGateway.listAgents(principal, projectId);
  res.json({ success: true, request_id: requestId, data: items });
});

externalAiRouter.get('/external-agents/executions', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const projectId = typeof req.query.project_id === 'string' && req.query.project_id ? req.query.project_id : undefined;
  const items = globalExternalAiGateway.listExecutions(principal, projectId);
  res.json({ success: true, request_id: requestId, data: items });
});

externalAiRouter.post('/external-agents', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const result = globalExternalAiGateway.registerAgent(principal, req.body || {});
  if (!result.ok) {
    return sendError(res, result.status, result.code, result.message, requestId);
  }

  globalStore.recordAudit({
    trace_id: requestId,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `ExternalAgent/${result.agent.id}`,
    summary: `Registered External AI agent '${result.agent.name}' (${result.agent.protocol} / ${result.agent.auth_type})`,
    payload_redacted: DataSanitizer.sanitizeObject({
      agent_id: result.agent.id,
      protocol: result.agent.protocol,
      auth_type: result.agent.auth_type,
      allowed_project_ids: result.agent.allowed_project_ids,
    }),
    status: 'SUCCESS',
  });

  res.status(201).json({ success: true, request_id: requestId, data: result.agent });
});

externalAiRouter.patch('/external-agents/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const result = globalExternalAiGateway.updateAgent(principal, req.params.id, req.body || {});
  if (!result.ok) {
    return sendError(res, result.status, result.code, result.message, requestId);
  }
  res.json({ success: true, request_id: requestId, data: result.agent });
});

externalAiRouter.post('/external-agents/:id/toggle', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const result = globalExternalAiGateway.toggleAgent(principal, req.params.id);
  if (!result.ok) {
    return sendError(res, result.status, result.code, result.message, requestId);
  }
  res.json({ success: true, request_id: requestId, data: result.agent });
});

externalAiRouter.delete('/external-agents/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const result = globalExternalAiGateway.deleteAgent(principal, req.params.id);
  if (!result.ok) {
    return sendError(res, result.status, result.code, result.message, requestId);
  }
  res.json({ success: true, request_id: requestId, deleted_id: req.params.id });
});

externalAiRouter.post('/external-agents/:id/test', async (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const result = await globalExternalAiGateway.testAndDiscover(principal, req.params.id);
  if (!result.ok) {
    return res.status(result.status).json({
      error: { code: result.code, message: result.message, request_id: requestId },
      data: result.agent,
    });
  }
  res.json({
    success: true,
    request_id: requestId,
    latency_ms: result.latency_ms,
    discovered_capabilities: result.discovered_capabilities,
    data: result.agent,
  });
});

externalAiRouter.get('/external-agents/:id/capabilities', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const agent = globalExternalAiGateway.getAgent(principal, req.params.id);
  if (!agent) {
    return sendError(res, 404, 'EXTERNAL_AGENT_NOT_FOUND', 'External Agent not found.', requestId);
  }
  res.json({
    success: true,
    request_id: requestId,
    data: {
      agent_id: agent.id,
      protocol: agent.protocol,
      protocol_verified: agent.protocol_verified,
      tool_allowlist: agent.tool_allowlist,
      capabilities: agent.discovered_capabilities,
    },
  });
});

externalAiRouter.post('/external-agents/:id/delegate', async (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const body = req.body || {};
  const projectId = String(body.project_id || principal.active_project_id || 'proj_infra_ops');
  const prompt = String(body.prompt || '').trim();
  if (!prompt) {
    return sendError(res, 400, 'EMPTY_PROMPT', 'Delegation prompt cannot be empty.', requestId);
  }

  const result = await globalExternalAiGateway.delegateTask(principal, req.params.id, {
    project_id: projectId,
    prompt,
    tools: Array.isArray(body.tools) ? body.tools.map(String) : [],
    estimated_cost_usd: body.estimated_cost_usd,
    estimated_tokens: body.estimated_tokens,
    request_id: requestId,
    trace_id: requestId,
  });

  globalStore.recordAudit({
    trace_id: requestId,
    tenant_id: principal.tenant_id,
    project_id: projectId,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'RUN_CREATED',
    target_resource: `ExternalAgent/${req.params.id}`,
    summary: result.ok
      ? `Delegated task to External Agent ${req.params.id} (status=SUCCEEDED, cost=$${result.execution.actual_cost_usd})`
      : `Blocked/failed External Agent delegation (${result.code})`,
    payload_redacted: DataSanitizer.sanitizeObject({ code: result.ok ? 'OK' : result.code, project_id: projectId }),
    status: result.ok ? 'SUCCESS' : 'BLOCKED',
  });

  if (!result.ok) {
    return res.status(result.status).json({
      error: { code: result.code, message: result.message, request_id: requestId },
      data: result.execution,
    });
  }

  res.status(201).json({
    success: true,
    request_id: requestId,
    data: {
      execution: result.execution,
      output_text: result.output_text,
    },
  });
});

externalAiRouter.post('/external-agents/executions/:execId/callback', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const rawBody = JSON.stringify(req.body || {});
  const sig = req.header('X-Gateway-Signature') || req.header('X-External-Signature');
  const result = globalExternalAiGateway.handleSignedCallback(req.params.execId, rawBody, sig, req.body || {});
  if (!result.ok) {
    return sendError(res, result.status, result.code, result.message, requestId);
  }
  res.json({ success: true, request_id: requestId, data: result.execution });
});
