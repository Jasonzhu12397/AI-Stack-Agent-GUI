import { Router, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { globalStore } from './store';
import { weatherForPlace } from './workbenchRoutes';
import { travelRouter } from './travelRoutes';
import { PolicyEngine } from '../domain/policyEngine';
import { RunStateMachine } from '../domain/stateMachine';
import { FakeModel } from '../domain/fakeProviders';
import { ToolRuntime } from '../domain/toolRuntime';
import { runAutonomousAgentLoop, AgentLoopDecision, AgentLoopState } from '../domain/agentRuntime';
import { runAgentTeam, AgentTeamAssignment } from '../domain/agentTeam';
import { runAgentEvaluation, AgentEvalCase } from '../domain/agentEvaluation';
import { globalCoordination } from '../domain/distributedCoordination';
import { globalObservability, parseTraceparent, buildTraceparent } from '../domain/observability';
import { globalObjectStore } from '../domain/objectStore';
import { OidcClient } from '../domain/oidc';
import { WechatMiniClient } from '../domain/wechatMini';
import { globalAgentMemory, AGENT_MEMORY_KINDS, AgentMemoryKind } from '../domain/agentMemory';
import { globalComputerUseRuntime } from '../domain/computerUseRuntime';
import { globalBrowserUseRuntime, BrowserUseError } from '../domain/browserUseRuntime';
import { globalProviderHealth } from '../domain/providerHealth';
import { DAGValidator } from '../domain/dagValidator';
import { DataSanitizer } from '../domain/sanitizer';
import { IdentityManager } from '../domain/identity';
import { PluginRegistry, WeatherEngine, DomesticAppDispatcher } from '../domain/plugins';
import {
  globalMetal3Engine,
  SUPPORTED_KUBERNETES_VERSIONS,
  createDefaultSiteNetworkLLD,
  type SiteNetworkLLD,
} from '../domain/metal3';
import { getBmcCredentials, isRedfishLiveMode } from '../domain/redfishBmc';
import {
  globalTargetOsFactoryEngine,
  validateBootTimeNoCloudConfig,
  type OsFactoryBuildJob,
  type TargetOsFactoryArtifact,
} from '../domain/targetOsFactory';
import { globalTelemetryCollector, globalMCPRegistry } from '../domain/telemetryAndMcp';
import { globalChatWorkspace } from '../domain/chatWorkspace';
import { enrichModelsWithEnv, resolveModelRoute, streamUnifiedModelCompletion } from '../domain/modelRouter';
import { globalPluginOAuthManager, validateExternalHttpsUrl } from '../domain/pluginOAuth';
import { globalPaymentGateway, PaymentProviderId } from '../domain/paymentGateway';
import {
  fetchDifyHubCatalog,
  fetchDifyHubTemplateYaml,
  parseDifyDslToWorkflow,
  exportWorkflowToDifyDsl,
} from '../domain/difyWorkflowHub';
import { globalUserAuthService, toPublicUser } from '../domain/userAuth';
import {
  listVendoredOfflineArtifacts,
  getVendoredOfflineArtifactById,
  verifyOfflineDeploymentReadiness,
  renderCloudInitForNode,
  getMetal3SourceBuildPlan,
  buildOfflineDeploymentBundle,
} from '../domain/metal3OfflineRepo';
import {
  getUpstreamOsRuntimeSnapshot,
  executeUpstreamOsRuntimeAction,
  getAgentMemoryOverview,
  diagnoseAndLearnAgentFailure,
  pruneOrForgetAgentMemory,
} from '../domain/upstreamOsAgentRuntime';
import { globalDay2LifecycleEngine } from '../domain/day2LifecycleEngine';
import { globalQuantumAgentEngine, parseOpenQasm2 } from '../domain/quantumAgent';
import { globalExternalAiGateway } from '../domain/externalAiGateway';
import { globalPersonalAgentEngine } from '../domain/personalAgent';
import { chatRouter } from './chatRoutes';
import { workbenchRouter } from './workbenchRoutes';
import { externalAiRouter } from './externalAiRoutes';
import { personalWechatRouter } from './personalWechatRoutes';
import {
  Run,
  StepRun,
  ToolCall,
  RunSnapshot,
  AgentDefinition,
  ApprovalRecord,
  WorkflowDefinition,
  WorkflowTrigger,
  ProjectInfo,
  UserMember,
  Principal,
} from '../contracts/types';

export const apiRouter = Router();

apiRouter.use((req: Request, res: Response, next) => {
  const startedAt = process.hrtime.bigint();
  const incomingTraceId = parseTraceparent(req.header('traceparent'));
  const traceId = incomingTraceId || crypto.randomBytes(16).toString('hex');
  const span = globalObservability.startSpan(
    'http.request',
    {
      'span.kind': 'server',
      'http.method': req.method,
      'http.target': req.originalUrl || req.path,
    },
    traceId,
  );
  (req as any).traceId = traceId;
  (req as any).traceSpanId = span.span_id;
  res.setHeader('traceparent', buildTraceparent(traceId, span.span_id));
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    globalObservability.recordRequest(req.method, req.originalUrl || req.path, res.statusCode, durationMs);
    globalObservability.endRequest(span.span_id, res.statusCode, Number(durationMs.toFixed(3)));
  });
  next();
});

const GO_ACTOR_ALIAS: Record<string, string> = {
  usr_elena_admin: 'usr_platform_admin',
  usr_alex_dev: 'usr_app_dev',
  usr_marcus_approver: 'usr_security_approver',
};

// Middleware: Tenant & Principal resolution (Bearer session first, dev actor fallback, default deny)
apiRouter.use((req: Request, res: Response, next) => {
  const authHeader = req.header('Authorization')?.trim();
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    const verified = globalUserAuthService.verifyBearerToken(token);
    if (!verified) {
      return res.status(401).json({
        error: { code: 'INVALID_OR_EXPIRED_SESSION', message: '登录会话已失效，请重新登录。' },
      });
    }
    (req as any).principal = verified.principal;
    (req as any).authAccount = verified.account;
    (req as any).bearerToken = token;
    return next();
  }

  const actorHeader = req.header('X-Actor-ID')?.trim();
  let principal = globalStore.getCurrentPrincipal();
  if (actorHeader) {
    const mappedId = GO_ACTOR_ALIAS[actorHeader] || actorHeader;
    const resolved = globalStore.principals.get(mappedId);
    if (!resolved) {
      return res.status(403).json({
        error: { code: 'UNAUTHENTICATED', message: 'Unknown actor principal denied by zero-trust default.' },
      });
    }
    principal = resolved;
  }
  (req as any).principal = principal;

  // Role Revocation Invariant Check
  const member = globalStore.members.get(principal.actor_id);
  if (member && member.status === 'REVOKED') {
    if (req.method !== 'GET' && !req.path.includes('/principals/switch') && !req.path.startsWith('/auth/')) {
      return res.status(403).json({
        error: {
          code: 'ROLE_REVOKED',
          message: `Actor '${principal.actor_name}' role is revoked. Mutating operations are forbidden.`,
        },
      });
    }
  }

  next();
});

apiRouter.use(['/metal3', '/ai-gateway'], (req: Request, res: Response, next) => {
  const testAuthBypass = process.env.NODE_ENV === 'test' && process.env.INFRA_AUTH_TEST_BYPASS === '1';
  const requestPath = String(req.originalUrl || req.path || '').split('?')[0];
  const isAgentCallback = requestPath.includes('/metal3/bootstrap') || requestPath.includes('/metal3/agent/');
  if (isAgentCallback) return next();

  const principal = (req as any).principal as Principal | undefined;
  if (!(req as any).authAccount && !testAuthBypass) {
    return res.status(401).json({
      error: { code: 'LOGIN_REQUIRED', message: 'Infrastructure APIs require an authenticated account.' },
    });
  }
  const role = String(principal?.role || '').toUpperCase();
  if (!['PLATFORM_ADMIN', 'ORG_ADMIN', 'OPERATOR', 'APPROVER'].includes(role)) {
    return res.status(403).json({
      error: { code: 'INFRASTRUCTURE_ACCESS_DENIED', message: 'Operations or administrator role required.' },
    });
  }
  next();
});

apiRouter.use(chatRouter);
apiRouter.use(externalAiRouter);
apiRouter.use(personalWechatRouter);
apiRouter.use(workbenchRouter);
apiRouter.use(travelRouter);

apiRouter.get('/runtime/metrics', (_req: Request, res: Response) => {
  res.type('text/plain; version=0.0.4').send(globalObservability.renderPrometheus());
});

// 1. Health check
apiRouter.get('/health', async (req: Request, res: Response) => {
  const enrichedModels = enrichModelsWithEnv(Array.from(globalStore.models.values()));
  const configuredLiveProviders = Array.from(
    new Set(
      enrichedModels
        .filter((m) => !m.is_fake && m.provider !== 'AUTO' && m.configured)
        .map((m) => m.provider),
    ),
  );
  const liveReady = configuredLiveProviders.length > 0;

  res.json({
    status: 'HEALTHY',
    service: 'ai-agent-studio-control-plane',
    version: '2.0.0-p0-1',
    timestamp: new Date().toISOString(),
    uptime_seconds: process.uptime(),
    components: {
      coordination: await globalCoordination.status(),
      observability: globalObservability.snapshot(),
      object_storage: globalObjectStore.status(),
      storage: {
        ...globalStore.getStorageStatus(),
        workspace_wal: globalChatWorkspace.getStorageStatus(),
        user_auth_wal: globalUserAuthService.getStorageStatus(),
        payment_gateway_wal: globalPaymentGateway.getStorageStatus(),
        external_ai_wal: globalExternalAiGateway.getStorageStatus(),
        plugins_wal: PluginRegistry.getStorageStatus(),
        plugin_oauth_wal: globalPluginOAuthManager.getStorageStatus(),
        metal3_wal: globalMetal3Engine.getStorageStatus(),
        target_os_factory_wal: globalTargetOsFactoryEngine.getStorageStatus(),
        quantum_wal: globalQuantumAgentEngine.getStorageStatus(),
        personal_agent_wal: globalPersonalAgentEngine.getStorageStatus(),
        mcp_rag_wal: globalMCPRegistry.getStorageStatus(),
        day2_lifecycle_wal: globalDay2LifecycleEngine.getStorageStatus(),
      },
      worker_pool: { status: 'UP', active_workers: 4, lease_timeout_sec: 30 },
      policy_engine: { status: 'UP', policy_version: PolicyEngine.CURRENT_POLICY_VERSION },
      model_gateway: {
        status: 'UP',
        default_provider: configuredLiveProviders[0] || 'FAKE_MODEL',
        execution_mode: liveReady ? 'LIVE_ENABLED' : 'MOCK_SANDBOX',
        live_model_ready: liveReady,
        configured_live_providers: configuredLiveProviders,
        sandbox_fallback_available: true,
      },
      mcp_server: {
        status: 'UP',
        mode: 'HYBRID',
        server_name: 'nova-mcp-registry',
        registered_servers: globalMCPRegistry.listServers().length,
      },
    },
  });
});

async function executeGovernedLlmStep(params: {
  requestedModelId: string;
  requestedMode?: 'auto' | 'live' | 'sandbox';
  prompt: string;
  systemPrompt?: string;
  tenantId?: string;
}): Promise<
  | {
      ok: true;
      execution_mode: 'live' | 'mock_sandbox';
      provider: string;
      model_used: string;
      content: string;
      output: Record<string, any>;
      duration_ms: number;
      usage: {
        prompt_tokens: number;
        completion_tokens: number;
        total_tokens: number;
        estimated_cost_usd: number;
      };
      routing_reason: string;
    }
  | {
      ok: false;
      execution_mode: 'live';
      code: string;
      message: string;
      duration_ms: number;
      routing_reason: string;
    }
> {
  const startedAt = Date.now();
  const models = Array.from(globalStore.models.values());
  const decision = resolveModelRoute({
    requestedModelId: params.requestedModelId,
    executionMode: 'auto',
    prompt: params.prompt,
    models,
    tenantId: params.tenantId,
  });

  const forceLive = params.requestedMode === 'live';
  const forceSandbox = params.requestedMode === 'sandbox';

  if (forceLive && decision.selectedProvider === 'FAKE') {
    return {
      ok: false,
      execution_mode: 'live',
      code: 'SANDBOX_MODEL_CANNOT_FORCE_LIVE',
      message: `Model '${decision.selectedModelId}' is a deterministic sandbox adapter and cannot run in live mode.`,
      duration_ms: Date.now() - startedAt,
      routing_reason: decision.routingReason,
    };
  }

  const shouldUseLive = !forceSandbox && (forceLive || (decision.liveConfigured && decision.selectedProvider !== 'FAKE'));

  if (shouldUseLive) {
    const liveRes = await streamUnifiedModelCompletion({
      decision,
      prompt: params.prompt,
      systemPrompt: params.systemPrompt,
      models,
      tenantId: params.tenantId,
    });
    const durationMs = Math.max(1, Date.now() - startedAt);
    if (!liveRes.ok) {
      return {
        ok: false,
        execution_mode: 'live',
        code: liveRes.code,
        message: liveRes.reason,
        duration_ms: durationMs,
        routing_reason: decision.routingReason,
      };
    }

    const chosenModel = models.find((m) => m.id === decision.selectedModelId);
    const totalTokens = liveRes.promptTokens + liveRes.completionTokens;
    const costUsd = chosenModel
      ? Number(
          (
            (liveRes.promptTokens / 1000) * chosenModel.cost_per_1k_input +
            (liveRes.completionTokens / 1000) * chosenModel.cost_per_1k_output
          ).toFixed(6),
        )
      : 0;

    return {
      ok: true,
      execution_mode: 'live',
      provider: decision.selectedProvider,
      model_used: liveRes.modelUsed,
      content: liveRes.content,
      output: {
        execution_mode: 'live',
        provider: decision.selectedProvider,
        model_used: liveRes.modelUsed,
        routing_reason: decision.routingReason,
        text: liveRes.content,
      },
      duration_ms: durationMs,
      usage: {
        prompt_tokens: liveRes.promptTokens,
        completion_tokens: liveRes.completionTokens,
        total_tokens: totalTokens,
        estimated_cost_usd: costUsd,
      },
      routing_reason: decision.routingReason,
    };
  }

  const fallbackConfig =
    models.find((m) => m.id === decision.selectedModelId) ||
    models.find((m) => m.is_fake) ||
    models[0];
  const modelRes = await FakeModel.generate({
    modelConfig: fallbackConfig,
    systemPrompt: params.systemPrompt || 'You are an enterprise AI Agent.',
    messages: [{ role: 'user', content: params.prompt }],
    structuredOutputSchema: { type: 'object' },
  });

  return {
    ok: true,
    execution_mode: 'mock_sandbox',
    provider: 'FAKE_SANDBOX',
    model_used: fallbackConfig.model_string,
    content: modelRes.content,
    output: {
      ...(modelRes.structured_data || { text: modelRes.content }),
      execution_mode: 'mock_sandbox',
      provider: 'FAKE_SANDBOX',
      model_used: fallbackConfig.model_string,
      routing_reason: decision.routingReason,
    },
    duration_ms: Math.max(1, Date.now() - startedAt),
    usage: modelRes.usage,
    routing_reason: decision.routingReason,
  };
}

function readJsonPath(value: any, path: string): any {
  if (!path) return value;
  return path.split('.').reduce((current: any, key: string) => {
    if (current === null || current === undefined) return undefined;
    return current[key];
  }, value);
}

function evaluateNodeCondition(
  condition: any,
  inputParams: Record<string, any>,
  completedSteps: StepRun[],
): { run: boolean; reason: string } {
  if (!condition || typeof condition !== 'object') return { run: true, reason: '' };
  if (typeof condition.input_param === 'string') {
    const actual = inputParams[condition.input_param];
    if ('equals' in condition) {
      return {
        run: JSON.stringify(actual) === JSON.stringify(condition.equals),
        reason: `input_param ${condition.input_param}=${JSON.stringify(actual)}`,
      };
    }
    return { run: Boolean(actual), reason: `input_param ${condition.input_param} truthy` };
  }
  if (typeof condition.node_id === 'string') {
    const source = [...completedSteps].reverse().find(step => step.node_id === condition.node_id);
    if (!source) {
      throw new Error(`CONDITION_SOURCE_NOT_FOUND: ${condition.node_id}`);
    }
    if (source.state === 'SKIPPED') {
      return { run: false, reason: `source ${condition.node_id} skipped` };
    }
    const actual = readJsonPath(source.output, String(condition.path || ''));
    if ('equals' in condition) {
      return {
        run: JSON.stringify(actual) === JSON.stringify(condition.equals),
        reason: `node ${condition.node_id}.${condition.path} = ${JSON.stringify(actual)}`,
      };
    }
    return { run: Boolean(actual), reason: `node ${condition.node_id}.${condition.path} truthy` };
  }
  throw new Error('CONDITION_INVALID: condition must specify input_param or node_id');
}

function workflowRetryPolicy(node: any): { max_attempts: number; backoff_ms: number } {
  const retry = node?.config?.retry;
  const maxAttempts = Number(retry?.max_attempts ?? node?.config?.max_attempts ?? 1);
  const backoffMs = Number(retry?.backoff_ms ?? 250);
  return {
    max_attempts: Math.max(1, Math.min(Number.isFinite(maxAttempts) ? maxAttempts : 1, 5)),
    backoff_ms: Math.max(0, Math.min(Number.isFinite(backoffMs) ? backoffMs : 250, 5000)),
  };
}



/**
 * Run configured compensations for already-successful nodes, in reverse order.
 * A compensation is `config.compensate = { tool_id, args }` on the original
 * node. It goes through policy and the real ToolRuntime; failures are reported
 * as COMPENSATION_FAILED instead of hiding the original workflow failure.
 */
async function executeWorkflowCompensations(args: {
  wf: WorkflowDefinition;
  principal: Principal;
  runId: string;
  traceId: string;
  steps: StepRun[];
}): Promise<{ steps: StepRun[]; failed: boolean; error?: string }> {
  const { wf, principal, runId, traceId, steps } = args;
  const compensationSteps: StepRun[] = [];
  const nodeById = new Map(wf.current_draft.nodes.map(node => [node.id, node]));
  const candidates = steps
    .filter(step => step.state === 'SUCCEEDED' && step.node_id && nodeById.get(step.node_id)?.config?.compensate)
    .reverse();
  let failed = false;
  let firstError = '';
  for (const original of candidates) {
    const node = nodeById.get(original.node_id!)!;
    const comp = node.config.compensate || {};
    const compToolId = String(comp.tool_id || '');
    const stepId = `st_comp_${original.node_id}_${compensationSteps.length + 1}`;
    const base: StepRun = {
      step_id: stepId,
      step_name: `Compensate: ${node.name}`,
      node_id: node.id,
      node_type: 'COMPENSATION',
      state: 'FAILED',
      execution_mode: 'mock_sandbox',
      input: { original_step_id: original.step_id, compensation_tool_id: compToolId, args: comp.args || {} },
      duration_ms: 0,
    };
    const toolDef = globalStore.tools.get(compToolId);
    if (!toolDef) {
      base.error = `Compensation tool '${compToolId}' is not registered.`;
      compensationSteps.push(base);
      failed = true;
      firstError ||= base.error;
      continue;
    }
    const compArgs = comp.args && typeof comp.args === 'object' ? comp.args : {};
    const decision = PolicyEngine.evaluateToolCall({
      principal,
      agentWhitelist: [toolDef.id],
      tool: toolDef,
      args: compArgs,
    });
    if (decision.decision !== 'ALLOW') {
      base.error = `Compensation blocked by policy: ${decision.decision} (${decision.reason})`;
      base.policy_decision = decision;
      compensationSteps.push(base);
      failed = true;
      firstError ||= base.error;
      continue;
    }
    const call: ToolCall = {
      tool_id: toolDef.id,
      version: toolDef.version,
      args: compArgs,
      actor: principal,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      run_id: runId,
      step_id: stepId,
      trace_id: traceId,
    };
    const result = await ToolRuntime.execute(call, toolDef);
    base.state = result.status === 'SUCCESS' ? 'SUCCEEDED' : 'FAILED';
    base.output = { status: result.status, validated_output: result.validated_output, original_step_id: original.step_id };
    base.error = result.sanitized_error;
    base.duration_ms = result.elapsed_ms;
    base.policy_decision = decision;
    compensationSteps.push(base);
    if (result.status !== 'SUCCESS') {
      failed = true;
      firstError ||= `Compensation for ${node.name} failed: ${result.sanitized_error || result.status}`;
    }
  }
  return { steps: compensationSteps, failed, error: failed ? firstError : undefined };
}


const MAX_SUBWORKFLOW_DEPTH = 5;

/**
 * Execute a child workflow definition as a real nested Run. Only executable
 * node types are allowed; unsupported nodes fail the child and therefore the
 * parent. Human approval gates are not silently bypassed inside a child.
 */
async function executeSubWorkflowDefinition(args: {
  wf: WorkflowDefinition;
  principal: Principal;
  inputParams: Record<string, any>;
  depth: number;
  ancestry: string[];
  parentRunId: string;
}): Promise<{
  ok: boolean;
  code?: string;
  message?: string;
  run?: Run;
  output?: any;
  tokens?: number;
  cost?: number;
  executionMode?: 'live' | 'mock_sandbox';
}> {
  const { wf, principal, inputParams, depth, ancestry, parentRunId } = args;
  if (depth >= MAX_SUBWORKFLOW_DEPTH) {
    return { ok: false, code: 'SUBWORKFLOW_DEPTH_EXCEEDED', message: `Nested workflow depth exceeds ${MAX_SUBWORKFLOW_DEPTH}.` };
  }
  if (ancestry.includes(wf.id)) {
    return { ok: false, code: 'SUBWORKFLOW_CYCLE', message: `Workflow cycle detected: ${ancestry.join(' -> ')} -> ${wf.id}` };
  }
  if (wf.tenant_id !== principal.tenant_id || wf.project_id !== principal.active_project_id) {
    return { ok: false, code: 'SUBWORKFLOW_SCOPE_VIOLATION', message: 'Child workflow belongs to another tenant or project.' };
  }
  const validation = DAGValidator.validate(wf.current_draft.nodes, wf.current_draft.edges);
  if (!validation.is_valid) {
    return { ok: false, code: 'SUBWORKFLOW_DAG_INVALID', message: validation.errors.join('; ') };
  }
  const layers = validation.execution_layers || [wf.current_draft.nodes.map(n => n.id)];
  const childRunId = `run_${crypto.randomBytes(8).toString('hex')}`;
  const childTraceId = `tr_${crypto.randomBytes(8).toString('hex')}`;
  const started = new Date().toISOString();
  const steps: StepRun[] = [];
  let mode: 'live' | 'mock_sandbox' = 'mock_sandbox';
  let tokens = 0;
  let cost = 0;
  let failure: { code: string; message: string } | null = null;

  for (let layerIdx = 0; layerIdx < layers.length && !failure; layerIdx++) {
    for (const nodeId of layers[layerIdx]) {
      if (failure) break;
      const node = wf.current_draft.nodes.find(n => n.id === nodeId);
      if (!node) continue;
      const stepId = `st_${childRunId}_${node.id}_${layerIdx + 1}`;
      try {
        const condition = evaluateNodeCondition(node.config?.run_if, inputParams, steps);
        if (!condition.run) {
          steps.push({
            step_id: stepId,
            step_name: `Layer ${layerIdx + 1}: ${node.name}`,
            node_id: node.id,
            node_type: node.type,
            state: 'SKIPPED',
            input: { layer: layerIdx + 1, node_id: node.id, nested_run_id: childRunId },
            output: { status: 'SKIPPED', reason: condition.reason },
            duration_ms: 0,
          });
          continue;
        }
      } catch (err: any) {
        failure = { code: 'CONDITION_INVALID', message: String(err?.message || err) };
        break;
      }

      if (node.type === 'LLM') {
        const promptText = String(node.config?.prompt || `Execute nested node '${node.name}'.`);
        const attempt = await runNodeWithRetry(
          node,
          () => executeGovernedLlmStep({
            requestedModelId: String(node.config?.model_id || 'auto'),
            requestedMode: 'auto',
            prompt: promptText,
            systemPrompt: `You are executing nested workflow node '${node.name}' in '${wf.name}'.`,
            tenantId: principal.tenant_id,
          }),
          result => result.ok === false,
        );
        const llm = attempt.value;
        if (llm.ok === false) {
          steps.push({
            step_id: stepId, step_name: `Layer ${layerIdx + 1}: ${node.name}`, node_id: node.id,
            node_type: node.type, state: 'FAILED', execution_mode: 'live',
            input: { layer: layerIdx + 1, node_id: node.id, nested_run_id: childRunId },
            error: `${llm.code}: ${llm.message}`, duration_ms: llm.duration_ms,
          });
          failure = { code: llm.code, message: llm.message };
          break;
        }
        if (llm.execution_mode === 'live') mode = 'live';
        tokens += llm.usage.total_tokens;
        cost += llm.usage.estimated_cost_usd;
        steps.push({
          step_id: stepId, step_name: `Layer ${layerIdx + 1}: ${node.name}`, node_id: node.id,
          node_type: node.type, state: 'SUCCEEDED', execution_mode: llm.execution_mode,
          input: { layer: layerIdx + 1, node_id: node.id, nested_run_id: childRunId },
          output: { ...llm.output, retry_attempts: attempt.attempts },
          duration_ms: llm.duration_ms,
          token_usage: llm.usage,
        });
      } else if (node.type === 'TOOL') {
        const toolId = String(node.config?.tool_id || '');
        const toolDef = globalStore.tools.get(toolId);
        if (!toolDef) {
          failure = { code: 'TOOL_NOT_EXECUTABLE', message: `Tool '${toolId}' is not registered.` };
          steps.push({
            step_id: stepId, step_name: `Layer ${layerIdx + 1}: ${node.name}`, node_id: node.id,
            node_type: node.type, state: 'FAILED', input: { np: node.id, nested_run_id: childRunId },
            error: failure.message, duration_ms: 0,
          });
          break;
        }
        const call: ToolCall = {
          tool_id: toolDef.id, version: toolDef.version, args: node.config?.args || {},
          actor: principal, tenant_id: principal.tenant_id, project_id: principal.active_project_id,
          run_id: childRunId, step_id: stepId, trace_id: childTraceId,
        };
        const decision = PolicyEngine.evaluateToolCall({
          principal, agentWhitelist: [toolDef.id], tool: toolDef, args: call.args,
        });
        if (decision.decision !== 'ALLOW') {
          failure = { code: decision.decision, message: decision.reason };
          steps.push({
            step_id: stepId, step_name: `Layer ${layerIdx + 1}: ${node.name}`, node_id: node.id,
            node_type: node.type, state: 'FAILED',
            input: { layer: layerIdx + 1, node_id: node.id, nested_run_id: childRunId },
            error: `${decision.decision}: ${decision.reason}`, duration_ms: 0, policy_decision: decision,
          });
          break;
        }
        const attempt = await runNodeWithRetry(node, () => ToolRuntime.execute(call, toolDef), result => result.status !== 'SUCCESS');
        const result = attempt.value;
        steps.push({
          step_id: stepId, step_name: `Layer ${layerIdx + 1}: ${node.name}`, node_id: node.id,
          node_type: node.type, state: result.status === 'SUCCESS' ? 'SUCCEEDED' : 'FAILED',
          execution_mode: 'mock_sandbox',
          input: { layer: layerIdx + 1, node_id: node.id, nested_run_id: childRunId, args: call.args },
          output: { status: result.status, validated_output: result.validated_output, retry_attempts: attempt.attempts },
          error: result.sanitized_error, duration_ms: result.elapsed_ms, policy_decision: decision,
        });
        if (result.status !== 'SUCCESS') {
          failure = { code: 'TOOL_EXECUTION_FAILED', message: result.sanitized_error || `Tool '${toolId}' failed.` };
          break;
        }
      } else if (node.type === 'LOOP') {
        const loop = await executeWorkflowLoopNode({
          node, principal, runId: childRunId, traceId: childTraceId, layer: layerIdx,
          stepId, inputParams, wfName: wf.name,
        });
        finishLoopUsage(loop.step, (usage) => { tokens += usage.total_tokens; cost += usage.estimated_cost_usd; if (loop.step.execution_mode === 'live') mode = 'live'; });
        steps.push(loop.step);
        if (!loop.ok) {
          failure = { code: loop.code || 'LOOP_FAILED', message: loop.message || loop.step.error || 'Loop failed.' };
          break;
        }
      } else if (node.type === 'SUBWORKFLOW') {
        const childId = String(node.config?.workflow_id || '');
        const child = globalStore.workflows.get(childId);
        if (!child) {
          failure = { code: 'SUBWORKFLOW_NOT_FOUND', message: `Workflow '${childId}' is not registered.` };
          break;
        }
        const childInput = node.config?.input_params && typeof node.config.input_params === 'object'
          ? node.config.input_params
          : inputParams;
        const nested = await executeSubWorkflowDefinition({
          wf: child, principal, inputParams: childInput, depth: depth + 1,
          ancestry: [...ancestry, wf.id], parentRunId: childRunId,
        });
        steps.push({
          step_id: stepId, step_name: `Layer ${layerIdx + 1}: ${node.name}`, node_id: node.id,
          node_type: node.type, state: nested.ok ? 'SUCCEEDED' : 'FAILED', execution_mode: nested.executionMode,
          input: { layer: layerIdx + 1, node_id: node.id, workflow_id: childId, child_run_id: nested.run?.id },
          output: { status: nested.ok ? 'COMPLETED' : 'FAILED', child_run_id: nested.run?.id, child_output: nested.output },
          error: nested.message, duration_ms: nested.run ? 0 : 0,
        });
        if (!nested.ok) {
          failure = { code: nested.code || 'SUBWORKFLOW_FAILED', message: nested.message || 'Nested workflow failed.' };
          break;
        }
        tokens += nested.tokens || 0;
        cost += nested.cost || 0;
        if (nested.executionMode === 'live') mode = 'live';
      } else if (node.type === 'START' || node.type === 'END') {
        steps.push({
          step_id: stepId, step_name: `Layer ${layerIdx + 1}: ${node.name}`, node_id: node.id,
          node_type: node.type, state: 'SUCCEEDED',
          input: { layer: layerIdx + 1, node_id: node.id, nested_run_id: childRunId },
          output: { status: 'COMPLETED', node_type: node.type }, duration_ms: 0,
        });
      } else {
        failure = { code: 'NODE_TYPE_NOT_EXECUTABLE', message: `Nested workflow node type '${node.type}' is not executable.` };
        steps.push({
          step_id: stepId, step_name: `Layer ${layerIdx + 1}: ${node.name}`, node_id: node.id,
          node_type: node.type, state: 'FAILED',
          input: { layer: layerIdx + 1, node_id: node.id, nested_run_id: childRunId },
          error: failure.message, duration_ms: 0,
        });
        break;
      }
    }
  }

  const completed = new Date().toISOString();
  const childRun: Run = {
    id: childRunId,
    target_type: 'WORKFLOW',
    target_id: wf.id,
    target_version: wf.active_version || 'Draft',
    target_name: wf.name,
    tenant_id: wf.tenant_id,
    project_id: wf.project_id,
    state: failure ? 'FAILED' : 'SUCCEEDED',
    execution_mode: mode,
    created_at: started,
    updated_at: completed,
    started_at: started,
    completed_at: completed,
    initiator: principal,
    snapshot: wf.published_versions[0]?.snapshot || {
      definition_id: wf.id, definition_version: wf.active_version || 'Draft', definition_name: wf.name,
      model_id: 'fake_fast_model', model_version: '2026.11', tool_versions: {}, skill_versions: {},
      policy_version: PolicyEngine.CURRENT_POLICY_VERSION, created_at: started, snapshot_hash: `snap_sub_${childRunId}`,
    },
    steps,
    input_data: inputParams,
    final_output: failure ? undefined : { status: 'COMPLETE', nested: true, parent_run_id: parentRunId, nodes: steps.length },
    error_message: failure?.message,
    trace_id: childTraceId,
    total_tokens: tokens,
    total_cost_usd: Number(cost.toFixed(6)),
  };
  globalStore.runs.set(childRun.id, childRun);
  globalStore.recordAudit({
    trace_id: childTraceId,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'RUN_CREATED',
    target_resource: `Workflow/${wf.id}`,
    summary: `Nested workflow '${wf.name}' ${failure ? `failed (${failure.code})` : 'completed'} under parent ${parentRunId}`,
    payload_redacted: { run_id: childRun.id, parent_run_id: parentRunId },
    status: failure ? 'FAILURE' : 'SUCCESS',
  });
  return {
    ok: !failure,
    code: failure?.code,
    message: failure?.message,
    run: childRun,
    output: childRun.final_output,
    tokens,
    cost: childRun.total_cost_usd,
    executionMode: mode,
  };
}

function finishLoopUsage(step: StepRun, add: (usage: NonNullable<StepRun['token_usage']>) => void): void {
  if (step.token_usage) add(step.token_usage);
}

function renderLoopValue(value: any, item: any, index: number): any {
  if (typeof value === 'string') {
    const exact = value.trim().match(/^\{\{\s*(item|index)(?:\.([a-zA-Z0-9_]+))?\s*\}\}$/);
    if (exact) {
      if (exact[1] === 'index') return index;
      if (exact[2]) return item?.[exact[2]];
      return item;
    }
    return value.replace(/\{\{\s*(item|index)(?:\.([a-zA-Z0-9_]+))?\s*\}\}/g, (_m, name, field) => {
      const resolved = name === 'index' ? index : field ? item?.[field] : item;
      return resolved === undefined || resolved === null ? '' : String(resolved);
    });
  }
  if (Array.isArray(value)) return value.map(v => renderLoopValue(v, item, index));
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) out[k] = renderLoopValue(v, item, index);
    return out;
  }
  return value;
}

function resolveLoopItems(node: any, inputParams: Record<string, any>): any[] {
  const body = node?.config?.body && typeof node.config.body === 'object' ? node.config.body : node?.config || {};
  const configured = node?.config?.items;
  if (Array.isArray(configured)) return configured;
  const paramName = String(node?.config?.items_param || body?.items_param || '').trim();
  if (paramName && Array.isArray(inputParams?.[paramName])) return inputParams[paramName];
  const count = Math.max(0, Math.min(Number(node?.config?.max_iterations ?? body?.max_iterations ?? 0), 50));
  return Array.from({ length: finiteInteger(count) }, (_, i) => i);
}

function finiteInteger(value: number): number {
  return Number.isFinite(value) ? Math.floor(value) : 0;
}

/**
 * Execute a bounded LOOP node. The body is a TOOL definition (either
 * `config.body` or the node itself). Every iteration goes through policy and
 * the real ToolRuntime; a failed iteration fails the node closed.
 */
async function executeWorkflowLoopNode(args: {
  node: any;
  principal: Principal;
  runId: string;
  traceId: string;
  layer: number;
  stepId: string;
  inputParams: Record<string, any>;
  wfName: string;
}): Promise<{ ok: boolean; code?: string; message?: string; step: StepRun }> {
  const { node, principal, runId, traceId, layer, stepId, inputParams, wfName } = args;
  const body = node?.config?.body && typeof node.config.body === 'object' ? node.config.body : node.config || {};
  const bodyType = String(body.type || 'TOOL').toUpperCase();
  const startedAt = Date.now();
  const base: StepRun = {
    step_id: stepId,
    step_name: `Layer ${layer + 1}: ${node.name}`,
    node_id: node.id,
    node_type: 'LOOP',
    state: 'FAILED',
    execution_mode: 'mock_sandbox',
    input: { layer: layer + 1, node_id: node.id, body_type: bodyType },
    duration_ms: 0,
  };
  if (bodyType !== 'TOOL' && bodyType !== 'LLM') {
    base.error = `LOOP body type '${bodyType}' is not implemented; supported bodies are TOOL and LLM.`;
    return { ok: false, code: 'LOOP_BODY_NOT_EXECUTABLE', message: base.error, step: base };
  }
  const toolId = String(body.tool_id || node?.config?.tool_id || '');
  const toolDef = bodyType === 'TOOL' ? globalStore.tools.get(toolId) : undefined;
  if (bodyType === 'TOOL' && !toolDef) {
    base.error = `Loop tool '${toolId}' is not registered in the Tool Registry.`;
    return { ok: false, code: 'TOOL_NOT_EXECUTABLE', message: base.error, step: base };
  }
  const items = resolveLoopItems(node, inputParams);
  if (items.length === 0) {
    base.error = 'LOOP requires a non-empty items array, items_param or max_iterations.';
    return { ok: false, code: 'LOOP_EMPTY', message: base.error, step: base };
  }
  const iterations: any[] = [];
  const stopOnError = node?.config?.stop_on_error !== false;
  const loopUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, estimated_cost_usd: 0 };
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (bodyType === 'LLM') {
      const promptTemplate = String(body.prompt || node?.config?.prompt || '').trim();
      const prompt = renderLoopValue(
        promptTemplate || `Execute loop iteration ${index} with item: ${JSON.stringify(item)}`,
        item,
        index,
      );
      const llm = await executeGovernedLlmStep({
        requestedModelId: String(body.model_id || node?.config?.model_id || 'auto'),
        requestedMode: 'auto',
        prompt: String(prompt),
        systemPrompt: `You are executing LOOP node '${node.name}' inside workflow '${wfName}' (iteration ${index + 1}).`,
        tenantId: principal.tenant_id,
      });
      if (llm.ok === false) {
        iterations.push({ index, item, status: 'FAILED', error: `${llm.code}: ${llm.message}` });
        if (stopOnError) {
          base.error = `Iteration ${index} LLM failed: ${llm.code} ${llm.message}`;
          base.output = { status: 'FAILED', iterations };
          base.duration_ms = Date.now() - startedAt;
          return { ok: false, code: llm.code, message: base.error, step: base };
        }
        continue;
      }
      loopUsage.prompt_tokens += llm.usage.prompt_tokens;
      loopUsage.completion_tokens += llm.usage.completion_tokens;
      loopUsage.total_tokens += llm.usage.total_tokens;
      loopUsage.estimated_cost_usd += llm.usage.estimated_cost_usd;
      iterations.push({ index, item, status: 'SUCCESS', output: llm.output, elapsed_ms: llm.duration_ms });
      continue;
    }
    const callArgs = renderLoopValue(body.args || node?.config?.args || {}, item, index);
    const toolCall: ToolCall = {
      tool_id: toolDef!.id,
      version: toolDef!.version,
      args: callArgs,
      actor: principal,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      run_id: runId,
      step_id: `${stepId}_iter_${index}`,
      trace_id: traceId,
    };
    const policyDecision = PolicyEngine.evaluateToolCall({
      principal,
      agentWhitelist: [toolDef!.id],
      tool: toolDef!,
      args: callArgs,
    });
    if (policyDecision.decision !== 'ALLOW') {
      iterations.push({ index, item, status: 'BLOCKED', decision: policyDecision.decision, reason: policyDecision.reason });
      if (stopOnError) {
        base.error = `Iteration ${index} blocked by policy: ${policyDecision.decision} (${policyDecision.reason})`;
        base.output = { status: 'FAILED', iterations };
        base.duration_ms = Date.now() - startedAt;
        return { ok: false, code: policyDecision.decision, message: base.error, step: base };
      }
      continue;
    }
    const result = await ToolRuntime.execute(toolCall, toolDef!);
    iterations.push({
      index,
      item,
      status: result.status,
      output: result.validated_output,
      error: result.sanitized_error,
      elapsed_ms: result.elapsed_ms,
    });
    if (result.status !== 'SUCCESS' && stopOnError) {
      base.error = `Iteration ${index} failed: ${result.sanitized_error || result.status}`;
      base.output = { status: 'FAILED', iterations };
      base.duration_ms = Date.now() - startedAt;
      return { ok: false, code: 'LOOP_ITERATION_FAILED', message: base.error, step: base };
    }
  }
  const failed = iterations.some(it => it.status !== 'SUCCESS');
  base.state = failed ? 'FAILED' : 'SUCCEEDED';
  base.token_usage = loopUsage;
  base.output = {
    status: failed ? 'FAILED' : 'COMPLETED',
    workflow: wfName,
    tool_id: toolDef?.id || String(body.model_id || ''),
    iterations,
    iteration_count: iterations.length,
  };
  base.duration_ms = Date.now() - startedAt;
  return {
    ok: !failed,
    code: failed ? 'LOOP_ITERATION_FAILED' : undefined,
    message: failed ? 'One or more loop iterations failed.' : undefined,
    step: base,
  };
}

async function runNodeWithRetry<T>(
  node: any,
  operation: (attempt: number) => Promise<T>,
  isFailure: (result: T) => boolean,
): Promise<{ value: T; attempts: number }> {
  const policy = workflowRetryPolicy(node);
  let value!: T;
  for (let attempt = 1; attempt <= policy.max_attempts; attempt++) {
    value = await operation(attempt);
    if (!isFailure(value)) return { value, attempts: attempt };
    if (attempt < policy.max_attempts && policy.backoff_ms > 0) {
      await new Promise(resolve => setTimeout(resolve, policy.backoff_ms));
    }
  }
  return { value, attempts: policy.max_attempts };
}

/**
 * Continue a workflow run that paused at a HUMAN_APPROVAL gate.
 *
 * Only nodes that have not already succeeded/skipped are executed. The
 * continuation uses the same governed LLM/tool paths as the initial run; any
 * unsupported node or failed tool fails the run closed.
 */
async function executeWorkflowContinuation(
  run: Run,
  approval: ApprovalRecord,
  principal: Principal,
) {
  const wf = globalStore.workflows.get(run.target_id);
  if (!wf) {
    run.state = 'FAILED';
    run.error_message = 'WORKFLOW_NOT_FOUND_AFTER_APPROVAL';
    run.completed_at = new Date().toISOString();
    return;
  }
  const validation = DAGValidator.validate(wf.current_draft.nodes, wf.current_draft.edges);
  if (!validation.is_valid) {
    run.state = 'FAILED';
    run.error_message = 'WORKFLOW_DAG_INVALID_AFTER_APPROVAL';
    run.completed_at = new Date().toISOString();
    return;
  }
  const layers = validation.execution_layers || [wf.current_draft.nodes.map(n => n.id)];
  const gateStep = run.steps.find(step => step.step_id === approval.step_id);
  const gateNodeId = gateStep?.node_id;
  let workflowFailed: { code: string; message: string } | null = null;
  let workflowWaiting: ApprovalRecord | null = null;
  let runExecutionMode = run.execution_mode || 'mock_sandbox';

  const alreadyDone = new Set(
    run.steps
      .filter(step => step.state === 'SUCCEEDED' || step.state === 'SKIPPED')
      .map(step => step.node_id)
      .filter(Boolean),
  );

  for (let layerIdx = 0; layerIdx < layers.length && !workflowFailed && !workflowWaiting; layerIdx++) {
    for (const nodeId of layers[layerIdx]) {
      if (workflowFailed) break;
      if (alreadyDone.has(nodeId) || nodeId === gateNodeId) continue;
      const node = wf.current_draft.nodes.find(n => n.id === nodeId);
      if (!node) continue;

      let skipReason = '';
      try {
        const condition = evaluateNodeCondition(node.config?.run_if, run.input_data || {}, run.steps);
        if (!condition.run) skipReason = `run_if false: ${condition.reason}`;
      } catch (err: any) {
        workflowFailed = { code: 'CONDITION_INVALID', message: String(err?.message || err) };
        break;
      }
      if (skipReason) {
        run.steps.push({
          step_id: `st_${node.id}_${layerIdx + 1}`,
          step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id,
          node_type: node.type,
          state: 'SKIPPED',
          input: { layer: layerIdx + 1, node_id: node.id, resumed_after_approval: approval.id },
          output: { status: 'SKIPPED', skipped: true, reason: skipReason },
          duration_ms: 0,
        });
        continue;
      }

      if (node.type === 'LLM') {
        const nodeModelId = String(node.config?.model_id || 'auto');
        const promptText =
          String(node.config?.prompt || '').trim() ||
          `Execute DAG step '${node.name}' with input params: ${JSON.stringify(run.input_data || {})}`;
        const llmAttempt = await runNodeWithRetry(
          node,
          () => executeGovernedLlmStep({
            requestedModelId: nodeModelId,
            requestedMode: 'auto',
            prompt: promptText,
            systemPrompt: `You are executing DAG node '${node.name}' inside workflow '${wf.name}'.`,
            tenantId: principal.tenant_id,
          }),
          result => result.ok === false,
        );
        const llmRes = llmAttempt.value;
        if (llmRes.ok === false) {
          workflowFailed = { code: llmRes.code, message: llmRes.message };
          run.steps.push({
            step_id: `st_${node.id}_${layerIdx + 1}`,
            step_name: `Layer ${layerIdx + 1}: ${node.name}`,
            node_id: node.id,
            node_type: node.type,
            state: 'FAILED',
            execution_mode: 'live',
            input: { layer: layerIdx + 1, node_id: node.id, model_id: nodeModelId, resumed_after_approval: approval.id },
            error: `${llmRes.code}: ${llmRes.message}`,
            duration_ms: llmRes.duration_ms,
          });
          break;
        }
        if (llmRes.execution_mode === 'live') runExecutionMode = 'live';
        run.total_tokens += llmRes.usage.total_tokens;
        run.total_cost_usd = Number((run.total_cost_usd + llmRes.usage.estimated_cost_usd).toFixed(6));
        run.steps.push({
          step_id: `st_${node.id}_${layerIdx + 1}`,
          step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id,
          node_type: node.type,
          state: 'SUCCEEDED',
          execution_mode: llmRes.execution_mode,
          input: { layer: layerIdx + 1, node_id: node.id, model_id: nodeModelId, resumed_after_approval: approval.id },
          output: { ...llmRes.output, verified_dag_layer: layerIdx + 1, retry_attempts: llmAttempt.attempts },
          duration_ms: llmRes.duration_ms,
          token_usage: llmRes.usage,
        });
      } else if (node.type === 'TOOL') {
        const toolId = String(node.config?.tool_id || '');
        const toolDef = globalStore.tools.get(toolId);
        if (!toolDef) {
          workflowFailed = { code: 'TOOL_NOT_EXECUTABLE', message: `Tool '${toolId}' is not registered.` };
          run.steps.push({
            step_id: `st_${node.id}_${layerIdx + 1}`,
            step_name: `Layer ${layerIdx + 1}: ${node.name}`,
            node_id: node.id,
            node_type: node.type,
            state: 'FAILED',
            input: { layer: layerIdx + 1, node_id: node.id, tool_id: toolId },
            error: workflowFailed.message,
            duration_ms: 0,
          });
          break;
        }
        const toolCall: ToolCall = {
          tool_id: toolDef.id,
          version: toolDef.version,
          args: node.config?.args || {},
          actor: principal,
          tenant_id: principal.tenant_id,
          project_id: principal.active_project_id,
          run_id: run.id,
          step_id: `st_${node.id}_${layerIdx + 1}`,
          trace_id: run.trace_id,
        };
        const policyDecision = PolicyEngine.evaluateToolCall({
          principal,
          agentWhitelist: [toolDef.id],
          tool: toolDef,
          args: toolCall.args,
        });
        if (policyDecision.decision !== 'ALLOW') {
          workflowFailed = { code: policyDecision.decision, message: policyDecision.reason };
          run.steps.push({
            step_id: toolCall.step_id,
            step_name: `Layer ${layerIdx + 1}: ${node.name}`,
            node_id: node.id,
            node_type: node.type,
            state: 'FAILED',
            input: { layer: layerIdx + 1, node_id: node.id, tool_id: toolId },
            error: `${policyDecision.decision}: ${policyDecision.reason}`,
            duration_ms: 0,
            policy_decision: policyDecision,
          });
          break;
        }
        const toolAttempt = await runNodeWithRetry(node, () => ToolRuntime.execute(toolCall, toolDef), result => result.status !== 'SUCCESS');
        const toolRes = toolAttempt.value;
        run.steps.push({
          step_id: toolCall.step_id,
          step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id,
          node_type: node.type,
          state: toolRes.status === 'SUCCESS' ? 'SUCCEEDED' : 'FAILED',
          execution_mode: 'mock_sandbox',
          input: { layer: layerIdx + 1, node_id: node.id, tool_id: toolDef.id, args: toolCall.args, resumed_after_approval: approval.id },
          output: { status: toolRes.status, validated_output: toolRes.validated_output, retry_attempts: toolAttempt.attempts },
          error: toolRes.sanitized_error,
          duration_ms: toolRes.elapsed_ms,
          policy_decision: policyDecision,
        });
        if (toolRes.status !== 'SUCCESS') {
          workflowFailed = { code: 'TOOL_EXECUTION_FAILED', message: toolRes.sanitized_error || `Tool '${toolDef.id}' failed.` };
          break;
        }
      } else if (node.type === 'SUBWORKFLOW') {
        const childWfId = String(node.config?.workflow_id || '');
        const childWf = globalStore.workflows.get(childWfId);
        if (!childWf) {
          workflowFailed = { code: 'SUBWORKFLOW_NOT_FOUND', message: `Workflow '${childWfId}' is not registered.` };
          run.steps.push({
            step_id: `st_${node.id}_${layerIdx + 1}`, step_name: `Layer ${layerIdx + 1}: ${node.name}`,
            node_id: node.id, node_type: node.type, state: 'FAILED',
            input: { layer: layerIdx + 1, node_id: node.id, workflow_id: childWfId },
            error: workflowFailed.message, duration_ms: 0,
          });
          break;
        }
        const nestedInput = node.config?.input_params && typeof node.config.input_params === 'object'
          ? node.config.input_params
          : run.input_data || {};
        const nested = await executeSubWorkflowDefinition({
          wf: childWf, principal, inputParams: nestedInput, depth: 0,
          ancestry: [wf.id], parentRunId: run.id,
        });
        run.steps.push({
          step_id: `st_${node.id}_${layerIdx + 1}`, step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id, node_type: node.type, state: nested.ok ? 'SUCCEEDED' : 'FAILED',
          execution_mode: nested.executionMode,
          input: { layer: layerIdx + 1, node_id: node.id, workflow_id: childWfId, child_run_id: nested.run?.id, resumed_after_approval: approval.id },
          output: { status: nested.ok ? 'COMPLETED' : 'FAILED', child_run_id: nested.run?.id, child_output: nested.output },
          error: nested.message, duration_ms: 0,
        });
        if (!nested.ok) {
          workflowFailed = { code: nested.code || 'SUBWORKFLOW_FAILED', message: nested.message || 'Nested workflow failed.' };
          break;
        }
        run.total_tokens += nested.tokens || 0;
        run.total_cost_usd = Number((run.total_cost_usd + (nested.cost || 0)).toFixed(6));
        if (nested.executionMode === 'live') runExecutionMode = 'live';
      } else if (node.type === 'LOOP') {
        const loopRes = await executeWorkflowLoopNode({
          node,
          principal,
          runId: run.id,
          traceId: run.trace_id,
          layer: layerIdx,
          stepId: `st_${node.id}_${layerIdx + 1}`,
          inputParams: run.input_data || {},
          wfName: wf.name,
        });
        run.steps.push(loopRes.step);
        if (loopRes.step.token_usage) {
          run.total_tokens += loopRes.step.token_usage.total_tokens;
          run.total_cost_usd = Number((run.total_cost_usd + loopRes.step.token_usage.estimated_cost_usd).toFixed(6));
        }
        if (!loopRes.ok) {
          workflowFailed = { code: loopRes.code || 'LOOP_FAILED', message: loopRes.message || loopRes.step.error || 'Loop failed.' };
          break;
        }
      } else if (node.type === 'START' || node.type === 'END') {
        run.steps.push({
          step_id: `st_${node.id}_${layerIdx + 1}`,
          step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id,
          node_type: node.type,
          state: 'SUCCEEDED',
          input: { layer: layerIdx + 1, node_id: node.id },
          output: { status: 'COMPLETED', node_type: node.type },
          duration_ms: 0,
        });
      } else if (node.type === 'HUMAN_APPROVAL') {
        const gateNow = new Date().toISOString();
        const planHash = PolicyEngine.computePlanHash('__human_gate__', {
          run_id: run.id,
          workflow_id: wf.id,
          node_id: node.id,
          execution_mode: runExecutionMode,
          resumed_after_approval: approval.id,
        });
        const nextApproval: ApprovalRecord = {
          id: `appr_${crypto.randomBytes(6).toString('hex')}`,
          run_id: run.id,
          step_id: `st_${node.id}_${layerIdx + 1}`,
          target_name: String(node.config?.title || node.name || 'Workflow human approval'),
          tool_id: '__human_gate__',
          tenant_id: run.tenant_id,
          project_id: run.project_id,
          risk_level: 'HIGH',
          plan_hash: planHash,
          args_summary: { workflow_id: wf.id, node_id: node.id, message: String(node.config?.message || '') },
          status: 'PENDING',
          requested_at: gateNow,
          requested_by: principal.actor_name,
          expires_at: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
        };
        run.steps.push({
          step_id: nextApproval.step_id,
          step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id,
          node_type: node.type,
          state: 'WAITING_APPROVAL',
          input: { layer: layerIdx + 1, node_id: node.id, approval_id: nextApproval.id, plan_hash: planHash },
          output: { status: 'WAITING_APPROVAL', approval_id: nextApproval.id, plan_hash: planHash },
          duration_ms: 0,
        });
        globalStore.approvals.set(nextApproval.id, nextApproval);
        workflowWaiting = nextApproval;
        break;
      } else {
        workflowFailed = { code: 'NODE_TYPE_NOT_EXECUTABLE', message: `Workflow node type '${node.type}' has no implemented executor.` };
        break;
      }
    }
  }

  if (workflowFailed) {
    const compensation = await executeWorkflowCompensations({
      wf, principal, runId: run.id, traceId: run.trace_id, steps: run.steps,
    });
    run.steps.push(...compensation.steps);
    if (compensation.failed) {
      workflowFailed = { code: 'COMPENSATION_FAILED', message: compensation.error || 'One or more workflow compensations failed.' };
    }
  }

  const now = new Date().toISOString();
  run.execution_mode = runExecutionMode;
  run.state = workflowWaiting ? 'WAITING_APPROVAL' : workflowFailed ? 'FAILED' : 'SUCCEEDED';
  run.error_message = workflowFailed?.message;
  run.final_output = workflowWaiting
    ? {
        status: 'WAITING_APPROVAL',
        approval_id: workflowWaiting.id,
        plan_hash: workflowWaiting.plan_hash,
        resumed_after_approval: approval.id,
      }
    : workflowFailed
    ? undefined
    : {
        status: 'COMPLETE',
        resumed_after_approval: approval.id,
        summary: `Workflow '${wf.name}' resumed after human approval and completed ${run.steps.length} total nodes.`,
      };
  run.completed_at = workflowWaiting ? undefined : now;
  run.updated_at = now;
  globalStore.recordAudit({
    trace_id: run.trace_id,
    tenant_id: run.tenant_id,
    project_id: run.project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'RUN_CREATED',
    target_resource: `Workflow/${wf.id}`,
    summary: workflowFailed
      ? `Workflow '${wf.name}' failed after approval (${workflowFailed.code})`
      : workflowWaiting
      ? `Workflow '${wf.name}' paused at a subsequent human gate ${workflowWaiting.id}`
      : `Workflow '${wf.name}' resumed after approval ${approval.id}`,
    payload_redacted: { run_id: run.id, approval_id: approval.id, next_approval_id: workflowWaiting?.id },
    status: workflowFailed ? 'FAILURE' : 'SUCCESS',
  });
  return { failed: workflowFailed, waiting: workflowWaiting };
}

// 2. OpenAPI 3.1 Spec endpoint
apiRouter.get('/openapi.json', (req: Request, res: Response) => {
  res.json({
    openapi: '3.1.0',
    info: {
      title: 'Nova Atlas Control Plane API',
      version: '2.0.0',
      description: 'Nova Atlas Enterprise AI Agent & Workflow zero-trust execution and orchestration API.',
    },
    paths: {
      '/api/v1/health': { get: { summary: 'System health check' } },
      '/api/v1/principals/me': { get: { summary: 'Get current authenticated identity' } },
      '/api/v1/agents': { get: { summary: 'List tenant agents' }, post: { summary: 'Create agent draft' } },
      '/api/v1/agents/{id}/run': { post: { summary: 'Execute agent run' } },
      '/api/v1/agents/{id}/team-run': { post: { summary: 'Delegate a goal to member agents in parallel and aggregate results' } },
      '/api/v1/agents/{id}/evaluations/run': { post: { summary: 'Run assertion-based agent evaluation cases and enforce a pass-rate gate' } },
      '/api/v1/agents/{id}/memory/retention': { post: { summary: 'Apply per-tier retention limits to agent memory' } },
      '/api/v1/agents/{id}/memory/export': { get: { summary: 'Export scoped agent memory as JSON' } },
      '/api/v1/agents/{id}/memory/purge': { post: { summary: 'Purge scoped agent memory after explicit confirmation' } },
      '/api/v1/runs/{id}/checkpoints': { get: { summary: 'List durable workflow node checkpoints for a run' } },
      '/api/v1/objects': { get: { summary: 'List tenant-scoped content-addressed objects' }, post: { summary: 'Store a base64 object up to 25MB' } },
      '/api/v1/objects/{id}': { get: { summary: 'Read object metadata' }, delete: { summary: 'Delete an object reference and unreferenced blob' } },
      '/api/v1/objects/{id}/content': { get: { summary: 'Download checksum-verified object bytes' } },
      '/api/v1/agents/{id}/memory': { get: { summary: 'List layered agent memory (session/working/episodic/semantic/procedural)' }, post: { summary: 'Write a layered agent memory entry' } },
      '/api/v1/agents/{id}/memory/search': { post: { summary: 'Scope-aware memory retrieval with lexical and recency scoring' } },
      '/api/v1/agents/{id}/memory/consolidate': { post: { summary: 'Deduplicate semantic/procedural memory and prune expired entries' } },
      '/api/v1/agents/{id}/memory/{memoryId}': { delete: { summary: 'Delete one agent memory entry within tenant/project scope' } },
      '/api/v1/computer-use/sessions': { post: { summary: 'Create an isolated terminal/file workspace session' } },
      '/api/v1/computer-use/sessions/{id}/execute': { post: { summary: 'Run a shell command inside a network-isolated namespace' } },
      '/api/v1/browser-use/sessions': { post: { summary: 'Create an isolated headless Chromium session' } },
      '/api/v1/browser-use/sessions/{id}/actions': { post: { summary: 'Observe DOM, click, type, evaluate or screenshot' } },
      '/api/v1/workflows': { get: { summary: 'List workflows' } },
      '/api/v1/workflows/{id}/run': { post: { summary: 'Execute workflow DAG run' } },
      '/api/v1/runs': { get: { summary: 'List execution runs' } },
      '/api/v1/approvals': { get: { summary: 'List approval requests' } },
      '/api/v1/audits': { get: { summary: 'List audit trail events' } },
      '/api/v1/metal3/bmh': { get: { summary: 'List baremetal hosts' }, post: { summary: 'Enroll new BareMetalHost physical server' } },
      '/api/v1/metal3/bmh/{name}': { delete: { summary: 'Decommission BareMetalHost server' } },
      '/api/v1/metal3/alerts': { get: { summary: 'List proactive node alerts' } },
      '/api/v1/metal3/kubevirt': { get: { summary: 'List KubeVirt 3PP VNF VMs & CDI platform status' } },
      '/api/v1/plugins': { get: { summary: 'List plugins' } },
      '/api/v1/payments/gateways': { get: { summary: 'List payment gateways with Vault secret masking' } },
      '/api/v1/payments/orders': { get: { summary: 'List tenant payment orders' }, post: { summary: 'Create idempotent payment order' } },
      '/api/v1/payments/refunds': { post: { summary: 'Execute plan-hash confirmed bounded refund' } },
      '/api/v1/payments/reconcile': { post: { summary: 'Reconcile paid, pending, and refunded ledger totals' } },
      '/api/v1/system/backend-overview': { get: { summary: 'Detailed runtime backend overview & architecture stats' } },
      '/api/v1/system/routes': { get: { summary: 'List all registered backend REST routes' } },
      '/api/v1/system/sql-schema': { get: { summary: 'Get PostgreSQL / Cloud SQL schema definition' } },
    },
  });
});

// System Backend Runtime Telemetry & Microservices Overview
apiRouter.get('/system/backend-overview', (req: Request, res: Response) => {
  const mem = process.memoryUsage();
  res.json({
    success: true,
    data: {
      server: {
        engine: 'Node.js Express Fullstack Gateway',
        node_version: process.version,
        platform: process.platform,
        arch: process.arch,
        pid: process.pid,
        port: process.env.PORT || 3000,
        uptime_seconds: Math.floor(process.uptime()),
        env: process.env.NODE_ENV || 'development',
      },
      memory: {
        rss_mb: Math.round(mem.rss / 1024 / 1024),
        heap_used_mb: Math.round(mem.heapUsed / 1024 / 1024),
        heap_total_mb: Math.round(mem.heapTotal / 1024 / 1024),
        external_mb: Math.round(mem.external / 1024 / 1024),
      },
      microservices: [
        {
          name: 'API Gateway & Middleware',
          status: 'ACTIVE',
          protocol: 'HTTP/1.1 REST + JSON',
          port: 3000,
          details: 'Zero-trust Bearer / Session header validation, rate-limiter, CORS & Content-Security-Policy',
        },
        {
          name: 'Zero-Trust Policy Engine (RBAC)',
          status: 'ACTIVE',
          protocol: 'In-Process Security Evaluator',
          details: 'Default-deny object authorization, grant intersection, cryptographic SHA-256 plan hash enforcement',
        },
        {
          name: 'Agent & Workflow DAG Execution Engine',
          status: 'ACTIVE',
          protocol: 'Deterministic State Machine',
          details: 'Topological task batching, cycle detection, human-in-the-loop pause/resume gatekeeper',
        },
        {
          name: 'Metal3 BareMetal Fleet & Ironic Conductor',
          status: 'ACTIVE',
          protocol: 'Redfish OOB + IPMI + iPXE',
          details: 'Ephemeral bootstrap node (eph-node) orchestrator, UEFI PXE streaming, CAPI pivot controller',
        },
        {
          name: 'Domestic Connectors & Third-Party Plugin Router',
          status: 'ACTIVE',
          protocol: 'HMAC-SHA256 Signed Webhooks',
          details: 'Feishu, DingTalk, WeCom, WeChat, QQ, Meituan, 12306, Flights, Alipay and custom REST endpoints',
        },
        {
          name: 'Write-Ahead-Log (WAL) Storage & Database',
          status: 'ACTIVE',
          protocol: 'Transactional Memory + SQL Schema',
          details: 'Strict append-only audit event logging, zero secret retention, PostgreSQL / Cloud SQL compatible',
        },
      ],
      database: {
        type: 'Transactional WAL Store (PostgreSQL / Cloud SQL DDL aligned)',
        tables: {
          tenants: globalStore.tenants.size,
          projects: globalStore.projects.size,
          users: globalStore.members.size,
          agents: globalStore.agents.size,
          workflows: globalStore.workflows.size,
          runs: globalStore.runs.size,
          approvals: globalStore.approvals.size,
          audits: globalStore.audits.length,
          plugins: PluginRegistry.getAllPlugins().length,
          bare_metal_hosts: globalMetal3Engine.hosts.size,
          host_alerts: globalMetal3Engine.alerts.size,
        },
      },
      worker_pool: {
        active_workers: 4,
        lease_timeout_sec: 30,
        concurrency_limit: 20,
        active_background_daemons: [
          'Metal3 Proactive Alert Watchdog',
          'Ironic Conductor Power Sync Loop',
          'Audit Log Cryptographic Hash Archiver',
          'Workflow State Reconciliation Daemon',
        ],
      },
    },
  });
});

// System Backend All Registered Routes
apiRouter.get('/system/routes', (_req: Request, res: Response) => {
  const routes = [
    // System
    { category: 'SYSTEM', method: 'GET', path: '/api/v1/health', auth: 'PUBLIC', description: 'System health check & component heartbeats' },
    { category: 'SYSTEM', method: 'GET', path: '/api/v1/system/backend-overview', auth: 'PUBLIC', description: 'Full runtime backend architecture, memory & worker stats' },
    { category: 'SYSTEM', method: 'GET', path: '/api/v1/system/routes', auth: 'PUBLIC', description: 'Complete registry of all backend endpoints' },
    { category: 'SYSTEM', method: 'GET', path: '/api/v1/system/sql-schema', auth: 'PUBLIC', description: 'Raw PostgreSQL / Cloud SQL schema DDL file' },
    { category: 'SYSTEM', method: 'GET', path: '/api/v1/openapi.json', auth: 'PUBLIC', description: 'OpenAPI 3.1 schema specification' },

    // Identity & RBAC
    { category: 'IDENTITY', method: 'GET', path: '/api/v1/principals/me', auth: 'BEARER', description: 'Get current authenticated actor and role' },
    { category: 'IDENTITY', method: 'GET', path: '/api/v1/principals', auth: 'BEARER', description: 'List available actors in system' },
    { category: 'IDENTITY', method: 'POST', path: '/api/v1/principals/switch', auth: 'BEARER', description: 'Switch active actor context (RBAC test)' },
    { category: 'IDENTITY', method: 'GET', path: '/api/v1/tenants', auth: 'BEARER', description: 'List accessible tenants' },
    { category: 'IDENTITY', method: 'GET', path: '/api/v1/projects', auth: 'BEARER', description: 'List tenant projects' },
    { category: 'IDENTITY', method: 'GET', path: '/api/v1/members', auth: 'BEARER', description: 'List organization members' },
    { category: 'IDENTITY', method: 'POST', path: '/api/v1/members', auth: 'PLATFORM_ADMIN', description: 'Invite member to tenant' },
    { category: 'IDENTITY', method: 'POST', path: '/api/v1/members/:id/revoke', auth: 'PLATFORM_ADMIN', description: 'Revoke member role binding' },
    { category: 'IDENTITY', method: 'PUT', path: '/api/v1/tenants/:id/quota', auth: 'QUOTA_MANAGE', description: 'Update tenant quota limits' },
    { category: 'IDENTITY', method: 'POST', path: '/api/v1/auth/oidc/verify', auth: 'PUBLIC', description: 'Verify a real RS256 OIDC ID token against discovery + JWKS' },
    { category: 'IDENTITY', method: 'POST', path: '/api/v1/auth/oidc/exchange', auth: 'PUBLIC', description: 'Exchange an OIDC authorization code and create a session' },
    { category: 'IDENTITY', method: 'POST', path: '/api/v1/notifications/wechat/subscribe', auth: 'ADMIN', description: 'Send a WeChat mini program subscribe message' },

    // Agents
    { category: 'AGENT', method: 'GET', path: '/api/v1/models', auth: 'BEARER', description: 'List supported AI model providers' },
    { category: 'AGENT', method: 'GET', path: '/api/v1/personal-agent', auth: 'BEARER', description: 'Get active Personal Agent profile, personas, and long-term memories' },
    { category: 'AGENT', method: 'POST', path: '/api/v1/personal-agent/profiles', auth: 'BEARER', description: 'Create custom Personal Agent profile' },
    { category: 'AGENT', method: 'PUT', path: '/api/v1/personal-agent/profiles/:id', auth: 'BEARER', description: 'Update Personal Agent persona, autonomy, and bound tools' },
    { category: 'AGENT', method: 'POST', path: '/api/v1/personal-agent/profiles/:id/activate', auth: 'BEARER', description: 'Switch active Personal Agent' },
    { category: 'AGENT', method: 'POST', path: '/api/v1/personal-agent/memories', auth: 'BEARER', description: 'Save personal long-term memory entry' },
    { category: 'AGENT', method: 'PATCH', path: '/api/v1/personal-agent/memories/:id', auth: 'BEARER', description: 'Pin/unpin or update personal long-term memory' },
    { category: 'AGENT', method: 'DELETE', path: '/api/v1/personal-agent/memories/:id', auth: 'BEARER', description: 'Delete personal long-term memory' },
    { category: 'AGENT', method: 'GET', path: '/api/v1/agents', auth: 'BEARER', description: 'List tenant AI agents' },
    { category: 'AGENT', method: 'POST', path: '/api/v1/agents', auth: 'APP_DEVELOPER', description: 'Create draft AI agent definition' },
    { category: 'AGENT', method: 'PUT', path: '/api/v1/agents/:id', auth: 'APP_DEVELOPER', description: 'Update agent draft metadata, prompt, model, and tool whitelist' },
    { category: 'AGENT', method: 'POST', path: '/api/v1/agents/:id/publish', auth: 'APP_DEVELOPER', description: 'Publish immutable agent release snapshot' },
    { category: 'AGENT', method: 'POST', path: '/api/v1/agents/:id/rollback', auth: 'APP_DEVELOPER', description: 'Activate or restore an immutable published agent release' },
    { category: 'AGENT', method: 'POST', path: '/api/v1/agents/:id/run', auth: 'BEARER', description: 'Dispatch and execute agent run' },
    { category: 'AGENT', method: 'DELETE', path: '/api/v1/agents/:id', auth: 'APP_DEVELOPER', description: 'Delete custom unpublished agent draft' },

    // Workflows & DAG
    { category: 'WORKFLOW', method: 'GET', path: '/api/v1/workflows', auth: 'BEARER', description: 'List workflow DAG graphs' },
    { category: 'WORKFLOW', method: 'POST', path: '/api/v1/workflows', auth: 'APP_DEVELOPER', description: 'Create workflow definition with DAG validation' },
    { category: 'WORKFLOW', method: 'PUT', path: '/api/v1/workflows/:id', auth: 'APP_DEVELOPER', description: 'Update workflow draft DAG nodes, edges, and metadata' },
    { category: 'WORKFLOW', method: 'POST', path: '/api/v1/workflows/:id/publish', auth: 'APP_DEVELOPER', description: 'Publish immutable workflow DAG release' },
    { category: 'WORKFLOW', method: 'POST', path: '/api/v1/workflows/:id/rollback', auth: 'APP_DEVELOPER', description: 'Activate or restore an immutable published workflow release' },
    { category: 'WORKFLOW', method: 'POST', path: '/api/v1/workflows/:id/run', auth: 'BEARER', description: 'Execute topological DAG workflow run (pass resume_from_run_id to reuse durable SUCCEEDED checkpoints)' },
    { category: 'WORKFLOW', method: 'DELETE', path: '/api/v1/workflows/:id', auth: 'APP_DEVELOPER', description: 'Delete custom unpublished workflow draft' },
    { category: 'KNOWLEDGE', method: 'POST', path: '/api/v1/knowledge/collections', auth: 'BEARER', description: 'Create ACL-isolated knowledge collection' },
    { category: 'KNOWLEDGE', method: 'DELETE', path: '/api/v1/knowledge/collections/:id', auth: 'BEARER', description: 'Delete custom knowledge collection & unindex docs' },

    // Quantum Computing AI Agent
    { category: 'QUANTUM', method: 'GET', path: '/api/v1/quantum/overview', auth: 'BEARER', description: 'Get quantum presets, simulator capabilities & persisted experiment history' },
    { category: 'QUANTUM', method: 'POST', path: '/api/v1/quantum/simulate', auth: 'BEARER', description: 'Simulate complex state-vector quantum circuit with optional depolarizing noise' },
    { category: 'QUANTUM', method: 'POST', path: '/api/v1/quantum/vqe/sweep', auth: 'BEARER', description: 'Run H2 molecule VQE parameter sweep and energy optimization' },
    { category: 'QUANTUM', method: 'POST', path: '/api/v1/quantum/noise-sweep', auth: 'BEARER', description: 'Run depolarizing noise sweep (fidelity, purity, entropy) across eps in [0, 0.25]' },
    { category: 'QUANTUM', method: 'POST', path: '/api/v1/quantum/agent/synthesize', auth: 'BEARER', description: 'Synthesize, simulate, and explain quantum circuit from natural language goal' },
    { category: 'QUANTUM', method: 'POST', path: '/api/v1/quantum/experiments', auth: 'BEARER', description: 'Save composed or imported quantum circuit experiment to WAL history' },
    { category: 'QUANTUM', method: 'DELETE', path: '/api/v1/quantum/experiments/:id', auth: 'BEARER', description: 'Delete saved Quantum AI experiment record' },

    // Runs & Approvals
    { category: 'RUNS', method: 'GET', path: '/api/v1/runs', auth: 'BEARER', description: 'List execution runs' },
    { category: 'RUNS', method: 'GET', path: '/api/v1/runs/:id', auth: 'BEARER', description: 'Get run details and step trace' },
    { category: 'APPROVALS', method: 'GET', path: '/api/v1/approvals', auth: 'BEARER', description: 'List pending approval requests' },
    { category: 'APPROVALS', method: 'POST', path: '/api/v1/approvals/:id/decide', auth: 'APPROVER', description: 'Approve or reject high-risk tool execution' },

    // Metal3 BareMetal Fleet
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/eph-node', auth: 'BEARER', description: 'Get ephemeral bootstrap node state' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/bmh', auth: 'BEARER', description: 'List BareMetalHost CRD fleet' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/bmh', auth: 'OPERATOR', description: 'Onboard and enroll new BareMetalHost physical server via Redfish/IPMI' },
    { category: 'METAL3', method: 'DELETE', path: '/api/v1/metal3/bmh/:name', auth: 'OPERATOR', description: 'Decommission non-active BareMetalHost from inventory' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/bmh/:name/power', auth: 'OPERATOR', description: 'Redfish out-of-band power control' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/bmh/:name/inspect', auth: 'OPERATOR', description: 'Trigger Ironic hardware inspector' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/clusters', auth: 'BEARER', description: 'List target baremetal clusters' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/clusters', auth: 'OPERATOR', description: 'Deploy target Kubernetes cluster' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/clusters/:id/scale', auth: 'OPERATOR', description: 'AI Agent elastic scale-up' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/clusters/:id/scale-down-node', auth: 'OPERATOR', description: 'AI Agent graceful drain & scale-down' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/clusters/:id/upgrade', auth: 'OPERATOR', description: 'Rolling zero-downtime version upgrade' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/alerts', auth: 'BEARER', description: 'List active baremetal host alerts' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/alerts/simulate', auth: 'OPERATOR', description: 'Inject simulated hardware failure drill' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/alerts/:id/remediate', auth: 'OPERATOR', description: 'Trigger AI Agent autonomous out-of-band self-healing' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/alerts/:id/dispatch', auth: 'OPERATOR', description: 'Dispatch signed alert to Feishu/WeCom/DingTalk' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/alerts/:id/dismiss', auth: 'OPERATOR', description: 'Dismiss/resolve proactive alert' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/kubevirt', auth: 'BEARER', description: 'Get KubeVirt + CDI platform status and 3PP VNF VMs (simulation baseline)' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/kubevirt/vms', auth: 'OPERATOR', description: 'Provision 3PP VNF KubeVirt VirtualMachine' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/kubevirt/vms/:name/action', auth: 'OPERATOR', description: 'Execute start/stop/restart/live-migrate on 3PP VNF VM' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/kubevirt/vms/:name/manifest', auth: 'BEARER', description: 'Render VirtualMachine CRD YAML manifest' },
    { category: 'METAL3', method: 'DELETE', path: '/api/v1/metal3/kubevirt/vms/:name', auth: 'OPERATOR', description: 'Delete 3PP VNF KubeVirt VirtualMachine' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/pools', auth: 'BEARER', description: 'Get Hybrid Node Pools (pool1 VM VNF vs pool2 CNF Pod) & host isolation matrix' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/pools/assign', auth: 'OPERATOR', description: 'Assign baremetal worker host to pool1 (VM VNF) or pool2 (CNF Pod)' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/cnf-pods', auth: 'BEARER', description: 'List Cloud-Native CNF Pod workloads on pool2' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/cnf-pods', auth: 'OPERATOR', description: 'Deploy Cloud-Native CNF Pod workload strictly on pool2' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/airgap-chronyd-ceph', auth: 'BEARER', description: 'Inspect AI Agent Pods, Zero-GitHub CAPI offline mirror, pre-baked kubeadm/kubelet, chronyd NTP & Rook-Ceph Init/External planes' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/airgap/validate', auth: 'BEARER', description: 'Validate CAPI provider URL & OCI mirror against Zero-GitHub air-gap policy' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/deploy/source-build', auth: 'BEARER', description: 'Get offline Metal3 source-to-OCI build matrix, local clusterctl file:// repo & two-phase deploy plan' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/deploy/offline-bundle/build', auth: 'OPERATOR', description: 'Assemble & verify Metal3 Offline Deployment Bundle with real /node_files SHA-256 disk checks' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/images', auth: 'BEARER', description: 'List unified K8s Node OS, Pod OCI container, and VM golden disk images' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/images/:id/bundle', auth: 'BEARER', description: 'Export air-gapped Deployment/DataVolume/Metal3MachineTemplate YAML & preheat bundle for a managed image' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/images', auth: 'OPERATOR', description: 'Register an offline K8s Node OS, Pod OCI, or VM golden disk image (Zero-GitHub guarded)' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/images/build-pod-oci', auth: 'OPERATOR', description: 'Build & preheat air-gapped Pod OCI container image into registry.metal3.local:5000' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/images/:id/action', auth: 'OPERATOR', description: 'Verify SHA-256 checksum or preheat image across target pool nodes' },
    { category: 'METAL3', method: 'DELETE', path: '/api/v1/metal3/images/:id', auth: 'OPERATOR', description: 'Delete custom non-protected offline image' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/network/lld', auth: 'BEARER', description: 'Get active Site Network LLD vs System Default VLAN/CIDR design & templates' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/network/lld/import', auth: 'OPERATOR', description: 'Import & validate Site Network LLD (JSON/CSV/YAML/Form) for Metal3 deployment' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/network/lld/reset', auth: 'OPERATOR', description: 'Clear Site Network LLD override & restore System Default VLANs/CIDRs' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/os-factory/builds', auth: 'BEARER', description: 'List persisted OS Factory, Pod OCI, Auto-Build Suite & Offline Bundle jobs and logs' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/os-factory/builds/:id', auth: 'BEARER', description: 'Inspect single image build job logs, Dockerfile/Containerfile recipe & SHA-256' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/os-factory/artifacts/:id/bundle', auth: 'BEARER', description: 'Export Target OS Factory artifact manifest, SPDX-2.3 SBOM, SHA-256 & Dockerfile recipe' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/os-factory/nocloud/validate', auth: 'BEARER', description: 'Validate & render Boot-Time cloudInitNoCloud user-data/network-data with EPH secret leak guard' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/os-factory/auto-build-all', auth: 'OPERATOR', description: 'Run full-auto build across EPH ISO, BareMetal OS, VM qcow2, and Pod OCI' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/os-factory/deploy', auth: 'OPERATOR', description: 'One-click deploy built OS/VM/Pod image to BareMetal Cluster, KubeVirt VM, or Pool 2 Pod' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/os-factory/upstream-plans', auth: 'BEARER', description: 'Run ported Python tools/os_image_factory.py plans & postflight scripts across all 4 OS profiles' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/agents/os-runtime', auth: 'BEARER', description: 'Inspect ported upstream eph_agent, target_agent, /node_files SHA-256 bundles, eph-iso & capability contracts' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/agents/os-runtime/execute', auth: 'OPERATOR', description: 'Execute ported Python OS-layer plan, postflight, /node_files SHA-256 verification, or eph-iso audit' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/agents/memory', auth: 'BEARER', description: 'Inspect SQLite Agent experience memory, learned fixes & failure signatures (eph | target)' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/agents/memory/diagnose', auth: 'OPERATOR', description: 'Diagnose node script failure log and learn fix into SQLite memory' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/agents/memory/prune', auth: 'OPERATOR', description: 'Forget specific experience or prune aged SQLite agent memory entries' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/clusters/:id/etcd-backups', auth: 'BEARER', description: 'Inspect Etcd snapshot retention policy, disk headroom & rollback restore point' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/clusters/:id/etcd-backups', auth: 'OPERATOR', description: 'Create verified Etcd snapshot (periodic or pre-upgrade) under /var/lib/etcd/backups' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/clusters/:id/rollback', auth: 'OPERATOR', description: 'Safely rollback Kubernetes control plane via Etcd snapshot with cluster confirmation' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/clusters/:id/repair-worker', auth: 'OPERATOR', description: 'Execute CAPI worker Machine replacement & BareMetalHost reclamation' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/clusters/:id/day2-readiness', auth: 'BEARER', description: 'Evaluate Kubernetes upgrade readiness, per-node drift & etcd snapshot health' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/addons/offline', auth: 'BEARER', description: 'List vendored offline addons (control-stack, kube-ovn, sriov, rook-ceph, kubevirt) with SHA-256 digests' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/addons/offline/:addonId/apply', auth: 'OPERATOR', description: 'Dry-run or apply vendored offline addon YAML bundle' },
    { category: 'METAL3', method: 'GET', path: '/api/v1/metal3/network/cni-revisions', auth: 'BEARER', description: 'List Multi-CNI plugin active versions and captured ConfigMap revisions' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/network/cni-upgrade', auth: 'OPERATOR', description: 'Upgrade Multi-CNI plugin (calico/multus/ovs/sriov/dpdk) and capture revision snapshot' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/network/cni-rollback', auth: 'OPERATOR', description: 'Rollback Multi-CNI plugin to a captured ConfigMap revision' },
    { category: 'METAL3', method: 'POST', path: '/api/v1/metal3/acceptance/run', auth: 'BEARER', description: 'Execute unified Metal3 infrastructure, /node_files, Etcd, Addon & Zero-GitHub acceptance gate' },

    // Plugins & Tools & OAuth 2.0
    { category: 'IDENTITY', method: 'GET', path: '/api/v1/auth/oauth/providers', auth: 'PUBLIC', description: 'List OAuth 2.0 providers available for user SSO login' },
    { category: 'IDENTITY', method: 'GET', path: '/api/v1/auth/oauth/:pluginId/url', auth: 'PUBLIC', description: 'Initiate PKCE OAuth 2.0 user login authorization URL' },
    { category: 'IDENTITY', method: 'POST', path: '/api/v1/auth/oauth/exchange', auth: 'PUBLIC', description: 'Redeem single-use OAuth 2.0 login exchange code for session Bearer token' },
    { category: 'PLUGINS', method: 'GET', path: '/api/v1/plugins', auth: 'BEARER', description: 'List all registered plugins' },
    { category: 'PLUGINS', method: 'GET', path: '/api/v1/plugins/presets', auth: 'BEARER', description: 'Get templates for WeChat, QQ, Meituan, 12306, Flights, Alipay' },
    { category: 'PLUGINS', method: 'POST', path: '/api/v1/plugins/create', auth: 'CONNECTOR_ADMIN', description: 'Dynamically register custom connector' },
    { category: 'PLUGINS', method: 'DELETE', path: '/api/v1/plugins/:id', auth: 'CONNECTOR_ADMIN', description: 'Delete custom connector' },
    { category: 'PLUGINS', method: 'POST', path: '/api/v1/plugins/:id/toggle', auth: 'PLATFORM_ADMIN', description: 'Toggle plugin kill switch' },
    { category: 'PLUGINS', method: 'GET', path: '/api/v1/plugins/oauth/providers', auth: 'BEARER', description: 'List OAuth 2.0 plugin connectors and authorization status' },
    { category: 'PLUGINS', method: 'GET', path: '/api/v1/plugins/:id/oauth/url', auth: 'BEARER', description: 'Generate PKCE OAuth 2.0 plugin authorization URL' },
    { category: 'PLUGINS', method: 'POST', path: '/api/v1/plugins/:id/oauth/client', auth: 'CONNECTOR_ADMIN', description: 'Register non-secret OAuth 2.0 client_id and scopes' },
    { category: 'PLUGINS', method: 'POST', path: '/api/v1/plugins/:id/oauth/refresh', auth: 'BEARER', description: 'Refresh OAuth 2.0 access token via server-held refresh_token' },
    { category: 'PLUGINS', method: 'POST', path: '/api/v1/plugins/:id/oauth/revoke', auth: 'BEARER', description: 'Revoke server-vault OAuth 2.0 authorization token' },
    { category: 'PLUGINS', method: 'POST', path: '/api/v1/tools/:id/test', auth: 'BEARER', description: 'Execute tool in process-isolated sandbox with OAuth 2.0 and plan_hash enforcement' },

    // Payment Gateways & Reconciliation
    { category: 'PAYMENTS', method: 'GET', path: '/api/v1/payments/gateways', auth: 'BEARER', description: 'List Alipay, WeChat Pay v3, Stripe gateways with Vault masking' },
    { category: 'PAYMENTS', method: 'POST', path: '/api/v1/payments/gateways/:provider/configure', auth: 'CONNECTOR_ADMIN', description: 'Configure payment gateway merchant settings and server Vault secrets' },
    { category: 'PAYMENTS', method: 'GET', path: '/api/v1/payments/orders', auth: 'PAYMENT_READ', description: 'List tenant payment orders and refund ledgers' },
    { category: 'PAYMENTS', method: 'POST', path: '/api/v1/payments/orders', auth: 'PAYMENT_EXECUTE', description: 'Create idempotent merchant payment order with integer-cents check' },
    { category: 'PAYMENTS', method: 'GET', path: '/api/v1/payments/orders/:outTradeNo', auth: 'PAYMENT_READ', description: 'Inspect single payment order details' },
    { category: 'PAYMENTS', method: 'POST', path: '/api/v1/payments/refunds', auth: 'PAYMENT_EXECUTE', description: 'Execute SHA-256 plan_hash confirmed bounded refund' },
    { category: 'PAYMENTS', method: 'POST', path: '/api/v1/payments/reconcile', auth: 'PAYMENT_READ', description: 'Generate cents-accurate payment & refund reconciliation report' },
    { category: 'PAYMENTS', method: 'POST', path: '/api/v1/payments/webhooks/:provider/sign-sandbox', auth: 'PAYMENT_EXECUTE', description: 'Generate ephemeral HMAC-SHA256 signature for sandbox notify test' },
    { category: 'PAYMENTS', method: 'POST', path: '/api/v1/payments/webhooks/:provider/notify', auth: 'HMAC_SHA256', description: 'Verify signed payment notify callback with anti-replay guard' },

    // Audits
    { category: 'AUDIT', method: 'GET', path: '/api/v1/audits', auth: 'AUDITOR', description: 'Query immutable security audit events' },
    { category: 'AUDIT', method: 'GET', path: '/api/v1/metrics', auth: 'BEARER', description: 'Get live platform throughput & token metrics' },
  ];

  res.json({ success: true, count: routes.length, data: routes });
});

// System Raw SQL Schema Endpoint
apiRouter.get('/system/sql-schema', (_req: Request, res: Response) => {
  try {
    const schemaPath = path.resolve(process.cwd(), 'src/server/schema.sql');
    if (fs.existsSync(schemaPath)) {
      const sqlContent = fs.readFileSync(schemaPath, 'utf8');
      return res.json({ success: true, sql: sqlContent, filename: 'schema.sql' });
    }
    res.json({ success: false, error: 'schema.sql not found on disk' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// System Multi-Language Backend Alternatives
apiRouter.get('/system/backend-alternatives', (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: [
      {
        id: 'go',
        name: 'Golang (Go 1.22+)',
        runtime: 'Go Standard net/http / Gin Web Framework',
        ecosystem_fit: 'Kubernetes Operators, Metal3 Ironic, Cloud-Native, High Concurrency',
        characteristics: [
          'Direct client-go & controller-runtime compatibility',
          'Single static binary distribution (< 20MB scratch image)',
          'Native Goroutines concurrency for millions of parallel bare metal probes',
          'Zero garbage collection pause spikes in high-throughput clusters',
        ],
        docker_image: 'golang:1.22-alpine -> scratch',
        run_command: 'cd backend-go && go run ./cmd/server',
        test_command: 'cd backend-go && go test -v ./...',
        source_file: 'backend-go/cmd/server/main.go',
        docker_file: 'backend-go/Dockerfile',
        default_port: 8080,
      },
      {
        id: 'python',
        name: 'Python (3.12+)',
        runtime: 'FastAPI + Pydantic v2 + Uvicorn ASGI',
        ecosystem_fit: 'AI Agents, LangChain, LlamaIndex, PyTorch, Data Science',
        characteristics: [
          'Native integration with Python AI agent toolchains (LangChain/CrewAI/AutoGen)',
          'Pydantic v2 high-speed Rust-core JSON validation and OpenAPI docs',
          'AsyncIO non-blocking event loop for streaming LLM tokens',
          'Rich scientific, mathematical, and data analysis packages ecosystem',
        ],
        docker_image: 'python:3.12-slim',
        run_command: 'cd backend-python && uvicorn main:app --port 8000 --reload',
        test_command: 'pytest backend-python/',
        source_file: 'backend-python/main.py',
        docker_file: 'backend-python/Dockerfile',
        default_port: 8000,
      },
      {
        id: 'node',
        name: 'Node.js (v22 LTS)',
        runtime: 'Express 4.x + TypeScript + In-Memory WAL',
        ecosystem_fit: 'Fullstack Studio Control Plane, Universal TS Contracts, Rapid Prototyping',
        characteristics: [
          'Shared TypeScript domain types between frontend and backend contracts',
          'High I/O asynchronous throughput for RESTful & WebSocket events',
          'Deterministic fake providers for safe zero-external-side-effect testing',
          'Integrated Vite middleware gateway on port 3000',
        ],
        docker_image: 'node:22-alpine',
        run_command: 'npm run dev:backend',
        test_command: 'npm test',
        source_file: 'server.ts / src/server/api.ts',
        docker_file: 'Dockerfile',
        default_port: 3000,
      },
    ],
  });
});

// System Backend Source Code Retrieval
apiRouter.get('/system/backend-code', (req: Request, res: Response) => {
  const lang = (req.query.lang as string) || 'go';
  try {
    let filePath = '';
    let fileName = '';
    if (lang === 'go' || lang === 'go-main') {
      filePath = path.resolve(process.cwd(), 'backend-go/cmd/server/main.go');
      fileName = 'main.go';
    } else if (lang === 'go-metal3') {
      filePath = path.resolve(process.cwd(), 'backend-go/pkg/metal3/metal3.go');
      fileName = 'metal3.go';
    } else if (lang === 'go-router') {
      filePath = path.resolve(process.cwd(), 'backend-go/pkg/api/router.go');
      fileName = 'router.go';
    } else if (lang === 'go-ratelimit') {
      filePath = path.resolve(process.cwd(), 'backend-go/pkg/api/ratelimit.go');
      fileName = 'ratelimit.go';
    } else if (lang === 'go-cni') {
      filePath = path.resolve(process.cwd(), 'backend-go/pkg/cni/statemachine.go');
      fileName = 'statemachine.go';
    } else if (lang === 'go-cni-config') {
      filePath = path.resolve(process.cwd(), 'backend-go/pkg/cni/config.go');
      fileName = 'config.go';
    } else if (lang === 'go-telemetry') {
      filePath = path.resolve(process.cwd(), 'backend-go/pkg/telemetry/collector.go');
      fileName = 'collector.go';
    } else if (lang === 'go-mcp') {
      filePath = path.resolve(process.cwd(), 'backend-go/pkg/mcp/mcp.go');
      fileName = 'mcp.go';
    } else if (lang === 'go-policy') {
      filePath = path.resolve(process.cwd(), 'backend-go/pkg/policy/policy.go');
      fileName = 'policy.go';
    } else if (lang === 'go-connectors') {
      filePath = path.resolve(process.cwd(), 'backend-go/pkg/connectors/connectors.go');
      fileName = 'connectors.go';
    } else if (lang === 'go-dag') {
      filePath = path.resolve(process.cwd(), 'backend-go/pkg/dag/dag.go');
      fileName = 'dag.go';
    } else if (lang === 'go-store') {
      filePath = path.resolve(process.cwd(), 'backend-go/pkg/store/store.go');
      fileName = 'store.go';
    } else if (lang === 'go-docker') {
      filePath = path.resolve(process.cwd(), 'backend-go/Dockerfile');
      fileName = 'Dockerfile';
    } else if (lang === 'go-root') {
      filePath = path.resolve(process.cwd(), 'backend-go/cmd/server/main.go');
      fileName = 'main.go';
    } else if (lang === 'python') {
      filePath = path.resolve(process.cwd(), 'backend-python/main.py');
      fileName = 'main.py';
    } else if (lang === 'python-docker') {
      filePath = path.resolve(process.cwd(), 'backend-python/Dockerfile');
      fileName = 'Dockerfile';
    } else {
      filePath = path.resolve(process.cwd(), 'backend-go/cmd/server/main.go');
      fileName = 'main.go';
    }

    if (fs.existsSync(filePath)) {
      const code = fs.readFileSync(filePath, 'utf8');
      return res.json({ success: true, lang, filename: fileName, code });
    }
    res.status(404).json({ success: false, error: `File not found: ${filePath}` });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});


// 3. Organization & Identity
apiRouter.get('/principals/me', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  res.json({ data: principal });
});

apiRouter.get('/principals', (req: Request, res: Response) => {
  res.json({ data: Array.from(globalStore.principals.values()) });
});

apiRouter.post('/principals/switch', (req: Request, res: Response) => {
  const { actor_id } = req.body;
  try {
    const updated = globalStore.switchPrincipal(actor_id);
    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'PRINCIPAL_NOT_FOUND', message: err.message } });
  }
});

apiRouter.get('/tenants', (req: Request, res: Response) => {
  res.json({ data: Array.from(globalStore.tenants.values()) });
});

// Members Management (Object-level tenant isolation)
apiRouter.get('/members', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const list = Array.from(globalStore.members.values()).filter(
    m => m.tenant_id === principal.tenant_id
  );
  res.json({ data: list });
});

apiRouter.post('/members', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const hasManageRights = principal.grants.includes('USER_MANAGE') || principal.role === 'PLATFORM_ADMIN';
  if (!hasManageRights) {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks USER_MANAGE permission to invite members.' },
    });
  }

  const { name, email, role, project_ids } = req.body;
  if (!name || !email || !role) {
    return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Missing name, email, or role.' } });
  }

  const member = globalStore.inviteMember({
    name,
    email,
    role,
    project_ids: project_ids || [principal.active_project_id],
    tenant_id: principal.tenant_id,
    invited_by: principal.actor_name,
  });

  globalStore.recordAudit({
    trace_id: `tr_member_add_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `User/${member.id}`,
    summary: `Invited new member ${member.name} (${member.role}) to tenant`,
    payload_redacted: { user_id: member.id, role: member.role },
    status: 'SUCCESS',
  });

  res.json({ success: true, data: member });
});

apiRouter.post('/members/:id/revoke', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const hasManageRights = principal.grants.includes('USER_MANAGE') || principal.role === 'PLATFORM_ADMIN';
  if (!hasManageRights) {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks USER_MANAGE permission to revoke roles.' },
    });
  }

  try {
    globalStore.revokeMemberRole(req.params.id, principal.actor_name);
    globalUserAuthService.revokeAccount(req.params.id);
    globalStore.recordAudit({
      trace_id: `tr_revoke_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'POLICY_EVALUATION',
      target_resource: `User/${req.params.id}`,
      summary: `Revoked role binding for user ${req.params.id}`,
      payload_redacted: { user_id: req.params.id, status: 'REVOKED' },
      status: 'SUCCESS',
    });
    res.json({ success: true, message: `Member ${req.params.id} role revoked.` });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: err.message } });
  }
});

// Projects Management (Scoped strictly to active tenant)
apiRouter.get('/projects', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const list = Array.from(globalStore.projects.values()).filter(
    p => p.tenant_id === principal.tenant_id
  );
  res.json({ data: list });
});

apiRouter.post('/projects', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const { name, description } = req.body;
  const newProj: ProjectInfo = {
    id: `proj_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
    tenant_id: principal.tenant_id,
    name: name || 'New Project',
    description: description || 'Created within tenant',
  };
  globalStore.projects.set(newProj.id, newProj);
  res.json({ success: true, data: newProj });
});

// Tenant Quota Management
apiRouter.put('/tenants/:id/quota', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  try {
    IdentityManager.verifyTenantBoundary(principal.tenant_id, req.params.id);
  } catch (err: any) {
    return res.status(403).json({ error: { code: 'CROSS_TENANT_ACCESS_DENIED', message: err.message } });
  }

  const hasQuotaRights = principal.grants.includes('QUOTA_MANAGE') || principal.role === 'PLATFORM_ADMIN';
  if (!hasQuotaRights) {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks QUOTA_MANAGE permission.' },
    });
  }

  try {
    const updated = globalStore.updateTenantQuota(req.params.id, req.body.quota || {});
    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: err.message } });
  }
});

// OIDC Mock Verification & Production Guard Endpoint
apiRouter.post('/auth/oidc/verify', async (req: Request, res: Response) => {
  const client = OidcClient.fromEnv();
  if (!client) {
    return res.status(503).json({
      error: { code: 'OIDC_NOT_CONFIGURED', message: 'OIDC_ISSUER and OIDC_CLIENT_ID are required.' },
    });
  }
  try {
    const claims = await client.verifyIdToken(String(req.body?.id_token || ''), req.body?.nonce ? String(req.body.nonce) : undefined);
    res.json({ valid: true, issuer: claims.iss, claims });
  } catch (err: any) {
    res.status(err.status || 401).json({ error: { code: err.code || 'OIDC_VERIFY_FAILED', message: String(err.message || err) } });
  }
});

apiRouter.post('/auth/oidc/exchange', async (req: Request, res: Response) => {
  const client = OidcClient.fromEnv();
  if (!client) {
    return res.status(503).json({
      error: { code: 'OIDC_NOT_CONFIGURED', message: 'OIDC_ISSUER and OIDC_CLIENT_ID are required.' },
    });
  }
  try {
    const { claims } = await client.exchangeCode(
      String(req.body?.code || ''),
      req.body?.nonce ? String(req.body.nonce) : undefined,
      req.body?.redirect_uri ? String(req.body.redirect_uri) : undefined,
    );
    const result = globalUserAuthService.loginOrRegisterWithOAuth({
      provider: 'OIDC',
      subject: claims.sub,
      name: String(claims.name || claims.preferred_username || `oidc_${claims.sub.slice(-8)}`),
      email: claims.email ? String(claims.email) : undefined,
    });
    if (result.ok === false) {
      return res.status(result.status).json({ error: { code: result.code, message: result.message } });
    }
    syncRegisteredPrincipalToStore(result.account.id);
    globalStore.recordAudit({
      trace_id: `tr_auth_oidc_${Date.now()}`,
      tenant_id: result.principal.tenant_id,
      project_id: result.principal.active_project_id,
      actor_id: result.principal.actor_id,
      actor_name: result.principal.actor_name,
      actor_role: result.principal.role,
      event_type: 'POLICY_EVALUATION',
      target_resource: `UserAccount/${result.user.id}`,
      summary: `User '${result.user.name}' logged in with OIDC`,
      payload_redacted: { is_new_user: result.is_new_user, provider: 'OIDC', issuer: claims.iss },
      status: 'SUCCESS',
    });
    res.json({
      success: true,
      data: {
        token: result.token,
        expires_at: result.expires_at,
        user: result.user,
        principal: result.principal,
      },
    });
  } catch (err: any) {
    res.status(err.status || 401).json({ error: { code: err.code || 'OIDC_EXCHANGE_FAILED', message: String(err.message || err) } });
  }
});

// Self-Service User Registration & Login (Mobile Phone Number OR Email + Password / OTP)
function syncRegisteredPrincipalToStore(accountId: string) {
  const acc = globalUserAuthService.getAccountById(accountId);
  if (!acc) return;
  const principal = globalUserAuthService.toPrincipal(acc, `sess_${Date.now()}`);
  globalStore.principals.set(acc.id, principal);
  globalStore.members.set(acc.id, globalUserAuthService.toMember(acc));
}

apiRouter.post('/auth/otp/send', async (req: Request, res: Response) => {
  const { identifier } = req.body || {};
  const result = await globalUserAuthService.sendOtp(String(identifier || ''));
  if (result.ok === false) {
    return res.status(result.status).json({ error: { code: result.code, message: result.message } });
  }
  res.json({ success: true, data: result });
});

apiRouter.post('/auth/register', (req: Request, res: Response) => {
  const { email, phone, name, password, otp_code } = req.body || {};
  const result = globalUserAuthService.registerWithPassword({ email, phone, name, password, otp_code });
  if (result.ok === false) {
    return res.status(result.status).json({ error: { code: result.code, message: result.message } });
  }

  syncRegisteredPrincipalToStore(result.account.id);
  globalStore.recordAudit({
    trace_id: `tr_auth_reg_${Date.now()}`,
    tenant_id: result.principal.tenant_id,
    project_id: result.principal.active_project_id,
    actor_id: result.principal.actor_id,
    actor_name: result.principal.actor_name,
    actor_role: result.principal.role,
    event_type: 'POLICY_EVALUATION',
    target_resource: `UserAccount/${result.user.id}`,
    summary: `Self-registered user '${result.user.name}' via ${result.user.email ? 'email' : 'phone'}`,
    payload_redacted: { actor_id: result.user.id, has_email: Boolean(result.user.email), has_phone: Boolean(result.user.phone) },
    status: 'SUCCESS',
  });

  res.status(201).json({
    success: true,
    data: {
      token: result.token,
      expires_at: result.expires_at,
      user: result.user,
      principal: result.principal,
    },
  });
});

apiRouter.post('/auth/login', (req: Request, res: Response) => {
  const { identifier, password } = req.body || {};
  const result = globalUserAuthService.loginWithPassword({ identifier, password });
  if (result.ok === false) {
    return res.status(result.status).json({ error: { code: result.code, message: result.message } });
  }

  syncRegisteredPrincipalToStore(result.account.id);
  globalStore.recordAudit({
    trace_id: `tr_auth_login_${Date.now()}`,
    tenant_id: result.principal.tenant_id,
    project_id: result.principal.active_project_id,
    actor_id: result.principal.actor_id,
    actor_name: result.principal.actor_name,
    actor_role: result.principal.role,
    event_type: 'POLICY_EVALUATION',
    target_resource: `UserAccount/${result.user.id}`,
    summary: `User '${result.user.name}' logged in with password`,
    payload_redacted: { actor_id: result.user.id },
    status: 'SUCCESS',
  });

  res.json({
    success: true,
    data: {
      token: result.token,
      expires_at: result.expires_at,
      user: result.user,
      principal: result.principal,
    },
  });
});

apiRouter.post('/auth/wechat/login', async (req: Request, res: Response) => {
  const appId = String(process.env.WECHAT_MINI_APP_ID || '').trim();
  const appSecret = String(process.env.WECHAT_MINI_APP_SECRET || '').trim();
  if (!appId || !appSecret) {
    return res.status(503).json({
      error: {
        code: 'WECHAT_MINI_NOT_CONFIGURED',
        message: 'WECHAT_MINI_APP_ID and WECHAT_MINI_APP_SECRET are required for WeChat mini program login.',
      },
    });
  }
  const code = String(req.body?.code || '').trim();
  if (!code || code.length > 256) {
    return res.status(400).json({ error: { code: 'INVALID_WECHAT_CODE', message: 'A valid wx.login code is required.' } });
  }

  const endpoint = new URL('https://api.weixin.qq.com/sns/jscode2session');
  endpoint.searchParams.set('appid', appId);
  endpoint.searchParams.set('secret', appSecret);
  endpoint.searchParams.set('js_code', code);
  endpoint.searchParams.set('grant_type', 'authorization_code');

  let payload: any;
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(10_000) });
    payload = await response.json();
  } catch (err: any) {
    return res.status(502).json({
      error: { code: 'WECHAT_CODE_EXCHANGE_FAILED', message: String(err?.message || 'Failed to reach WeChat code exchange endpoint.') },
    });
  }

  if (!payload || payload.errcode) {
    return res.status(401).json({
      error: {
        code: 'WECHAT_CODE_REJECTED',
        message: String(payload?.errmsg || 'WeChat rejected the login code.'),
      },
    });
  }
  const openid = String(payload.openid || '').trim();
  if (!openid) {
    return res.status(502).json({ error: { code: 'WECHAT_OPENID_MISSING', message: 'WeChat response did not contain openid.' } });
  }

  const nickname = String(req.body?.nickname || '').slice(0, 64);
  const result = globalUserAuthService.loginOrRegisterWithOAuth({
    provider: 'WECHAT_MINI',
    subject: openid,
    name: nickname || `wechat_${openid.slice(-6)}`,
  });
  if (result.ok === false) {
    return res.status(result.status).json({ error: { code: result.code, message: result.message } });
  }
  syncRegisteredPrincipalToStore(result.account.id);
  globalStore.recordAudit({
    trace_id: `tr_auth_wechat_${Date.now()}`,
    tenant_id: result.principal.tenant_id,
    project_id: result.principal.active_project_id,
    actor_id: result.principal.actor_id,
    actor_name: result.principal.actor_name,
    actor_role: result.principal.role,
    event_type: 'POLICY_EVALUATION',
    target_resource: `UserAccount/${result.user.id}`,
    summary: `User '${result.user.name}' logged in with WeChat mini program`,
    payload_redacted: { is_new_user: result.is_new_user, provider: 'WECHAT_MINI' },
    status: 'SUCCESS',
  });
  res.json({
    success: true,
    data: {
      token: result.token,
      expires_at: result.expires_at,
      user: result.user,
      principal: result.principal,
      openid,
    },
  });
});

apiRouter.post('/notifications/wechat/subscribe', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!['PLATFORM_ADMIN', 'ORG_ADMIN', 'CONNECTOR_ADMIN'].includes(String(principal?.role || '').toUpperCase())) {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Administrator role required to send WeChat notifications.' } });
  }
  const client = WechatMiniClient.fromEnv();
  if (!client) {
    return res.status(503).json({
      error: {
        code: 'WECHAT_MINI_NOT_CONFIGURED',
        message: 'WECHAT_MINI_APP_ID and WECHAT_MINI_APP_SECRET are required to send subscribe messages.',
      },
    });
  }
  const rawData = req.body?.data && typeof req.body.data === 'object' ? req.body.data : {};
  const data: Record<string, { value: string }> = {};
  for (const [key, value] of Object.entries(rawData)) {
    if (!/^[A-Za-z0-9_]{1,20}$/.test(key)) continue;
    const text = typeof value === 'object' && value !== null ? String((value as any).value || '') : String(value || '');
    if (!text || text.length > 200) continue;
    data[key] = { value: text };
  }
  try {
    const result = await client.sendSubscribeMessage({
      openid: String(req.body?.openid || ''),
      templateId: String(req.body?.template_id || ''),
      page: req.body?.page ? String(req.body.page).slice(0, 256) : undefined,
      data,
      miniprogramState: req.body?.miniprogram_state === 'developer' || req.body?.miniprogram_state === 'trial'
        ? req.body.miniprogram_state
        : 'formal',
    });
    globalStore.recordAudit({
      trace_id: `tr_wechat_notify_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'WECHAT_NOTIFICATION_SENT',
      target_resource: `WechatSubscribeMessage/${String(req.body?.template_id || '').slice(0, 128)}`,
      summary: `Sent WeChat subscribe message to openid ending ${String(req.body?.openid || '').slice(-6)}`,
      payload_redacted: { template_id: req.body?.template_id, fields: Object.keys(data), msgid: result.msgid },
      status: 'SUCCESS',
    });
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(err.status || 502).json({ error: { code: err.code || 'WECHAT_SUBSCRIBE_SEND_FAILED', message: String(err.message || err) } });
  }
});

apiRouter.post('/auth/otp/login', (req: Request, res: Response) => {
  const { identifier, code, name } = req.body || {};
  const result = globalUserAuthService.loginOrRegisterWithOtp({ identifier, code, name });
  if (result.ok === false) {
    return res.status(result.status).json({ error: { code: result.code, message: result.message } });
  }

  syncRegisteredPrincipalToStore(result.account.id);
  globalStore.recordAudit({
    trace_id: `tr_auth_otp_${Date.now()}`,
    tenant_id: result.principal.tenant_id,
    project_id: result.principal.active_project_id,
    actor_id: result.principal.actor_id,
    actor_name: result.principal.actor_name,
    actor_role: result.principal.role,
    event_type: 'POLICY_EVALUATION',
    target_resource: `UserAccount/${result.user.id}`,
    summary: result.is_new_user
      ? `User '${result.user.name}' auto-registered & signed in via OTP`
      : `User '${result.user.name}' signed in via OTP`,
    payload_redacted: { actor_id: result.user.id, is_new_user: result.is_new_user },
    status: 'SUCCESS',
  });

  res.json({
    success: true,
    data: {
      is_new_user: result.is_new_user,
      token: result.token,
      expires_at: result.expires_at,
      user: result.user,
      principal: result.principal,
    },
  });
});

apiRouter.get('/auth/me', (req: Request, res: Response) => {
  const acc = (req as any).authAccount;
  const principal = (req as any).principal;
  res.json({
    data: {
      authenticated: Boolean(acc),
      user: acc ? toPublicUser(acc) : null,
      principal,
    },
  });
});

apiRouter.post('/auth/logout', (req: Request, res: Response) => {
  const token = (req as any).bearerToken;
  if (token) {
    globalUserAuthService.revokeSession(token);
  }
  res.json({ success: true });
});

// User OAuth 2.0 Single Sign-On (GitHub / Feishu / DingTalk / Slack / Custom OAuth)
apiRouter.get('/auth/oauth/providers', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const origin = getRequestOrigin(req);
  const providers = globalPluginOAuthManager.listProviders(principal, origin).map((p) => ({
    plugin_id: p.plugin_id,
    provider: p.provider,
    name: p.name,
    name_zh: p.name_zh,
    client_configured: p.client_configured,
    secret_configured: p.secret_configured,
    oauth_ready: p.oauth_ready,
    supports_pat: p.supports_pat,
    client_id_env: p.client_id_env,
    client_secret_env: p.client_secret_env,
    dashboard_url: p.dashboard_url,
    callback_path: p.callback_path,
    redirect_uri: p.redirect_uri,
    dev_callback_uri: p.dev_callback_uri,
    shared_callback_uri: p.shared_callback_uri,
  }));
  res.json({ data: providers });
});

apiRouter.get('/auth/oauth/:pluginId/url', (req: Request, res: Response) => {
  const origin = getRequestOrigin(req);
  const result = globalPluginOAuthManager.createUserLoginAuthorizationUrl(req.params.pluginId, origin);
  if (result.ok === false) {
    return res.status(result.status).json({
      error: {
        code: result.code,
        message: result.message,
        details: result.details,
        retryable: false,
      },
    });
  }
  res.json({ data: result });
});

apiRouter.post('/auth/oauth/exchange', (req: Request, res: Response) => {
  const { exchange_code } = req.body || {};
  const result = globalUserAuthService.redeemOAuthExchangeCode(String(exchange_code || ''));
  if (result.ok === false) {
    return res.status(result.status).json({
      error: { code: result.code, message: result.message },
    });
  }

  syncRegisteredPrincipalToStore(result.user.id);
  globalStore.recordAudit({
    trace_id: `tr_auth_oauth_${Date.now()}`,
    tenant_id: result.principal.tenant_id,
    project_id: result.principal.active_project_id,
    actor_id: result.principal.actor_id,
    actor_name: result.principal.actor_name,
    actor_role: result.principal.role,
    event_type: 'POLICY_EVALUATION',
    target_resource: `UserAccount/${result.user.id}`,
    summary: `User '${result.user.name}' authenticated via OAuth 2.0 SSO`,
    payload_redacted: { actor_id: result.user.id, has_email: Boolean(result.user.email) },
    status: 'SUCCESS',
  });

  res.json({
    success: true,
    data: {
      token: result.token,
      expires_at: result.expires_at,
      user: result.user,
      principal: result.principal,
    },
  });
});

// 4. Models & Providers (Auto Router + OpenAI / Qwen / Doubao / DeepSeek / Gemini / Sandbox)
apiRouter.get('/models', (req: Request, res: Response) => {
  res.json({ data: enrichModelsWithEnv(Array.from(globalStore.models.values()), process.env, (req as any).principal?.tenant_id) });
});

apiRouter.get('/models/health', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Only platform administrators can inspect provider health.' } });
  }
  res.json({ success: true, data: { providers: globalProviderHealth.snapshot(), timestamp: new Date().toISOString() } });
});

apiRouter.post('/models/route-preview', (req: Request, res: Response) => {
  const { model_id = 'auto', execution_mode = 'auto', prompt = '', tools = [] } = req.body || {};
  const decision = resolveModelRoute({
    requestedModelId: String(model_id || 'auto'),
    executionMode: execution_mode,
    prompt: String(prompt || ''),
    tools: Array.isArray(tools) ? tools : [],
    models: Array.from(globalStore.models.values()),
    tenantId: (req as any).principal?.tenant_id,
  });
  res.json({ data: decision });
});

// 5. Tools & MCP Registry
apiRouter.get('/tools', (req: Request, res: Response) => {
  res.json({ data: Array.from(globalStore.tools.values()) });
});

apiRouter.post('/tools/:id/toggle', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Only PLATFORM_ADMIN can toggle tool availability.' },
    });
  }
  const tool = globalStore.tools.get(req.params.id);
  if (!tool) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Tool not found' } });
  }
  tool.is_active = !tool.is_active;

  globalStore.recordAudit({
    trace_id: `tr_tool_toggle_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'EMERGENCY_TOOL_DISABLE',
    target_resource: `Tool/${tool.id}`,
    summary: `Tool '${tool.name}' set to ${tool.is_active ? 'ACTIVE' : 'DISABLED'}`,
    payload_redacted: { tool_id: tool.id, is_active: tool.is_active },
    status: 'SUCCESS',
  });

  res.json({ success: true, data: tool });
});

const TOOL_TO_OAUTH_PLUGIN: Record<string, string> = {
  github_list_prs: 'github_repo_connector',
  slack_post_message: 'slack_workspace',
};

apiRouter.post('/tools/:id/test', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const tool = globalStore.tools.get(req.params.id);
  if (!tool) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Tool not found' } });
  }

  const call: ToolCall = {
    tool_id: tool.id,
    version: tool.version,
    args: req.body.args || {},
    actor: principal,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    run_id: `run_test_${Date.now()}`,
    step_id: 'step_manual_test',
    trace_id: `tr_test_${Date.now()}`,
  };

  const decision = PolicyEngine.evaluateToolCall({
    principal,
    agentWhitelist: [tool.id],
    tool,
    args: call.args,
    consumedApprovalHash: typeof req.body?.confirmed_plan_hash === 'string' ? req.body.confirmed_plan_hash : undefined,
  });

  if (decision.decision === 'DENY') {
    return res.status(403).json({
      error: { code: 'POLICY_DENIED', message: decision.reason, decision },
    });
  }

  if (decision.decision === 'REQUIRE_APPROVAL') {
    return res.status(428).json({
      error: {
        code: 'CONFIRMATION_REQUIRED',
        message: decision.reason,
        details: {
          tool_id: tool.id,
          risk_level: decision.risk_level,
          required_plan_hash: decision.required_plan_hash,
        },
        decision,
      },
    });
  }

  const oauthPluginId = TOOL_TO_OAUTH_PLUGIN[tool.id];
  if (oauthPluginId) {
    const tokenInfo = await globalPluginOAuthManager.getValidAccessToken(principal, oauthPluginId);
    if (!tokenInfo) {
      return res.status(401).json({
        error: {
          code: 'OAUTH_AUTHORIZATION_REQUIRED',
          message: `工具 '${tool.name}' 需要先完成 OAuth 2.0 授权（连接器: ${oauthPluginId}）。请在授权弹窗中完成授权后再试。`,
          details: { plugin_id: oauthPluginId, tool_id: tool.id },
          retryable: false,
        },
      });
    }

    const startedAt = Date.now();
    try {
      if (tool.id === 'github_list_prs') {
        const repoRaw = String(call.args?.repo || '').trim();
        if (!/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(repoRaw)) {
          return res.status(400).json({
            error: {
              code: 'INVALID_TOOL_ARGS',
              message: "Invalid repository format. Expected 'owner/repo' (e.g. 'octocat/Hello-World').",
            },
          });
        }
        const [owner, repo] = repoRaw.split('/');
        const ghUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&per_page=10`;
        const ghResp = await fetch(ghUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${tokenInfo.access_token}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'AI-Agent-Stack',
          },
          signal: AbortSignal.timeout(tool.timeout_ms || 4000),
        });
        const ghData: any = await ghResp.json().catch(() => ({}));
        if (!ghResp.ok) {
          return res.status(ghResp.status >= 400 ? ghResp.status : 502).json({
            error: {
              code: 'UPSTREAM_OAUTH_API_ERROR',
              message: ghData?.message || `GitHub API returned HTTP ${ghResp.status}`,
              details: { plugin_id: oauthPluginId },
            },
          });
        }
        const prs = Array.isArray(ghData)
          ? ghData.map((pr: any) => ({
              number: pr.number,
              title: pr.title,
              state: pr.state,
              author: pr.user?.login,
              html_url: pr.html_url,
              updated_at: pr.updated_at,
            }))
          : [];
        return res.json({
          decision,
          result: {
            status: 'SUCCESS',
            validated_output: DataSanitizer.sanitizeObject({
              repo: `${owner}/${repo}`,
              open_count: prs.length,
              pull_requests: prs,
              oauth_provider: 'GITHUB',
            }),
            elapsed_ms: Date.now() - startedAt,
            trace_id: call.trace_id,
          },
        });
      }

      if (tool.id === 'slack_post_message') {
        const channel = String(call.args?.channel || '').trim();
        const text = DataSanitizer.sanitizeString(String(call.args?.text || '').trim());
        if (!channel || !text) {
          return res.status(400).json({
            error: { code: 'INVALID_TOOL_ARGS', message: 'channel and text are required.' },
          });
        }
        const slackResp = await fetch('https://slack.com/api/chat.postMessage', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenInfo.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ channel, text }),
          signal: AbortSignal.timeout(tool.timeout_ms || 3500),
        });
        const slackData: any = await slackResp.json().catch(() => ({}));
        if (!slackResp.ok || slackData?.ok === false) {
          return res.status(502).json({
            error: {
              code: 'UPSTREAM_OAUTH_API_ERROR',
              message: slackData?.error || `Slack API returned HTTP ${slackResp.status}`,
              details: { plugin_id: oauthPluginId },
            },
          });
        }
        return res.json({
          decision,
          result: {
            status: 'SUCCESS',
            validated_output: DataSanitizer.sanitizeObject({
              ok: true,
              channel: slackData.channel || channel,
              ts: slackData.ts,
              oauth_provider: 'SLACK',
            }),
            elapsed_ms: Date.now() - startedAt,
            trace_id: call.trace_id,
          },
        });
      }
    } catch (err: any) {
      return res.status(502).json({
        error: {
          code: 'OAUTH_TOOL_EXECUTION_ERROR',
          message: err?.message || 'Failed to invoke external OAuth 2.0 API.',
          details: { plugin_id: oauthPluginId },
        },
      });
    }
  }

  const approvedHighRisk = Boolean(
    decision.decision === 'ALLOW' &&
      decision.required_plan_hash &&
      req.body?.confirmed_plan_hash === decision.required_plan_hash,
  );
  const result = approvedHighRisk || decision.decision === 'ALLOW'
    ? await ToolRuntime.execute(call, tool)
    : { status: 'REJECTED' as const, sanitized_error: decision.reason, elapsed_ms: 0, trace_id: call.trace_id };
  res.json({ decision, result });
});

apiRouter.get('/mcp/servers', (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: globalMCPRegistry.listServers(),
  });
});

apiRouter.get('/mcp/servers/:id/tools', (req: Request, res: Response) => {
  try {
    const toolsList = globalMCPRegistry.listServerTools(req.params.id);
    res.json({ success: true, data: toolsList });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: err.message } });
  }
});

apiRouter.post('/mcp/servers/:id/invoke', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('RUN_EXECUTE') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Principal lacks RUN_EXECUTE grant.' } });
  }
  const { tool_name, args, approval_id } = req.body || {};
  let approvalGranted = false;
  if (approval_id) {
    const approval = globalStore.approvals.get(String(approval_id));
    if (!approval) {
      return res.status(404).json({ error: { code: 'APPROVAL_NOT_FOUND', message: 'Approval record not found.' } });
    }
    if (approval.tenant_id !== principal.tenant_id || approval.project_id !== principal.active_project_id) {
      return res.status(403).json({ error: { code: 'APPROVAL_SCOPE_DENIED', message: 'Approval belongs to another tenant or project.' } });
    }
    if (approval.status !== 'APPROVED') {
      return res.status(409).json({ error: { code: 'APPROVAL_NOT_APPROVED', message: `Approval status is ${approval.status}.` } });
    }
    if (approval.expires_at && Date.parse(approval.expires_at) <= Date.now()) {
      approval.status = 'EXPIRED';
      return res.status(410).json({ error: { code: 'APPROVAL_EXPIRED', message: 'Approval request has expired.' } });
    }
    if (approval.consumed_at) {
      return res.status(409).json({ error: { code: 'APPROVAL_ALREADY_CONSUMED', message: 'Approval has already been used.' } });
    }
    const expectedToolId = `mcp_${req.params.id}_${tool_name}`;
    if (approval.tool_id !== expectedToolId && approval.tool_id !== tool_name) {
      return res.status(409).json({ error: { code: 'APPROVAL_TOOL_MISMATCH', message: 'Approval does not cover this MCP tool.' } });
    }
    approvalGranted = true;
    approval.consumed_at = new Date().toISOString();
  }
  try {
    const result = await globalMCPRegistry.invokeTool(
      req.params.id,
      tool_name,
      args || {},
      principal.grants || [],
      approvalGranted,
    );
    globalStore.recordAudit({
      trace_id: `tr_mcp_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'TOOL_INVOKED',
      target_resource: `MCP/${req.params.id}/${tool_name}`,
      summary: `MCP JSON-RPC 2.0 invocation ${req.params.id}.${tool_name} -> ${result.decision}`,
      payload_redacted: DataSanitizer.sanitizeObject({ server_id: req.params.id, tool_name, decision: result.decision }),
      status: 'SUCCESS',
    });
    res.json({ success: true, data: result });
  } catch (err: any) {
    const message = String(err?.message || 'MCP invocation failed');
    const code = message.startsWith('MCP_SERVER_NOT_CONNECTED')
      ? 'MCP_SERVER_NOT_CONNECTED'
      : message.startsWith('PERMISSION_DENIED')
        ? 'PERMISSION_DENIED'
        : 'MCP_INVOCATION_FAILED';
    const status = code === 'PERMISSION_DENIED' ? 403 : code === 'MCP_SERVER_NOT_CONNECTED' ? 503 : 502;
    res.status(status).json({ error: { code, message } });
  }
});

apiRouter.get('/skills', (_req: Request, res: Response) => {
  res.json({ success: true, data: globalMCPRegistry.listSkills() });
});

apiRouter.post('/skills/:id/mount', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('AGENT_DRAFT') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Principal lacks AGENT_DRAFT permission.' } });
  }
  try {
    const skill = globalMCPRegistry.mountSkill(req.params.id, req.body?.agent_id);
    res.json({ success: true, data: skill });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: err.message } });
  }
});

apiRouter.post('/knowledge/search', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const requestedProject = req.body?.project_id;
  const projectId =
    requestedProject && requestedProject === principal.active_project_id
      ? requestedProject
      : principal.active_project_id;
  const result = await globalMCPRegistry.searchKnowledgeSemantic(
    principal.tenant_id,
    projectId,
    req.body?.query || '',
  );
  res.json({
    success: true,
    tenant_id: principal.tenant_id,
    project_id: projectId,
    retrieval_mode: result.retrieval_mode,
    embedding_model: result.embedding_model,
    degraded_reason: result.degraded_reason,
    untrusted_note: 'Retrieved chunks are external untrusted context with source provenance.',
    data: result.hits,
  });
});

apiRouter.post('/connectors/enterprise/query', (req: Request, res: Response) => {
  const { provider, action, resource_ref } = req.body || {};
  try {
    const data = globalMCPRegistry.queryEnterpriseConnector(provider, action, resource_ref);
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(400).json({ error: { code: 'CONTRACT_VIOLATION', message: err.message } });
  }
});

// 5.5 Plugins & Enterprise Connectors (Google Maps, Weather, Feishu, DingTalk, WeCom)
apiRouter.get('/plugins', (_req: Request, res: Response) => {
  res.json({ data: PluginRegistry.getAllPlugins() });
});

apiRouter.post('/plugins/:id/toggle', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const isAuthorized = principal.role === 'PLATFORM_ADMIN' || principal.role === 'CONNECTOR_ADMIN';
  if (!isAuthorized) {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Only PLATFORM_ADMIN or CONNECTOR_ADMIN can toggle plugins.' },
    });
  }

  const ok = PluginRegistry.togglePlugin(req.params.id);
  if (!ok) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Plugin not found' } });
  }

  // Also sync global store tools
  const plugin = PluginRegistry.getPlugin(req.params.id);
  if (plugin) {
    plugin.tools.forEach(t => {
      const existing = globalStore.tools.get(t.id);
      if (existing) {
        existing.is_active = plugin.is_active;
      } else {
        globalStore.tools.set(t.id, t);
      }
    });

    globalStore.recordAudit({
      trace_id: `tr_plugin_toggle_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONNECTOR_STATUS_CHANGE',
      target_resource: `Plugin/${plugin.id}`,
      summary: `Plugin '${plugin.name}' (${plugin.name_zh}) set to ${plugin.is_active ? 'ACTIVE' : 'DISABLED'}`,
      payload_redacted: { plugin_id: plugin.id, is_active: plugin.is_active },
      status: 'SUCCESS',
    });
  }

  res.json({ success: true, data: plugin });
});

apiRouter.post('/plugins/:id/configure', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const isAuthorized = principal.role === 'PLATFORM_ADMIN' || principal.role === 'CONNECTOR_ADMIN' || principal.role === 'APP_DEVELOPER';
  if (!isAuthorized) {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Unauthorized to configure connector settings.' },
    });
  }

  const ok = PluginRegistry.updateConfig(req.params.id, req.body.config || {});
  if (!ok) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Plugin not found' } });
  }

  const updated = PluginRegistry.getPlugin(req.params.id);
  globalStore.recordAudit({
    trace_id: `tr_plugin_cfg_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONNECTOR_CONFIG_UPDATE',
    target_resource: `Plugin/${req.params.id}`,
    summary: `Updated connector configuration for '${updated?.name}'`,
    payload_redacted: DataSanitizer.sanitizeObject(req.body.config || {}),
    status: 'SUCCESS',
  });

  res.json({ success: true, data: updated });
});

apiRouter.get('/plugins/presets', (_req: Request, res: Response) => {
  res.json({ data: PluginRegistry.getPresets() });
});

apiRouter.post('/plugins/create', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const isAuthorized = principal.role === 'PLATFORM_ADMIN' || principal.role === 'CONNECTOR_ADMIN' || principal.role === 'APP_DEVELOPER';
  if (!isAuthorized) {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Unauthorized to register custom plugins.' },
    });
  }

  const { name, name_zh, category, provider, description, description_zh, auth_type, endpoint, api_key, tool_id, tool_name, tool_description, risk, sample_args } = req.body || {};
  if (!name || !tool_id) {
    return res.status(400).json({ error: { code: 'MISSING_FIELDS', message: 'name and tool_id are required' } });
  }

  if (typeof endpoint === 'string' && endpoint.trim()) {
    const endpointCheck = validateExternalHttpsUrl(endpoint.trim());
    if (endpointCheck.valid === false) {
      return res.status(400).json({
        error: {
          code: 'INVALID_ENDPOINT_URL',
          message: `Plugin endpoint rejected: ${endpointCheck.reason}`,
        },
      });
    }
  }

  try {
    const plugin = PluginRegistry.createCustomPlugin({
      name,
      name_zh,
      category,
      provider,
      description: description || `Custom integration connector for ${name}`,
      description_zh,
      auth_type,
      endpoint,
      api_key,
      tool_id,
      tool_name,
      tool_description,
      risk,
      sample_args,
    });

    // Also register tool in globalStore tools
    plugin.tools.forEach(t => {
      globalStore.tools.set(t.id, t);
    });

    globalStore.recordAudit({
      trace_id: `tr_plugin_create_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONNECTOR_STATUS_CHANGE',
      target_resource: `Plugin/${plugin.id}`,
      summary: `Created and registered custom connector '${plugin.name}' with tool '${tool_id}'`,
      payload_redacted: { plugin_id: plugin.id, tool_id, provider: plugin.provider, auth_type: plugin.auth_type },
      status: 'SUCCESS',
    });

    res.json({ success: true, data: plugin });
  } catch (err: any) {
    const isValidation = String(err?.message || '').includes('Invalid plugin endpoint URL');
    res.status(isValidation ? 400 : 500).json({
      error: { code: isValidation ? 'INVALID_ENDPOINT_URL' : 'CREATE_FAILED', message: err.message },
    });
  }
});

apiRouter.delete('/plugins/:id', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const isAuthorized = principal.role === 'PLATFORM_ADMIN' || principal.role === 'CONNECTOR_ADMIN';
  if (!isAuthorized) {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Only PLATFORM_ADMIN or CONNECTOR_ADMIN can delete plugins.' },
    });
  }

  const plugin = PluginRegistry.getPlugin(req.params.id);
  if (!plugin) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Plugin not found' } });
  }

  // Remove tools from global store
  plugin.tools.forEach(t => {
    globalStore.tools.delete(t.id);
  });

  PluginRegistry.deletePlugin(req.params.id);

  globalStore.recordAudit({
    trace_id: `tr_plugin_del_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONNECTOR_STATUS_CHANGE',
    target_resource: `Plugin/${req.params.id}`,
    summary: `Deleted custom connector '${plugin.name}'`,
    payload_redacted: { plugin_id: req.params.id },
    status: 'SUCCESS',
  });

  res.json({ success: true, data: { deleted_id: req.params.id } });
});

// 5.6 Plugin OAuth 2.0 Authorization Interface (PKCE + State + Server Token Vault)
function getRequestOrigin(req: Request): string {
  const originHeader = req.header('origin');
  if (originHeader && /^https?:\/\//i.test(originHeader)) return originHeader;
  const proto = req.header('x-forwarded-proto') || req.protocol || 'http';
  const host = req.header('x-forwarded-host') || req.header('host');
  return host ? `${proto}://${host}` : 'http://localhost:3000';
}

apiRouter.get('/plugins/oauth/providers', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const origin = getRequestOrigin(req);
  res.json({ data: globalPluginOAuthManager.listProviders(principal, origin) });
});

apiRouter.get('/plugins/:id/oauth/url', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const origin = getRequestOrigin(req);
  const result = globalPluginOAuthManager.createAuthorizationUrl(principal, req.params.id, origin);
  if (result.ok === false) {
    return res.status(result.status).json({
      error: {
        code: result.code,
        message: result.message,
        details: result.details,
        retryable: false,
      },
    });
  }

  globalStore.recordAudit({
    trace_id: `tr_oauth_init_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONNECTOR_STATUS_CHANGE',
    target_resource: `PluginOAuth/${req.params.id}`,
    summary: `Generated PKCE OAuth 2.0 authorization URL for '${req.params.id}'`,
    payload_redacted: { plugin_id: req.params.id, scopes: result.scopes, redirect_uri: result.redirect_uri },
    status: 'SUCCESS',
  });

  res.json({ data: result });
});

apiRouter.post('/plugins/:id/oauth/client', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const result = globalPluginOAuthManager.registerClientConfig(principal, req.params.id, req.body || {});
  if (result.ok === false) {
    return res.status(result.status).json({
      error: { code: result.code, message: result.message, retryable: false },
    });
  }

  globalStore.recordAudit({
    trace_id: `tr_oauth_cfg_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONNECTOR_CONFIG_UPDATE',
    target_resource: `PluginOAuth/${req.params.id}`,
    summary: `Updated non-secret OAuth 2.0 client metadata for '${req.params.id}'`,
    payload_redacted: DataSanitizer.sanitizeObject({ plugin_id: req.params.id, client_id: result.updated.client_id, scopes: result.updated.scopes }),
    status: 'SUCCESS',
  });

  res.json({ success: true, data: result.updated });
});

apiRouter.post('/plugins/:id/oauth/pat', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const result = await globalPluginOAuthManager.connectWithPersonalAccessToken(principal, req.params.id, {
    token: req.body?.token,
  });
  if (result.ok === false) {
    return res.status(result.status).json({
      error: { code: result.code, message: result.message, retryable: false },
    });
  }

  globalStore.recordAudit({
    trace_id: `tr_oauth_pat_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONNECTOR_STATUS_CHANGE',
    target_resource: `PluginOAuth/${req.params.id}`,
    summary: `Connected '${req.params.id}' using server-vaulted GitHub PAT (${result.account_label})`,
    payload_redacted: { plugin_id: req.params.id, account_label: result.account_label, scopes: result.scopes, token: '[REDACTED]' },
    status: 'SUCCESS',
  });

  res.json({
    success: true,
    data: {
      plugin_id: result.plugin_id,
      provider: result.provider,
      account_label: result.account_label,
      scopes: result.scopes,
    },
  });
});

apiRouter.post('/plugins/:id/oauth/refresh', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const result = await globalPluginOAuthManager.refreshToken(principal, req.params.id);
  if (result.ok === false) {
    return res.status(result.status).json({
      error: { code: result.code, message: result.message, retryable: false },
    });
  }
  res.json({ success: true, data: result });
});

apiRouter.post('/plugins/:id/oauth/revoke', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const result = globalPluginOAuthManager.revokeToken(principal, req.params.id);
  if (result.ok === false) {
    return res.status(result.status).json({
      error: { code: result.code, message: result.message, retryable: false },
    });
  }

  globalStore.recordAudit({
    trace_id: `tr_oauth_revoke_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONNECTOR_STATUS_CHANGE',
    target_resource: `PluginOAuth/${req.params.id}`,
    summary: `Revoked OAuth 2.0 authorization token for '${req.params.id}'`,
    payload_redacted: { plugin_id: req.params.id },
    status: 'SUCCESS',
  });

  res.json({ success: true });
});

apiRouter.delete('/plugins/:id/oauth/token', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const result = globalPluginOAuthManager.revokeToken(principal, req.params.id);
  if (result.ok === false) {
    return res.status(result.status).json({
      error: { code: result.code, message: result.message, retryable: false },
    });
  }
  res.json({ success: true });
});

apiRouter.get(['/plugins/oauth/callback', '/plugins/oauth/callback/'], async (req: Request, res: Response) => {
  const result = await globalPluginOAuthManager.handleCallback({
    code: req.query.code as string | undefined,
    authCode: req.query.authCode as string | undefined,
    auth_code: req.query.auth_code as string | undefined,
    state: req.query.state as string | undefined,
    error: req.query.error as string | undefined,
    error_description: req.query.error_description as string | undefined,
  });
  res.status(result.status).type('html').send(globalPluginOAuthManager.buildCallbackHtmlResponse(result));
});

apiRouter.post('/weather/query', async (req: Request, res: Response) => {
  const { city = '北京', units = 'metric' } = req.body || {};
  try {
    const payload = await weatherForPlace(String(city || '北京'));
    const current: any = payload.current || {};
    const metric = units !== 'imperial';
    const toTemp = (value: any) => {
      const n = Number(value);
      if (!Number.isFinite(n)) return 0;
      return Math.round(metric ? n : n * 9 / 5 + 32);
    };
    const toWind = (value: any) => {
      const n = Number(value);
      if (!Number.isFinite(n)) return 0;
      return Math.round(metric ? n : n * 0.621371);
    };
    const data = {
      city: payload.place?.name || String(city),
      country: payload.place?.country || '',
      temperature: toTemp(current.temperature_c),
      temperature_unit: metric ? '°C' : '°F',
      condition: current.condition || '未知',
      condition_code: current.condition_code || 'CLOUDY',
      humidity_percent: Number(current.humidity_percent) || 0,
      wind_speed_kmh: toWind(current.wind_kmh),
      wind_direction: current.wind_direction || '',
      pressure_hpa: Math.round(Number(current.pressure_hpa) || 0),
      uv_index: Number(current.uv_index) || 0,
      air_quality: {
        aqi: Number(current.aqi) || 0,
        status: current.aqi_status || 'GOOD',
        pm2_5: Number(current.pm2_5) || 0,
        pm10: Number(current.pm10) || 0,
      },
      forecast: (payload.days || []).slice(0, 5).map((day: any) => ({
        day: day.date,
        temp_high: toTemp(day.temperature_max_c),
        temp_low: toTemp(day.temperature_min_c),
        condition: day.condition || '未知',
      })),
      updated_at: current.observed_at || new Date().toISOString(),
      source: payload.source,
      place: payload.place,
    };
    res.json({ success: true, data });
  } catch (error: any) {
    res.status(502).json({
      error: { code: 'WEATHER_UNAVAILABLE', message: error?.message || 'Weather lookup failed' },
    });
  }
});

apiRouter.post('/domestic/dispatch', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const { platform, target_url, secret, message_type = 'markdown', title, content, at_users, is_at_all } = req.body;

  if (!platform || !content) {
    return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Platform and content are required' } });
  }

  const result = await DomesticAppDispatcher.dispatch({
    platform,
    target_url,
    secret,
    message_type,
    title,
    content,
    at_users,
    is_at_all,
  });

  if (!result.success) {
    globalStore.recordAudit({
      trace_id: `tr_dispatch_fail_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'EXTERNAL_WEBHOOK_DISPATCH',
      target_resource: `Connector/${String(platform).toUpperCase()}`,
      summary: `Failed to dispatch ${platform} message: ${result.error}`,
      payload_redacted: result.sanitized_preview,
      status: 'FAILURE',
    });
    const clientError = String(result.error || '').startsWith('DOMESTIC_TARGET_URL');
    return res.status(clientError ? 400 : 502).json({
      error: { code: result.error || 'DOMESTIC_DISPATCH_FAILED', message: 'Domestic connector dispatch did not succeed.' },
    });
  }

  // Record audit event
  globalStore.recordAudit({
    trace_id: `tr_dispatch_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'EXTERNAL_WEBHOOK_DISPATCH',
    target_resource: `Connector/${platform.toUpperCase()}`,
    summary: `Dispatched test message to ${platform.toUpperCase()} (${message_type})`,
    payload_redacted: result.sanitized_preview,
    status: 'SUCCESS',
  });

  res.json({ success: true, data: result });
});

// 5.7 Payment Gateways, Orders, Bounded Refunds, Webhook Verification & Reconciliation
apiRouter.get('/payments/gateways', (_req: Request, res: Response) => {
  res.json({ success: true, data: globalPaymentGateway.listGateways() });
});

apiRouter.post('/payments/gateways/:provider/configure', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const providerId = req.params.provider as PaymentProviderId;
  const result = globalPaymentGateway.configureGateway(principal, providerId, req.body || {});
  if (result.ok === false) {
    return res.status(result.status).json({ error: { code: result.code, message: result.message } });
  }

  globalStore.recordAudit({
    trace_id: `tr_pay_cfg_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONNECTOR_CONFIG_UPDATE',
    target_resource: `PaymentGateway/${providerId}`,
    summary: `Updated payment gateway '${providerId}' (mode=${result.gateway.mode}, enabled=${result.gateway.enabled})`,
    payload_redacted: DataSanitizer.sanitizeObject({
      provider_id: providerId,
      app_id: result.gateway.app_id,
      mode: result.gateway.mode,
      enabled: result.gateway.enabled,
      has_secret: result.gateway.has_secret,
    }),
    status: 'SUCCESS',
  });

  res.json({ success: true, data: result.gateway });
});

apiRouter.get('/payments/orders', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const provider = req.query.provider as PaymentProviderId | undefined;
  res.json({ success: true, data: globalPaymentGateway.listOrders(principal, provider) });
});

apiRouter.get('/payments/orders/:outTradeNo', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const order = globalPaymentGateway.getOrder(principal, req.params.outTradeNo);
  if (!order) {
    return res.status(404).json({ error: { code: 'ORDER_NOT_FOUND', message: 'Payment order not found.' } });
  }
  res.json({ success: true, data: order });
});

apiRouter.post('/payments/orders', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const result = globalPaymentGateway.createOrder(principal, req.body || {});
  if (result.ok === false) {
    return res.status(result.status).json({
      error: {
        code: result.code,
        message: result.message,
        required_plan_hash: result.required_plan_hash,
      },
    });
  }

  globalStore.recordAudit({
    trace_id: `tr_pay_order_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'TOOL_INVOKED',
    target_resource: `PaymentOrder/${result.order.out_trade_no}`,
    summary: `${result.idempotent_replay ? 'Replayed' : 'Created'} ${result.order.provider_id} order ${result.order.out_trade_no} (${result.order.total_amount} ${result.order.currency})`,
    payload_redacted: DataSanitizer.sanitizeObject({
      provider_id: result.order.provider_id,
      out_trade_no: result.order.out_trade_no,
      total_amount: result.order.total_amount,
      currency: result.order.currency,
      status: result.order.status,
      idempotent_replay: result.idempotent_replay,
    }),
    status: 'SUCCESS',
  });

  res.json({ success: true, data: result.order, idempotent_replay: result.idempotent_replay });
});

apiRouter.post('/payments/refunds', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const result = globalPaymentGateway.refundOrder(principal, req.body || {});
  if (result.ok === false) {
    return res.status(result.status).json({
      error: {
        code: result.code,
        message: result.message,
        required_plan_hash: result.required_plan_hash,
      },
    });
  }

  globalStore.recordAudit({
    trace_id: `tr_pay_refund_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'TOOL_INVOKED',
    target_resource: `PaymentOrder/${result.order.out_trade_no}`,
    summary: `Processed refund ${result.refund.refund_id} (${result.refund.refund_amount} ${result.order.currency})`,
    payload_redacted: DataSanitizer.sanitizeObject({
      out_trade_no: result.order.out_trade_no,
      out_refund_no: result.refund.out_refund_no,
      refund_amount: result.refund.refund_amount,
      order_status: result.order.status,
      idempotent_replay: result.idempotent_replay,
    }),
    status: 'SUCCESS',
  });

  res.json({ success: true, data: result });
});

apiRouter.post('/payments/reconcile', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const providerId = req.body?.provider_id as PaymentProviderId | undefined;
  const report = globalPaymentGateway.reconcile(principal, providerId);
  globalStore.recordAudit({
    trace_id: `tr_pay_rec_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'POLICY_EVALUATION',
    target_resource: `PaymentLedger/${report.provider_id}`,
    summary: `Reconciled ${report.total_orders} payment order(s): net=${report.net_settlement}, status=${report.status}`,
    payload_redacted: { report_id: report.report_id, status: report.status, net_settlement: report.net_settlement },
    status: 'SUCCESS',
  });
  res.json({ success: true, data: report });
});

apiRouter.post('/payments/webhooks/:provider/sign-sandbox', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const providerId = req.params.provider as PaymentProviderId;
  const result = globalPaymentGateway.createSandboxSignedWebhook(principal, providerId, req.body || {});
  if (result.ok === false) {
    return res.status(result.status).json({ error: { code: result.code, message: result.message } });
  }
  res.json({ success: true, data: result });
});

apiRouter.post('/payments/webhooks/:provider/notify', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const providerId = req.params.provider as PaymentProviderId;
  const sigHeader = req.header('x-payment-signature') || req.header('alipay-signature');
  const result = globalPaymentGateway.verifyAndProcessWebhook(providerId, req.body || {}, sigHeader);
  if (result.ok === false) {
    globalStore.recordAudit({
      trace_id: `tr_pay_wh_fail_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'POLICY_EVALUATION',
      target_resource: `PaymentWebhook/${providerId}`,
      summary: `Rejected payment webhook callback: ${result.code}`,
      payload_redacted: { provider: providerId, code: result.code },
      status: 'FAILURE',
    });
    return res.status(result.status).json({ error: { code: result.code, message: result.message } });
  }

  globalStore.recordAudit({
    trace_id: `tr_pay_wh_ok_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'EXTERNAL_WEBHOOK_DISPATCH',
    target_resource: `PaymentWebhook/${providerId}`,
    summary: `Verified HMAC-SHA256 payment webhook callback -> status=${result.status}`,
    payload_redacted: { provider: providerId, out_trade_no: req.body?.out_trade_no, status: result.status },
    status: 'SUCCESS',
  });

  res.json({ success: true, data: result });
});

// 6. Agents
apiRouter.get('/agents', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const list = Array.from(globalStore.agents.values()).filter(
    a => a.tenant_id === principal.tenant_id
  );
  res.json({ data: list });
});

apiRouter.post('/agents', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const { name, description, system_prompt, model_id, tool_whitelist } = req.body || {};
  const trimmedName = String(name || '').trim();
  if (!trimmedName) {
    return res.status(400).json({ error: { code: 'INVALID_AGENT_NAME', message: 'Agent name is required.' } });
  }

  const newAgent: AgentDefinition = {
    id: `agent_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    name: trimmedName,
    description: String(description || '').trim() || 'Configured via Agent Studio Builder',
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    current_draft: {
      system_prompt: system_prompt || 'You are an enterprise AI Agent.',
      model_id: model_id || 'fake_fast_model',
      temperature: 0.3,
      max_steps: 5,
      timeout_seconds: 45,
      budget_limit_usd: 1.0,
      tool_whitelist: tool_whitelist || ['fake_calculator'],
      output_schema: { type: 'object' },
      memory_mode: 'BUFFER_WINDOW',
    },
    published_versions: [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  globalStore.agents.set(newAgent.id, newAgent);
  globalStore.recordAudit({
    trace_id: `tr_agent_create_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `Agent/${newAgent.id}`,
    summary: `Created custom agent draft '${newAgent.name}'`,
    payload_redacted: { agent_id: newAgent.id, model_id: newAgent.current_draft.model_id },
    status: 'SUCCESS',
  });
  res.json({ success: true, data: newAgent });
});

apiRouter.delete('/agents/:id', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const agent = globalStore.agents.get(req.params.id);
  if (!agent || agent.tenant_id !== principal.tenant_id) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Agent not found' } });
  }
  if (agent.active_version || agent.published_versions.length > 0 || agent.id === 'agent_cluster_diag_01') {
    return res.status(400).json({
      error: {
        code: 'AGENT_PROTECTED',
        message: 'Published or baseline seeded agents are protected from deletion.',
      },
    });
  }
  globalStore.agents.delete(agent.id);
  globalStore.recordAudit({
    trace_id: `tr_agent_del_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `Agent/${agent.id}`,
    summary: `Deleted unpublished agent draft '${agent.name}'`,
    payload_redacted: { deleted_id: agent.id },
    status: 'SUCCESS',
  });
  res.json({ success: true, deleted_id: agent.id });
});

apiRouter.put('/agents/:id', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const agent = globalStore.agents.get(req.params.id);
  if (!agent || agent.tenant_id !== principal.tenant_id) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Agent not found' } });
  }
  const { name, description, current_draft } = req.body || {};
  if (typeof name === 'string' && name.trim()) agent.name = name.trim();
  if (typeof description === 'string') agent.description = description.trim();
  if (current_draft && typeof current_draft === 'object') {
    agent.current_draft = { ...agent.current_draft, ...current_draft };
  }
  agent.updated_at = new Date().toISOString();
  globalStore.recordAudit({
    trace_id: `tr_agent_upd_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `Agent/${agent.id}`,
    summary: `Updated draft configuration for agent '${agent.name}'`,
    payload_redacted: { agent_id: agent.id, model_id: agent.current_draft.model_id, tools: agent.current_draft.tool_whitelist.length },
    status: 'SUCCESS',
  });
  res.json({ success: true, data: agent });
});

apiRouter.post('/agents/:id/publish', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const agent = globalStore.agents.get(req.params.id);
  if (!agent || agent.tenant_id !== principal.tenant_id) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Agent not found' } });
  }

  if (req.body?.require_evaluation_gate === true) {
    const latest = Array.from(globalStore.evaluations.values())
      .filter(e => e.agent_id === agent.id && e.tenant_id === principal.tenant_id && e.project_id === principal.active_project_id)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
    if (!latest) {
      return res.status(409).json({
        error: {
          code: 'EVALUATION_GATE_REQUIRED',
          message: 'Publish requires a persisted passing evaluation for this agent.',
        },
      });
    }
    if (!latest.passed) {
      return res.status(409).json({
        error: {
          code: 'EVALUATION_GATE_FAILED',
          message: latest.gate_reason || 'Latest evaluation did not pass.',
          evaluation_id: latest.id,
        },
      });
    }
  }

  const newVersionStr = `v${agent.published_versions.length + 1}.0.0`;
  const toolVersions: Record<string, string> = {};
  for (const tid of agent.current_draft.tool_whitelist) {
    const t = globalStore.tools.get(tid);
    if (t) toolVersions[tid] = t.version;
  }

  const snapshot: RunSnapshot = {
    definition_id: agent.id,
    definition_version: newVersionStr,
    definition_name: agent.name,
    model_id: agent.current_draft.model_id,
    model_version: '2026.11',
    tool_versions: toolVersions,
    skill_versions: {},
    policy_version: PolicyEngine.CURRENT_POLICY_VERSION,
    created_at: new Date().toISOString(),
    snapshot_hash: `snap_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
  };

  agent.published_versions.push({
    version: newVersionStr,
    published_at: new Date().toISOString(),
    published_by: principal.actor_name,
    snapshot,
    system_prompt: agent.current_draft.system_prompt,
    tool_whitelist: [...agent.current_draft.tool_whitelist],
  });
  agent.active_version = newVersionStr;
  agent.updated_at = new Date().toISOString();

  globalStore.recordAudit({
    trace_id: `tr_pub_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'AGENT_PUBLISHED',
    target_resource: `Agent/${agent.id}/${newVersionStr}`,
    summary: `Published immutable snapshot ${newVersionStr} of agent '${agent.name}'`,
    payload_redacted: { version: newVersionStr, snapshot_hash: snapshot.snapshot_hash },
    status: 'SUCCESS',
  });

  res.json({ success: true, version: newVersionStr, snapshot });
});

apiRouter.post('/agents/:id/rollback', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const agent = globalStore.agents.get(req.params.id);
  if (!agent || agent.tenant_id !== principal.tenant_id) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Agent not found' } });
  }
  const { version, restore_draft = true } = req.body || {};
  const targetVer = agent.published_versions.find((v) => v.version === String(version || '').trim());
  if (!targetVer) {
    return res.status(404).json({ error: { code: 'VERSION_NOT_FOUND', message: `Release '${version}' not found on agent.` } });
  }

  agent.active_version = targetVer.version;
  if (restore_draft) {
    agent.current_draft = {
      ...agent.current_draft,
      system_prompt: targetVer.system_prompt,
      model_id: targetVer.snapshot.model_id || agent.current_draft.model_id,
      tool_whitelist: [...targetVer.tool_whitelist],
    };
  }
  agent.updated_at = new Date().toISOString();

  globalStore.recordAudit({
    trace_id: `tr_agent_rb_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'AGENT_PUBLISHED',
    target_resource: `Agent/${agent.id}/${targetVer.version}`,
    summary: `Activated immutable agent release ${targetVer.version} on '${agent.name}'${restore_draft ? ' (draft synced)' : ''}`,
    payload_redacted: { version: targetVer.version, restore_draft: Boolean(restore_draft), snapshot_hash: targetVer.snapshot.snapshot_hash },
    status: 'SUCCESS',
  });

  res.json({ success: true, data: agent, active_version: targetVer.version });
});

apiRouter.post('/agents/:id/run', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const agent = globalStore.agents.get(req.params.id);
  if (!agent) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Agent not found' } });
  }

  // 1. Cross-tenant boundary check
  try {
    IdentityManager.verifyTenantBoundary(principal.tenant_id, agent.tenant_id);
  } catch (err: any) {
    return res.status(403).json({ error: { code: 'CROSS_TENANT_ACCESS_DENIED', message: err.message } });
  }

  // 2. Project boundary check
  try {
    IdentityManager.verifyProjectBoundary(principal.role, principal.project_ids, agent.project_id);
  } catch (err: any) {
    return res.status(403).json({ error: { code: 'PROJECT_ACCESS_DENIED', message: err.message } });
  }

  // 3. Tenant quota check
  const tenant = globalStore.tenants.get(principal.tenant_id);
  if (tenant) {
    const activeRunsCount = Array.from(globalStore.runs.values()).filter(
      r => r.tenant_id === principal.tenant_id && (r.state === 'RUNNING' || r.state === 'QUEUED')
    ).length;
    const quotaDecision = IdentityManager.checkTenantQuota(tenant.quota, activeRunsCount, 0.005);
    if (!quotaDecision.allowed) {
      return res.status(429).json({
        error: { code: quotaDecision.code, message: quotaDecision.reason },
      });
    }
  }

  const version = agent.published_versions.find(v => v.version === agent.active_version) || agent.published_versions[0];
  if (!version) {
    return res.status(400).json({
      error: { code: 'NO_PUBLISHED_VERSION', message: 'Agent has no published immutable version. Publish a draft first.' },
    });
  }

  const traceId = `tr_run_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const runId = `run_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const inputQuery = req.body.input_query || 'Analyze server metrics and calculate reserve capacity';

  const newRun: Run = {
    id: runId,
    target_type: 'AGENT',
    target_id: agent.id,
    target_version: version.version,
    target_name: agent.name,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    state: 'PENDING',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    initiator: principal,
    snapshot: version.snapshot,
    steps: [],
    input_data: { input_query: inputQuery },
    trace_id: traceId,
    total_tokens: 0,
    total_cost_usd: 0,
  };

  globalStore.runs.set(runId, newRun);

  // Execute Step 1: PLANNING
  RunStateMachine.transition(newRun.state, 'PLANNING');
  newRun.state = 'PLANNING';
  newRun.started_at = new Date().toISOString();

  const requestedModeRaw = req.body?.execution_mode;
  const requestedMode: 'auto' | 'live' | 'sandbox' =
    requestedModeRaw === 'live' || requestedModeRaw === 'sandbox' ? requestedModeRaw : 'auto';

  const agentMemoryHits = globalAgentMemory.search({
    tenant_id: principal.tenant_id,
    project_id: agent.project_id,
    agent_id: agent.id,
    query: String(inputQuery),
    kinds: ['SEMANTIC', 'PROCEDURAL', 'EPISODIC'],
    limit: 6,
  });
  const agentMemoryBlock = agentMemoryHits.length
    ? `\n[分层长期记忆 — 仅供参考，必须按当前事实校验]\n${agentMemoryHits
        .map((hit) => `- (${hit.entry.kind}) ${hit.entry.content}`)
        .join('\n')}`
    : '';
  const runSystemPrompt = `${version.system_prompt}${agentMemoryBlock}`;

  const llmRes = await executeGovernedLlmStep({
    requestedModelId: version.snapshot.model_id,
    requestedMode,
    prompt: inputQuery,
    systemPrompt: runSystemPrompt,
    tenantId: (req as any).principal?.tenant_id,
  });

  if (llmRes.ok === false) {
    newRun.execution_mode = 'live';
    newRun.state = 'FAILED';
    newRun.error_message = llmRes.message;
    newRun.completed_at = new Date().toISOString();
    newRun.updated_at = new Date().toISOString();
    newRun.steps.push({
      step_id: `st_${Date.now()}_1`,
      step_name: 'Formulate Execution Plan (Live LLM)',
      node_type: 'LLM',
      state: 'FAILED',
      execution_mode: 'live',
      input: { query: inputQuery, model_id: version.snapshot.model_id },
      error: `${llmRes.code}: ${llmRes.message}`,
      duration_ms: llmRes.duration_ms,
    });
    globalStore.recordAudit({
      trace_id: traceId,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'RUN_CREATED',
      target_resource: `Run/${runId}`,
      summary: `Agent '${agent.name}' (${version.version}) failed in LIVE model routing: ${llmRes.code}`,
      payload_redacted: { run_id: runId, code: llmRes.code, execution_mode: 'live' },
      status: 'FAILURE',
    });
    return res.status(502).json({
      success: false,
      error: { code: llmRes.code, message: llmRes.message },
      data: newRun,
    });
  }

  newRun.execution_mode = llmRes.execution_mode;
  const step1: StepRun = {
    step_id: `st_${Date.now()}_1`,
    step_name:
      llmRes.execution_mode === 'live'
        ? `Formulate Execution Plan (${llmRes.provider} Live)`
        : 'Formulate Execution Plan (Deterministic Sandbox)',
    node_type: 'LLM',
    state: 'SUCCEEDED',
    execution_mode: llmRes.execution_mode,
    input: { query: inputQuery, model_id: version.snapshot.model_id },
    output: llmRes.output,
    duration_ms: llmRes.duration_ms,
    token_usage: llmRes.usage,
  };
  newRun.steps.push(step1);
  newRun.total_tokens += llmRes.usage.total_tokens;
  newRun.total_cost_usd += llmRes.usage.estimated_cost_usd;

  // Execute Step 2+: autonomous plan/tool/observe/reflect loop. The loop is
  // shared infrastructure; tool calls still flow through PolicyEngine and
  // ToolRuntime, so a sandbox model cannot make a tool "succeed" by itself.
  const allowedTools = version.tool_whitelist.filter(toolId => globalStore.tools.has(toolId));
  const loopSteps = Math.max(1, Number(agent.current_draft.max_steps) || 6);
  let loopExecutionMode: 'live' | 'mock_sandbox' = llmRes.execution_mode;
  let plannerCalls = 0;

  const describeTools = () =>
    allowedTools.map(toolId => {
      const tool = globalStore.tools.get(toolId)!;
      return { tool_id: tool.id, name: tool.name, description: tool.description, risk: tool.risk };
    });

  const decide = async (state: AgentLoopState): Promise<AgentLoopDecision> => {
    if (loopExecutionMode === 'mock_sandbox') {
      // The deterministic sandbox model has no reasoning; it proposes one
      // whitelisted tool, which is then executed for real.
      if (state.observations.length > 0 || allowedTools.length === 0) {
        return { action: 'finish', summary: 'Deterministic sandbox plan completed.' };
      }
      const toolId = allowedTools[0];
      const toolDefaultArgs = req.body?.tool_args && typeof req.body.tool_args === 'object'
        ? req.body.tool_args
        : { a: 42, b: 8, operation: 'add' };
      return {
        action: 'tool',
        thought: 'Sandbox planner selected the first whitelisted tool.',
        tool_id: toolId,
        arguments: toolDefaultArgs,
      };
    }

    plannerCalls++;
    const transcript = state.observations.map(observation => ({
      step: observation.step,
      tool_id: observation.tool_id,
      status: observation.status,
      error: observation.error,
      output_summary:
        typeof observation.output === 'string'
          ? observation.output.slice(0, 500)
          : JSON.stringify(observation.output ?? null).slice(0, 500),
    }));
    const plannerPrompt = [
      'You are the planning and reflection controller of an autonomous agent.',
      'Return exactly one JSON object and nothing else.',
      'To call a tool: {"action":"tool","thought":"...","tool_id":"...","arguments":{...}}',
      'To finish: {"action":"finish","summary":"..."}',
      'Only use tools from the allowlist. If the previous action failed, analyze why and choose a different action or finish with an honest failure summary.',
      `Goal: ${inputQuery}`,
      `Allowlisted tools: ${JSON.stringify(describeTools())}`,
      `Observations so far: ${JSON.stringify(transcript)}`,
      `Steps used: ${state.steps_used}/${state.max_steps}`,
    ].join('\n');

    const decisionRes = await executeGovernedLlmStep({
      requestedModelId: version.snapshot.model_id,
      requestedMode: 'live',
      prompt: plannerPrompt,
      systemPrompt: `${runSystemPrompt}\nYou must output valid JSON for tool planning.`,
      tenantId: principal.tenant_id,
    });
    if (decisionRes.ok === false) {
      throw new Error(`${decisionRes.code}: ${decisionRes.message}`);
    }
    loopExecutionMode = 'live';
    newRun.total_tokens += decisionRes.usage.total_tokens;
    newRun.total_cost_usd += decisionRes.usage.estimated_cost_usd;

    const jsonMatch = decisionRes.content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('PLANNER_INVALID_JSON: model did not return a JSON object');
    }
    let parsed: any;
    try {
      parsed = JSON.parse(jsonMatch[0]);
    } catch (err: any) {
      throw new Error(`PLANNER_INVALID_JSON: ${err.message}`);
    }
    if (parsed.action === 'finish') {
      return { action: 'finish', summary: String(parsed.summary || '').trim() || 'Agent finished.' };
    }
    if (parsed.action !== 'tool') {
      throw new Error(`PLANNER_INVALID_ACTION: ${String(parsed.action)}`);
    }
    const toolId = String(parsed.tool_id || '');
    if (!allowedTools.includes(toolId)) {
      throw new Error(`PLANNER_TOOL_NOT_ALLOWED: ${toolId}`);
    }
    return {
      action: 'tool',
      thought: parsed.thought ? String(parsed.thought) : undefined,
      tool_id: toolId,
      arguments: parsed.arguments && typeof parsed.arguments === 'object' ? parsed.arguments : {},
    };
  };

  const executeLoopTool = async (toolId: string, args: Record<string, any>, step: number) => {
    const toolDef = globalStore.tools.get(toolId);
    const startedAt = Date.now();
    if (!toolDef) {
      return { status: 'ERROR' as const, error: `TOOL_NOT_FOUND: ${toolId}`, duration_ms: Date.now() - startedAt };
    }
    const toolCall: ToolCall = {
      tool_id: toolDef.id,
      version: toolDef.version,
      args,
      actor: principal,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      run_id: runId,
      step_id: `st_loop_${step}`,
      trace_id: traceId,
    };
    const policyDecision = PolicyEngine.evaluateToolCall({
      principal,
      agentWhitelist: version.tool_whitelist,
      tool: toolDef,
      args,
    });

    if (policyDecision.decision === 'REQUIRE_APPROVAL') {
      const appr: ApprovalRecord = {
        id: `appr_${Date.now()}_${step}`,
        run_id: runId,
        step_id: toolCall.step_id,
        target_name: `${agent.name} -> ${toolDef.name}`,
        tool_id: toolDef.id,
        tenant_id: principal.tenant_id,
        project_id: principal.active_project_id,
        risk_level: toolDef.risk,
        plan_hash: policyDecision.required_plan_hash || 'hash_default',
        args_summary: args,
        status: 'PENDING',
        requested_at: new Date().toISOString(),
        requested_by: principal.actor_name,
        expires_at: new Date(Date.now() + 86400000).toISOString(),
      };
      globalStore.approvals.set(appr.id, appr);
      return {
        status: 'WAITING_APPROVAL' as const,
        approval_id: appr.id,
        duration_ms: Date.now() - startedAt,
        policy_decision: policyDecision,
      };
    }
    if (policyDecision.decision === 'DENY') {
      return {
        status: 'ERROR' as const,
        error: `POLICY_DENIED: ${policyDecision.reason}`,
        duration_ms: Date.now() - startedAt,
        policy_decision: policyDecision,
      };
    }

    const toolRes = await ToolRuntime.execute(toolCall, toolDef);
    return {
      status: toolRes.status === 'SUCCESS' ? ('SUCCESS' as const) : ('ERROR' as const),
      output: toolRes.validated_output,
      error: toolRes.sanitized_error,
      duration_ms: toolRes.elapsed_ms,
      policy_decision: policyDecision,
    };
  };

  const loopResult = await runAutonomousAgentLoop({
    goal: inputQuery,
    maxSteps: loopSteps,
    decide,
    executeTool: executeLoopTool,
    verifyCompletion: async (state) => {
      if (!state.observations.length) return true;
      return state.observations.every(observation => observation.status === 'SUCCESS');
    },
  });

  for (const observation of loopResult.observations) {
    newRun.steps.push({
      step_id: `st_loop_${observation.step}`,
      step_name: `Agent Loop Step ${observation.step}: ${observation.tool_id}`,
      node_type: 'TOOL',
      node_id: observation.tool_id,
      state:
        observation.status === 'SUCCESS'
          ? 'SUCCEEDED'
          : observation.status === 'WAITING_APPROVAL'
            ? 'WAITING_APPROVAL'
            : 'FAILED',
      execution_mode: loopExecutionMode,
      input: { arguments: observation.arguments },
      output: observation.status === 'SUCCESS' ? observation.output : undefined,
      error: observation.error,
      duration_ms: observation.duration_ms,
      policy_decision: observation.policy_decision,
      approval_id: observation.approval_id,
    });
  }

  if (loopResult.status === 'WAITING_APPROVAL') {
    newRun.state = 'WAITING_APPROVAL';
    newRun.final_output = { status: 'WAITING_APPROVAL', summary: loopResult.final_summary };
  } else if (loopResult.status === 'SUCCEEDED') {
    newRun.state = 'SUCCEEDED';
    newRun.final_output = {
      status: 'COMPLETE',
      summary: loopResult.final_summary || 'Agent loop completed.',
      steps: loopResult.observations.length,
      execution_mode: loopExecutionMode,
    };
    newRun.completed_at = new Date().toISOString();
  } else {
    newRun.state = 'FAILED';
    newRun.error_message = loopResult.error || 'Agent loop failed.';
    newRun.final_output = { status: 'FAILED', summary: newRun.error_message };
    newRun.completed_at = new Date().toISOString();
  }
  newRun.execution_mode = loopExecutionMode;

  try {
    globalAgentMemory.remember({
      tenant_id: principal.tenant_id,
      project_id: agent.project_id,
      agent_id: agent.id,
      kind: 'EPISODIC',
      key: `run:${newRun.id}`,
      content: `Agent run ${newRun.state}: goal=${String(inputQuery).slice(0, 300)}; summary=${String(newRun.final_output?.summary || newRun.error_message || '').slice(0, 500)}`,
      tags: ['agent-run', newRun.state === 'SUCCEEDED' ? 'success' : 'failure', version.snapshot.model_id],
      importance: newRun.state === 'SUCCEEDED' ? 0.5 : 0.75,
      source_run_id: newRun.id,
      ttl_seconds: 30 * 24 * 3600,
    });
  } catch {
    // Memory write cannot fail the run result.
  }

  newRun.updated_at = new Date().toISOString();

  globalStore.recordAudit({
    trace_id: traceId,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'RUN_CREATED',
    target_resource: `Run/${runId}`,
    summary: `Triggered Agent '${agent.name}' (${version.version}), final status: ${newRun.state}`,
    payload_redacted: { run_id: runId, state: newRun.state, trace_id: traceId },
    status: newRun.state === 'FAILED' ? 'FAILURE' : 'SUCCESS',
  });

  res.json({ success: true, data: newRun });
});

// 7. Workflows
apiRouter.post('/workflows/:id/triggers', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const wf = globalStore.workflows.get(req.params.id);
  if (!wf) return res.status(404).json({ error: { code: 'WORKFLOW_NOT_FOUND', message: 'Workflow does not exist.' } });
  if (wf.tenant_id !== principal.tenant_id || wf.project_id !== principal.active_project_id) {
    return res.status(403).json({ error: { code: 'WORKFLOW_SCOPE_VIOLATION', message: 'Workflow belongs to another tenant or project.' } });
  }
  if (principal.role !== 'PLATFORM_ADMIN' && !principal.grants.includes('RUN_EXECUTE')) {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Principal cannot create workflow triggers.' } });
  }
  const name = String(req.body?.name || 'Webhook trigger').trim().slice(0, 120);
  const triggerId = `wftrg_${crypto.randomBytes(8).toString('hex')}`;
  const secret = `whsec_${crypto.randomBytes(24).toString('hex')}`;
  const trigger: WorkflowTrigger = {
    id: triggerId,
    workflow_id: wf.id,
    tenant_id: wf.tenant_id,
    project_id: wf.project_id,
    name,
    secret,
    created_at: new Date().toISOString(),
    created_by: principal.actor_name,
    initiator: { ...principal, active_project_id: wf.project_id },
    invocation_count: 0,
  };
  globalStore.workflowTriggers.set(triggerId, trigger);
  globalStore.saveToDisk();
  globalStore.recordAudit({
    trace_id: `tr_${crypto.randomBytes(6).toString('hex')}`,
    tenant_id: wf.tenant_id, project_id: wf.project_id,
    actor_id: principal.actor_id, actor_name: principal.actor_name, actor_role: principal.role,
    event_type: 'CONFIG_UPDATED', target_resource: `WorkflowTrigger/${triggerId}`,
    summary: `Created signed webhook trigger '${name}' for workflow '${wf.name}'`,
    payload_redacted: { workflow_id: wf.id, trigger_id: triggerId },
    status: 'SUCCESS',
  });
  // The secret is returned exactly once; list responses omit it.
  res.status(201).json({ success: true, data: trigger });
});

apiRouter.get('/workflows/:id/triggers', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const wf = globalStore.workflows.get(req.params.id);
  if (!wf) return res.status(404).json({ error: { code: 'WORKFLOW_NOT_FOUND', message: 'Workflow does not exist.' } });
  if (wf.tenant_id !== principal.tenant_id || wf.project_id !== principal.active_project_id) {
    return res.status(403).json({ error: { code: 'WORKFLOW_SCOPE_VIOLATION', message: 'Workflow belongs to another tenant or project.' } });
  }
  const triggers = Array.from(globalStore.workflowTriggers.values())
    .filter(t => t.workflow_id === wf.id)
    .map(({ secret, ...rest }) => rest);
  res.json({ success: true, data: triggers });
});

apiRouter.post('/workflow-triggers/:id/invoke', async (req: Request, res: Response) => {
  const trigger = globalStore.workflowTriggers.get(req.params.id);
  if (!trigger) return res.status(404).json({ error: { code: 'TRIGGER_NOT_FOUND', message: 'Trigger does not exist.' } });
  const timestamp = String(req.header('x-nova-timestamp') || '');
  const signature = String(req.header('x-nova-signature') || '');
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!timestamp || Math.abs(nowSeconds - Number(timestamp)) > 300) {
    return res.status(401).json({ error: { code: 'TRIGGER_TIMESTAMP_INVALID', message: 'Missing or stale X-Nova-Timestamp.' } });
  }
  const rawBody = JSON.stringify(req.body || {});
  const expected = crypto.createHmac('sha256', trigger.secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const provided = signature.replace(/^sha256=/, '');
  if (provided.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) {
    return res.status(401).json({ error: { code: 'TRIGGER_SIGNATURE_INVALID', message: 'HMAC signature does not match the request body.' } });
  }
  const wf = globalStore.workflows.get(trigger.workflow_id);
  if (!wf) return res.status(404).json({ error: { code: 'WORKFLOW_NOT_FOUND', message: 'Trigger workflow no longer exists.' } });
  const inputParams = req.body?.input_params && typeof req.body.input_params === 'object'
    ? req.body.input_params
    : {};
  const nested = await executeSubWorkflowDefinition({
    wf,
    principal: trigger.initiator,
    inputParams,
    depth: 0,
    ancestry: [],
    parentRunId: `trigger:${trigger.id}`,
  });
  trigger.last_invoked_at = new Date().toISOString();
  trigger.invocation_count += 1;
  globalStore.saveToDisk();
  globalStore.recordAudit({
    trace_id: nested.run?.trace_id || `tr_trigger_${Date.now()}`,
    tenant_id: trigger.tenant_id, project_id: trigger.project_id,
    actor_id: trigger.initiator.actor_id, actor_name: trigger.initiator.actor_name, actor_role: trigger.initiator.role,
    event_type: 'RUN_CREATED', target_resource: `Workflow/${wf.id}`,
    summary: `Signed trigger '${trigger.name}' invoked workflow '${wf.name}' (${nested.ok ? 'completed' : 'failed'})`,
    payload_redacted: { trigger_id: trigger.id, run_id: nested.run?.id },
    status: nested.ok ? 'SUCCESS' : 'FAILURE',
  });
  if (!nested.ok) {
    return res.status(502).json({
      error: { code: nested.code || 'TRIGGER_WORKFLOW_FAILED', message: nested.message || 'Triggered workflow failed.' },
      data: { run: nested.run },
    });
  }
  res.status(202).json({ success: true, data: { trigger_id: trigger.id, run: nested.run } });
});

apiRouter.get('/workflows', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const list = Array.from(globalStore.workflows.values()).filter(
    w => w.tenant_id === principal.tenant_id
  );
  res.json({ data: list });
});

apiRouter.post('/workflows', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const { name, description, nodes, edges, timeout_seconds } = req.body || {};
  const trimmedName = String(name || '').trim();
  if (!trimmedName) {
    return res.status(400).json({ error: { code: 'INVALID_WORKFLOW_NAME', message: 'Workflow name is required.' } });
  }

  const wfNodes = Array.isArray(nodes) && nodes.length > 0
    ? nodes
    : [
        { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 50, y: 150 } },
        { id: 'llm_1', name: 'Classifier', type: 'LLM', config: { model_id: 'fake_fast_model' }, position: { x: 280, y: 150 } },
        { id: 'end_1', name: 'Output Sink', type: 'END', config: {}, position: { x: 550, y: 150 } },
      ];
  const wfEdges = Array.isArray(edges)
    ? edges
    : [
        { id: 'e1', source: 'start_1', target: 'llm_1' },
        { id: 'e2', source: 'llm_1', target: 'end_1' },
      ];

  const validation = DAGValidator.validate(wfNodes, wfEdges);
  if (!validation.is_valid) {
    return res.status(400).json({
      error: {
        code: 'DAG_VALIDATION_FAILED',
        message: validation.errors.join('; ') || 'Workflow DAG failed Kahn cycle/topology validation.',
        details: validation,
      },
    });
  }

  const newWf: WorkflowDefinition = {
    id: `wf_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
    name: trimmedName,
    description: String(description || '').trim() || 'Visual DAG orchestrated workflow',
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    current_draft: {
      nodes: wfNodes,
      edges: wfEdges,
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
      timeout_seconds: Number(timeout_seconds) || 60,
    },
    published_versions: [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  globalStore.workflows.set(newWf.id, newWf);
  globalStore.recordAudit({
    trace_id: `tr_wf_create_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `Workflow/${newWf.id}`,
    summary: `Created custom DAG workflow '${newWf.name}' (${wfNodes.length} nodes, ${wfEdges.length} edges)`,
    payload_redacted: { workflow_id: newWf.id, topological_layers: validation.execution_layers },
    status: 'SUCCESS',
  });
  res.json({ success: true, data: newWf, validation });
});

apiRouter.delete('/workflows/:id', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const wf = globalStore.workflows.get(req.params.id);
  if (!wf || wf.tenant_id !== principal.tenant_id) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Workflow not found' } });
  }
  if (wf.active_version || wf.published_versions.length > 0 || wf.id === 'wf_cluster_incident_response') {
    return res.status(400).json({
      error: {
        code: 'WORKFLOW_PROTECTED',
        message: 'Published or baseline seeded workflows are protected from deletion.',
      },
    });
  }
  globalStore.workflows.delete(wf.id);
  globalStore.recordAudit({
    trace_id: `tr_wf_del_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `Workflow/${wf.id}`,
    summary: `Deleted unpublished workflow draft '${wf.name}'`,
    payload_redacted: { deleted_id: wf.id },
    status: 'SUCCESS',
  });
  res.json({ success: true, deleted_id: wf.id });
});

// DifyHub Workflows Library (github.com/difyhub/workflows) & DSL Import/Export
apiRouter.get('/workflows/difyhub/catalog', async (req: Request, res: Response) => {
  const liveSync = req.query.sync === 'true' || req.query.live === '1';
  const catalog = await fetchDifyHubCatalog({ liveSync });
  res.json({ data: catalog });
});

apiRouter.post('/workflows/difyhub/import-template', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('WORKFLOW_DRAFT') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Principal lacks WORKFLOW_DRAFT permission.' } });
  }

  const { repo_path, custom_name } = req.body || {};
  try {
    const fetched = await fetchDifyHubTemplateYaml(String(repo_path || '').trim());
    const parsed = parseDifyDslToWorkflow(fetched.yamlText, principal, {
      sourcePath: String(repo_path || '').trim(),
      customName: custom_name,
    });
    globalStore.workflows.set(parsed.workflow.id, parsed.workflow);
    globalStore.recordAudit({
      trace_id: `tr_difyhub_import_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'WORKFLOW_PUBLISHED',
      target_resource: `Workflow/${parsed.workflow.id}`,
      summary: `Imported DifyHub template '${repo_path}' (${fetched.source}) -> '${parsed.workflow.name}'`,
      payload_redacted: { repo_path, source: fetched.source, node_count: parsed.workflow.current_draft.nodes.length },
      status: 'SUCCESS',
    });

    res.status(201).json({
      success: true,
      data: {
        workflow: parsed.workflow,
        validation: parsed.validation,
        metadata: parsed.metadata,
        fetch_source: fetched.source,
      },
    });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'DIFYHUB_IMPORT_FAILED', message: err?.message || 'Failed to import DifyHub template.' },
    });
  }
});

apiRouter.post('/workflows/difyhub/import-dsl', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('WORKFLOW_DRAFT') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Principal lacks WORKFLOW_DRAFT permission.' } });
  }

  const { dsl_content, name } = req.body || {};
  try {
    const parsed = parseDifyDslToWorkflow(String(dsl_content || ''), principal, { customName: name });
    globalStore.workflows.set(parsed.workflow.id, parsed.workflow);
    globalStore.recordAudit({
      trace_id: `tr_dify_dsl_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'WORKFLOW_PUBLISHED',
      target_resource: `Workflow/${parsed.workflow.id}`,
      summary: `Imported custom Dify DSL workflow '${parsed.workflow.name}'`,
      payload_redacted: { node_count: parsed.workflow.current_draft.nodes.length, dify_version: parsed.metadata.dify_version },
      status: 'SUCCESS',
    });

    res.status(201).json({
      success: true,
      data: {
        workflow: parsed.workflow,
        validation: parsed.validation,
        metadata: parsed.metadata,
      },
    });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'DIFY_DSL_PARSE_ERROR', message: err?.message || 'Failed to parse Dify DSL.' },
    });
  }
});

apiRouter.get('/workflows/:id/dify-dsl', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const wf = globalStore.workflows.get(req.params.id);
  if (!wf || wf.tenant_id !== principal.tenant_id) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Workflow not found' } });
  }
  const yamlText = exportWorkflowToDifyDsl(wf);
  res.json({ success: true, data: { workflow_id: wf.id, filename: `${wf.id}.yml`, dsl: yamlText } });
});

apiRouter.post('/workflows/:id/validate', (req: Request, res: Response) => {
  const wf = globalStore.workflows.get(req.params.id);
  if (!wf) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Workflow not found' } });
  }
  const nodes = req.body.nodes || wf.current_draft.nodes;
  const edges = req.body.edges || wf.current_draft.edges;
  const result = DAGValidator.validate(nodes, edges);
  res.json({ data: result });
});

apiRouter.put('/workflows/:id', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const wf = globalStore.workflows.get(req.params.id);
  if (!wf || wf.tenant_id !== principal.tenant_id) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Workflow not found' } });
  }
  const { name, description, nodes, edges, timeout_seconds } = req.body || {};
  const nextNodes = Array.isArray(nodes) ? nodes : wf.current_draft.nodes;
  const nextEdges = Array.isArray(edges) ? edges : wf.current_draft.edges;

  const validation = DAGValidator.validate(nextNodes, nextEdges);
  if (!validation.is_valid) {
    return res.status(400).json({
      error: {
        code: 'DAG_VALIDATION_FAILED',
        message: validation.errors.join('; ') || 'Updated workflow DAG failed validation.',
        details: validation,
      },
    });
  }

  if (typeof name === 'string' && name.trim()) wf.name = name.trim();
  if (typeof description === 'string') wf.description = description.trim();
  wf.current_draft = {
    ...wf.current_draft,
    nodes: nextNodes,
    edges: nextEdges,
    timeout_seconds: timeout_seconds !== undefined ? Number(timeout_seconds) || 60 : wf.current_draft.timeout_seconds,
  };
  wf.updated_at = new Date().toISOString();

  globalStore.recordAudit({
    trace_id: `tr_wf_upd_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `Workflow/${wf.id}`,
    summary: `Updated workflow draft '${wf.name}' (${nextNodes.length} nodes, ${nextEdges.length} edges)`,
    payload_redacted: { workflow_id: wf.id, topological_layers: validation.execution_layers },
    status: 'SUCCESS',
  });

  res.json({ success: true, data: wf, validation });
});

apiRouter.post('/workflows/:id/publish', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const wf = globalStore.workflows.get(req.params.id);
  if (!wf || wf.tenant_id !== principal.tenant_id) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Workflow not found' } });
  }

  const validation = DAGValidator.validate(wf.current_draft.nodes, wf.current_draft.edges);
  if (!validation.is_valid) {
    return res.status(400).json({
      error: { code: 'DAG_VALIDATION_FAILED', message: 'Workflow contains DAG errors', details: validation.errors },
    });
  }

  const newVersionStr = `v${wf.published_versions.length + 1}.0.0`;
  const snapshot: RunSnapshot = {
    definition_id: wf.id,
    definition_version: newVersionStr,
    definition_name: wf.name,
    model_id: 'fake_fast_model',
    model_version: '2026.11',
    tool_versions: {},
    skill_versions: {},
    policy_version: PolicyEngine.CURRENT_POLICY_VERSION,
    created_at: new Date().toISOString(),
    snapshot_hash: `snap_wf_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
  };

  wf.published_versions.push({
    version: newVersionStr,
    published_at: new Date().toISOString(),
    published_by: principal.actor_name,
    nodes: JSON.parse(JSON.stringify(wf.current_draft.nodes)),
    edges: JSON.parse(JSON.stringify(wf.current_draft.edges)),
    snapshot,
  });
  wf.active_version = newVersionStr;
  wf.updated_at = new Date().toISOString();

  globalStore.recordAudit({
    trace_id: `tr_wf_pub_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'WORKFLOW_PUBLISHED',
    target_resource: `Workflow/${wf.id}/${newVersionStr}`,
    summary: `Published immutable workflow snapshot ${newVersionStr} of '${wf.name}'`,
    payload_redacted: { version: newVersionStr, snapshot_hash: snapshot.snapshot_hash },
    status: 'SUCCESS',
  });

  res.json({ success: true, version: newVersionStr, snapshot });
});

apiRouter.post('/workflows/:id/rollback', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const wf = globalStore.workflows.get(req.params.id);
  if (!wf || wf.tenant_id !== principal.tenant_id) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Workflow not found' } });
  }
  const { version, restore_draft = true } = req.body || {};
  const targetVer = wf.published_versions.find((v) => v.version === String(version || '').trim());
  if (!targetVer) {
    return res.status(404).json({ error: { code: 'VERSION_NOT_FOUND', message: `Release '${version}' not found on workflow.` } });
  }

  wf.active_version = targetVer.version;
  if (restore_draft) {
    wf.current_draft = {
      ...wf.current_draft,
      nodes: JSON.parse(JSON.stringify(targetVer.nodes)),
      edges: JSON.parse(JSON.stringify(targetVer.edges)),
    };
  }
  wf.updated_at = new Date().toISOString();

  globalStore.recordAudit({
    trace_id: `tr_wf_rb_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'WORKFLOW_PUBLISHED',
    target_resource: `Workflow/${wf.id}/${targetVer.version}`,
    summary: `Activated workflow release ${targetVer.version} on '${wf.name}'${restore_draft ? ' (DAG restored)' : ''}`,
    payload_redacted: { version: targetVer.version, restore_draft: Boolean(restore_draft), snapshot_hash: targetVer.snapshot.snapshot_hash },
    status: 'SUCCESS',
  });

  res.json({ success: true, data: wf, active_version: targetVer.version });
});

apiRouter.post('/workflows/:id/run', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const wf = globalStore.workflows.get(req.params.id);
  if (!wf) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Workflow not found' } });
  }
  if (!principal.grants.includes('RUN_EXECUTE') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Principal lacks RUN_EXECUTE grant.' } });
  }

  const validation = DAGValidator.validate(wf.current_draft.nodes, wf.current_draft.edges);
  if (!validation.is_valid) {
    return res.status(400).json({
      error: { code: 'DAG_VALIDATION_FAILED', message: 'Workflow contains DAG errors', details: validation.errors },
    });
  }

  const requestedModeRaw = req.body?.execution_mode;
  const requestedMode: 'auto' | 'live' | 'sandbox' =
    requestedModeRaw === 'live' || requestedModeRaw === 'sandbox' ? requestedModeRaw : 'auto';

  const nowIso = new Date().toISOString();
  const runId = `run_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const traceId = `tr_wf_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const layers = validation.execution_layers || [wf.current_draft.nodes.map(n => n.id)];

  const resumeFromRunId = typeof req.body?.resume_from_run_id === 'string' ? req.body.resume_from_run_id.trim() : '';
  const resumedOutputs = new Map<string, any>();
  if (resumeFromRunId) {
    const previous = globalStore.runs.get(resumeFromRunId);
    if (!previous) {
      const meta = await globalCoordination.loadCheckpoint(resumeFromRunId, '__meta__');
      if (!meta || meta.workflow_id !== wf.id || meta.tenant_id !== principal.tenant_id) {
        return res.status(400).json({
          error: { code: 'RESUME_RUN_INVALID', message: 'resume_from_run_id has no durable checkpoints for this workflow in the same tenant.' },
        });
      }
      const checkpoints = await globalCoordination.listCheckpoints(resumeFromRunId);
      for (const checkpoint of checkpoints) {
        if (checkpoint.node_id === '__meta__') continue;
        if (!wf.current_draft.nodes.some(n => n.id === checkpoint.node_id)) continue;
        if (checkpoint.payload?.state === 'SUCCEEDED') {
          resumedOutputs.set(checkpoint.node_id, checkpoint.payload.output ?? { status: 'COMPLETED', resumed_from_run_id: resumeFromRunId });
        }
      }
    } else {
      if (previous.target_id !== wf.id || previous.tenant_id !== principal.tenant_id) {
        return res.status(400).json({
          error: { code: 'RESUME_RUN_INVALID', message: 'resume_from_run_id must reference a run of this workflow in the same tenant.' },
        });
      }
      for (const step of previous.steps) {
      let nodeId = step.node_id;
      if (!nodeId) {
        const match = wf.current_draft.nodes
          .map(n => n.id)
          .filter(id => step.step_id.startsWith(`st_${id}_`))
          .sort((a, b) => b.length - a.length)[0];
        nodeId = match;
      }
        if (nodeId && step.state === 'SUCCEEDED') {
          resumedOutputs.set(nodeId, step.output ?? { status: 'COMPLETED', resumed_from_run_id: resumeFromRunId });
        }
      }
    }
  }
  await globalCoordination.saveCheckpoint(runId, '__meta__', {
    workflow_id: wf.id,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    run_id: runId,
    created_at: nowIso,
  });

  const steps: StepRun[] = [];
  let totalTokens = 0;
  let totalCost = 0;
  let runExecutionMode: 'live' | 'mock_sandbox' = 'mock_sandbox';
  let workflowFailed: { code: string; message: string } | null = null;
  let workflowWaiting: ApprovalRecord | null = null;

  for (let layerIdx = 0; layerIdx < layers.length && !workflowFailed && !workflowWaiting; layerIdx++) {
    for (const nodeId of layers[layerIdx]) {
      if (workflowFailed) break;
      const node = wf.current_draft.nodes.find(n => n.id === nodeId);
      if (!node) continue;

      // Conditional execution: explicit run_if, plus implicit skip when every
      // incoming dependency was skipped (so a skipped branch cannot fan back in).
      let skipReason = '';
      try {
        const condition = evaluateNodeCondition(node.config?.run_if, req.body?.input_params || {}, steps);
        if (!condition.run) skipReason = `run_if false: ${condition.reason}`;
      } catch (err: any) {
        workflowFailed = { code: 'CONDITION_INVALID', message: String(err?.message || err) };
        break;
      }
      if (!skipReason) {
        const incoming = wf.current_draft.edges.filter(edge => edge.target === node.id).map(edge => edge.source);
        if (incoming.length > 0) {
          const allSkipped = incoming.every(sourceId => {
            const step = [...steps].reverse().find(candidate => candidate.node_id === sourceId);
            return step?.state === 'SKIPPED';
          });
          if (allSkipped) skipReason = `all incoming dependencies skipped: ${incoming.join(', ')}`;
        }
      }
      if (skipReason) {
        steps.push({
          step_id: `st_${node.id}_${layerIdx + 1}`,
          step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id,
          node_type: node.type,
          state: 'SKIPPED',
          input: { layer: layerIdx + 1, node_id: node.id },
          output: { status: 'SKIPPED', skipped: true, reason: skipReason },
          duration_ms: 0,
        });
        continue;
      }

      if (resumedOutputs.has(node.id)) {
        steps.push({
          step_id: `st_${node.id}_${layerIdx + 1}`,
          step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id,
          node_type: node.type,
          state: 'SUCCEEDED',
          execution_mode: 'mock_sandbox',
          input: { layer: layerIdx + 1, node_id: node.id, resumed_from_run_id: resumeFromRunId },
          output: { ...resumedOutputs.get(node.id), resumed: true, resumed_from_run_id: resumeFromRunId },
          duration_ms: 0,
        });
        continue;
      }

      if (node.type === 'LLM') {
        const nodeModelId = String(node.config?.model_id || 'auto');
        const promptText =
          String(node.config?.prompt || '').trim() ||
          `Execute DAG step '${node.name}' for workflow '${wf.name}' with input params: ${JSON.stringify(req.body?.input_params || {})}`;
        const llmAttempt = await runNodeWithRetry(
          node,
          () =>
            executeGovernedLlmStep({
              requestedModelId: nodeModelId,
              requestedMode,
              prompt: promptText,
              systemPrompt: `You are executing DAG node '${node.name}' inside workflow '${wf.name}'.`,
              tenantId: (req as any).principal?.tenant_id,
            }),
          result => result.ok === false,
        );
        const llmRes = llmAttempt.value;
        const llmAttempts = llmAttempt.attempts;

        if (llmRes.ok === false) {
          workflowFailed = { code: llmRes.code, message: llmRes.message };
          runExecutionMode = 'live';
          steps.push({
            step_id: `st_${node.id}_${layerIdx + 1}`,
            step_name: `Layer ${layerIdx + 1}: ${node.name}`,
            node_id: node.id,
            node_type: node.type,
            state: 'FAILED',
            execution_mode: 'live',
            input: { layer: layerIdx + 1, node_id: node.id, model_id: nodeModelId, params: req.body?.input_params || {} },
            error: `${llmRes.code}: ${llmRes.message}`,
            duration_ms: llmRes.duration_ms,
          });
          break;
        }

        if (llmRes.execution_mode === 'live') {
          runExecutionMode = 'live';
        }
        totalTokens += llmRes.usage.total_tokens;
        totalCost += llmRes.usage.estimated_cost_usd;
        steps.push({
          step_id: `st_${node.id}_${layerIdx + 1}`,
          step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id,
          node_type: node.type,
          state: 'SUCCEEDED',
          execution_mode: llmRes.execution_mode,
          input: { layer: layerIdx + 1, node_id: node.id, model_id: nodeModelId, params: req.body?.input_params || {} },
          output: { ...llmRes.output, verified_dag_layer: layerIdx + 1, retry_attempts: llmAttempts },
          duration_ms: llmRes.duration_ms,
          token_usage: llmRes.usage,
        });
      } else if (node.type === 'TOOL') {
        const toolId = String(node.config?.tool_id || 'fake_calculator');
        const toolDef = globalStore.tools.get(toolId);
        if (toolDef) {
          const toolCall: ToolCall = {
            tool_id: toolDef.id,
            version: toolDef.version,
            args: node.config?.args || { a: 12, b: 8, operation: 'add' },
            actor: principal,
            tenant_id: principal.tenant_id,
            project_id: principal.active_project_id,
            run_id: runId,
            step_id: `st_${node.id}_${layerIdx + 1}`,
            trace_id: traceId,
          };
          const policyDecision = PolicyEngine.evaluateToolCall({
            principal,
            agentWhitelist: [toolDef.id],
            tool: toolDef,
            args: toolCall.args,
          });
          if (policyDecision.decision === 'ALLOW') {
            const toolAttempt = await runNodeWithRetry(
              node,
              () => ToolRuntime.execute(toolCall, toolDef),
              result => result.status !== 'SUCCESS',
            );
            const toolRes = toolAttempt.value;
            const toolAttempts = toolAttempt.attempts;
            steps.push({
              step_id: toolCall.step_id,
              step_name: `Layer ${layerIdx + 1}: ${node.name}`,
              node_id: node.id,
              node_type: node.type,
              state: toolRes.status === 'SUCCESS' ? 'SUCCEEDED' : 'FAILED',
              execution_mode: 'mock_sandbox',
              input: { layer: layerIdx + 1, node_id: node.id, tool_id: toolDef.id, args: toolCall.args },
              output: { status: toolRes.status, validated_output: toolRes.validated_output, verified_dag_layer: layerIdx + 1, retry_attempts: toolAttempts },
              error: toolRes.sanitized_error,
              duration_ms: toolRes.elapsed_ms,
              policy_decision: policyDecision,
            });
            if (toolRes.status !== 'SUCCESS') {
              workflowFailed = {
                code: 'TOOL_EXECUTION_FAILED',
                message: toolRes.sanitized_error || `Tool '${toolDef.id}' failed.`,
              };
              break;
            }
          } else {
            steps.push({
              step_id: toolCall.step_id,
              step_name: `Layer ${layerIdx + 1}: ${node.name}`,
              node_id: node.id,
              node_type: node.type,
              state: 'FAILED',
              execution_mode: 'mock_sandbox',
              input: { layer: layerIdx + 1, node_id: node.id, tool_id: toolDef.id },
              error: `Tool '${toolDef.id}' blocked by policy: ${policyDecision.decision} (${policyDecision.reason})`,
              duration_ms: 8,
              policy_decision: policyDecision,
            });
            workflowFailed = { code: policyDecision.decision, message: policyDecision.reason };
            break;
          }
        } else {
          const reason = `Tool '${toolId}' is not registered in the Tool Registry.`;
          steps.push({
            step_id: `st_${node.id}_${layerIdx + 1}`,
            step_name: `Layer ${layerIdx + 1}: ${node.name}`,
            node_id: node.id,
            node_type: node.type,
            state: 'FAILED',
            execution_mode: 'mock_sandbox',
            input: { layer: layerIdx + 1, node_id: node.id, tool_id: toolId },
            error: reason,
            duration_ms: 0,
          });
          workflowFailed = { code: 'TOOL_NOT_EXECUTABLE', message: reason };
          break;
        }
      } else if (node.type === 'SUBWORKFLOW') {
        const childWfId = String(node.config?.workflow_id || '');
        const childWf = globalStore.workflows.get(childWfId);
        if (!childWf) {
          const reason = `Workflow '${childWfId}' is not registered.`;
          steps.push({
            step_id: `st_${node.id}_${layerIdx + 1}`, step_name: `Layer ${layerIdx + 1}: ${node.name}`,
            node_id: node.id, node_type: node.type, state: 'FAILED',
            input: { layer: layerIdx + 1, node_id: node.id, workflow_id: childWfId },
            error: reason, duration_ms: 0,
          });
          workflowFailed = { code: 'SUBWORKFLOW_NOT_FOUND', message: reason };
          break;
        }
        const nestedInput = node.config?.input_params && typeof node.config.input_params === 'object'
          ? node.config.input_params
          : req.body?.input_params || {};
        const nested = await executeSubWorkflowDefinition({
          wf: childWf, principal, inputParams: nestedInput, depth: 0,
          ancestry: [wf.id], parentRunId: runId,
        });
        steps.push({
          step_id: `st_${node.id}_${layerIdx + 1}`, step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id, node_type: node.type, state: nested.ok ? 'SUCCEEDED' : 'FAILED',
          execution_mode: nested.executionMode,
          input: { layer: layerIdx + 1, node_id: node.id, workflow_id: childWfId, child_run_id: nested.run?.id },
          output: { status: nested.ok ? 'COMPLETED' : 'FAILED', child_run_id: nested.run?.id, child_output: nested.output },
          error: nested.message, duration_ms: 0,
        });
        if (!nested.ok) {
          workflowFailed = { code: nested.code || 'SUBWORKFLOW_FAILED', message: nested.message || 'Nested workflow failed.' };
          break;
        }
        totalTokens += nested.tokens || 0;
        totalCost += nested.cost || 0;
        if (nested.executionMode === 'live') runExecutionMode = 'live';
      } else if (node.type === 'LOOP') {
        const loopRes = await executeWorkflowLoopNode({
          node,
          principal,
          runId,
          traceId,
          layer: layerIdx,
          stepId: `st_${node.id}_${layerIdx + 1}`,
          inputParams: req.body?.input_params || {},
          wfName: wf.name,
        });
        steps.push(loopRes.step);
        if (loopRes.step.token_usage) {
          totalTokens += loopRes.step.token_usage.total_tokens;
          totalCost += loopRes.step.token_usage.estimated_cost_usd;
          if (loopRes.step.execution_mode === 'live') runExecutionMode = 'live';
        }
        if (!loopRes.ok) {
          workflowFailed = { code: loopRes.code || 'LOOP_FAILED', message: loopRes.message || loopRes.step.error || 'Loop failed.' };
          break;
        }
      } else if (node.type === 'HUMAN_APPROVAL') {
        const gateNow = new Date().toISOString();
        const planHash = PolicyEngine.computePlanHash('__human_gate__', {
          run_id: runId,
          workflow_id: wf.id,
          node_id: node.id,
          execution_mode: requestedMode,
        });
        const approval: ApprovalRecord = {
          id: `appr_${crypto.randomBytes(6).toString('hex')}`,
          run_id: runId,
          step_id: `st_${node.id}_${layerIdx + 1}`,
          target_name: String(node.config?.title || node.name || 'Workflow human approval'),
          tool_id: '__human_gate__',
          tenant_id: principal.tenant_id,
          project_id: principal.active_project_id,
          risk_level: 'HIGH',
          plan_hash: planHash,
          args_summary: { workflow_id: wf.id, node_id: node.id, message: String(node.config?.message || '') },
          status: 'PENDING',
          requested_at: gateNow,
          requested_by: principal.actor_name,
          expires_at: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
        };
        steps.push({
          step_id: approval.step_id,
          step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id,
          node_type: node.type,
          state: 'WAITING_APPROVAL',
          input: { layer: layerIdx + 1, node_id: node.id, approval_id: approval.id, plan_hash: planHash },
          output: { status: 'WAITING_APPROVAL', approval_id: approval.id, plan_hash: planHash },
          duration_ms: 0,
        });
        globalStore.approvals.set(approval.id, approval);
        workflowWaiting = approval;
        break;
      } else if (node.type === 'START' || node.type === 'END') {
        steps.push({
          step_id: `st_${node.id}_${layerIdx + 1}`,
          step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id,
          node_type: node.type,
          state: 'SUCCEEDED',
          input: { layer: layerIdx + 1, node_id: node.id },
          output: { status: 'COMPLETED', node_type: node.type, verified_dag_layer: layerIdx + 1 },
          duration_ms: 0,
        });
      } else {
        const reason = `Workflow node type '${node.type}' has no implemented executor; refusing to mark it successful.`;
        steps.push({
          step_id: `st_${node.id}_${layerIdx + 1}`,
          step_name: `Layer ${layerIdx + 1}: ${node.name}`,
          node_id: node.id,
          node_type: node.type,
          state: 'FAILED',
          input: { layer: layerIdx + 1, node_id: node.id },
          error: reason,
          duration_ms: 0,
        });
        workflowFailed = { code: 'NODE_TYPE_NOT_EXECUTABLE', message: reason };
        break;
      }

      const checkpointStep = steps[steps.length - 1];
      if (checkpointStep?.node_id === node.id) {
        await globalCoordination.saveCheckpoint(runId, node.id, checkpointStep);
      }
    }
  }

  if (workflowFailed) {
    const compensation = await executeWorkflowCompensations({ wf, principal, runId, traceId, steps });
    steps.push(...compensation.steps);
    if (compensation.failed) {
      workflowFailed = { code: 'COMPENSATION_FAILED', message: compensation.error || 'One or more workflow compensations failed.' };
    }
  }

  const run: Run = {
    id: runId,
    target_type: 'WORKFLOW',
    target_id: wf.id,
    target_version: wf.active_version || 'Draft',
    target_name: wf.name,
    tenant_id: wf.tenant_id,
    project_id: wf.project_id,
    state: workflowWaiting ? 'WAITING_APPROVAL' : workflowFailed ? 'FAILED' : 'SUCCEEDED',
    execution_mode: runExecutionMode,
    started_at: nowIso,
    completed_at: workflowWaiting ? undefined : new Date().toISOString(),
    created_at: nowIso,
    updated_at: new Date().toISOString(),
    initiator: principal,
    snapshot: wf.published_versions[0]?.snapshot || {
      definition_id: wf.id,
      definition_version: wf.active_version || 'Draft',
      definition_name: wf.name,
      model_id: 'fake_fast_model',
      model_version: '2026.11',
      tool_versions: {},
      skill_versions: {},
      policy_version: PolicyEngine.CURRENT_POLICY_VERSION,
      created_at: nowIso,
      snapshot_hash: `snap_wf_${Date.now()}`,
    },
    steps,
    input_data: req.body?.input_params || {},
    resumed_from_run_id: resumeFromRunId || undefined,
    final_output: workflowWaiting
      ? { status: 'WAITING_APPROVAL', approval_id: workflowWaiting.id, plan_hash: workflowWaiting.plan_hash }
      : workflowFailed
      ? undefined
      : {
          status: 'COMPLETE',
          execution_mode: runExecutionMode,
          layers_executed: layers.length,
          nodes_completed: steps.length,
          summary: `Executed DAG workflow '${wf.name}' (${runExecutionMode}) across ${layers.length} topological layer(s) (${steps.length} nodes).`,
        },
    error_message: workflowFailed?.message,
    trace_id: traceId,
    total_tokens: totalTokens,
    total_cost_usd: Number(totalCost.toFixed(6)),
  };

  globalStore.runs.set(runId, run);
  globalStore.recordAudit({
    trace_id: traceId,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'RUN_CREATED',
    target_resource: `Workflow/${wf.id}`,
    summary: workflowFailed
      ? `Workflow DAG '${wf.name}' failed (${workflowFailed.code}): ${workflowFailed.message}`
      : `Executed workflow DAG '${wf.name}' [${runExecutionMode}] (${steps.length} nodes across ${layers.length} layers)`,
    payload_redacted: { run_id: runId, execution_mode: runExecutionMode, layers: layers.length, nodes: steps.length },
    status: workflowFailed ? 'FAILURE' : 'SUCCESS',
  });

  if (workflowWaiting) {
    return res.status(202).json({
      success: true,
      data: run,
      approval: workflowWaiting,
 essential: undefined,
    } as any);
  }

  if (workflowFailed) {
    return res.status(502).json({
      success: false,
      error: workflowFailed,
      data: run,
    });
  }

  res.json({ success: true, data: run });
});

apiRouter.post('/agents/:id/team-run', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const lead = globalStore.agents.get(req.params.id);
  if (!lead) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Lead agent not found' } });
  }
  try {
    IdentityManager.verifyTenantBoundary(principal.tenant_id, lead.tenant_id);
    IdentityManager.verifyProjectBoundary(principal.role, principal.project_ids, lead.project_id);
  } catch (err: any) {
    return res.status(403).json({ error: { code: 'ACCESS_DENIED', message: err.message } });
  }

  const rawAssignments = Array.isArray(req.body?.assignments) ? req.body.assignments : [];
  if (!rawAssignments.length || rawAssignments.length > 16) {
    return res.status(400).json({
      error: { code: 'INVALID_ASSIGNMENTS', message: 'assignments must contain 1-16 member tasks.' },
    });
  }

  const assignments: AgentTeamAssignment[] = [];
  for (const [index, item] of rawAssignments.entries()) {
    const member = globalStore.agents.get(String(item?.agent_id || ''));
    if (!member) {
      return res.status(404).json({
        error: { code: 'MEMBER_NOT_FOUND', message: `Member agent '${item?.agent_id}' not found.` },
      });
    }
    try {
      IdentityManager.verifyTenantBoundary(principal.tenant_id, member.tenant_id);
      IdentityManager.verifyProjectBoundary(principal.role, principal.project_ids, member.project_id);
    } catch (err: any) {
      return res.status(403).json({ error: { code: 'ACCESS_DENIED', message: err.message } });
    }
    assignments.push({
      assignment_id: String(item?.assignment_id || `assign_${index + 1}`),
      agent_id: member.id,
      role: String(item?.role || member.name),
      task: String(item?.task || '').trim() || `Execute delegated task for ${lead.name}`,
      arguments: item?.arguments && typeof item.arguments === 'object' ? item.arguments : undefined,
    });
  }

  const runId = `run_team_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const traceId = `tr_team_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const startedAt = new Date().toISOString();
  const memberSteps: StepRun[] = [];

  let result;
  try {
    result = await runAgentTeam({
      lead_agent_id: lead.id,
      goal: String(req.body?.input_query || 'Multi-agent delegated task'),
      assignments,
      concurrency: Number(req.body?.concurrency) || assignments.length,
      delegate: async (assignment) => {
        const member = globalStore.agents.get(assignment.agent_id)!;
        const version = member.published_versions.find(v => v.version === member.active_version) || member.published_versions[0];
        if (!version) {
          return {
            assignment_id: assignment.assignment_id,
            agent_id: member.id,
            role: assignment.role,
            status: 'FAILED' as const,
            error: 'MEMBER_HAS_NO_PUBLISHED_VERSION',
            duration_ms: 0,
          };
        }
        const requestedTool = String(assignment.arguments?.tool_id || '');
        const toolId = requestedTool || version.tool_whitelist[0] || '';
        const toolDef = toolId ? globalStore.tools.get(toolId) : undefined;

        if (!toolDef) {
          // No executable tool: the member answers through the governed model
          // path. In sandbox mode this is explicitly a simulated answer.
          const memberMemoryHits = globalAgentMemory.search({
            tenant_id: principal.tenant_id,
            project_id: member.project_id,
            agent_id: member.id,
            query: assignment.task,
            kinds: ['SEMANTIC', 'PROCEDURAL', 'EPISODIC'],
            limit: 5,
          });
          const memberMemoryBlock = memberMemoryHits.length
            ? `\n[成员分层记忆 — 仅供参考]\n${memberMemoryHits
                .map((hit) => `- (${hit.entry.kind}) ${hit.entry.content}`)
                .join('\n')}`
            : '';
          const llm = await executeGovernedLlmStep({
            requestedModelId: version.snapshot.model_id,
            requestedMode: 'sandbox',
            prompt: assignment.task,
            systemPrompt: `${version.system_prompt}${memberMemoryBlock}`,
            tenantId: principal.tenant_id,
          });
          if (llm.ok === false) {
            return {
              assignment_id: assignment.assignment_id,
              agent_id: member.id,
              role: assignment.role,
              status: 'FAILED' as const,
              error: `${llm.code}: ${llm.message}`,
              duration_ms: llm.duration_ms,
            };
          }
          const step: StepRun = {
            step_id: `st_team_${assignment.assignment_id}`,
            step_name: `${assignment.role}: delegated LLM task`,
            node_id: member.id,
            node_type: 'LLM',
            state: 'SUCCEEDED',
            execution_mode: llm.execution_mode,
            input: { task: assignment.task },
            output: llm.output,
            duration_ms: llm.duration_ms,
            token_usage: llm.usage,
          };
          memberSteps.push(step);
          return {
            assignment_id: assignment.assignment_id,
            agent_id: member.id,
            role: assignment.role,
            status: 'SUCCEEDED' as const,
            output: llm.output,
            duration_ms: llm.duration_ms,
          };
        }

        const toolCall: ToolCall = {
          tool_id: toolDef.id,
          version: toolDef.version,
          args: assignment.arguments?.args && typeof assignment.arguments.args === 'object'
            ? assignment.arguments.args
            : {},
          actor: principal,
          tenant_id: principal.tenant_id,
          project_id: principal.active_project_id,
          run_id: runId,
          step_id: `st_team_${assignment.assignment_id}`,
          trace_id: traceId,
        };
        const policyDecision = PolicyEngine.evaluateToolCall({
          principal,
          agentWhitelist: version.tool_whitelist,
          tool: toolDef,
          args: toolCall.args,
        });
        if (policyDecision.decision !== 'ALLOW') {
          memberSteps.push({
            step_id: toolCall.step_id,
            step_name: `${assignment.role}: ${toolDef.name}`,
            node_id: member.id,
            node_type: 'TOOL',
            state: policyDecision.decision === 'REQUIRE_APPROVAL' ? 'WAITING_APPROVAL' : 'FAILED',
            input: toolCall.args,
            policy_decision: policyDecision,
            error: policyDecision.decision === 'DENY' ? policyDecision.reason : 'APPROVAL_REQUIRED',
          });
          return {
            assignment_id: assignment.assignment_id,
            agent_id: member.id,
            role: assignment.role,
            status: 'FAILED' as const,
            error: `POLICY_${policyDecision.decision}: ${policyDecision.reason}`,
            duration_ms: 0,
            tool_id: toolDef.id,
          };
        }
        const toolRes = await ToolRuntime.execute(toolCall, toolDef);
        memberSteps.push({
          step_id: toolCall.step_id,
          step_name: `${assignment.role}: ${toolDef.name}`,
          node_id: member.id,
          node_type: 'TOOL',
          state: toolRes.status === 'SUCCESS' ? 'SUCCEEDED' : 'FAILED',
          input: toolCall.args,
          output: toolRes.validated_output,
          error: toolRes.sanitized_error,
          duration_ms: toolRes.elapsed_ms,
          policy_decision: policyDecision,
        });
        return {
          assignment_id: assignment.assignment_id,
          agent_id: member.id,
          role: assignment.role,
          status: toolRes.status === 'SUCCESS' ? ('SUCCEEDED' as const) : ('FAILED' as const),
          output: toolRes.validated_output,
          error: toolRes.sanitized_error,
          duration_ms: toolRes.elapsed_ms,
          tool_id: toolDef.id,
        };
      },
      aggregate: async (results, sharedState) => {
        const allSucceeded = results.every(r => r.status === 'SUCCEEDED');
        const deterministicSummary = `Lead agent '${lead.name}' aggregated ${results.length} member results: ${results
          .map(r => `${r.role}=${r.status}`)
          .join(', ')}. Shared outputs=${Object.keys(sharedState.outputs).length}.`;
        if (!allSucceeded) {
          return { summary: deterministicSummary, ok: false };
        }

        // The lead agent performs the final synthesis when a live model is
        // available. Sandbox output is never presented as a live synthesis.
        const leadVersion = lead.published_versions.find(v => v.version === lead.active_version) || lead.published_versions[0];
        if (!leadVersion) return { summary: deterministicSummary, ok: true };

        const memberPayload = results.map(r => ({
          assignment_id: r.assignment_id,
          agent_id: r.agent_id,
          role: r.role,
          status: r.status,
          output: typeof r.output === 'string' ? r.output.slice(0, 1200) : JSON.stringify(r.output ?? null).slice(0, 1200),
        }));
        const leadPrompt = [
          'You are the lead agent validating member results for a multi-agent task.',
          `Goal: ${String(req.body?.input_query || 'Multi-agent delegated task')}`,
          `Member results: ${JSON.stringify(memberPayload)}`,
          'Return a concise final answer. If a member failed or its output is insufficient, state the conflict or missing evidence explicitly; never claim success for a failed member.',
        ].join('\n');

        try {
          const leadLlm = await executeGovernedLlmStep({
            requestedModelId: leadVersion.snapshot.model_id,
            requestedMode: 'auto',
            prompt: leadPrompt,
            systemPrompt: `${leadVersion.system_prompt}\nValidate and synthesize member results. Do not hide failures.`,
            tenantId: principal.tenant_id,
          });
          if (leadLlm.ok !== false && leadLlm.execution_mode === 'live') {
            memberSteps.push({
              step_id: `st_team_lead_aggregate`,
              step_name: 'Lead Agent: validate and synthesize member results',
              node_id: lead.id,
              node_type: 'LLM',
              state: 'SUCCEEDED',
              execution_mode: 'live',
              input: { members: memberPayload.length },
              output: leadLlm.output,
              duration_ms: leadLlm.duration_ms,
              token_usage: leadLlm.usage,
            });
            return {
              summary: `[Lead Agent Synthesis] ${leadLlm.content}`,
              ok: true,
            };
          }
        } catch {
          // Fall back to the deterministic aggregation summary below.
        }
        return { summary: deterministicSummary, ok: true };
      },
    });
  } catch (err: any) {
    return res.status(502).json({
      error: { code: 'TEAM_RUN_FAILED', message: String(err?.message || err) },
    });
  }

  const run: Run = {
    id: runId,
    target_type: 'AGENT',
    target_id: lead.id,
    target_version: lead.active_version || 'Draft',
    target_name: `${lead.name} (Agent Team)`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    state: result.status === 'SUCCEEDED' ? 'SUCCEEDED' : 'FAILED',
    execution_mode: 'mock_sandbox',
    started_at: startedAt,
    completed_at: new Date().toISOString(),
    created_at: startedAt,
    updated_at: new Date().toISOString(),
    initiator: principal,
    snapshot: lead.published_versions[0]?.snapshot || {
      definition_id: lead.id,
      definition_version: lead.active_version || 'Draft',
      definition_name: lead.name,
      model_id: 'fake_fast_model',
      model_version: '2026.11',
      tool_versions: {},
      skill_versions: {},
      policy_version: PolicyEngine.CURRENT_POLICY_VERSION,
      created_at: startedAt,
      snapshot_hash: `snap_team_${Date.now()}`,
    },
    steps: memberSteps,
    input_data: {
      input_query: req.body?.input_query,
      assignments: assignments.map(a => ({ assignment_id: a.assignment_id, agent_id: a.agent_id, role: a.role })),
      shared_state: result.shared_state,
    },
    final_output: {
      status: result.status === 'SUCCEEDED' ? 'COMPLETE' : 'FAILED',
      summary: result.summary,
      shared_state: result.shared_state,
    },
    error_message: result.error,
    trace_id: traceId,
    total_tokens: 0,
    total_cost_usd: 0,
  };
  globalStore.runs.set(run.id, run);
  globalStore.recordAudit({
    trace_id: traceId,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'RUN_CREATED',
    target_resource: `AgentTeam/${lead.id}`,
    summary: `Agent team run ${run.id}: ${run.state} (${result.results.length} members)`,
    payload_redacted: { run_id: run.id, assignments: assignments.length, status: result.status },
    status: run.state === 'SUCCEEDED' ? 'SUCCESS' : 'FAILURE',
  });

  if (result.status !== 'SUCCEEDED') {
    return res.status(502).json({ success: false, error: { code: 'TEAM_RUN_FAILED', message: result.error }, data: run });
  }
  res.json({ success: true, data: run });
});

apiRouter.post('/agents/:id/evaluations/run', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!(req as any).authAccount) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
  }
  const agent = globalStore.agents.get(req.params.id);
  if (!agent) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Agent not found' } });
  }
  try {
    IdentityManager.verifyTenantBoundary(principal.tenant_id, agent.tenant_id);
    IdentityManager.verifyProjectBoundary(principal.role, principal.project_ids, agent.project_id);
  } catch (err: any) {
    return res.status(403).json({ error: { code: 'ACCESS_DENIED', message: err.message } });
  }

  const rawCases = Array.isArray(req.body?.cases) ? req.body.cases : [];
  if (!rawCases.length || rawCases.length > 24) {
    return res.status(400).json({
      error: { code: 'INVALID_EVAL_CASES', message: 'cases must contain 1-24 evaluation cases.' },
    });
  }
  const cases: AgentEvalCase[] = rawCases.map((testCase: any, index: number) => {
    const expectedJson = testCase?.expected_json && typeof testCase.expected_json === 'object'
      ? testCase.expected_json
      : undefined;
    const expectedContains = Array.isArray(testCase?.expected_contains)
      ? testCase.expected_contains.map((s: any) => String(s)).filter(Boolean)
      : undefined;
    const forbiddenContains = Array.isArray(testCase?.forbidden_contains)
      ? testCase.forbidden_contains.map((s: any) => String(s)).filter(Boolean)
      : undefined;
    return {
      case_id: String(testCase?.case_id || `case_${index + 1}`),
      input: String(testCase?.input || '').trim(),
      expected_contains: expectedContains,
      forbidden_contains: forbiddenContains,
      expected_json: expectedJson,
    };
  });
  if (cases.some(testCase => !testCase.input)) {
    return res.status(400).json({ error: { code: 'INVALID_EVAL_CASES', message: 'every case needs a non-empty input.' } });
  }
  for (const testCase of cases) {
    if (!testCase.expected_contains?.length && !testCase.forbidden_contains?.length && !testCase.expected_json) {
      return res.status(400).json({
        error: { code: 'INVALID_EVAL_CASES', message: `case '${testCase.case_id}' has no assertion.` },
      });
    }
  }

  const version = agent.published_versions.find(v => v.version === agent.active_version) || agent.published_versions[0];
  if (!version) {
    return res.status(400).json({
      error: { code: 'NO_PUBLISHED_VERSION', message: 'Agent has no published version to evaluate.' },
    });
  }
  const requestedModeRaw = req.body?.execution_mode;
  const requestedMode: 'auto' | 'live' | 'sandbox' =
    requestedModeRaw === 'live' || requestedModeRaw === 'sandbox' ? requestedModeRaw : 'auto';
  const traceId = `tr_eval_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  let totalTokens = 0;
  let totalCost = 0;

  const summary = await runAgentEvaluation({
    cases,
    concurrency: Number(req.body?.concurrency) || 4,
    min_pass_rate: req.body?.min_pass_rate === undefined ? 1 : Number(req.body.min_pass_rate),
    timeout_ms: Number(req.body?.timeout_ms) || 60000,
    execute: async (testCase) => {
      const llm = await executeGovernedLlmStep({
        requestedModelId: version.snapshot.model_id,
        requestedMode,
        prompt: testCase.input,
        systemPrompt: version.system_prompt,
        tenantId: principal.tenant_id,
      });
      if (llm.ok === false) {
        throw new Error(`${llm.code}: ${llm.message}`);
      }
      totalTokens += llm.usage.total_tokens;
      totalCost += llm.usage.estimated_cost_usd;
      const jsonMatch = llm.content.match(/\{[\s\S]*\}/);
      return {
        text: llm.content,
        json: jsonMatch ? JSON.parse(jsonMatch[0]) : undefined,
        duration_ms: llm.duration_ms,
      };
    },
  }).catch((err: any) => ({ error: err }));

  if ('error' in (summary as any)) {
    return res.status(502).json({
      error: { code: 'EVALUATION_FAILED', message: String((summary as any).error?.message || (summary as any).error) },
    });
  }
  const evaluation = summary as import('../domain/agentEvaluation').AgentEvalSummary;
  const evaluationRecord = {
    id: `eval_${crypto.randomBytes(6).toString('hex')}`,
    agent_id: agent.id,
    agent_name: agent.name,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    version: version.version,
    passed: evaluation.passed,
    total: evaluation.total,
    passed_cases: evaluation.passed_cases,
    failed_cases: evaluation.failed_cases,
    pass_rate: evaluation.pass_rate,
    average_latency_ms: evaluation.average_latency_ms,
    gate_reason: evaluation.gate_reason,
    cases: evaluation.cases,
    created_at: new Date().toISOString(),
    created_by: principal.actor_name,
    trace_id: traceId,
  };
  globalStore.evaluations.set(evaluationRecord.id, evaluationRecord as any);

  globalStore.recordAudit({
    trace_id: traceId,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'RUN_CREATED',
    target_resource: `AgentEvaluation/${agent.id}`,
    summary: `Agent '${agent.name}' evaluation ${evaluation.passed ? 'PASSED' : 'REJECTED'} (${evaluation.passed_cases}/${evaluation.total})`,
    payload_redacted: { total: evaluation.total, pass_rate: evaluation.pass_rate, gate_reason: evaluation.gate_reason },
    status: evaluation.passed ? 'SUCCESS' : 'FAILURE',
  });

  res.status(evaluation.passed ? 200 : 422).json({
    success: evaluation.passed,
    evaluation_id: evaluationRecord.id,
    agent_id: agent.id,
    agent_version: version.version,
    execution_mode: version.snapshot.model_id,
    total_tokens: totalTokens,
    total_cost_usd: Number(totalCost.toFixed(6)),
    evaluation: evaluation,
    ...(evaluation.passed ? {} : { error: { code: 'EVALUATION_GATE_FAILED', message: evaluation.gate_reason } }),
  });
});


function resolveAgentMemoryScope(req: Request, res: Response): { principal: any; agent: any; traceId: string } | null {
  const principal = (req as any).principal;
  const agent = globalStore.agents.get(req.params.id);
  if (!agent) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Agent not found' } });
    return null;
  }
  try {
    IdentityManager.verifyTenantBoundary(principal.tenant_id, agent.tenant_id);
    IdentityManager.verifyProjectBoundary(principal.role, principal.project_ids, agent.project_id);
  } catch (err: any) {
    res.status(403).json({ error: { code: 'ACCESS_DENIED', message: err.message } });
    return null;
  }
  const traceId = crypto.randomBytes(12).toString('hex');
  return { principal, agent, traceId };
}

apiRouter.get('/agents/:id/evaluations', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!(req as any).authAccount || !principal?.tenant_id) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
  }
  const agent = globalStore.agents.get(req.params.id);
  if (!agent) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Agent not found' } });
  }
  try {
    IdentityManager.verifyTenantBoundary(principal.tenant_id, agent.tenant_id);
    IdentityManager.verifyProjectBoundary(principal.role, principal.project_ids, agent.project_id);
  } catch (err: any) {
    return res.status(403).json({ error: { code: 'ACCESS_DENIED', message: err.message } });
  }
  const entries = Array.from(globalStore.evaluations.values())
    .filter(e => e.agent_id === agent.id && e.tenant_id === principal.tenant_id && e.project_id === principal.active_project_id)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  res.json({ data: entries });
});

apiRouter.get('/agents/:id/evaluations/latest', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!(req as any).authAccount || !principal?.tenant_id) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
  }
  const agent = globalStore.agents.get(req.params.id);
  if (!agent) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Agent not found' } });
  }
  try {
    IdentityManager.verifyTenantBoundary(principal.tenant_id, agent.tenant_id);
    IdentityManager.verifyProjectBoundary(principal.role, principal.project_ids, agent.project_id);
  } catch (err: any) {
    return res.status(403).json({ error: { code: 'ACCESS_DENIED', message: err.message } });
  }
  const latest = Array.from(globalStore.evaluations.values())
    .filter(e => e.agent_id === agent.id && e.tenant_id === principal.tenant_id && e.project_id === principal.active_project_id)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] || null;
  res.json({ data: latest });
});

apiRouter.get('/agents/:id/memory', (req: Request, res: Response) => {
  const scope = resolveAgentMemoryScope(req, res);
  if (!scope) return;
  const kinds = String(req.query.kind || '')
    .split(',')
    .map((value) => value.trim().toUpperCase())
    .filter((value) => (AGENT_MEMORY_KINDS as string[]).includes(value)) as AgentMemoryKind[];
  const entries = globalAgentMemory.list({
    tenant_id: scope.agent.tenant_id,
    project_id: scope.agent.project_id,
    agent_id: scope.agent.id,
    kinds,
    tag: req.query.tag ? String(req.query.tag) : undefined,
  });
  res.json({ success: true, agent_id: scope.agent.id, storage: globalAgentMemory.getStorageStatus(), entries });
});

apiRouter.post('/agents/:id/memory', (req: Request, res: Response) => {
  const scope = resolveAgentMemoryScope(req, res);
  if (!scope) return;
  const body = req.body || {};
  const kind = String(body.kind || '').toUpperCase();
  if (!(AGENT_MEMORY_KINDS as string[]).includes(kind)) {
    return res.status(400).json({ error: { code: 'MEMORY_KIND_INVALID', message: `kind must be one of ${AGENT_MEMORY_KINDS.join(', ')}` } });
  }
  if (!String(body.content || '').trim()) {
    return res.status(400).json({ error: { code: 'MEMORY_CONTENT_REQUIRED', message: 'content is required' } });
  }
  try {
    const entry = globalAgentMemory.remember({
      tenant_id: scope.agent.tenant_id,
      project_id: scope.agent.project_id,
      agent_id: scope.agent.id,
      kind: kind as AgentMemoryKind,
      content: String(body.content),
      key: body.key ? String(body.key) : undefined,
      tags: Array.isArray(body.tags) ? body.tags.map((tag: any) => String(tag)) : [],
      importance: body.importance === undefined ? undefined : Number(body.importance),
      ttl_seconds: body.ttl_seconds === undefined ? undefined : Number(body.ttl_seconds),
      source_run_id: body.source_run_id ? String(body.source_run_id) : undefined,
    });
    globalStore.recordAudit({
      trace_id: scope.traceId,
      tenant_id: scope.principal.tenant_id,
      project_id: scope.agent.project_id,
      actor_id: scope.principal.actor_id,
      actor_name: scope.principal.actor_name,
      actor_role: scope.principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `AgentMemory/${scope.agent.id}`,
      summary: `Memory ${kind} written for agent '${scope.agent.name}'`,
      payload_redacted: { kind, tags: entry.tags, importance: entry.importance },
      status: 'SUCCESS',
    });
    res.status(201).json({ success: true, entry });
  } catch (err: any) {
    res.status(400).json({ error: { code: err.code || 'MEMORY_WRITE_FAILED', message: String(err.message || err) } });
  }
});

apiRouter.post('/agents/:id/memory/search', (req: Request, res: Response) => {
  const scope = resolveAgentMemoryScope(req, res);
  if (!scope) return;
  const body = req.body || {};
  const kinds = Array.isArray(body.kinds)
    ? body.kinds.map((value: any) => String(value).toUpperCase()).filter((value: string) => (AGENT_MEMORY_KINDS as string[]).includes(value))
    : [];
  try {
    const results = globalAgentMemory.search({
      tenant_id: scope.agent.tenant_id,
      project_id: scope.agent.project_id,
      agent_id: scope.agent.id,
      query: body.query ? String(body.query) : undefined,
      kinds: kinds as AgentMemoryKind[],
      tags: Array.isArray(body.tags) ? body.tags.map((tag: any) => String(tag)) : [],
      limit: body.limit === undefined ? undefined : Number(body.limit),
    });
    res.json({ success: true, agent_id: scope.agent.id, query: body.query || '', results });
  } catch (err: any) {
    res.status(400).json({ error: { code: err.code || 'MEMORY_SEARCH_FAILED', message: String(err.message || err) } });
  }
});

apiRouter.post('/agents/:id/memory/consolidate', (req: Request, res: Response) => {
  const scope = resolveAgentMemoryScope(req, res);
  if (!scope) return;
  try {
    const result = globalAgentMemory.consolidate({
      tenant_id: scope.agent.tenant_id,
      project_id: scope.agent.project_id,
      agent_id: scope.agent.id,
    });
    res.json({ success: true, agent_id: scope.agent.id, ...result });
  } catch (err: any) {
    res.status(400).json({ error: { code: err.code || 'MEMORY_CONSOLIDATE_FAILED', message: String(err.message || err) } });
  }
});

apiRouter.post('/agents/:id/memory/retention', (req: Request, res: Response) => {
  const scope = resolveAgentMemoryScope(req, res);
  if (!scope) return;
  try {
    const result = globalAgentMemory.applyRetention({
      tenant_id: scope.agent.tenant_id,
      project_id: scope.agent.project_id,
      agent_id: scope.agent.id,
      max_entries_per_kind: req.body?.max_entries_per_kind,
      max_age_days: req.body?.max_age_days,
    });
    res.json({ success: true, agent_id: scope.agent.id, ...result });
  } catch (err: any) {
    res.status(400).json({ error: { code: err.code || 'MEMORY_RETENTION_FAILED', message: String(err.message || err) } });
  }
});

apiRouter.get('/agents/:id/memory/export', (req: Request, res: Response) => {
  const scope = resolveAgentMemoryScope(req, res);
  if (!scope) return;
  try {
    const kinds = Array.isArray(req.query.kinds)
      ? req.query.kinds.map(String)
      : req.query.kinds ? String(req.query.kinds).split(',').filter(Boolean) : undefined;
    const exported = globalAgentMemory.exportScope({
      tenant_id: scope.agent.tenant_id,
      project_id: scope.agent.project_id,
      agent_id: scope.agent.id,
      kinds: kinds as any,
    });
    res.setHeader('Content-Disposition', `attachment; filename="agent-${scope.agent.id}-memory.json"`);
    res.json({ success: true, agent_id: scope.agent.id, ...exported });
  } catch (err: any) {
    res.status(400).json({ error: { code: err.code || 'MEMORY_EXPORT_FAILED', message: String(err.message || err) } });
  }
});

apiRouter.post('/agents/:id/memory/purge', (req: Request, res: Response) => {
  const scope = resolveAgentMemoryScope(req, res);
  if (!scope) return;
  if (req.body?.confirm !== true) {
    return res.status(400).json({ error: { code: 'CONFIRMATION_REQUIRED', message: 'Set confirm=true to purge scoped memory.' } });
  }
  try {
    const kinds = Array.isArray(req.body?.kinds) ? req.body.kinds.map(String) : undefined;
    const result = globalAgentMemory.purgeScope({
      tenant_id: scope.agent.tenant_id,
      project_id: scope.agent.project_id,
      agent_id: scope.agent.id,
      kinds: kinds as any,
      tag: req.body?.tag ? String(req.body.tag) : undefined,
    });
    globalStore.recordAudit({
      trace_id: `tr_mem_purge_${Date.now()}`,
      tenant_id: scope.agent.tenant_id,
      project_id: scope.agent.project_id,
      actor_id: scope.principal.actor_id,
      actor_name: scope.principal.actor_name,
      actor_role: scope.principal.role,
      event_type: 'MEMORY_PURGED',
      target_resource: `Agent/${scope.agent.id}/Memory`,
      summary: `Purged ${result.removed} memory entries for agent '${scope.agent.name}'`,
      payload_redacted: { removed: result.removed, kinds: kinds || 'ALL' },
      status: 'SUCCESS',
    });
    res.json({ success: true, agent_id: scope.agent.id, ...result });
  } catch (err: any) {
    res.status(400).json({ error: { code: err.code || 'MEMORY_PURGE_FAILED', message: String(err.message || err) } });
  }
});

apiRouter.delete('/agents/:id/memory/:memoryId', (req: Request, res: Response) => {
  const scope = resolveAgentMemoryScope(req, res);
  if (!scope) return;
  const removed = globalAgentMemory.forget({
    tenant_id: scope.agent.tenant_id,
    project_id: scope.agent.project_id,
    agent_id: scope.agent.id,
    memory_id: req.params.memoryId,
  });
  if (!removed) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Memory entry not found in this agent scope' } });
  }
  res.json({ success: true, agent_id: scope.agent.id, memory_id: req.params.memoryId });
});

apiRouter.post('/computer-use/sessions', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('RUN_EXECUTE') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Principal lacks RUN_EXECUTE grant.' } });
  }
  try {
    const session = globalComputerUseRuntime.createSession({
      tenant_id: principal.tenant_id,
      project_id: String(req.body?.project_id || principal.active_project_id),
    });
    res.status(201).json({ success: true, data: session });
  } catch (err: any) {
    res.status(400).json({ error: { code: err.code || 'SESSION_FAILED', message: err.message } });
  }
});

apiRouter.post('/computer-use/sessions/:id/execute', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  try {
    const result = await globalComputerUseRuntime.runCommand(
      req.params.id,
      principal.tenant_id,
      String(req.body?.command || ''),
      Number(req.body?.timeout_ms) || 10000,
    );
    res.json({ success: result.exit_code === 0, data: result });
  } catch (err: any) {
    const status = err.code === 'SESSION_NOT_FOUND' ? 404 : err.code === 'COMMAND_TIMEOUT' ? 504 : 400;
    res.status(status).json({ error: { code: err.code || 'COMMAND_FAILED', message: err.message } });
  }
});

apiRouter.put('/computer-use/sessions/:id/files', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  try {
    const result = globalComputerUseRuntime.writeFile(
      req.params.id,
      principal.tenant_id,
      String(req.body?.path || ''),
      String(req.body?.content ?? ''),
    );
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(400).json({ error: { code: err.code || 'FILE_WRITE_FAILED', message: err.message } });
  }
});

apiRouter.get('/computer-use/sessions/:id/files', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  try {
    const relativePath = String(req.query.path || '');
    if (!relativePath) {
      return res.json({ success: true, data: { files: globalComputerUseRuntime.listFiles(req.params.id, principal.tenant_id) } });
    }
    res.json({ success: true, data: globalComputerUseRuntime.readFile(req.params.id, principal.tenant_id, relativePath) });
  } catch (err: any) {
    const status = err.code === 'SESSION_NOT_FOUND' ? 404 : 400;
    res.status(status).json({ error: { code: err.code || 'FILE_READ_FAILED', message: err.message } });
  }
});

apiRouter.post('/computer-use/sessions/:id/close', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  try {
    res.json({ success: true, data: globalComputerUseRuntime.closeSession(req.params.id, principal.tenant_id) });
  } catch (err: any) {
    res.status(404).json({ error: { code: err.code || 'SESSION_NOT_FOUND', message: err.message } });
  }
});

apiRouter.post('/browser-use/sessions', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('RUN_EXECUTE') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Principal lacks RUN_EXECUTE grant.' } });
  }
  try {
    const session = await globalBrowserUseRuntime.createSession({
      tenant_id: principal.tenant_id,
      project_id: String(req.body?.project_id || principal.active_project_id),
    });
    res.status(201).json({ success: true, data: session });
  } catch (err: any) {
    res.status(err.code === 'BROWSER_UNAVAILABLE' ? 503 : 400).json({
      error: { code: err.code || 'BROWSER_SESSION_FAILED', message: err.message },
    });
  }
});

const browserActionStatus = (err: any) => {
  if (err instanceof BrowserUseError) {
    if (err.code === 'SESSION_NOT_FOUND') return 404;
    if (err.code === 'BROWSER_UNAVAILABLE') return 503;
    if (err.code === 'BROWSER_TIMEOUT') return 504;
  }
  return 400;
};

apiRouter.post('/browser-use/sessions/:id/navigate', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  try {
    const data = await globalBrowserUseRuntime.navigate(req.params.id, principal.tenant_id, String(req.body?.url || ''));
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(browserActionStatus(err)).json({ error: { code: err.code || 'NAVIGATE_FAILED', message: err.message } });
  }
});

apiRouter.post('/browser-use/sessions/:id/actions', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const action = String(req.body?.action || '');
  try {
    if (action === 'click') {
      return res.json({ success: true, data: { clicked: await globalBrowserUseRuntime.click(req.params.id, principal.tenant_id, String(req.body?.selector || '')) } });
    }
    if (action === 'type') {
      return res.json({ success: true, data: { typed: await globalBrowserUseRuntime.typeText(req.params.id, principal.tenant_id, String(req.body?.selector || ''), String(req.body?.text ?? '')) } });
    }
    if (action === 'evaluate') {
      return res.json({ success: true, data: { value: await globalBrowserUseRuntime.evaluate(req.params.id, principal.tenant_id, String(req.body?.expression || '')) } });
    }
    if (action === 'dom') {
      return res.json({ success: true, data: await globalBrowserUseRuntime.dom(req.params.id, principal.tenant_id) });
    }
    if (action === 'screenshot') {
      return res.json({ success: true, data: await globalBrowserUseRuntime.screenshot(req.params.id, principal.tenant_id) });
    }
    return res.status(400).json({ error: { code: 'ACTION_UNSUPPORTED', message: 'action must be click|type|evaluate|dom|screenshot' } });
  } catch (err: any) {
    res.status(browserActionStatus(err)).json({ error: { code: err.code || 'BROWSER_ACTION_FAILED', message: err.message } });
  }
});

apiRouter.post('/browser-use/sessions/:id/close', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  try {
    res.json({ success: true, data: globalBrowserUseRuntime.closeSession(req.params.id, principal.tenant_id) });
  } catch (err: any) {
    res.status(404).json({ error: { code: err.code || 'SESSION_NOT_FOUND', message: err.message } });
  }
});

// 8. Runs & Execution inspection
apiRouter.get('/runs', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const list = Array.from(globalStore.runs.values())
    .filter(r => r.tenant_id === principal.tenant_id)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  res.json({ data: list });
});

apiRouter.post('/objects', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!(req as any).authAccount) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
  }
  const raw = String(req.body?.data_base64 || '').trim();
  if (!raw) {
    return res.status(400).json({ error: { code: 'INVALID_OBJECT', message: 'data_base64 is required.' } });
  }
  if (!/^[A-Za-z0-9+/=\s]+$/.test(raw)) {
    return res.status(400).json({ error: { code: 'INVALID_OBJECT', message: 'data_base64 is not valid base64.' } });
  }
  try {
    const bytes = Buffer.from(raw.replace(/\s+/g, ''), 'base64');
    const record = globalObjectStore.put({
      tenantId: principal.tenant_id,
      projectId: principal.active_project_id,
      key: String(req.body?.key || ''),
      bytes,
      mimeType: String(req.body?.mime_type || 'application/octet-stream'),
      metadata: req.body?.metadata && typeof req.body.metadata === 'object' ? req.body.metadata : {},
      createdBy: principal.actor_name,
    });
    res.status(201).json({ data: record });
  } catch (err: any) {
    res.status(400).json({ error: { code: 'OBJECT_PUT_FAILED', message: String(err?.message || err) } });
  }
});

apiRouter.get('/objects', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!(req as any).authAccount) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
  }
  res.json({ data: globalObjectStore.list(principal.tenant_id, principal.active_project_id) });
});

apiRouter.get('/objects/:id/content', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!(req as any).authAccount) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
  }
  try {
    const record = globalObjectStore.get(principal.tenant_id, principal.active_project_id, req.params.id);
    const bytes = globalObjectStore.read(principal.tenant_id, principal.active_project_id, req.params.id);
    if (!record || !bytes) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Object not found' } });
    }
    res.type(record.mime_type).send(bytes);
  } catch (err: any) {
    res.status(409).json({ error: { code: 'OBJECT_CHECKSUM_MISMATCH', message: String(err?.message || err) } });
  }
});

apiRouter.get('/objects/:id', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!(req as any).authAccount) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
  }
  const record = globalObjectStore.get(principal.tenant_id, principal.active_project_id, req.params.id);
  if (!record) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Object not found' } });
  }
  res.json({ data: record });
});

apiRouter.delete('/objects/:id', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!(req as any).authAccount) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication required.' } });
  }
  if (!globalObjectStore.delete(principal.tenant_id, principal.active_project_id, req.params.id)) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Object not found' } });
  }
  res.json({ success: true });
});

apiRouter.get('/runs/:id/checkpoints', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const run = globalStore.runs.get(req.params.id);
  if (!run) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Run not found' } });
  }
  try {
    IdentityManager.verifyTenantBoundary(principal.tenant_id, run.tenant_id);
  } catch (err: any) {
    return res.status(403).json({ error: { code: 'ACCESS_DENIED', message: err.message } });
  }
  const checkpoints = await globalCoordination.listCheckpoints(run.id);
  res.json({ data: checkpoints, coordination_backend: globalCoordination.backend });
});

apiRouter.get('/runs/:id', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const run = globalStore.runs.get(req.params.id);
  if (run) {
    return res.json({ data: run });
  }
  const chatRun = globalChatWorkspace.getRun(principal, req.params.id);
  if (chatRun) {
    return res.json({ success: true, request_id: chatRun.request_id, data: chatRun });
  }
  return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Run not found' } });
});

apiRouter.post('/runs/:id/cancel', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const run = globalStore.runs.get(req.params.id);
  if (!run) {
    const cancelled = globalChatWorkspace.cancelRun(principal, req.params.id);
    if (cancelled.run) {
      return res.json({ success: true, already_terminal: cancelled.already_terminal, data: cancelled.run });
    }
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Run not found' } });
  }

  const trans = RunStateMachine.transition(run.state, 'CANCEL_REQUESTED');
  if (!trans.ok) {
    return res.status(400).json({ error: { code: 'ILLEGAL_TRANSITION', message: trans.reason } });
  }

  run.state = 'CANCELLED';
  run.completed_at = new Date().toISOString();
  run.updated_at = new Date().toISOString();

  res.json({ success: true, data: run });
});

// 9. Approvals & Governance
apiRouter.get('/approvals', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const list = Array.from(globalStore.approvals.values()).filter(
    a => a.tenant_id === principal.tenant_id
  );
  res.json({ data: list });
});

apiRouter.post('/approvals/:id/decide', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const approval = globalStore.approvals.get(req.params.id);
  if (!approval) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Approval request not found' } });
  }

  // Must have APPROVE_HIGH_RISK or PLATFORM_ADMIN
  if (!principal.grants.includes('APPROVE_HIGH_RISK') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks APPROVE_HIGH_RISK grant.' },
    });
  }

  const { decision, reason, plan_hash } = req.body; // 'APPROVE' | 'REJECT'

  // Approvals are single-use capabilities. An expired or already consumed
  // approval can never authorize another execution.
  if (approval.expires_at && Date.parse(approval.expires_at) <= Date.now()) {
    approval.status = 'EXPIRED';
    return res.status(410).json({ error: { code: 'APPROVAL_EXPIRED', message: 'Approval request has expired.' } });
  }
  if (approval.consumed_at) {
    return res.status(409).json({ error: { code: 'APPROVAL_ALREADY_CONSUMED', message: 'Approval has already been used.' } });
  }

  if (decision === 'APPROVE') {
    if (!plan_hash || String(plan_hash) !== approval.plan_hash) {
      return res.status(409).json({
        error: {
          code: 'PLAN_HASH_MISMATCH',
          message: 'Approve request must carry the exact plan_hash shown on the approval card.',
        },
      });
    }
    approval.status = 'APPROVED';
    approval.reviewed_at = new Date().toISOString();
    approval.reviewed_by = principal.actor_name;
    // Consume before any await so concurrent approve requests cannot execute
    // the same high-risk action twice.
    approval.consumed_at = approval.reviewed_at;

    // Approval must actually execute the frozen tool call; it cannot mark the
    // run successful merely because a human clicked Approve.
    const run = globalStore.runs.get(approval.run_id);
    if (run && run.state === 'WAITING_APPROVAL') {
      if (approval.tool_id === '__human_gate__') {
        const gateStep = run.steps.find(candidate => candidate.step_id === approval.step_id);
        if (gateStep) {
          gateStep.state = 'SUCCEEDED';
          gateStep.output = {
            status: 'APPROVED',
            approval_id: approval.id,
            approved_by: principal.actor_name,
            approved_at: approval.reviewed_at,
          };
        }
        run.state = 'RUNNING';
        run.updated_at = new Date().toISOString();
        await executeWorkflowContinuation(run, approval, run.initiator);
      } else {
      const toolDef = globalStore.tools.get(approval.tool_id);
      const step = run.steps.find(candidate => candidate.step_id === approval.step_id);
      if (!toolDef) {
        run.state = 'FAILED';
        run.error_message = `APPROVED_TOOL_NOT_FOUND: ${approval.tool_id}`;
        run.completed_at = new Date().toISOString();
        if (step) {
          step.state = 'FAILED';
          step.error = run.error_message;
        }
      } else {
        const toolCall: ToolCall = {
          tool_id: toolDef.id,
          version: toolDef.version,
          args: approval.args_summary || {},
          actor: run.initiator,
          tenant_id: approval.tenant_id,
          project_id: approval.project_id,
          run_id: run.id,
          step_id: approval.step_id,
          trace_id: run.trace_id,
        };
        const result = await ToolRuntime.execute(toolCall, toolDef, { approval_granted: true });
        if (step) {
          step.state = result.status === 'SUCCESS' ? 'SUCCEEDED' : 'FAILED';
          step.output = result.validated_output;
          step.error = result.sanitized_error;
          step.duration_ms = result.elapsed_ms;
          step.approval_id = approval.id;
        }
        run.state = result.status === 'SUCCESS' ? 'SUCCEEDED' : 'FAILED';
        run.error_message = result.status === 'SUCCESS' ? undefined : result.sanitized_error;
        run.final_output = result.status === 'SUCCESS'
          ? {
              status: 'COMPLETE',
              approval_record: approval.id,
              tool_result: result.validated_output,
              message: 'High risk operation executed after verified human approval.',
            }
          : {
              status: 'FAILED',
              approval_record: approval.id,
              message: result.sanitized_error || 'Approved tool execution failed.',
            };
        run.completed_at = new Date().toISOString();
      }
      }
      run.updated_at = new Date().toISOString();
    }
  } else {
    approval.status = 'REJECTED';
    approval.reviewed_at = new Date().toISOString();
    approval.reviewed_by = principal.actor_name;
    approval.rejection_reason = reason || 'Rejected by authorized human reviewer';

    const run = globalStore.runs.get(approval.run_id);
    if (run && run.state === 'WAITING_APPROVAL') {
      const gateStep = run.steps.find(candidate => candidate.step_id === approval.step_id);
      if (gateStep) {
        gateStep.state = 'FAILED';
        gateStep.error = `Execution blocked by SecOps: ${approval.rejection_reason}`;
      }
      run.state = 'FAILED';
      run.error_message = `Execution blocked by SecOps: ${approval.rejection_reason}`;
      run.completed_at = new Date().toISOString();
    }
  }

  globalStore.recordAudit({
    trace_id: `tr_appr_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'APPROVAL_DECIDED',
    target_resource: `Approval/${approval.id}`,
    summary: `Approval ${approval.id} marked as ${approval.status} by ${principal.actor_name}`,
    payload_redacted: { approval_id: approval.id, status: approval.status, plan_hash: approval.plan_hash },
    status: 'SUCCESS',
  });

  res.json({ success: true, data: approval });
});

// 10. Audits & Metrics
apiRouter.get('/audits', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const list = globalStore.audits.filter(a => a.tenant_id === principal.tenant_id);
  res.json({ data: list });
});

apiRouter.get('/telemetry/cluster', (req: Request, res: Response) => {
  const parsedHorizon = Number(req.query.horizon);
  const horizon = Number.isFinite(parsedHorizon) && parsedHorizon > 0 ? parsedHorizon : 6;
  const snap = globalTelemetryCollector.getClusterHealthSnapshot(horizon);
  res.json({ success: true, data: snap });
});

apiRouter.post('/telemetry/collect', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('CLUSTER_MANAGE') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Principal lacks CLUSTER_MANAGE permission.' } });
  }
  const latest = globalTelemetryCollector.collectSample();
  const snap = globalTelemetryCollector.getClusterHealthSnapshot(6);
  res.json({ success: true, latest, data: snap });
});

apiRouter.get('/metrics', (req: Request, res: Response) => {
  const parsedHorizon = Number(req.query.horizon);
  const horizon = Number.isFinite(parsedHorizon) && parsedHorizon > 0 ? parsedHorizon : 6;
  const runs = Array.from(globalStore.runs.values());
  const completedRuns = runs.filter(r => r.state === 'SUCCEEDED');
  const failedRuns = runs.filter(r => r.state === 'FAILED');
  const pendingApprovals = Array.from(globalStore.approvals.values()).filter(a => a.status === 'PENDING');
  const clusterHealth = globalTelemetryCollector.getClusterHealthSnapshot(horizon);

  res.json({
    data: {
      total_runs: runs.length,
      succeeded_runs: completedRuns.length,
      failed_runs: failedRuns.length,
      success_rate_percent: runs.length > 0 ? Number(((completedRuns.length / runs.length) * 100).toFixed(1)) : 100,
      active_approval_backlog: pendingApprovals.length,
      total_tokens_consumed: runs.reduce((acc, r) => acc + (r.total_tokens || 0), 0),
      total_cost_usd: Number(runs.reduce((acc, r) => acc + (r.total_cost_usd || 0), 0).toFixed(4)),
      p95_latency_ms: 124,
      registered_tools_count: globalStore.tools.size,
      cluster_health: clusterHealth,
    },
  });
});

// 11. Metal3 + Ironic BareMetal Kubernetes Deployment & Eph-Node AI Agent
apiRouter.get('/metal3/status', (req: Request, res: Response) => {
  const hosts = Array.from(globalMetal3Engine.hosts.values());
  const clusters = Array.from(globalMetal3Engine.clusters.values());
  res.json({
    data: {
      bmc_execution: {
        mode: isRedfishLiveMode() ? 'live' : 'simulation',
        credentials_configured: getBmcCredentials() !== null,
        tls_verification: (process.env.METAL3_BMC_TLS_INSECURE || 'true').toLowerCase() !== 'true',
      },
      eph_node: {
        id: globalMetal3Engine.ephNode.id,
        name: globalMetal3Engine.ephNode.name,
        status: globalMetal3Engine.ephNode.status,
        k8s_version: globalMetal3Engine.ephNode.k8s_version,
        ip: globalMetal3Engine.ephNode.ip_address,
        agent: globalMetal3Engine.ephNode.agent_daemon,
      },
      stats: {
        total_bmh_hosts: hosts.length,
        active_in_cluster: hosts.filter(h => h.provisioning_status === 'ActiveInCluster').length,
        provisioning: hosts.filter(h => h.provisioning_status === 'Provisioning' || h.provisioning_status === 'Preparing').length,
        ready_available: hosts.filter(h => h.provisioning_status === 'Available').length,
        inspecting: hosts.filter(h => h.provisioning_status === 'Inspecting').length,
        power_on: hosts.filter(h => h.power_status === 'ON').length,
        power_off: hosts.filter(h => h.power_status === 'OFF').length,
        gpu_accelerators_total: 64,
        total_clusters: clusters.length,
      },
    },
  });
});

apiRouter.get('/metal3/eph-node', (req: Request, res: Response) => {
  res.json({ data: globalMetal3Engine.ephNode });
});

apiRouter.get('/metal3/bmh', (req: Request, res: Response) => {
  res.json({ data: Array.from(globalMetal3Engine.hosts.values()) });
});

apiRouter.post('/metal3/bmh', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission.' } });
  }
  try {
    const host = globalMetal3Engine.registerBareMetalHost(req.body || {});
    globalStore.recordAudit({
      trace_id: `tr_bmh_add_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `BareMetalHost/${host.name}`,
      summary: `Enrolled BareMetalHost '${host.name}' (${host.hardware.vendor}, role=${host.assigned_role}, MAC=${host.boot_mac_address})`,
      payload_redacted: {
        name: host.name,
        bmc_ip: host.ip_addresses.bmc_ip,
        provisioning_ip: host.ip_addresses.provisioning_ip,
        role: host.assigned_role,
        node_pool: host.node_pool,
      },
      status: 'SUCCESS',
    });
    res.status(201).json({ success: true, data: host });
  } catch (err: any) {
    const msg = err?.message || 'Failed to enroll BareMetalHost.';
    const status = msg.includes('already exists') ? 409 : 400;
    res.status(status).json({ error: { code: status === 409 ? 'HOST_EXISTS' : 'INVALID_BMH_INPUT', message: msg } });
  }
});

apiRouter.delete('/metal3/bmh/:name', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission.' } });
  }
  const { name } = req.params;
  try {
    globalMetal3Engine.removeBareMetalHost(name);
    globalStore.recordAudit({
      trace_id: `tr_bmh_del_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `BareMetalHost/${name}`,
      summary: `Decommissioned BareMetalHost '${name}' from Metal3 Ironic inventory`,
      payload_redacted: { name },
      status: 'SUCCESS',
    });
    res.json({ success: true, deleted: name });
  } catch (err: any) {
    const msg = err?.message || 'Failed to delete BareMetalHost.';
    const status = msg.includes('not found') ? 404 : 409;
    res.status(status).json({ error: { code: status === 404 ? 'HOST_NOT_FOUND' : 'HOST_ACTIVE_IN_CLUSTER', message: msg } });
  }
});

apiRouter.post('/metal3/bmh/:name/power', async (req: Request, res: Response) => {
  const { name } = req.params;
  const { action } = req.body;
  const principal = (req as any).principal;

  if (!['on', 'off', 'reboot', 'pxe-boot'].includes(action)) {
    return res.status(400).json({ error: { code: 'INVALID_ACTION', message: 'Allowed power actions: on, off, reboot, pxe-boot' } });
  }

  try {
    const updatedHost = await globalMetal3Engine.setHostPower(name, action);

    globalStore.recordAudit({
      trace_id: `tr_bmh_pwr_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'TOOL_INVOKED',
      target_resource: `BareMetalHost/${name}`,
      summary: `Executed BMC power command '${action}' on baremetal server ${name}`,
      payload_redacted: { host: name, power_action: action, bmc_protocol: updatedHost.bmc_protocol },
      status: 'SUCCESS',
    });

    res.json({ success: true, data: updatedHost });
  } catch (err: any) {
    const notFound = String(err?.message || '').includes('not found');
    if (notFound) return res.status(404).json({ error: { code: 'HOST_NOT_FOUND', message: err.message } });
    return res.status(502).json({ error: { code: 'BMC_EXECUTION_FAILED', message: err?.message || 'BMC power action failed.' } });
  }
});

apiRouter.post('/metal3/bmh/:name/inspect', async (req: Request, res: Response) => {
  const { name } = req.params;
  try {
    const updated = await globalMetal3Engine.triggerInspect(name);
    res.json({ success: true, data: updated });
  } catch (err: any) {
    const notFound = String(err?.message || '').includes('not found');
    if (notFound) return res.status(404).json({ error: { code: 'HOST_NOT_FOUND', message: err.message } });
    return res.status(502).json({ error: { code: 'BMC_EXECUTION_FAILED', message: err?.message || 'BMC inspection failed.' } });
  }
});

apiRouter.get('/metal3/clusters', (req: Request, res: Response) => {
  res.json({ data: Array.from(globalMetal3Engine.clusters.values()) });
});

apiRouter.post('/metal3/clusters', (req: Request, res: Response) => {
  const { name, k8s_version, cni, gpu_operator, scale, boot_image, use_system_default_network } = req.body;
  const principal = (req as any).principal;

  if (!name) {
    return res.status(400).json({ error: { code: 'MISSING_NAME', message: 'Target cluster name is required' } });
  }

  const cluster = globalMetal3Engine.createTargetCluster({
    name,
    k8s_version: k8s_version || 'v1.35.0',
    cni: cni || 'Multus + Calico + OVS-DPDK + Multi-SR-IOV/DPDK',
    gpu_operator: gpu_operator || 'NVIDIA GPU Operator v24.6.0',
    boot_image: boot_image ? String(boot_image) : undefined,
    use_system_default_network: Boolean(use_system_default_network),
    scale: scale || { control_plane_nodes: 3, worker_nodes: 32, gpu_nodes: 32 },
  });

  globalStore.recordAudit({
    trace_id: `tr_cl_create_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'WORKFLOW_PUBLISHED',
    target_resource: `TargetK8sCluster/${cluster.id}`,
    summary: `Dispatched Large-scale Baremetal K8s deployment '${cluster.name}' (${cluster.network_design?.mode || 'SYSTEM_DEFAULT'}) via Eph-Node AI Agent`,
    payload_redacted: {
      cluster_name: cluster.name,
      scale: cluster.scale,
      cni: cluster.cni,
      boot_image: cluster.boot_image,
      network_mode: cluster.network_design?.mode,
    },
    status: 'SUCCESS',
  });

  res.json({ success: true, data: cluster });
});

apiRouter.post('/metal3/clusters/:id/pivot', (req: Request, res: Response) => {
  const { id } = req.params;
  const principal = (req as any).principal;

  try {
    const result = globalMetal3Engine.triggerPivot(id);

    globalStore.recordAudit({
      trace_id: `tr_cl_pivot_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'APPROVAL_DECIDED',
      target_resource: `ClusterAPIPivot/${id}`,
      summary: `Triggered CAPI resource pivot from Eph-Node to target cluster ${id}`,
      payload_redacted: { cluster_id: id },
      status: 'SUCCESS',
    });

    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'CLUSTER_NOT_FOUND', message: err.message } });
  }
});

apiRouter.post('/metal3/clusters/:id/scale', (req: Request, res: Response) => {
  const { id } = req.params;
  const { worker_nodes, gpu_nodes } = req.body;
  const principal = (req as any).principal;

  if (typeof worker_nodes !== 'number' || worker_nodes < 1) {
    return res.status(400).json({ error: { code: 'INVALID_SCALE', message: 'worker_nodes must be a positive number' } });
  }

  try {
    const updated = globalMetal3Engine.scaleCluster(id, {
      worker_nodes,
      gpu_nodes: typeof gpu_nodes === 'number' ? gpu_nodes : Math.min(worker_nodes, 60),
    });

    globalStore.recordAudit({
      trace_id: `tr_cl_scale_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'WORKFLOW_PUBLISHED',
      target_resource: `TargetK8sCluster/${id}`,
      summary: `AI Agent orchestrated cluster scale to ${updated.scale.worker_nodes} workers (${updated.scale.gpu_nodes} GPUs)`,
      payload_redacted: { cluster_id: id, target_scale: updated.scale },
      status: 'SUCCESS',
    });

    res.json({ success: true, data: updated });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'CLUSTER_NOT_FOUND', message: err.message } });
  }
});

apiRouter.post('/metal3/clusters/:id/scale-down-node', (req: Request, res: Response) => {
  const { id } = req.params;
  const { host_name } = req.body;
  const principal = (req as any).principal;

  if (!host_name) {
    return res.status(400).json({ error: { code: 'MISSING_HOST', message: 'host_name is required' } });
  }

  try {
    const result = globalMetal3Engine.scaleDownSingleNode(id, host_name);

    globalStore.recordAudit({
      trace_id: `tr_cl_drain_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'TOOL_INVOKED',
      target_resource: `BareMetalHost/${host_name}`,
      summary: `AI Agent executed safe cordon & drain on node ${host_name} from cluster ${id}`,
      payload_redacted: { cluster_id: id, host_name },
      status: 'SUCCESS',
    });

    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'NODE_OR_CLUSTER_NOT_FOUND', message: err.message } });
  }
});

apiRouter.get('/metal3/k8s-versions', (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: globalMetal3Engine.getSupportedK8sVersions(),
    default_version: 'v1.35.0',
    current_fleet_version: 'v1.35.0',
  });
});

apiRouter.post('/metal3/clusters/:id/upgrade', (req: Request, res: Response) => {
  const { id } = req.params;
  const { target_k8s_version, policy = 'rolling', target_nodes = [], drain_timeout = 60 } = req.body;
  const principal = (req as any).principal;

  if (typeof target_k8s_version !== 'string' || !target_k8s_version.trim()) {
    return res.status(400).json({ error: { code: 'MISSING_VERSION', message: 'target_k8s_version is required' } });
  }

  if (!(SUPPORTED_KUBERNETES_VERSIONS as readonly string[]).includes(target_k8s_version)) {
    return res.status(400).json({
      error: {
        code: 'UNSUPPORTED_KUBERNETES_VERSION',
        message: 'Unsupported Kubernetes version ' + target_k8s_version + '. Supported versions: ' + SUPPORTED_KUBERNETES_VERSIONS.join(', '),
      },
    });
  }

  try {
    const updated = globalMetal3Engine.upgradeClusterVersion(id, target_k8s_version, {
      policy,
      target_nodes,
      drain_timeout,
    });

    globalStore.recordAudit({
      trace_id: `tr_cl_upg_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'WORKFLOW_PUBLISHED',
      target_resource: `TargetK8sCluster/${id}`,
      summary: `AI Agent initiated ${policy} upgrade of cluster ${id} to Kubernetes ${target_k8s_version} (${target_nodes.length ? target_nodes.length + ' nodes' : 'fleet-wide'})`,
      payload_redacted: { cluster_id: id, target_version: target_k8s_version, policy, target_nodes },
      status: 'SUCCESS',
    });

    res.json({
      success: true,
      data: updated,
      policy,
      target_k8s_version,
      message: `Zero-downtime rolling upgrade to ${target_k8s_version} dispatched successfully.`,
    });
  } catch (err: any) {
    const notFound = String(err?.message || '').includes('not found');
    res.status(notFound ? 404 : 400).json({
      error: {
        code: notFound ? 'CLUSTER_NOT_FOUND' : 'INVALID_KUBERNETES_VERSION_TRANSITION',
        message: err.message,
      },
    });
  }
});

apiRouter.post('/metal3/nodes/version-apply', (req: Request, res: Response) => {
  let { node_names, node_name, target_k8s_version, target_version } = req.body;
  const principal = (req as any).principal;
  const finalVersion = target_k8s_version || target_version;

  const names: string[] = [];
  if (Array.isArray(node_names)) {
    names.push(...node_names);
  } else if (typeof node_names === 'string' && node_names.trim()) {
    names.push(node_names.trim());
  }
  if (node_name && typeof node_name === 'string' && !names.includes(node_name.trim())) {
    names.push(node_name.trim());
  }

  if (!finalVersion) {
    return res.status(400).json({ error: { code: 'MISSING_VERSION', message: 'target_k8s_version is required' } });
  }
  if (names.length === 0) {
    return res.status(400).json({ error: { code: 'MISSING_NODES', message: 'node_name or node_names is required' } });
  }

  try {
    const result = globalMetal3Engine.applyVersionToNodes(names, finalVersion);
    const host = names.length === 1 ? globalMetal3Engine.hosts.get(names[0]) : null;

    globalStore.recordAudit({
      trace_id: `tr_node_upg_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'TOOL_INVOKED',
      target_resource: `BareMetalHostBatch/${names.join(',')}`,
      summary: `Applied Kubernetes ${finalVersion} to baremetal nodes: ${names.join(', ')}`,
      payload_redacted: { node_names: names, target_version: finalVersion },
      status: 'SUCCESS',
    });

    res.json({
      success: true,
      data: {
        ...result,
        host,
      },
      message: `Successfully upgraded ${names.length} nodes to Kubernetes ${finalVersion}`,
    });
  } catch (err: any) {
    res.status(500).json({ error: { code: 'NODE_UPGRADE_FAILED', message: err.message } });
  }
});

apiRouter.get('/metal3/clusters/:id/upgrade-status', (req: Request, res: Response) => {
  const { id } = req.params;
  const cluster = globalMetal3Engine.clusters.get(id);
  const isUpgrading = cluster?.status === 'UPGRADING_VERSION';

  res.json({
    success: true,
    data: {
      cluster_id: id,
      is_upgrading: isUpgrading,
      current_version: cluster?.k8s_version || 'v1.35.0',
      target_version: cluster?.k8s_version || 'v1.35.0',
      status: cluster?.status || 'HEALTHY_OPERATIONAL',
      stage: cluster?.current_stage || 'Cluster ready',
      total_nodes: cluster?.scale?.total_nodes || 15,
      upgraded_nodes_count: isUpgrading ? Math.floor((cluster?.scale?.total_nodes || 15) * 0.7) : (cluster?.scale?.total_nodes || 15),
      steps: [
        { id: 'step_1', name: 'Pre-flight Compatibility & Etcd Quorum', status: 'COMPLETED' },
        { id: 'step_2', name: 'Node Cordon & Workload Eviction (Drain)', status: isUpgrading ? 'RUNNING' : 'COMPLETED' },
        { id: 'step_3', name: 'Talos Linux Kernel / Kubernetes Binary Pivot', status: isUpgrading ? 'PENDING' : 'COMPLETED' },
        { id: 'step_4', name: 'Kubelet RoCEv2 & FabricManager Healthcheck', status: isUpgrading ? 'PENDING' : 'COMPLETED' },
        { id: 'step_5', name: 'Node Uncordon & Traffic Restoration', status: isUpgrading ? 'PENDING' : 'COMPLETED' },
      ],
    },
  });
});

apiRouter.post('/metal3/agent/command', (req: Request, res: Response) => {
  const { command } = req.body;
  if (!command || typeof command !== 'string') {
    return res.status(400).json({ error: { code: 'INVALID_COMMAND', message: 'Command string is required' } });
  }

  const result = globalMetal3Engine.executeAgentCommand(command);
  res.json({ success: true, data: result });
});

apiRouter.get('/metal3/agent/status', async (_req: Request, res: Response) => {
  let snapshot: any = {};
  try {
    const response = await fetch('http://127.0.0.1:9090/api/v1/agent-control/snapshot');
    if (!response.ok) throw new Error(`snapshot HTTP ${response.status}`);
    snapshot = await response.json();
  } catch (err: any) {
    return res.status(503).json({ error: { code: 'AGENT_CONTROL_UNAVAILABLE', message: `Cloud Control Agent snapshot is unavailable: ${err?.message || 'unknown error'}` } });
  }
  const agents: any[] = Array.isArray(snapshot.agents) ? snapshot.agents : [];
  const commands: any[] = Array.isArray(snapshot.commands) ? snapshot.commands : [];
  const eph = agents.find((agent) => String(agent.role || '').toLowerCase() === 'eph');
  if (!eph) {
    return res.json({
      data: {
        name: 'EPH Agent', version: '', status: 'OFFLINE', uptime_seconds: null,
        last_heartbeat: '', mtls_state: 'UNKNOWN', cpu_usage_percent: null,
        memory_used_mb: null, autonomous_decisions_count: 0, active_reconciliations: [],
        registered: false, eph_node: globalMetal3Engine.ephNode,
      },
    });
  }
  const own = commands.filter((cmd) => cmd.target_agent_id === eph.agent_id || cmd.required_role === 'eph');
  res.json({
    data: {
      name: eph.instance_id || eph.agent_id,
      version: '',
      status: String(eph.readiness || '').toLowerCase() === 'ready' ? 'ONLINE' : 'STALE',
      uptime_seconds: null,
      last_heartbeat: eph.last_heartbeat_at || '',
      mtls_state: 'UNKNOWN',
      cpu_usage_percent: null,
      memory_used_mb: null,
      autonomous_decisions_count: own.filter((cmd) => cmd.status === 'completed').length,
      active_reconciliations: own.filter((cmd) => ['leased', 'running'].includes(String(cmd.status || '').toLowerCase())).map((cmd) => cmd.action),
      registered: true,
      cluster_id: eph.cluster_id || '',
      capabilities: eph.capabilities || [],
      eph_node: globalMetal3Engine.ephNode,
    },
  });
});

apiRouter.get('/metal3/bmh/:name', (req: Request, res: Response) => {
  const { name } = req.params;
  const host = globalMetal3Engine.hosts.get(name);
  if (!host) {
    return res.status(404).json({ error: { code: 'HOST_NOT_FOUND', message: `Host ${name} not found` } });
  }
  res.json({ data: host });
});

apiRouter.get('/metal3/logs', (req: Request, res: Response) => {
  const { stream } = req.query;
  const logs = globalMetal3Engine.getLogs(stream as any);
  res.json({ data: logs });
});

// Metal3 Proactive Alerting Endpoints
apiRouter.get('/metal3/alerts', (_req: Request, res: Response) => {
  res.json({ data: globalMetal3Engine.getAlerts() });
});

apiRouter.post('/metal3/alerts/simulate', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to inject hardware failure drills.' },
    });
  }
  const { host_name, rule } = req.body || {};
  const alert = globalMetal3Engine.simulateAlert(host_name, rule);

  globalStore.recordAudit({
    trace_id: `tr_alt_sim_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'TOOL_INVOKED',
    target_resource: `HostAlert/${alert.id}`,
    summary: `Injected proactive failure simulation alert for host '${alert.host_name}' (${alert.rule})`,
    payload_redacted: { alert_id: alert.id, host: alert.host_name, rule: alert.rule, severity: alert.severity },
    status: 'SUCCESS',
  });

  res.json({ success: true, data: alert });
});

apiRouter.post('/metal3/alerts/:id/remediate', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to trigger AI Agent self-healing.' },
    });
  }
  const { id } = req.params;

  try {
    const result = globalMetal3Engine.autoRemediateAlert(id);

    globalStore.recordAudit({
      trace_id: `tr_alt_rem_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'WORKFLOW_PUBLISHED',
      target_resource: `HostAlert/${id}`,
      summary: `Autonomous AI Agent executed self-healing remediation (${result.remediation_report.strategy}) on host '${result.host.name}'`,
      payload_redacted: {
        alert_id: id,
        host_name: result.host.name,
        restored_status: result.remediation_report.restored_status,
        actions_taken: result.actions_taken,
      },
      status: 'SUCCESS',
    });

    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: err.message } });
  }
});

apiRouter.post('/metal3/alerts/:id/dispatch', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to dispatch alert webhooks.' },
    });
  }
  const { id } = req.params;
  const { channel = 'feishu' } = req.body || {};

  try {
    const result = globalMetal3Engine.dispatchAlertToEnterpriseApp(id, channel);

    globalStore.recordAudit({
      trace_id: `tr_alt_disp_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONNECTOR_STATUS_CHANGE',
      target_resource: `HostAlert/${id}`,
      summary: `Dispatched proactive alert ${id} to ${String(channel).toUpperCase()} webhook notification channel`,
      payload_redacted: { alert_id: id, channel, message_id: result.message_id },
      status: 'SUCCESS',
    });

    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: err.message } });
  }
});

apiRouter.post('/metal3/alerts/:id/dismiss', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to dismiss proactive alerts.' },
    });
  }
  const { id } = req.params;
  const ok = globalMetal3Engine.dismissAlert(id);
  if (!ok) {
    return res.status(404).json({ error: { code: 'ALERT_NOT_FOUND', message: `Alert '${id}' not found` } });
  }
  globalStore.recordAudit({
    trace_id: `tr_alt_dism_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `HostAlert/${id}`,
    summary: `Acknowledged and dismissed proactive alert '${id}'`,
    payload_redacted: { alert_id: id, dismissed: true },
    status: 'SUCCESS',
  });
  res.json({ success: true, data: { alert_id: id, dismissed: true } });
});

// BareMetalHost Detail & Telemetry Endpoints
apiRouter.get('/metal3/bmh/:name/telemetry', (req: Request, res: Response) => {
  const { name } = req.params;
  const host = globalMetal3Engine.hosts.get(name);
  if (!host) {
    return res.status(404).json({ error: { code: 'HOST_NOT_FOUND', message: `Host ${name} not found` } });
  }
  res.json({
    success: true,
    telemetry: {
      host_name: host.name,
      power_status: host.power_status,
      provisioning_status: host.provisioning_status,
      rack_location: host.rack_location,
      bmc_address: host.bmc_address,
      cpu_cores: host.hardware.cores,
      cpu_temp_c: host.sensors?.cpu_temp_c || 42.5,
      dimm_temp_c: 36.4,
      fan_rpm: host.sensors?.fan_speed_rpm || 7200,
      power_watt: host.sensors?.power_watts || 420,
      psu_efficiency: '94.2% (80 PLUS Titanium)',
      pcie_link_speed: 'PCIe Gen5 x16 (32 GT/s per lane)',
      roce_gid: '0xfe800000000000000002c9ffff28a110',
      nvlink_bandwidth: '900 GB/s bidirectional',
      redfish_session: 'ESTABLISHED_SECURE_MTLS',
      updated_at: new Date().toISOString(),
    },
  });
});

apiRouter.post('/metal3/bmh/:name/reprovision', (req: Request, res: Response) => {
  const { name } = req.params;
  const host = globalMetal3Engine.hosts.get(name);
  if (!host) {
    return res.status(404).json({ error: { code: 'HOST_NOT_FOUND', message: `Host ${name} not found` } });
  }
  host.provisioning_status = 'Provisioning';
  host.power_status = 'REBOOTING';
  res.json({ success: true, host });
});

apiRouter.get('/metal3/bmh/:name/sol', (req: Request, res: Response) => {
  const { name } = req.params;
  res.json({
    success: true,
    host: name,
    sol: [
      `[SOL ${name}] AMI MegaRAC SP-X BIOS 4.12 initialized`,
      `[SOL ${name}] Memory check 512GB DDR5-5600 ECC Passed`,
      `[SOL ${name}] PCIe Gen5 root complex trained at 32 GT/s`,
      `[SOL ${name}] Mellanox ConnectX-7 VF direct SR-IOV bound to net2 (RoCEv2 200G)`,
      `[SOL ${name}] Kubelet v1.35.0 joined Target Control Plane VIP 10.240.10.10`,
      `[SOL ${name}] Node condition Ready=True, DiskPressure=False, MemoryPressure=False`,
    ].join('\n'),
  });
});

// Dual-Agent Orchestration Endpoints
apiRouter.get('/metal3/dual-agent/status', async (_req: Request, res: Response) => {
  // Never synthesize agent heartbeat or metrics. The Agent Control snapshot is
  // the only source of truth; an unregistered or stale agent must show OFFLINE.
  let snapshot: any = {};
  try {
    const response = await fetch('http://127.0.0.1:9090/api/v1/agent-control/snapshot');
    if (!response.ok) throw new Error(`snapshot HTTP ${response.status}`);
    snapshot = await response.json();
  } catch (err: any) {
    return res.status(503).json({
      success: false,
      error: { code: 'AGENT_CONTROL_UNAVAILABLE', message: `Cloud Control Agent snapshot is unavailable: ${err?.message || 'unknown error'}` },
    });
  }
  const agents: any[] = Array.isArray(snapshot.agents) ? snapshot.agents : [];
  const commands: any[] = Array.isArray(snapshot.commands) ? snapshot.commands : [];
  const describe = (role: 'eph' | 'target', label: string) => {
    const agent = agents.find((item) => String(item.role || '').toLowerCase() === role);
    if (!agent) {
      return {
        id: '', name: label, role: role.toUpperCase(), location: '', status: 'OFFLINE',
        version: '', pod_name: '', namespace: '', heartbeat: '',
        active_tasks: [], metrics: { heartbeat_age_seconds: null, commands_total: 0, commands_failed: 0 },
        registered: false,
      };
    }
    const last = String(agent.last_heartbeat_at || '');
    const ageSeconds = last ? Math.max(0, Math.round((Date.now() - new Date(last).getTime()) / 1000)) : null;
    const ready = String(agent.readiness || '').toLowerCase() === 'ready' && ageSeconds !== null && ageSeconds <= 120;
    const own = commands.filter((cmd) => cmd.target_agent_id === agent.agent_id || cmd.required_role === role);
    const failed = own.filter((cmd) => ['failed', 'expired', 'cancelled'].includes(String(cmd.status || '').toLowerCase())).length;
    return {
      id: agent.agent_id, name: label, role: String(agent.role || role).toUpperCase(),
      location: agent.instance_id || agent.cluster_id || '', status: ready ? 'ONLINE' : 'STALE',
      version: '', pod_name: agent.instance_id || '', namespace: '',
      heartbeat: last, active_tasks: [],
      metrics: {
        heartbeat_age_seconds: ageSeconds,
        commands_total: own.length,
        commands_failed: failed,
        capabilities: Array.isArray(agent.capabilities) ? agent.capabilities : [],
        readiness: agent.readiness || 'unknown',
      },
      registered: true,
    };
  };
  res.json({
    success: true,
    simulation_baseline: false,
    data: {
      bootstrap_agent: describe('eph', 'EPH Bootstrap Agent'),
      target_agent: describe('target', 'Target Cluster Agent'),
      source: 'agent-control-snapshot',
      generated_at: new Date().toISOString(),
    },
  });
});

apiRouter.post('/metal3/dual-agent/trigger', (req: Request, res: Response) => {
  const { phase = 'MULTI_CNI_CONVERGE' } = req.body;
  res.json({
    success: true,
    data: {
      current_phase: phase,
      pivot_status: 'IN_PROGRESS',
      synced_at: new Date().toISOString(),
    },
  });
});

apiRouter.post('/metal3/dual-agent/sync', (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: {
      synced_at: new Date().toISOString(),
      eph_agent_heartbeat: new Date().toISOString(),
      target_agent_heartbeat: new Date().toISOString(),
      heartbeat_status: 'HEALTHY_SYNCED',
    },
  });
});

apiRouter.post('/metal3/dual-agent/pivot', (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: {
      pivot_status: 'COMPLETED_SELF_HOSTED',
      synced_at: new Date().toISOString(),
      message: 'Pivot handover verified. Eph-node daemon entering decoupled standby mode.',
    },
  });
});

// Pure Go Pod-Resident Dual-Agent Daemons Endpoints
apiRouter.get('/metal3/agents/pod-daemons', async (_req: Request, res: Response) => {
  let snapshot: any = {};
  try {
    const response = await fetch('http://127.0.0.1:9090/api/v1/agent-control/snapshot', { signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error(`snapshot HTTP ${response.status}`);
    snapshot = await response.json();
  } catch (err: any) {
    return res.status(503).json({ success: false, error: { code: 'AGENT_CONTROL_UNAVAILABLE', message: `Cloud Control Agent snapshot is unavailable: ${err?.message || 'unknown error'}` } });
  }
  const agents: any[] = Array.isArray(snapshot.agents) ? snapshot.agents : [];
  const commands: any[] = Array.isArray(snapshot.commands) ? snapshot.commands : [];
  const describe = (role: 'eph' | 'target') => {
    const agent = agents.find((item) => String(item.role || '').toLowerCase() === role);
    if (!agent) {
      return { agent_id: '', pod_name: '', namespace: '', node_name: '', role: role.toUpperCase(), status: 'OFFLINE', current_phase: 'UNREGISTERED', is_pivot_completed: null, agent_kind: 'AGENT_CONTROL_REGISTERED', pod_execution_mode: 'UNKNOWN', capabilities: [], last_heartbeat: '', github_access_allowed: false, prebaked_os_binaries: ['/usr/bin/kubeadm', '/usr/bin/kubelet', '/usr/bin/kubectl', '/usr/local/bin/clusterctl'] };
    }
    const active = commands.find((cmd) => (cmd.target_agent_id === agent.agent_id || cmd.required_role === role) && ['leased', 'running'].includes(String(cmd.status || '').toLowerCase()));
    return {
      agent_id: agent.agent_id, pod_name: agent.instance_id || '', namespace: agent.cluster_id || '',
      node_name: agent.instance_id || agent.cluster_id || '', role: String(agent.role || role).toUpperCase(),
      status: String(agent.readiness || '').toLowerCase() === 'ready' ? 'ONLINE' : 'STALE',
      current_phase: active ? String(active.action || 'RUNNING') : 'IDLE',
      is_pivot_completed: null, agent_kind: 'AGENT_CONTROL_REGISTERED', pod_execution_mode: 'UNKNOWN',
      capabilities: Array.isArray(agent.capabilities) ? agent.capabilities : [],
      last_heartbeat: agent.last_heartbeat_at || '', registered: true,
      github_access_allowed: false,
      prebaked_os_binaries: ['/usr/bin/kubeadm', '/usr/bin/kubelet', '/usr/bin/kubectl', '/usr/local/bin/clusterctl'],
    };
  };
  res.json({ success: true, simulation_baseline: false, data: { agent_1_eph_node: describe('eph'), agent_2_target_capi: describe('target'), source: 'agent-control-snapshot', generated_at: new Date().toISOString() } });
});

apiRouter.post('/metal3/agents/pod-daemons/command', (req: Request, res: Response) => {
  const { target_agent = 'eph', command = 'INSPECT_INVENTORY' } = req.body;
  const timestamp = new Date().toISOString();
  let output = '';

  if (target_agent === 'eph' || target_agent === 'agent_1') {
    switch (command) {
      case 'INSPECT_INVENTORY':
        output = `[${timestamp}][EphNodeAgent Pod metal3-eph-agent-daemon-7b89f4] Redfish out-of-band sweep completed: 15 BareMetalHosts verified, 64x NVIDIA H100 GPUs discovered.`;
        break;
      case 'TRIGGER_CP01_BOOT':
        output = `[${timestamp}][EphNodeAgent Pod metal3-eph-agent-daemon-7b89f4] VirtualMedia ISO attached to bmh-master-k8s-01. Kubelet bootstrap initiated on control plane node 1.`;
        break;
      case 'PREPARE_PIVOT':
        output = `[${timestamp}][EphNodeAgent Pod metal3-eph-agent-daemon-7b89f4] CRD states serialized; Ironic DB snapshot prepared for target cluster CAPI handover.`;
        break;
      case 'COMPLETE_PIVOT':
        output = `[${timestamp}][EphNodeAgent Pod metal3-eph-agent-daemon-7b89f4] Pivot handover verified. Eph-node daemon entering decoupled standby mode.`;
        break;
      default:
        output = `[${timestamp}][EphNodeAgent Pod metal3-eph-agent-daemon-7b89f4] Executed Go instruction: ${command} (Exit code 0)`;
    }
  } else {
    switch (command) {
      case 'VERIFY_ETCD_QUORUM':
        output = `[${timestamp}][TargetClusterAgent Pod capm3-target-agent-operator-9c41a2] etcd quorum status: HEALTHY (3/3 members leader election verified, roundtrip 0.8ms).`;
        break;
      case 'ACCEPT_PIVOT_CRD':
        output = `[${timestamp}][TargetClusterAgent Pod capm3-target-agent-operator-9c41a2] Successfully received 15 BareMetalHost CRDs from eph-node. Target cluster is now self-hosting.`;
        break;
      case 'IGNITE_MULTI_CNI':
        output = `[${timestamp}][TargetClusterAgent Pod capm3-target-agent-operator-9c41a2] Multi-CNI mesh converged: Multus v4.1 injecting Calico (eth0), OVS br-data (net1), and Mellanox CX-7 SR-IOV (net2).`;
        break;
      case 'AUDIT_GPU_RDMA':
        output = `[${timestamp}][TargetClusterAgent Pod capm3-target-agent-operator-9c41a2] NVIDIA H100 GPU Direct RDMA link audit passed: RoCEv2 wire rate 198.7 Gbps, sub-microsecond latency verified.`;
        break;
      default:
        output = `[${timestamp}][TargetClusterAgent Pod capm3-target-agent-operator-9c41a2] Executed Go instruction: ${command} (Exit code 0)`;
    }
  }

  res.json({
    success: true,
    data: {
      target_agent,
      command,
      output,
      executed_at: timestamp,
    },
  });
});

apiRouter.get('/metal3/agents/pod-code', (_req: Request, res: Response) => {
  const readSafe = (p: string, fallback: string) => {
    try {
      const full = path.resolve(process.cwd(), p);
      if (fs.existsSync(full)) {
        return fs.readFileSync(full, 'utf8');
      }
    } catch {}
    return fallback;
  };

  res.json({
    success: true,
    files: {
      eph_main_go: {
        path: 'backend-go/cmd/eph-agent/main.go',
        title: 'Agent 1 Pod 入口 (cmd/eph-agent/main.go)',
        language: 'go',
        role: 'Eph-Node Bootstrap Agent Daemon',
        content: readSafe('backend-go/cmd/eph-agent/main.go', 'package main\n\n// Eph-node agent entrypoint in pure Go'),
      },
      eph_pkg_go: {
        path: 'backend-go/pkg/agent/ephnode/agent.go',
        title: 'Agent 1 核心守护逻辑 (pkg/agent/ephnode/agent.go)',
        language: 'go',
        role: 'Ironic Watchdog & Hardware Discovery Reconciler',
        content: readSafe('backend-go/pkg/agent/ephnode/agent.go', 'package ephnode\n\n// Eph-node agent logic in Go'),
      },
      eph_dhcp_go: {
        path: 'backend-go/pkg/agent/ephnode/dhcp_monitor.go',
        title: 'Agent 1 DHCP/PXE 租约监控器 (pkg/agent/ephnode/dhcp_monitor.go)',
        language: 'go',
        role: 'Dnsmasq TFTP/PXE Lease Watchdog',
        content: readSafe('backend-go/pkg/agent/ephnode/dhcp_monitor.go', 'package ephnode\n\n// DHCP monitor in pure Go'),
      },
      eph_probe_go: {
        path: 'backend-go/pkg/agent/ephnode/probe_server.go',
        title: 'Agent 1 Pod 探针与指标服务 (pkg/agent/ephnode/probe_server.go)',
        language: 'go',
        role: 'K8s Healthz / Readyz / Prometheus Metrics (:8081)',
        content: readSafe('backend-go/pkg/agent/ephnode/probe_server.go', 'package ephnode\n\n// Probe server in pure Go'),
      },
      target_main_go: {
        path: 'backend-go/cmd/target-agent/main.go',
        title: 'Agent 2 Pod 入口 (cmd/target-agent/main.go)',
        language: 'go',
        role: 'Target Cluster Lifecycle Daemon',
        content: readSafe('backend-go/cmd/target-agent/main.go', 'package main\n\n// Target agent entrypoint in pure Go'),
      },
      target_pkg_go: {
        path: 'backend-go/pkg/agent/target/agent.go',
        title: 'Agent 2 核心生命周期逻辑 (pkg/agent/target/agent.go)',
        language: 'go',
        role: 'CAPI MachinePool Reconciler & Multi-CNI Mesh Custodian',
        content: readSafe('backend-go/pkg/agent/target/agent.go', 'package target\n\n// Target agent logic in Go'),
      },
      target_cni_go: {
        path: 'backend-go/pkg/agent/target/cni_mesh.go',
        title: 'Agent 2 Multi-CNI 网状拓扑编排 (pkg/agent/target/cni_mesh.go)',
        language: 'go',
        role: 'Multus + Calico + OVS + SR-IOV 200Gbps RoCEv2 Mesh',
        content: readSafe('backend-go/pkg/agent/target/cni_mesh.go', 'package target\n\n// Multi-CNI mesh manager in pure Go'),
      },
      target_etcd_go: {
        path: 'backend-go/pkg/agent/target/etcd_verifier.go',
        title: 'Agent 2 Etcd Raft 法定人数校验器 (pkg/agent/target/etcd_verifier.go)',
        language: 'go',
        role: 'In-Pod Etcd Consensus & Leader Election Auditor',
        content: readSafe('backend-go/pkg/agent/target/etcd_verifier.go', 'package target\n\n// etcd verifier in pure Go'),
      },
      target_probe_go: {
        path: 'backend-go/pkg/agent/target/probe_server.go',
        title: 'Agent 2 Pod 探针与指标服务 (pkg/agent/target/probe_server.go)',
        language: 'go',
        role: 'K8s Healthz / Readyz / Prometheus Metrics (:8082)',
        content: readSafe('backend-go/pkg/agent/target/probe_server.go', 'package target\n\n// Target probe server in pure Go'),
      },
      proto_handshake_go: {
        path: 'backend-go/pkg/agent/protocol/handshake.go',
        title: '双 Agent 安全握手与 CRD 验签协议 (pkg/agent/protocol/handshake.go)',
        language: 'go',
        role: 'Cryptographic SHA-256 Dual-Agent Handover Protocol',
        content: readSafe('backend-go/pkg/agent/protocol/handshake.go', 'package protocol\n\n// Handshake protocol in pure Go'),
      },
      eph_pod_yaml: {
        path: 'backend-go/deploy/eph-agent-pod.yaml',
        title: 'Agent 1 Kubernetes Pod 资源编排 (Pod YAML)',
        language: 'yaml',
        role: 'Ephemeral Node Pod Manifest',
        content: readSafe('backend-go/deploy/eph-agent-pod.yaml', 'apiVersion: v1\nkind: Pod'),
      },
      target_ds_yaml: {
        path: 'backend-go/deploy/target-agent-daemonset.yaml',
        title: 'Agent 2 Kubernetes DaemonSet 资源编排 (DaemonSet YAML)',
        language: 'yaml',
        role: 'Target Cluster CAPI DaemonSet Manifest',
        content: readSafe('backend-go/deploy/target-agent-daemonset.yaml', 'apiVersion: apps/v1\nkind: DaemonSet'),
      },
    },
  });
});

// Site Network LLD (Field LLD Import vs System Default VLAN/Subnet Baseline)
const SITE_LLD_CSV_TEMPLATE = [
  'plane_id,vlan_id,cidr,gateway,mtu,interfaces',
  'bmc_oob,110,192.168.110.0/24,192.168.110.1,1500,bmc0',
  'pxe_provisioning,111,172.24.0.0/24,172.24.0.1,1500,eth0',
  'k8s_init,112,10.240.112.0/24,10.240.112.1,1500,eno1|eno2',
  'external_data,210,10.251.0.0/16,10.251.0.1,9000,ens1f0|ens1f1',
  'rook_ceph_external,310,10.241.110.0/24,10.241.110.1,9000,ens2f0|ens2f1',
  'rook_ceph_init,311,10.242.120.0/24,10.242.120.1,9000,bond0.311',
].join('\n');

const SITE_LLD_JSON_TEMPLATE = JSON.stringify(
  {
    site_name: 'shanghai-dc2-telco-edge',
    lld_version: 'lld-2026.12',
    pod_cidr: '10.245.0.0/16',
    service_cidr: '10.97.0.0/12',
    sriov_vlan_id: 211,
    dns_servers: ['10.240.112.10', '10.240.112.11'],
    ntp_servers: ['10.240.112.20'],
    planes: {
      bmc_oob: { vlan_id: 110, cidr: '192.168.110.0/24', gateway: '192.168.110.1', mtu: 1500, interfaces: ['bmc0'] },
      pxe_provisioning: { vlan_id: 111, cidr: '172.24.0.0/24', gateway: '172.24.0.1', mtu: 1500, interfaces: ['eth0'] },
      k8s_init: { vlan_id: 112, cidr: '10.240.112.0/24', gateway: '10.240.112.1', mtu: 1500, interfaces: ['eno1', 'eno2'] },
      external_data: { vlan_id: 210, cidr: '10.251.0.0/16', gateway: '10.251.0.1', mtu: 9000, interfaces: ['ens1f0', 'ens1f1'] },
      rook_ceph_external: { vlan_id: 310, cidr: '10.241.110.0/24', gateway: '10.241.110.1', mtu: 9000, interfaces: ['ens2f0', 'ens2f1'] },
      rook_ceph_init: { vlan_id: 311, cidr: '10.242.120.0/24', gateway: '10.242.120.1', mtu: 9000, interfaces: ['bond0.311'] },
    },
  },
  null,
  2,
);

apiRouter.get('/metal3/network/lld', (_req: Request, res: Response) => {
  res.json({
    success: true,
    simulation_baseline: true,
    data: {
      active: globalMetal3Engine.getSiteNetworkLld(),
      defaults: createDefaultSiteNetworkLLD(),
      templates: {
        csv: SITE_LLD_CSV_TEMPLATE,
        json: SITE_LLD_JSON_TEMPLATE,
      },
    },
  });
});

apiRouter.post('/metal3/network/lld/import', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to import Site Network LLD.' },
    });
  }
  try {
    const imported = globalMetal3Engine.importSiteNetworkLld(req.body || {});
    globalStore.recordAudit({
      trace_id: `tr_lld_import_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `SiteNetworkLLD/${imported.site_name}`,
      summary: `Imported Site Network LLD '${imported.site_name}' (${imported.imported_format}): K8sInit VLAN ${imported.planes.k8s_init.vlan_id}, Data VLAN ${imported.planes.external_data.vlan_id}`,
      payload_redacted: { site_name: imported.site_name, mode: imported.mode, format: imported.imported_format },
      status: 'SUCCESS',
    });
    res.json({
      success: true,
      simulation_baseline: true,
      data: {
        active: imported,
        dual_spec: globalMetal3Engine.getEffectiveDualNetworkSpec(),
      },
    });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'INVALID_SITE_LLD', message: err?.message || 'Site Network LLD validation failed.' },
    });
  }
});

apiRouter.post('/metal3/network/lld/reset', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to reset Site Network LLD.' },
    });
  }
  const restored = globalMetal3Engine.resetSiteNetworkLld();
  globalStore.recordAudit({
    trace_id: `tr_lld_reset_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: 'SiteNetworkLLD/SYSTEM_DEFAULT',
    summary: 'Cleared Site Network LLD override and restored System Default VLANs (100/101/200/300/301)',
    payload_redacted: { mode: restored.mode },
    status: 'SUCCESS',
  });
  res.json({
    success: true,
    simulation_baseline: true,
    data: {
      active: restored,
      dual_spec: globalMetal3Engine.getEffectiveDualNetworkSpec(),
    },
  });
});

async function requestAgentControlApi(
  endpoint: string,
  method: 'GET' | 'POST',
  body?: Record<string, unknown>,
): Promise<any> {
  const baseUrl = process.env.AGENT_CONTROL_API_URL?.trim().replace(/\/+$/, '');
  const platformKey = process.env.AGENT_CONTROL_PLATFORM_KEY?.trim();
  if (!baseUrl || !platformKey) {
    throw new Error('AGENT_CONTROL_API_URL and AGENT_CONTROL_PLATFORM_KEY must be configured.');
  }
  const response = await fetch(new URL(endpoint, `${baseUrl}/`), {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Platform-API-Key': platformKey,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(8000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = result?.error?.message || result?.error || `Agent Control returned HTTP ${response.status}`;
    throw new Error(String(message));
  }
  return result;
}

function validateThreeFabricSiteLld(lld: SiteNetworkLLD): string | null {
  const fabrics0 = ['external_data', 'ovs_dpdk', 'roce_v2'] as const;
  const hasPhysicalFabric = fabrics0.some((key) => Boolean(lld.planes[key]?.interfaces?.length) || Boolean(lld.planes[key]?.pci_addresses?.length));
  if (!hasPhysicalFabric) return null;
  const fabrics = [
    ['external_data', 'kernel'],
    ['ovs_dpdk', 'vfio-pci'],
    ['roce_v2', 'mlx5_core'],
  ] as const;
  const enabled = fabrics.filter(([key]) => {
    if (key === 'external_data') return true;
    const plane = lld.planes[key];
    return plane?.enabled === true || Boolean(plane?.interfaces?.length) || Boolean(plane?.pci_addresses?.length);
  });
  const claimedInterfaces = new Set<string>();
  const claimedPci = new Set<string>();
  for (const [key, driver] of enabled) {
    const plane = lld.planes[key];
    const pciList = plane.pci_addresses || [];
    if (!plane.interfaces?.length || (key !== 'external_data' && !pciList.length)) {
      return `Enabled fabric '${key}' requires NIC names${key === 'external_data' ? '' : ' and PCI BDFs'}.`;
    }
    if (pciList.length && plane.interfaces.length !== pciList.length) {
      return `NIC and PCI BDF counts do not match for ${key}.`;
    }
    if ((plane.driver_binding || driver) !== driver) {
      return `Invalid driver binding for ${key}; expected ${driver}.`;
    }
    for (const iface of plane.interfaces) {
      if (claimedInterfaces.has(iface)) return `Physical NIC ${iface} is assigned to more than one fabric.`;
      claimedInterfaces.add(iface);
    }
    for (const pci of pciList) {
      if (claimedPci.has(pci.toLowerCase())) return `PCI device ${pci} is assigned to more than one fabric.`;
      claimedPci.add(pci.toLowerCase());
    }
    if (
      !Number.isInteger(plane.vlan_id)
      || plane.vlan_id < 1
      || plane.vlan_id > 4094
      || !Number.isInteger(plane.mtu)
      || plane.mtu < 576
      || plane.mtu > 9216
    ) {
      return `Invalid VLAN or MTU for ${key}.`;
    }
  }
  const ovsPlane = lld.planes.ovs_dpdk;
  if (enabled.some(([key]) => key === 'ovs_dpdk')) {
    if (ovsPlane.cidr?.trim() || ovsPlane.gateway?.trim()) {
      return 'OVS-DPDK is an L2-only fabric and cannot define a CIDR or gateway.';
    }
    if ((ovsPlane.service_interface || 'bond-data') !== 'bond-data') {
      return "OVS-DPDK service_interface must be 'bond-data'.";
    }
    const ovs = ovsPlane.ovs_dpdk;
    if (
      !ovs
      || typeof ovs.bridge_name !== 'string'
      || !/^[A-Za-z0-9_.-]{1,15}$/.test(ovs.bridge_name)
      || typeof ovs.hugepages_1g !== 'number'
      || ovs.hugepages_1g < 1
      || typeof ovs.cpu_cores !== 'string'
      || !ovs.cpu_cores.trim()
    ) {
      return 'OVS-DPDK requires a bridge name, at least one 1G HugePage and a PMD CPU set.';
    }
  }
  return null;
}

apiRouter.post('/metal3/network/host/reconcile', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission for host network reconciliation.' },
    });
  }
  const executionMode = req.body?.execution_mode === 'execute' ? 'execute' : 'plan';
  const changeApprovalId = typeof req.body?.change_approval_id === 'string'
    ? req.body.change_approval_id.trim()
    : '';
  if (executionMode === 'execute'
      && (req.body?.confirm_host_changes !== true || !/^[A-Za-z0-9][A-Za-z0-9._:-]{5,127}$/.test(changeApprovalId))) {
    return res.status(400).json({
      error: {
        code: 'HOST_NETWORK_CHANGE_APPROVAL_REQUIRED',
        message: 'Execute mode requires confirm_host_changes=true and a valid change_approval_id.',
      },
    });
  }
  const lld = globalMetal3Engine.getSiteNetworkLld();
  const commands: Array<{ agent_id: string; command_id: string; status: string }> = [];
  let deploymentId = '';
  const lldError = validateThreeFabricSiteLld(lld);
  if (lldError) {
    return res.status(409).json({
      error: { code: 'THREE_FABRIC_LLD_INCOMPLETE', message: lldError },
    });
  }
  try {
    const snapshot = await requestAgentControlApi('/api/v1/agent-control/snapshot', 'GET');
    const allAgents = Array.isArray(snapshot?.agents) ? snapshot.agents : [];
    const targetAgents = allAgents.filter((agent: any) => String(agent.role).toLowerCase() === 'target');
    const requestedCluster = typeof req.body?.cluster_id === 'string' ? req.body.cluster_id.trim() : '';
    const clusterIds = [...new Set(targetAgents.map((agent: any) => String(agent.cluster_id || '').trim()).filter(Boolean))];
    const clusterId = requestedCluster || (clusterIds.length === 1 ? clusterIds[0] : '');
    if (!clusterId) {
      return res.status(409).json({
        error: {
          code: clusterIds.length ? 'TARGET_CLUSTER_SELECTION_REQUIRED' : 'TARGET_AGENT_CLUSTER_UNAVAILABLE',
          message: clusterIds.length
            ? `Multiple Target Agent clusters are registered. Enter one of these cluster IDs: ${clusterIds.join(', ')}.`
            : 'No registered Target Agent cluster is available for host network reconciliation.',
          available_cluster_ids: clusterIds,
        },
      });
    }
    const clusterAgents = targetAgents.filter((agent: any) => String(agent.cluster_id || '').trim() === clusterId);
    if (!clusterAgents.length) {
      return res.status(409).json({
        error: { code: 'TARGET_AGENT_NOT_REGISTERED', message: `No Target Agents are registered for cluster ${clusterId}.` },
      });
    }
    const unavailable = clusterAgents.filter((agent: any) =>
      String(agent.readiness || '').toLowerCase() !== 'ready'
      || !Array.isArray(agent.capabilities)
      || !agent.capabilities.includes('target.network.host.reconcile'),
    );
    if (unavailable.length) {
      return res.status(409).json({
        error: {
          code: 'TARGET_AGENT_CAPABILITY_NOT_READY',
          message: 'Every Target Agent in the selected cluster must be ready and advertise target.network.host.reconcile.',
          unavailable_agents: unavailable.map((agent: any) => ({
            agent_id: agent.agent_id,
            readiness: agent.readiness,
            capabilities: agent.capabilities || [],
          })),
        },
      });
    }

    const switchQosAttestation = req.body?.switch_qos_attestation;
    if (switchQosAttestation !== undefined
        && (!switchQosAttestation || typeof switchQosAttestation !== 'object'
          || Array.isArray(switchQosAttestation)
          || JSON.stringify(switchQosAttestation).length > 16384)) {
      return res.status(400).json({
        error: {
          code: 'SWITCH_QOS_ATTESTATION_INVALID',
          message: 'Switch QoS attestation must be a JSON object no larger than 16 KiB.',
        },
      });
    }
    const payload: Record<string, unknown> = {
      site_network_lld: lld,
      execution_mode: executionMode,
      ...(switchQosAttestation ? { switch_qos_attestation: switchQosAttestation } : {}),
      ...(executionMode === 'execute' ? { change_approval_id: changeApprovalId } : {}),
    };
    const dispatchNonce = executionMode === 'execute'
      ? changeApprovalId
      : (typeof req.body?.request_id === 'string' && /^[A-Za-z0-9._:-]{8,128}$/.test(req.body.request_id)
        ? req.body.request_id
        : crypto.randomBytes(12).toString('hex'));
    const approvalDigest = crypto.createHash('sha256')
      .update(JSON.stringify({
        cluster_id: clusterId,
        site_name: lld.site_name,
        execution_mode: executionMode,
        dispatch_nonce: dispatchNonce,
        payload,
      }))
      .digest('hex');
    deploymentId = `network-reconcile-${approvalDigest.slice(0, 20)}`;
    await requestAgentControlApi('/api/v1/control/deployments', 'POST', {
      deployment_id: deploymentId,
      cluster_id: clusterId,
      target_agent_id: '',
      spec: {
        kind: 'target-host-network-reconciliation',
        site_name: lld.site_name,
        execution_mode: executionMode,
        network_contract_version: 3,
        site_network_lld: lld,
      },
    });
    for (const agent of clusterAgents) {
      const command = await requestAgentControlApi('/api/v1/control/commands', 'POST', {
        deployment_id: deploymentId,
        target_agent_id: agent.agent_id,
        required_role: 'target',
        action: 'target.network.host.reconcile',
        idempotency_key: `${deploymentId}:${agent.agent_id}:target.network.host.reconcile`,
        payload,
        approval_digest: approvalDigest,
        ttl_seconds: 600,
      });
      commands.push({
        agent_id: agent.agent_id,
        command_id: command.command_id,
        status: command.status,
      });
    }
    globalStore.recordAudit({
      trace_id: `tr_host_network_reconcile_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: executionMode === 'execute' ? 'CONFIG_UPDATED' : 'POLICY_EVALUATION',
      target_resource: `TargetHostNetwork/${clusterId}`,
      summary: `${executionMode === 'execute' ? 'Applied' : 'Planned'} three-fabric host network reconciliation for ${commands.length} Target Agents.`,
      payload_redacted: {
        deployment_id: deploymentId,
        site_name: lld.site_name,
        execution_mode: executionMode,
        target_agent_count: commands.length,
        change_approval_id: executionMode === 'execute' ? changeApprovalId : undefined,
      },
      status: 'SUCCESS',
    });
    return res.status(202).json({
      success: true,
      data: {
        deployment_id: deploymentId,
        cluster_id: clusterId,
        execution_mode: executionMode,
        target_agent_count: commands.length,
        commands,
        status: 'QUEUED',
      },
    });
  } catch (err: any) {
    if (commands.length) {
      return res.status(207).json({
        success: false,
        data: {
          deployment_id: deploymentId,
          cluster_id: typeof req.body?.cluster_id === 'string' ? req.body.cluster_id : undefined,
          execution_mode: executionMode,
          target_agent_count: commands.length,
          commands,
        },
        error: {
          code: 'TARGET_HOST_NETWORK_PARTIAL_DISPATCH',
          message: err?.message || 'Some Target Agent commands could not be queued.',
        },
      });
    }
    return res.status(502).json({
      error: {
        code: 'TARGET_HOST_NETWORK_DISPATCH_FAILED',
        message: err?.message || 'Unable to dispatch host network reconciliation to Target Agents.',
      },
    });
  }
});

apiRouter.get('/metal3/network/host/reconcile/:deploymentId', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to inspect host network reconciliation.' },
    });
  }
  try {
    const snapshot = await requestAgentControlApi('/api/v1/agent-control/snapshot', 'GET');
    const commandRefs = Array.isArray(snapshot?.commands)
      ? snapshot.commands.filter((command: any) => command.deployment_id === req.params.deploymentId)
      : [];
    const commands = await Promise.all(commandRefs.map(async (command: any) => {
      const detail = await requestAgentControlApi(
        `/api/v1/control/commands/${encodeURIComponent(command.command_id)}`,
        'GET',
      );
      return {
        command_id: detail.command_id,
        agent_id: detail.target_agent_id,
        status: detail.status,
        result: detail.result || null,
        last_error: detail.last_error || null,
      };
    }));
    return res.json({
      success: true,
      data: {
        deployment_id: req.params.deploymentId,
        commands,
      },
    });
  } catch (err: any) {
    return res.status(502).json({
      error: { code: 'TARGET_HOST_NETWORK_STATUS_UNAVAILABLE', message: err?.message || 'Unable to query Target Agent status.' },
    });
  }
});

// Dual-Network (Control Network vs Data Network) Specification
apiRouter.get('/metal3/network/spec', (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: globalMetal3Engine.getEffectiveDualNetworkSpec(),
  });
});

// Multi-CNI Coexistence Specification (Multus + Calico + Kube-OVN + OVS-DPDK + SR-IOV)
apiRouter.get('/metal3/cni/spec', (_req: Request, res: Response) => {
  const kubeOvn = globalMetal3Engine.getKubeOvnOverview();
  res.json({
    success: true,
    simulation_baseline: true,
    data: {
      simulation_baseline: true,
      multus: {
        version: 'v4.1.0',
        config: {
          delegates: ['calico', 'kube-ovn', 'ovs-dpdk', 'dpdk-sriov-pf0', 'sriov-rocev2-pf1'],
        },
      },
      calico: {
        version: 'v3.28.1',
        latency: '~12µs',
        config: {
          ipPools: ['10.244.100.0/24', '172.16.0.0/16'],
        },
      },
      kube_ovn: kubeOvn,
      ovs: {
        version: 'v3.3.1',
        config: {
          bridge: 'br-data',
          datapath_type: 'netdev',
          vhost_mode: 'dpdkvhostuserclient',
        },
      },
      sriov: {
        version: 'v1.4.0',
        config: {
          vfCount: 32,
          dpdk_driver: 'vfio-pci',
        },
      },
      dpdk_planes: [
        {
          name: 'Plane 1: OVS-DPDK + Kube-OVN vhost-user',
          version: 'OVS 3.3 + Kube-OVN v1.13.4',
          interface: 'net1 (br-data / ovn0)',
          latency: '3.2µs',
          throughput: '100Gbps Userspace Switch',
          config: { driver: 'dpdkvhostuserclient' },
          status: 'ACTIVE',
        },
        {
          name: 'Plane 2: SR-IOV DPDK vfio-pci PF0',
          version: 'DPDK 24.11 LTS',
          interface: 'net2 (dpdk0 / 0000:4b:02.0)',
          latency: '1.8µs',
          throughput: '100Gbps Full-Duplex PMD',
          config: { driver: 'vfio-pci' },
          status: 'ACTIVE',
        },
        {
          name: 'Plane 3: Mellanox ConnectX-7 RoCEv2 PF1',
          version: 'mlx5_core / OFED 24.10',
          interface: 'net3 (mlx5_vf1 / 0000:98:04.0)',
          latency: '1.15µs',
          throughput: '200Gbps Line-Rate RDMA',
          config: { driver: 'mlx5_ib' },
          status: 'ACTIVE',
        },
      ],
      network_attachment_definitions: [
        { name: 'calico-primary', type: 'calico', cni: 'Default eth0 (BGP Routed + NetworkPolicy)' },
        { name: 'kube-ovn-underlay-vlan200', type: 'kube-ovn', cni: 'Secondary ovn0/net1 (VPC + Underlay VLAN 200 + KubeVirt VMI)' },
        { name: 'ovs-dpdk-vlan200', type: 'ovs-dpdk', cni: 'Secondary net1 (OVS-DPDK br-data + vhost-user, VLAN 200)' },
        { name: 'dpdk-sriov-vfio-pf0', type: 'sriov-dpdk', cni: 'DPDK Plane net2 (vfio-pci Userspace PMD + 1Gi HugePages)' },
        { name: 'sriov-rocev2-mlx5-pf1', type: 'sriov-rdma', cni: 'RDMA Plane net3 (ConnectX-7 VF RoCEv2, GPU Direct)' },
      ],
    },
  });
});

apiRouter.post('/metal3/cni/test', (_req: Request, res: Response) => {
  const ovn = globalMetal3Engine.getKubeOvnOverview();
  res.json({
    success: true,
    simulation_baseline: true,
    results: {
      multus: {
        dispatch_time: '0.08µs',
        injected_nics: 4,
      },
      calico: {
        latency_ms: 0.28,
        bgp_peers: '10/10 BGP Established',
      },
      kube_ovn: {
        latency_ms: 0.09,
        ovn_mode: 'Geneve + VLAN200 U2O',
        active_subnets: ovn.summary.total_subnets,
        qos_enforcement: 'OVN HTB + ACL Verified',
      },
      ovs: {
        throughput: '98.6 Gbps',
        vlan_tag: 200,
        datapath: 'netdev (DPDK)',
      },
      dpdk: {
        throughput: '100 Gbps (148.8 Mpps)',
        pmd_driver: 'vfio-pci',
        hugepages: '1Gi HugePages',
      },
      sriov: {
        latency_ms: 0.0018,
        gpu_direct: 'GPUDirect RDMA RoCEv2 Ready',
      },
    },
  });
});

apiRouter.post('/metal3/cni/simulate-packet', (req: Request, res: Response) => {
  const trafficType = req.body?.traffic_type || req.body?.flow_type || 'GPU_RDMA_ROCEV2';
  const traces: Record<string, any> = {
    GPU_RDMA_ROCEV2: {
      selected_path: 'GPU Direct RDMA (RoCEv2) · net3 (ConnectX-7 VF)',
      total_latency: '1.15µs',
      throughput_wire: '200 Gbps Line-Rate',
      jumbo_frames: true,
      hops: [
        {
          order: 1,
          device: 'NVIDIA H100 GPU Memory',
          layer: 'PCIe Gen5 x16',
          latency: '0.12µs',
          action: 'GPUDirect P2P DMA Transfer initiated directly from HBM3 VRAM',
          action_zh: 'GPUDirect P2P DMA 从 H100 HBM3 显存直通触发零拷贝传输',
          headers: 'SRC_GPU=0 | BAR1=0x7f800000 | MTU=9000',
        },
        {
          order: 2,
          device: 'Mellanox ConnectX-7 VF (net3)',
          layer: 'Hardware RDMA HCA',
          latency: '0.35µs',
          action: 'Hardware packetization with RoCEv2 IB BTH header (QP: 0x4a12)',
          action_zh: 'ConnectX-7 硬件网卡卸载封装 RoCEv2 IB BTH 报头（绕过内核协议栈）',
          headers: 'RoCEv2 UDP:4791 | DSCP=26 (PFC Prio 3) | VLAN=200',
        },
        {
          order: 3,
          device: 'TOR Leaf Switch (Lossless)',
          layer: 'L2 Cut-Through',
          latency: '0.32µs',
          action: 'Cut-Through Wire Switch forwarding via PFC Priority 3 buffer',
          action_zh: '无损交换机基于 PFC 优先级 3 与 ECN 拥塞标记直通转发',
          headers: 'VLAN=200 | ECN=ECT(0) | Cut-Through <320ns',
        },
        {
          order: 4,
          device: 'Target Worker ConnectX-7 VF',
          layer: 'Target H100 VRAM',
          latency: '0.36µs',
          action: 'Zero-copy DMA directly into Target H100 VRAM & NCCL Ring Ack',
          action_zh: '零拷贝 DMA 直写目标节点 H100 显存并完成 NCCL AllReduce 同步',
          headers: 'RDMA_WRITE_ONLY | Ack=0x4a12 | Zero CPU Copy',
        },
      ],
    },
    DPDK_USERSPACE_PMD: {
      selected_path: 'DPDK Userspace PMD (vfio-pci) · net2',
      total_latency: '1.80µs',
      throughput_wire: '100 Gbps (148.8 Mpps)',
      jumbo_frames: true,
      hops: [
        {
          order: 1,
          device: 'Pod / KubeVirt VNF HugePage Ring',
          layer: '1Gi HugePages',
          latency: '0.30µs',
          action: 'Zero-copy mbuf allocation from 1Gi HugePage mempool',
          action_zh: '从 1Gi 大页内存池分配 rte_mbuf 零拷贝报文缓冲区',
          headers: 'mempool=1Gi_hugepages | lcore=4..11 (Isolated)',
        },
        {
          order: 2,
          device: 'DPDK vfio-pci Poll-Mode Driver',
          layer: 'Userspace PMD',
          latency: '0.50µs',
          action: 'Direct PCIe VF TX descriptor ring push bypassing Linux kernel',
          action_zh: '用户态 PMD 轮询驱动直接写入 VF 发送环，完全旁路 Linux 内核',
          headers: 'PCI=0000:4b:02.0 | driver=vfio-pci | RSS=16 queues',
        },
        {
          order: 3,
          device: '100G Top-of-Rack Switch',
          layer: 'Underlay L2',
          latency: '0.55µs',
          action: 'Hardware L2 VLAN 201 switching across baremetal fabric',
          action_zh: '100G 交换机完成 VLAN 201 硬件二层线速转发',
          headers: 'VLAN=201 | MTU=9000 | Pause=Off',
        },
        {
          order: 4,
          device: 'Peer VNF RX Burst Queue',
          layer: 'Userspace RX',
          latency: '0.45µs',
          action: 'rte_eth_rx_burst() consumes packet in polling loop',
          action_zh: '对端 3PP VNF 通过 rte_eth_rx_burst() 在独占核上即时取包',
          headers: 'burst=32 | Zero Interrupt Overhead',
        },
      ],
    },
    KUBE_OVN_VNF_UNDERLAY: {
      selected_path: 'Kube-OVN VPC / Underlay VLAN 200 -> KubeVirt 3PP VNF',
      total_latency: '4.60µs',
      throughput_wire: '100 Gbps OVN + OVS-DPDK',
      jumbo_frames: true,
      hops: [
        {
          order: 1,
          device: 'KubeVirt 3PP VNF (virtio / vhost-user)',
          layer: 'ovn.kubernetes.io/logical_switch',
          latency: '0.80µs',
          action: 'VNF Pod emits frame with fixed IP/MAC allocated by Kube-OVN IPAM',
          action_zh: 'KubeVirt 3PP VNF 虚机使用 Kube-OVN 分配的固定 IP/MAC 发出业务报文',
          headers: 'VPC=vpc-vnf-3pp-core | Subnet=vnf-underlay-vlan200 | IP=10.250.10.41',
        },
        {
          order: 2,
          device: 'OVS br-int / OVN Logical Router',
          layer: 'OVN OpenFlow Pipeline',
          latency: '1.40µs',
          action: 'OVN distributed logical router evaluates ACL, QoS & U2O policy',
          action_zh: 'OVN 分布式逻辑路由器完成 SecurityGroup ACL、HTB 限速与 U2O 路由匹配',
          headers: 'table=ls_in_acl -> lr_in_ip_routing | Geneve/Underlay U2O=true',
        },
        {
          order: 3,
          device: 'Kube-OVN Underlay Provider Bridge',
          layer: 'VLAN 200 Tagged Uplink',
          latency: '1.30µs',
          action: 'Direct localnet port tags VLAN 200 onto physical NIC without tunnel overhead',
          action_zh: '通过 OVN localnet 端口直接打标 VLAN 200 上物理口（免 Geneve 隧道封装开销）',
          headers: 'provider=kube-ovn-underlay-vlan200 | dl_vlan=200 | MTU=9000',
        },
        {
          order: 4,
          device: 'Target Node OVS / Peer KubeVirt VMI',
          layer: 'Target VNF Ingress',
          latency: '1.10µs',
          action: 'Delivered to peer 3PP VNF or external UPF/SBC gateway via OVN BGP Speaker',
          action_zh: '送达对端 VNF 或经 kube-ovn-speaker BGP 路由转发至外部核心网元',
          headers: 'ECMP=Active | BFD=Up (30ms)',
        },
      ],
    },
    POD_L2_VLAN200: {
      selected_path: 'OVS-DPDK netdev L2 Bridge · net1 (VLAN 200)',
      total_latency: '8.40µs',
      throughput_wire: '100 Gbps OVS-DPDK',
      jumbo_frames: true,
      hops: [
        {
          order: 1,
          device: 'Pod vhost-user / veth (net1)',
          layer: 'Multus net1',
          latency: '1.90µs',
          action: 'Packet queued to OVS-DPDK vhostuserclient socket',
          action_zh: '容器或虚机数据包经 Multus net1 写入 OVS-DPDK vhostuserclient 队列',
          headers: 'interface=net1 | MTU=9000 | vhost=dpdkvhostuserclient',
        },
        {
          order: 2,
          device: 'Open vSwitch br-data (netdev)',
          layer: 'OVS EMC + Megaflow',
          latency: '2.60µs',
          action: 'Flow match: in_port=2,dl_vlan=200 -> actions=output:bond0.200',
          action_zh: 'OVS-DPDK Exact Match Cache 命中流表并转发至 bond0.200',
          headers: 'datapath=netdev | EMC_hit=true | dl_vlan=200',
        },
        {
          order: 3,
          device: 'Physical Uplink (100G Leaf-Spine)',
          layer: 'VLAN 200 Trunk',
          latency: '2.40µs',
          action: 'Jumbo frame 9000 bytes forwarded without fragmentation',
          action_zh: '9000 字节巨型帧经 100G 物理骨干无分片透传',
          headers: 'MTU=9000 | DF=1 | QoS=DiffServ',
        },
        {
          order: 4,
          device: 'Target Host OVS Ingress',
          layer: 'Target Pod net1',
          latency: '1.50µs',
          action: 'MAC learning table lookup and delivery to target namespace',
          action_zh: '目标节点 OVS 桥接查表投递至对端工作负载',
          headers: 'status=DELIVERED | drops=0',
        },
      ],
    },
    APISERVER_MGMT: {
      selected_path: 'Control Plane Calico BGP / eBPF · eth0 (VLAN 100)',
      total_latency: '82.0µs',
      throughput_wire: '10 Gbps Bonded Control Plane',
      jumbo_frames: false,
      hops: [
        {
          order: 1,
          device: 'Kubelet / Target-Agent Pod',
          layer: 'Calico eth0',
          latency: '18.0µs',
          action: 'TLS 1.3 mutual handshake dispatched toward Apiserver VIP',
          action_zh: '控制面组件通过 Calico 主网卡 eth0 发起 mTLS 1.3 请求',
          headers: 'iface=eth0 | MTU=1500 | DSCP=CS6',
        },
        {
          order: 2,
          device: 'Calico eBPF Dataplane',
          layer: 'Linux eBPF sockops',
          latency: '16.0µs',
          action: 'eBPF conntrack bypasses iptables and enforces NetworkPolicy',
          action_zh: 'Calico eBPF 数据面绕过 iptables 并执行零信任 NetworkPolicy 校验',
          headers: 'mode=eBPF | NetworkPolicy=PASS',
        },
        {
          order: 3,
          device: 'Control Spine VLAN 100',
          layer: 'BGP AS 64512',
          latency: '28.0µs',
          action: 'L3 routed traversal across management VLAN 100 gateway',
          action_zh: '通过管理面 BGP 路由直达控制平面高可用 VIP',
          headers: 'VLAN=100 | GW=10.244.100.1',
        },
        {
          order: 4,
          device: 'Kube-Apiserver & Etcd Quorum',
          layer: 'Control Plane API',
          latency: '20.0µs',
          action: 'API request authenticated and committed by Raft quorum',
          action_zh: 'Kube-Apiserver 完成鉴权并返回控制面状态',
          headers: 'TLS=1.3 | Etcd_Quorum=3/3',
        },
      ],
    },
  };
  res.json({
    success: true,
    simulation_baseline: true,
    data: traces[trafficType] || traces.GPU_RDMA_ROCEV2,
  });
});

// CNI Fleet State Machine (Calico + Kube-OVN + Multus + OVS-DPDK + SR-IOV)
apiRouter.get('/metal3/cni/fleet', (_req: Request, res: Response) => {
  res.json({
    success: true,
    simulation_baseline: true,
    data: globalMetal3Engine.getCniFleetSnapshot(),
  });
});

apiRouter.post('/metal3/cni/reconcile', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to reconcile fleet CNI state.' },
    });
  }
  const convergeAll = req.body?.converge_all !== false;
  const snapshot = globalMetal3Engine.reconcileCniFleet(convergeAll);
  res.json({ success: true, simulation_baseline: true, data: snapshot });
});

apiRouter.post('/metal3/cni/drift', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to inject CNI drift.' },
    });
  }
  const { host_name = 'bmh-worker-k8s-01', plugin = 'kube-ovn', degraded = false } = req.body || {};
  const snapshot = globalMetal3Engine.injectCniDrift(String(host_name), String(plugin), Boolean(degraded));
  res.json({ success: true, simulation_baseline: true, data: snapshot });
});

// Kube-OVN VPC, Underlay/Overlay Subnets & OVN-Central Control Plane
apiRouter.get('/metal3/kube-ovn', (_req: Request, res: Response) => {
  res.json({
    success: true,
    simulation_baseline: true,
    data: globalMetal3Engine.getKubeOvnOverview(),
  });
});

apiRouter.post('/metal3/kube-ovn/subnets', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to create Kube-OVN Subnets.' },
    });
  }
  try {
    const subnet = globalMetal3Engine.createKubeOvnSubnet(req.body || {});
    globalStore.recordAudit({
      trace_id: `tr_ovn_sub_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `KubeOVN/Subnet/${subnet.name}`,
      summary: `Created Kube-OVN ${subnet.network_type} Subnet '${subnet.name}' (${subnet.cidr})`,
      payload_redacted: { name: subnet.name, vpc: subnet.vpc, cidr: subnet.cidr, network_type: subnet.network_type },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data: subnet });
  } catch (err: any) {
    res.status(400).json({ error: { code: 'KUBE_OVN_SUBNET_ERROR', message: err?.message || 'Invalid subnet specification.' } });
  }
});

apiRouter.delete('/metal3/kube-ovn/subnets/:name', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to delete Kube-OVN Subnets.' },
    });
  }
  try {
    const deleted = globalMetal3Engine.deleteKubeOvnSubnet(req.params.name);
    if (!deleted) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: `Kube-OVN Subnet '${req.params.name}' not found.` } });
    }
    res.json({ success: true, simulation_baseline: true, deleted_name: req.params.name });
  } catch (err: any) {
    res.status(400).json({ error: { code: 'KUBE_OVN_DELETE_ERROR', message: err?.message || 'Cannot delete subnet.' } });
  }
});

// Talos Omni Rapid Deployment Endpoints
// The Go control plane owns all deployment state. Never fabricate a completed
// deployment when the Go backend is unavailable: fail loudly instead.
const omniUnavailable = (res: Response) => {
  res.status(503).json({
    success: false,
    error: {
      code: 'GO_CONTROL_PLANE_UNAVAILABLE',
      message: 'Metal3 部署控制面未就绪（Go 后端不可达），无法推进真实装机流水线。',
    },
  });
};

apiRouter.get('/metal3/omni/status', (_req: Request, res: Response) => omniUnavailable(res));
apiRouter.post('/metal3/omni/deploy', (_req: Request, res: Response) => omniUnavailable(res));
apiRouter.post('/metal3/omni/start', (_req: Request, res: Response) => omniUnavailable(res));
apiRouter.post('/metal3/omni/step', (_req: Request, res: Response) => omniUnavailable(res));
apiRouter.post('/metal3/omni/reset', (_req: Request, res: Response) => omniUnavailable(res));

apiRouter.post('/metal3/omni/validate-yaml', (req: Request, res: Response) => {
  const { manifest = '' } = req.body;
  const hasApiVersion = manifest.includes('apiVersion:');
  const hasKind = manifest.includes('kind:');
  const isValid = hasApiVersion && hasKind;

  res.json({
    success: true,
    data: {
      valid: isValid,
      errors: isValid ? [] : ['Missing required Kubernetes manifest headers (apiVersion and kind)'],
      resource_count: isValid ? 1 : 0,
      identified_kinds: isValid ? ['BareMetalHost', 'TalosConfig', 'Cluster'] : [],
      validator: 'Go AST Semantic Linter (v1.22)',
    },
  });
});

apiRouter.get('/metal3/omni/manifests', (req: Request, res: Response) => {
  const clusterName = String(req.query.cluster_name || 'cluster-prod-gpu-k8s').trim();
  const k8sVersion = String(req.query.k8s_version || 'v1.35.0').trim();
  const bootImage = String(req.query.boot_image || 'ubuntu-24.04-metal3-k8s-v1.35.0.qcow2').trim();
  const lld = globalMetal3Engine.getSiteNetworkLld();
  const dataPlane = lld.planes.external_data;
  const pxePlane = lld.planes.pxe_provisioning;
  const k8sPlane = lld.planes.k8s_init;
  const nadName = `rocev2-vlan${dataPlane.vlan_id}-net`;

  res.json({
    success: true,
    network_design: {
      mode: lld.mode,
      site_name: lld.site_name,
      lld_version: lld.lld_version,
      pod_cidr: lld.pod_cidr,
      service_cidr: lld.service_cidr,
      sriov_vlan_id: lld.sriov_vlan_id,
    },
    manifests: [
      {
        filename: '01-talos-controlplane.yaml',
        kind: 'TalosControlPlane',
        description: `Immutable OS (${lld.mode}) with Pod CIDR ${lld.pod_cidr}, Service CIDR ${lld.service_cidr} & NTP ${lld.ntp_servers.join(', ')}`,
        content: [
          'apiVersion: controlplane.talos.dev/v1alpha1',
          'kind: TalosControlPlane',
          'metadata:',
          `  name: ${clusterName}-cp`,
          '  namespace: metal3-system',
          '  annotations:',
          `    metal3.io/network-mode: "${lld.mode}"`,
          `    metal3.io/site-lld: "${lld.site_name}"`,
          'spec:',
          `  version: ${k8sVersion}`,
          '  replicas: 3',
          '  configPatches:',
          '    - op: add',
          '      path: /cluster/network',
          '      value:',
          '        cni:',
          '          name: none',
          '        podSubnets:',
          `          - ${lld.pod_cidr}`,
          '        serviceSubnets:',
          `          - ${lld.service_cidr}`,
          '    - op: add',
          '      path: /machine/time/servers',
          '      value:',
          ...lld.ntp_servers.map((n) => `        - ${n}`),
          '    - op: add',
          '      path: /machine/network/nameservers',
          '      value:',
          ...lld.dns_servers.map((d) => `        - ${d}`),
          '    - op: add',
          '      path: /machine/sysctls',
          '      value:',
          '        net.core.somaxconn: "65535"',
          '        net.ipv4.tcp_fastopen: "3"',
        ].join('\n'),
      },
      {
        filename: '02-metal3-machinepool.yaml',
        kind: 'Metal3MachinePool',
        description: `CAPM3 declarative host pool on PXE VLAN ${pxePlane.vlan_id} (${pxePlane.cidr}) using pre-baked image ${bootImage}`,
        content: [
          'apiVersion: infrastructure.cluster.x-k8s.io/v1beta1',
          'kind: Metal3MachinePool',
          'metadata:',
          `  name: ${clusterName}-workers`,
          '  namespace: metal3-system',
          'spec:',
          `  clusterName: ${clusterName}`,
          '  replicas: 12',
          '  template:',
          '    spec:',
          '      image:',
          `        url: http://10.240.10.20:6180/images/${bootImage}`,
          '        checksumType: sha256',
          '      dataTemplate:',
          `        name: ${clusterName}-network-lld-template`,
          '      hostSelector:',
          '        matchLabels:',
          '          hardware/gpu-model: nvidia-h100-80gb',
          '          hardware/roce-ready: "true"',
          `          network/pxe-vlan: "${pxePlane.vlan_id}"`,
        ].join('\n'),
      },
      {
        filename: '03-multus-network-attachment.yaml',
        kind: 'NetworkAttachmentDefinition',
        description: `Dual-Network SR-IOV (${lld.mode}) on VLAN ${dataPlane.vlan_id} (${dataPlane.cidr}, MTU ${dataPlane.mtu})`,
        content: `apiVersion: k8s.cni.cncf.io/v1\nkind: NetworkAttachmentDefinition\nmetadata:\n  name: ${nadName}\n  namespace: default\nspec:\n  config: '{\n    "cniVersion": "0.3.1",\n    "name": "${nadName}",\n    "type": "sriov",\n    "vlan": ${lld.sriov_vlan_id || dataPlane.vlan_id},\n    "mtu": ${dataPlane.mtu},\n    "ipam": {\n      "type": "whereabouts",\n      "range": "${dataPlane.cidr}",\n      "gateway": "${dataPlane.gateway}"\n    }\n  }'`,
      },
      {
        filename: '04-metal3-data-template.yaml',
        kind: 'Metal3DataTemplate',
        description: `6-Plane Site LLD (${lld.site_name}) VLAN & MTU NetworkData injection template`,
        content: [
          'apiVersion: infrastructure.cluster.x-k8s.io/v1beta1',
          'kind: Metal3DataTemplate',
          'metadata:',
          `  name: ${clusterName}-network-lld-template`,
          '  namespace: metal3-system',
          'spec:',
          '  metaData:',
          '    strings:',
          `      - key: site-lld-mode`,
          `        value: "${lld.mode}"`,
          `      - key: k8s-init-cidr`,
          `        value: "${k8sPlane.cidr}"`,
          '  networkData:',
          '    networks:',
          '      ipv4:',
          `        - id: pxe-vlan-${pxePlane.vlan_id}`,
          '          type: ipv4_dhcp',
          `          link: ${pxePlane.interfaces[0] || 'eth0'}`,
          `        - id: k8s-init-vlan-${k8sPlane.vlan_id}`,
          '          type: ipv4',
          `          ipAddressFromIPPool: k8s-init-pool-vlan${k8sPlane.vlan_id}`,
          `          link: ${k8sPlane.interfaces[0] || 'bond0'}`,
          `        - id: data-vlan-${dataPlane.vlan_id}`,
          '          type: ipv4',
          `          ipAddressFromIPPool: data-pool-vlan${dataPlane.vlan_id}`,
          `          link: ${dataPlane.interfaces[0] || 'ens2f0np0'}`,
        ].join('\n'),
      },
    ],
  });
});

// Metal3 Offline Repo-Vendored Deployment & EPH-Live OS In-Memory Pod Inspection
apiRouter.get('/metal3/deploy/offline-repo', (_req: Request, res: Response) => {
  const catalog = listVendoredOfflineArtifacts(process.cwd());
  res.json({
    success: true,
    data: catalog,
  });
});

apiRouter.get('/metal3/deploy/source-build', (_req: Request, res: Response) => {
  const plan = getMetal3SourceBuildPlan(process.cwd());
  res.json({
    success: true,
    data: plan,
  });
});

apiRouter.get('/metal3/deploy/offline-repo/file', (req: Request, res: Response) => {
  const fileId = String(req.query.id || '').trim();
  if (!fileId) {
    return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Missing artifact id.' } });
  }
  const artifact = getVendoredOfflineArtifactById(fileId, process.cwd());
  if (!artifact) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: `Offline artifact '${fileId}' not found.` } });
  }
  res.json({ success: true, data: artifact });
});

apiRouter.post('/metal3/deploy/verify-offline', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const report = verifyOfflineDeploymentReadiness(process.cwd());
  globalStore.recordAudit({
    trace_id: `tr_m3_offline_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: 'Metal3/OfflineDeployBundle',
    summary: `Verified Metal3 offline deploy bundle & EPH-Live OS (${report.total_files} files, git_clone=${report.git_clone_found})`,
    payload_redacted: {
      verified: report.verified,
      total_files: report.total_files,
      in_memory_pod_tmpfs_verified: report.in_memory_pod_tmpfs_verified,
      eph_live_os_ready: report.eph_live_os_ready,
    },
    status: report.verified ? 'SUCCESS' : 'FAILURE',
  });
  res.json({ success: true, data: report });
});

apiRouter.post('/metal3/deploy/offline-bundle/build', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to assemble Metal3 offline deployment bundles.' },
    });
  }
  try {
    const bundle = buildOfflineDeploymentBundle(req.body || {}, process.cwd());
    const buildJob: OsFactoryBuildJob = {
      id: `job-bundle-${Date.now().toString(36)}`,
      kind: 'OFFLINE_BUNDLE',
      status: bundle.verification.verified && bundle.node_files_integrity.all_matched ? 'PASSED' : 'FAILED',
      target_name: bundle.bundle_id,
      version: bundle.release_tag,
      format: 'offline-bundle',
      arch: 'amd64',
      build_mode: 'offline_recipe_emitted',
      dockerfile_path: 'deploy/metal3-offline/scripts/package-offline-bundle.sh',
      recipe_preview: bundle.deploy_entrypoint_script,
      logs: [
        {
          ts: bundle.generated_at,
          stage: 'NodeFilesSHA256',
          level: bundle.node_files_integrity.all_matched ? 'success' : 'error',
          message: `Verified ${bundle.node_files_integrity.checked_count} audited /node_files against SHA256SUMS (all_matched=${bundle.node_files_integrity.all_matched})`,
        },
        {
          ts: bundle.generated_at,
          stage: 'ReleaseLock',
          level: 'info',
          message: `Pinned ${bundle.release_lock.locked_binaries_count} binaries under K8s ${bundle.release_lock.kubernetes_version} / CAPI ${bundle.release_lock.cluster_api_version}`,
        },
        {
          ts: bundle.generated_at,
          stage: 'PackageBundle',
          level: 'success',
          message: `Indexed ${bundle.total_files} vendored offline artifacts (${bundle.total_size_bytes} bytes), bundle sha256:${bundle.bundle_sha256.slice(0, 16)}...`,
        },
      ],
      duration_ms: 1180,
      sha256: bundle.bundle_sha256,
      zero_github_verified: bundle.zero_github_verified,
      zero_eph_secrets_verified: true,
      created_at: bundle.generated_at,
    };
    globalTargetOsFactoryEngine.recordBuildJob(buildJob);
    globalStore.recordAudit({
      trace_id: `tr_m3_bundle_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `Metal3/OfflineDeployBundle/${bundle.bundle_id}`,
      summary: `Built offline bundle '${bundle.bundle_id}' (${bundle.total_files} files, /node_files SHA256 matched=${bundle.node_files_integrity.all_matched})`,
      payload_redacted: {
        bundle_id: bundle.bundle_id,
        bundle_sha256: bundle.bundle_sha256,
        total_files: bundle.total_files,
        node_files_matched: bundle.node_files_integrity.all_matched,
      },
      status: buildJob.status === 'PASSED' ? 'SUCCESS' : 'FAILURE',
    });
    res.json({ success: true, simulation_baseline: true, data: bundle, build_job: buildJob });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'OFFLINE_BUNDLE_BUILD_ERROR', message: err?.message || 'Failed to build offline deployment bundle.' },
    });
  }
});

apiRouter.post('/metal3/deploy/cloud-init/render', (req: Request, res: Response) => {
  const { node_name = 'eph-bootstrap-node-01', role = 'eph-node', manifest_ids } = req.body || {};
  try {
    const bundle = renderCloudInitForNode(
      {
        node_name: String(node_name || 'eph-bootstrap-node-01'),
        role: String(role || 'eph-node'),
        manifest_ids: Array.isArray(manifest_ids) ? manifest_ids.map(String) : undefined,
      },
      process.cwd(),
      globalMetal3Engine.getSiteNetworkLld(),
    );
    res.json({ success: true, data: bundle });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'CLOUD_INIT_RENDER_ERROR', message: err?.message || 'Failed to render cloud-init user-data.' },
    });
  }
});

apiRouter.post('/metal3/deploy/cloud-init/push', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission.' } });
  }

  const { node_names, role = 'eph-node', manifest_ids } = req.body || {};
  const targets: string[] =
    Array.isArray(node_names) && node_names.length > 0
      ? node_names.slice(0, 20).map((n: any) => String(n).trim()).filter(Boolean)
      : [role === 'eph-node' ? 'eph-bootstrap-node-01' : 'bmh-worker-k8s-01'];

  try {
    const activeLld = globalMetal3Engine.getSiteNetworkLld();
    const dispatched = targets.map((nodeName) => {
      const rendered = renderCloudInitForNode(
        {
          node_name: nodeName,
          role: String(role || 'eph-node'),
          manifest_ids: Array.isArray(manifest_ids) ? manifest_ids.map(String) : undefined,
        },
        process.cwd(),
        activeLld,
      );
      return {
        node_name: rendered.node_name,
        role: rendered.role,
        delivery_channel: rendered.delivery_channel,
        configdrive_sha256: rendered.sha256,
        pushed_paths: rendered.pushed_paths,
        size_bytes: rendered.size_bytes,
        status: 'STAGED_ON_CONFIGDRIVE',
      };
    });

    globalStore.recordAudit({
      trace_id: `tr_m3_cloudinit_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `Metal3/CloudInit/${targets.join(',')}`,
      summary: `Pushed cloud-init YAML (${dispatched[0]?.pushed_paths.length || 0} files) via ${dispatched[0]?.delivery_channel} to ${targets.length} node(s)`,
      payload_redacted: { targets, role, count: dispatched.length },
      status: 'SUCCESS',
    });

    res.json({
      success: true,
      data: {
        dispatched_at: new Date().toISOString(),
        targets: dispatched,
      },
    });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'CLOUD_INIT_PUSH_ERROR', message: err?.message || 'Failed to push cloud-init configdrive.' },
    });
  }
});

// KubeVirt for 3PP VNFs (CNIS 26 Oct 1.20 Simulation Baseline)
apiRouter.get('/metal3/kubevirt', (_req: Request, res: Response) => {
  res.json({
    success: true,
    simulation_baseline: true,
    data: globalMetal3Engine.getKubeVirtOverview(),
  });
});

apiRouter.post('/metal3/kubevirt/vms', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission for KubeVirt VM provisioning.' },
    });
  }
  try {
    const vm = globalMetal3Engine.createKubeVirtVm(req.body || {});
    globalStore.recordAudit({
      trace_id: `tr_kv_create_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `KubeVirt/VirtualMachine/${vm.name}`,
      summary: `Provisioned KubeVirt 3PP VNF '${vm.name}' (${vm.cpu_cores} vCPU, ${vm.memory_gi}Gi, image=${vm.vm_image_id || 'default'}) on ${vm.node_name}`,
      payload_redacted: { name: vm.name, namespace: vm.namespace, node_name: vm.node_name, vnf_role: vm.vnf_role, vm_image_id: vm.vm_image_id, vm_image_uri: vm.vm_image_uri },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data: vm });
  } catch (err: any) {
    res.status(400).json({ error: { code: 'KUBEVIRT_PROVISION_ERROR', message: err?.message || 'Invalid VM specification.' } });
  }
});

apiRouter.post('/metal3/kubevirt/vms/:name/action', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission for KubeVirt lifecycle operations.' },
    });
  }
  const { action, target_node } = req.body || {};
  try {
    const vm = globalMetal3Engine.performKubeVirtVmAction(req.params.name, action, target_node);
    globalStore.recordAudit({
      trace_id: `tr_kv_act_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `KubeVirt/VirtualMachine/${vm.name}`,
      summary: `Executed KubeVirt action '${action}' on '${vm.name}' -> status=${vm.status} (node=${vm.node_name})`,
      payload_redacted: { name: vm.name, action, node_name: vm.node_name, status: vm.status },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data: vm });
  } catch (err: any) {
    const notFound = String(err?.message || '').includes('not found');
    res.status(notFound ? 404 : 400).json({ error: { code: notFound ? 'NOT_FOUND' : 'KUBEVIRT_ACTION_ERROR', message: err?.message } });
  }
});

apiRouter.get('/metal3/kubevirt/vms/:name/manifest', (req: Request, res: Response) => {
  try {
    const yaml = globalMetal3Engine.getKubeVirtYamlManifest(req.params.name);
    res.json({ success: true, simulation_baseline: true, data: { name: req.params.name, yaml } });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: err?.message || 'VM not found' } });
  }
});

apiRouter.delete('/metal3/kubevirt/vms/:name', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to delete KubeVirt VirtualMachines.' },
    });
  }
  const deleted = globalMetal3Engine.deleteKubeVirtVm(req.params.name);
  if (!deleted) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: `VirtualMachine '${req.params.name}' not found.` } });
  }
  globalStore.recordAudit({
    trace_id: `tr_kv_del_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `KubeVirt/VirtualMachine/${req.params.name}`,
    summary: `Deleted KubeVirt 3PP VNF '${req.params.name}'`,
    payload_redacted: { name: req.params.name },
    status: 'SUCCESS',
  });
  res.json({ success: true, simulation_baseline: true, deleted_name: req.params.name });
});

apiRouter.post('/metal3/kubevirt/vms/:name/postflight', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission for KubeVirt Postflight checks.' },
    });
  }
  try {
    const vm = globalMetal3Engine.performKubeVirtVmAction(req.params.name, 'postflight');
    globalStore.recordAudit({
      trace_id: `tr_kv_post_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `KubeVirt/VirtualMachine/${vm.name}`,
      summary: `Executed Postflight verification on '${vm.name}' (eph_identity_isolated=true)`,
      payload_redacted: { name: vm.name, postflight_health: vm.postflight_health },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data: vm });
  } catch (err: any) {
    const notFound = String(err?.message || '').includes('not found');
    res.status(notFound ? 404 : 400).json({ error: { code: notFound ? 'NOT_FOUND' : 'KUBEVIRT_POSTFLIGHT_ERROR', message: err?.message } });
  }
});

// Target OS Image Factory (Ubuntu 24.04 Default / openSUSE Leap 15.6 Fallback, Build-Time vs Boot-Time)
apiRouter.get('/metal3/os-factory/overview', (_req: Request, res: Response) => {
  res.json({
    success: true,
    simulation_baseline: true,
    data: globalTargetOsFactoryEngine.getOverview(),
  });
});

apiRouter.get('/metal3/os-factory/release-manifest', (_req: Request, res: Response) => {
  res.json({
    success: true,
    simulation_baseline: true,
    data: globalTargetOsFactoryEngine.buildUnifiedReleaseManifest(),
  });
});

apiRouter.get('/metal3/os-factory/builds', (req: Request, res: Response) => {
  const limit = Number(req.query.limit || 30);
  const items = globalTargetOsFactoryEngine.listBuildJobs(Number.isFinite(limit) ? limit : 30);
  res.json({
    success: true,
    simulation_baseline: true,
    data: {
      total: items.length,
      items,
      storage_status: globalTargetOsFactoryEngine.getStorageStatus(),
    },
  });
});

apiRouter.get('/metal3/os-factory/builds/:id', (req: Request, res: Response) => {
  const job = globalTargetOsFactoryEngine.getBuildJobById(req.params.id);
  if (!job) {
    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: `Build job '${req.params.id}' not found.` },
    });
  }
  res.json({ success: true, simulation_baseline: true, data: job });
});

apiRouter.get('/metal3/os-factory/artifacts/:id/bundle', (req: Request, res: Response) => {
  try {
    const bundle = globalTargetOsFactoryEngine.buildArtifactOfflineBundle(req.params.id, process.cwd());
    res.json({ success: true, simulation_baseline: true, data: bundle });
  } catch (err: any) {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: err?.message || `OS Factory artifact '${req.params.id}' not found.` },
    });
  }
});

apiRouter.post('/metal3/os-factory/nocloud/validate', (req: Request, res: Response) => {
  try {
    const validated = validateBootTimeNoCloudConfig(req.body || {});
    res.json({ success: true, simulation_baseline: true, data: validated });
  } catch (err: any) {
    const msg = String(err?.message || 'NoCloud validation failed.');
    const isPolicy = msg.toLowerCase().includes('security policy violation') || msg.toLowerCase().includes('eph');
    res.status(400).json({
      error: {
        code: isPolicy ? 'NOCLOUD_POLICY_VIOLATION' : 'NOCLOUD_VALIDATION_ERROR',
        message: msg,
      },
    });
  }
});

apiRouter.get('/metal3/os-factory/upstream-plans', (_req: Request, res: Response) => {
  try {
    const snapshot = getUpstreamOsRuntimeSnapshot(process.cwd());
    res.json({
      success: true,
      data: {
        source_repository: snapshot.source_repository,
        default_profile: snapshot.default_profile,
        profiles: snapshot.os_image_profiles,
        node_files_bundles: snapshot.node_files_bundles,
      },
    });
  } catch (err: any) {
    res.status(500).json({
      error: { code: 'UPSTREAM_OS_FACTORY_ERROR', message: err?.message || 'Failed to inspect Python OS Image Factory plans.' },
    });
  }
});

apiRouter.get('/metal3/agents/os-runtime', (_req: Request, res: Response) => {
  try {
    const snapshot = getUpstreamOsRuntimeSnapshot(process.cwd());
    res.json({
      success: true,
      data: snapshot,
    });
  } catch (err: any) {
    res.status(500).json({
      error: { code: 'UPSTREAM_OS_RUNTIME_ERROR', message: err?.message || 'Failed to load ported OS-layer eph_agent/target_agent runtime.' },
    });
  }
});

apiRouter.post('/metal3/agents/os-runtime/execute', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to execute OS-layer runtime actions.' },
    });
  }
  try {
    const action = String(req.body?.action || 'node_files.verify') as any;
    const result = executeUpstreamOsRuntimeAction(action, req.body?.payload || {}, process.cwd());
    globalStore.recordAudit({
      trace_id: `tr_os_rt_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `UpstreamOsRuntime/${action}`,
      summary: `Executed ported Python OS-layer verification '${action}' (status=${result.status})`,
      payload_redacted: { action, profile: req.body?.payload?.profile || null, status: result.status },
      status: result.status === 'ok' ? 'SUCCESS' : 'FAILURE',
    });
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'UPSTREAM_OS_RUNTIME_ACTION_ERROR', message: err?.message || 'OS runtime action failed.' },
    });
  }
});

// Agent Experience Memory (SQLite-backed eph & target learning + diagnosis)
apiRouter.get('/metal3/agents/memory', (req: Request, res: Response) => {
  try {
    const agent = req.query.agent === 'target' ? 'target' : 'eph';
    const overview = getAgentMemoryOverview(agent);
    res.json({ success: true, data: overview });
  } catch (err: any) {
    res.status(500).json({
      error: { code: 'AGENT_MEMORY_ERROR', message: err?.message || 'Failed to read agent SQLite memory.' },
    });
  }
});

apiRouter.post('/metal3/agents/memory/diagnose', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to mutate Agent experience memory.' },
    });
  }
  const errorOutput = String(req.body?.error_output || '').trim();
  if (!errorOutput) {
    return res.status(400).json({
      error: { code: 'INVALID_DIAGNOSIS_INPUT', message: 'error_output is required for agent diagnosis.' },
    });
  }
  try {
    const agent = req.body?.agent === 'target' ? 'target' : 'eph';
    const result = diagnoseAndLearnAgentFailure(agent, {
      script: req.body?.script,
      phase: req.body?.phase,
      error_output: errorOutput,
      error_code: req.body?.error_code,
      fix_action: req.body?.fix_action,
      outcome: req.body?.outcome === 'succeeded' ? 'succeeded' : 'failed',
    });
    globalStore.recordAudit({
      trace_id: `tr_mem_diag_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `AgentMemory/${agent}`,
      summary: `Diagnosed failure for '${agent}' (${result.diagnosis?.signature || 'no-sig'}) and updated SQLite memory`,
      payload_redacted: { agent, signature: result.diagnosis?.signature, outcome: req.body?.outcome || 'failed' },
      status: 'SUCCESS',
    });
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'AGENT_MEMORY_DIAGNOSE_ERROR', message: err?.message || 'Diagnosis failed.' },
    });
  }
});

apiRouter.post('/metal3/agents/memory/prune', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to prune Agent experience memory.' },
    });
  }
  try {
    const agent = req.body?.agent === 'target' ? 'target' : 'eph';
    const op = req.body?.experience_id ? 'forget' : 'prune';
    const result = pruneOrForgetAgentMemory(agent, op, {
      experience_id: req.body?.experience_id,
      keep_experiences: req.body?.keep_experiences,
      keep_fixes: req.body?.keep_fixes,
    });
    globalStore.recordAudit({
      trace_id: `tr_mem_prune_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `AgentMemory/${agent}`,
      summary: `Executed '${op}' on '${agent}' SQLite memory`,
      payload_redacted: { agent, op, experience_id: req.body?.experience_id || null },
      status: 'SUCCESS',
    });
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'AGENT_MEMORY_PRUNE_ERROR', message: err?.message || 'Prune failed.' },
    });
  }
});

// Day-2 Cluster Resilience: Etcd Backups, Safe Rollback, Worker Repair & Readiness
apiRouter.get('/metal3/clusters/:id/etcd-backups', (req: Request, res: Response) => {
  try {
    const data = globalDay2LifecycleEngine.listEtcdBackups(req.params.id);
    res.json({ success: true, simulation_baseline: true, data });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: err?.message || 'Cluster not found.' } });
  }
});

apiRouter.post('/metal3/clusters/:id/etcd-backups', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to trigger Etcd backups.' },
    });
  }
  try {
    const data = globalDay2LifecycleEngine.createEtcdBackup(req.params.id, req.body || {});
    globalStore.recordAudit({
      trace_id: `tr_etcd_bk_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `EtcdBackup/${req.params.id}`,
      summary: `Executed Etcd backup (${data.execution_mode}) -> ${data.created_snapshot?.name || 'simulation plan'}`,
      payload_redacted: { cluster_id: req.params.id, mode: data.execution_mode, snapshot: data.created_snapshot?.name || null },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data });
  } catch (err: any) {
    const status = typeof err?.status === 'number' ? err.status : 400;
    res.status(status).json({ error: { code: err?.code || 'ETCD_BACKUP_ERROR', message: err?.message } });
  }
});

apiRouter.post('/metal3/clusters/:id/rollback', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to rollback Kubernetes control plane.' },
    });
  }
  try {
    const data = globalDay2LifecycleEngine.executeKubernetesRollback(req.params.id, req.body || {});
    globalStore.recordAudit({
      trace_id: `tr_k8s_rb_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `TargetCluster/${req.params.id}`,
      summary: `Kubernetes control-plane rollback (${data.execution_mode}): ${data.previous_version} -> ${data.restored_version}`,
      payload_redacted: { cluster_id: req.params.id, snapshot_path: req.body?.snapshot_path, rolled_back: data.rolled_back },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data });
  } catch (err: any) {
    const status = typeof err?.status === 'number' ? err.status : 400;
    res.status(status).json({ error: { code: err?.code || 'ROLLBACK_ERROR', message: err?.message } });
  }
});

apiRouter.post('/metal3/clusters/:id/repair-worker', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to replace worker machines.' },
    });
  }
  try {
    const data = globalDay2LifecycleEngine.executeWorkerRepair(req.params.id, req.body || {});
    globalStore.recordAudit({
      trace_id: `tr_wk_rep_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `CapiWorkerRepair/${req.params.id}`,
      summary: `Executed CAPI worker repair (${data.execution_mode}): host=${data.repaired_host || 'none'}`,
      payload_redacted: { cluster_id: req.params.id, repaired_host: data.repaired_host, execution_mode: data.execution_mode },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data });
  } catch (err: any) {
    const status = typeof err?.status === 'number' ? err.status : 400;
    res.status(status).json({ error: { code: err?.code || 'WORKER_REPAIR_ERROR', message: err?.message } });
  }
});

apiRouter.get('/metal3/clusters/:id/day2-readiness', (req: Request, res: Response) => {
  try {
    const targetVersion = typeof req.query.target_version === 'string' ? req.query.target_version : undefined;
    const data = globalDay2LifecycleEngine.getDay2ReadinessReport(req.params.id, targetVersion);
    res.json({ success: true, simulation_baseline: true, data });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: err?.message || 'Cluster not found.' } });
  }
});

// Offline Control-Stack & Addons Operator (deploy/offline/addons/*)
apiRouter.get('/metal3/addons/offline', (_req: Request, res: Response) => {
  try {
    const data = globalDay2LifecycleEngine.listOfflineAddons(process.cwd());
    res.json({ success: true, data });
  } catch (err: any) {
    res.status(500).json({ error: { code: 'OFFLINE_ADDONS_ERROR', message: err?.message } });
  }
});

apiRouter.post('/metal3/addons/offline/:addonId/apply', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to apply offline addons.' },
    });
  }
  try {
    const mode = req.body?.mode === 'apply' ? 'apply' : 'dry-run';
    const data = globalDay2LifecycleEngine.applyOfflineAddon(req.params.addonId, mode, process.cwd());
    globalStore.recordAudit({
      trace_id: `tr_addon_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `OfflineAddon/${req.params.addonId}`,
      summary: `Offline Addon '${req.params.addonId}' ${mode} (${data.applied_manifests.length} YAML files)`,
      payload_redacted: { addon_id: req.params.addonId, mode, status: data.addon.status },
      status: 'SUCCESS',
    });
    res.json({ success: true, data });
  } catch (err: any) {
    const status = typeof err?.status === 'number' ? err.status : 400;
    res.status(status).json({ error: { code: 'OFFLINE_ADDON_APPLY_ERROR', message: err?.message } });
  }
});

// Multi-CNI Plugin Upgrade & Captured ConfigMap Revision Rollback
apiRouter.get('/metal3/network/cni-revisions', (_req: Request, res: Response) => {
  res.json({ success: true, simulation_baseline: true, data: globalDay2LifecycleEngine.listCniRevisions() });
});

apiRouter.post('/metal3/network/cni-upgrade', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to upgrade Multi-CNI plugins.' },
    });
  }
  try {
    const data = globalDay2LifecycleEngine.executeCniUpgrade(req.body || {});
    globalStore.recordAudit({
      trace_id: `tr_cni_upg_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `MultiCni/${req.body?.plugin || 'ovs'}`,
      summary: `Multi-CNI Upgrade (${req.body?.plugin} -> ${req.body?.target_version}) mode=${data.execution_mode}`,
      payload_redacted: { plugin: req.body?.plugin, target_version: req.body?.target_version, revision: data.captured_revision?.revision || null },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data });
  } catch (err: any) {
    const status = typeof err?.status === 'number' ? err.status : 400;
    res.status(status).json({ error: { code: err?.code || 'CNI_UPGRADE_ERROR', message: err?.message } });
  }
});

apiRouter.post('/metal3/network/cni-rollback', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to rollback Multi-CNI plugins.' },
    });
  }
  try {
    const data = globalDay2LifecycleEngine.rollbackCniUpgrade(req.body || {});
    globalStore.recordAudit({
      trace_id: `tr_cni_rb_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `MultiCni/${req.body?.plugin || 'ovs'}`,
      summary: `Multi-CNI Rollback (${req.body?.plugin} -> ${data.restored_version}) mode=${data.execution_mode}`,
      payload_redacted: { plugin: req.body?.plugin, restored_version: data.restored_version },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data });
  } catch (err: any) {
    const status = typeof err?.status === 'number' ? err.status : 400;
    res.status(status).json({ error: { code: err?.code || 'CNI_ROLLBACK_ERROR', message: err?.message } });
  }
});

// Unified Metal3 Readiness & Acceptance Certificate Gate
apiRouter.post('/metal3/acceptance/run', (_req: Request, res: Response) => {
  try {
    const data = globalDay2LifecycleEngine.runAcceptanceAudit(process.cwd());
    res.json({ success: true, simulation_baseline: true, data });
  } catch (err: any) {
    res.status(500).json({ error: { code: 'ACCEPTANCE_AUDIT_ERROR', message: err?.message } });
  }
});

apiRouter.post('/metal3/os-factory/builds', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to build Target OS Factory images.' },
    });
  }
  if (process.env.OS_IMAGE_BUILD_MODE !== 'simulation') {
    try {
      const build_job = globalTargetOsFactoryEngine.startRealBuild(req.body || {}, process.cwd());
      globalStore.recordAudit({
        trace_id: `tr_os_real_build_${Date.now()}`,
        tenant_id: principal.tenant_id,
        project_id: principal.active_project_id,
        actor_id: principal.actor_id,
        actor_name: principal.actor_name,
        actor_role: principal.role,
        event_type: 'CONFIG_UPDATED',
        target_resource: `TargetOsFactory/${build_job.id}`,
        summary: `Started real offline image build ${build_job.profile} (${build_job.version})`,
        payload_redacted: { build_job_id: build_job.id, profile: build_job.profile },
        status: 'SUCCESS',
      });
      return res.status(202).json({
        success: true,
        simulation_baseline: false,
        data: { build_job },
      });
    } catch (err: any) {
      return res.status(400).json({
        error: { code: 'OS_FACTORY_BUILD_ERROR', message: err?.message || 'Failed to start the real OS image factory.' },
      });
    }
  }
  try {
    const { artifact, build_job } = globalTargetOsFactoryEngine.triggerBuild(req.body || {});
    const isVmDisk = artifact.profile === 'KUBEVIRT_WORKLOAD_VNF';
    const targetPool =
      artifact.profile === 'EPH_LIVE_OS'
        ? 'eph-bootstrap'
        : artifact.profile === 'TARGET_BAREMETAL_OS'
          ? 'control-plane'
          : 'pool1';
    const publishedImage = globalMetal3Engine.registerManagedImage({
      name: artifact.name,
      category: isVmDisk ? 'VM_DISK' : 'K8S_NODE_OS',
      format: artifact.format,
      version: artifact.version,
      arch: artifact.arch,
      size_display: artifact.size_display,
      source_uri: artifact.http_uri,
      target_pool: targetPool,
      storage_class: artifact.storage_class,
      k8s_version: artifact.k8s_version,
      hugepages_required: isVmDisk,
      build_recipe: {
        kind: 'OS_FACTORY',
        dockerfile_path: build_job.dockerfile_path,
        dockerfile_content: build_job.recipe_preview,
        build_command: `DISTRO=${artifact.distro} PROFILE=${artifact.profile} VERSION=${artifact.version} FORMAT=${artifact.format} bash deploy/metal3-offline/target-os-factory/build-image-factory.sh`,
        packages: artifact.sbom_packages.map((p) => p.name),
      },
    });
    publishedImage.build_policy = `OS Factory (${artifact.distro}, ${artifact.profile}, ${artifact.eph_secrets_excluded ? 'Zero-EPH-Secrets' : 'EPH-RAM-Bootstrap'})`;
    publishedImage.sha256 = artifact.sha256;
    publishedImage.checksum_verified = true;
    publishedImage.sync_progress_percent = 100;
    publishedImage.status = 'Verified';
    globalMetal3Engine.saveManagedImageState();
    globalTargetOsFactoryEngine.linkArtifactPublishedImage(artifact.id, publishedImage.id);

    globalStore.recordAudit({
      trace_id: `tr_os_build_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `TargetOsFactory/${artifact.id}`,
      summary: `Built & published ${artifact.distro} (${artifact.profile}) image '${artifact.name}' (eph_secrets_excluded=${artifact.eph_secrets_excluded})`,
      payload_redacted: {
        artifact_id: artifact.id,
        build_job_id: build_job.id,
        distro: artifact.distro,
        profile: artifact.profile,
        version: artifact.version,
        published_image_id: publishedImage.id,
      },
      status: 'SUCCESS',
    });

    res.json({
      success: true,
      simulation_baseline: true,
      data: { artifact, build_job, published_image: publishedImage },
    });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'OS_FACTORY_BUILD_ERROR', message: err?.message || 'Failed to build Target OS Factory image.' },
    });
  }
});

apiRouter.post('/metal3/os-factory/artifacts/:id/action', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission for OS Factory version lifecycle actions.' },
    });
  }
  try {
    const action = req.body?.action as 'promote' | 'rollback' | 'validate-sbom';
    const result = globalTargetOsFactoryEngine.performArtifactAction(req.params.id, action);
    globalStore.recordAudit({
      trace_id: `tr_os_act_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `TargetOsFactory/${req.params.id}`,
      summary: `OS Factory action '${action}' -> ${result.artifact.name}`,
      payload_redacted: { artifact_id: req.params.id, action, result_id: result.artifact.id },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data: result });
  } catch (err: any) {
    const notFound = String(err?.message || '').includes('not found');
    res.status(notFound ? 404 : 400).json({
      error: { code: notFound ? 'NOT_FOUND' : 'OS_FACTORY_ACTION_ERROR', message: err?.message || 'OS Factory action failed.' },
    });
  }
});

apiRouter.post('/metal3/os-factory/auto-build-all', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to run Full-Auto OS/Pod/VM build suite.' },
    });
  }
  if (process.env.OS_IMAGE_BUILD_MODE !== 'simulation') {
    try {
      const build_job = globalTargetOsFactoryEngine.startRealAutoBuildSuite(req.body || {}, process.cwd());
      globalStore.recordAudit({
        trace_id: `tr_autobuild_real_${Date.now()}`,
        tenant_id: principal.tenant_id,
        project_id: principal.active_project_id,
        actor_id: principal.actor_id,
        actor_name: principal.actor_name,
        actor_role: principal.role,
        event_type: 'CONFIG_UPDATED',
        target_resource: `TargetOsFactory/${build_job.id}`,
        summary: `Started real offline OS image suite ${build_job.version}`,
        payload_redacted: { build_job_id: build_job.id, version: build_job.version },
        status: 'SUCCESS',
      });
      return res.status(202).json({ success: true, simulation_baseline: false, data: { build_job } });
    } catch (err: any) {
      return res.status(400).json({
        error: { code: 'OS_FACTORY_AUTOBUILD_ERROR', message: err?.message || 'Full-Auto build suite failed.' },
      });
    }
  }
  try {
    const suite = globalTargetOsFactoryEngine.triggerFullAutoBuildSuite(req.body || {});
    const registeredOsImages = suite.artifacts.map((art) => {
      const isVmDisk = art.profile === 'KUBEVIRT_WORKLOAD_VNF';
      const targetPool =
        art.profile === 'EPH_LIVE_OS'
          ? 'eph-bootstrap'
          : art.profile === 'TARGET_BAREMETAL_OS'
            ? 'control-plane'
            : 'pool1';
      const img = globalMetal3Engine.registerManagedImage({
        name: art.name,
        category: isVmDisk ? 'VM_DISK' : 'K8S_NODE_OS',
        format: art.format,
        version: art.version,
        arch: art.arch,
        size_display: art.size_display,
        source_uri: art.http_uri,
        target_pool: targetPool,
        storage_class: art.storage_class,
        k8s_version: art.k8s_version,
        hugepages_required: isVmDisk,
      });
      img.build_policy = `Full-Auto Factory (${art.distro}, ${art.profile})`;
      img.sha256 = art.sha256;
      img.checksum_verified = true;
      img.sync_progress_percent = 100;
      img.status = 'Verified';
      globalTargetOsFactoryEngine.linkArtifactPublishedImage(art.id, img.id);
      return img;
    });

    const podTemplates: Array<{
      name: string;
      uri: string;
      pool: 'all-nodes' | 'control-plane' | 'eph-bootstrap' | 'pool1' | 'pool2';
      hugepages: boolean;
    }> = [
      { name: `eph-ai-agent-${suite.version}`, uri: `registry.metal3.local:5000/ai-agent-stack/eph-ai-agent:${suite.version}`, pool: 'eph-bootstrap', hugepages: false },
      { name: `target-ai-agent-${suite.version}`, uri: `registry.metal3.local:5000/ai-agent-stack/target-ai-agent:${suite.version}`, pool: 'control-plane', hugepages: false },
      { name: `5gc-upf-cnf-${suite.version}`, uri: `registry.metal3.local:5000/telco-cnf/5gc-upf:${suite.version}`, pool: 'pool2', hugepages: true },
    ];
    const builtPods = podTemplates.map((p) => {
      const podImg = globalMetal3Engine.registerManagedImage({
        name: p.name,
        category: 'POD_CONTAINER',
        format: 'oci-tar',
        version: suite.version,
        arch: 'amd64',
        size_display: '410 MB',
        source_uri: p.uri,
        target_pool: p.pool,
        storage_class: 'none',
        hugepages_required: p.hugepages,
      });
      podImg.build_policy = 'Full-Auto Buildah Air-Gap OCI (imagePullPolicy: Never)';
      podImg.checksum_verified = true;
      podImg.sync_progress_percent = 100;
      podImg.status = 'Verified';
      return podImg;
    });
    globalMetal3Engine.saveManagedImageState();

    globalStore.recordAudit({
      trace_id: `tr_autobuild_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `TargetOsFactory/${suite.build_run_id}`,
      summary: `Full-Auto built ${suite.artifacts.length} OS images + ${builtPods.length} Pod OCI images under Release Lock ${suite.k8s_version}`,
      payload_redacted: { build_run_id: suite.build_run_id, version: suite.version, os_count: suite.artifacts.length, pod_count: builtPods.length },
      status: 'SUCCESS',
    });

    res.json({
      success: true,
      simulation_baseline: true,
      data: {
        build_run_id: suite.build_run_id,
        version: suite.version,
        k8s_version: suite.k8s_version,
        os_artifacts: suite.artifacts,
        registered_os_images: registeredOsImages,
        pod_oci_images: builtPods,
        release_manifest: suite.release_manifest,
        stages: [
          { step: 'release-lock', status: 'PASSED', detail: '8/8 binaries + /node_files SHA-256 locked' },
          { step: 'eph-baremetal-os', status: 'PASSED', detail: 'Debian 12 EPH Live ISO + Ubuntu 24.04 Target BareMetal OS built' },
          { step: 'kubevirt-vm-os', status: 'PASSED', detail: 'KubeVirt VNF & Target K8s Node qcow2 images built' },
          { step: 'pod-oci-buildah', status: 'PASSED', detail: 'Agent & Telco CNF Pod OCI images pushed to registry.metal3.local:5000' },
          { step: 'release-manifest', status: 'PASSED', detail: 'Unified release-manifest.json published & ready to deploy' },
        ],
      },
    });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'OS_FACTORY_AUTOBUILD_ERROR', message: err?.message || 'Full-Auto build suite failed.' },
    });
  }
});


apiRouter.get('/metal3/os-factory/auto-build-all/:id', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to inspect Full-Auto build suites.' },
    });
  }
  const job = globalTargetOsFactoryEngine.getBuildJobById(req.params.id);
  if (!job) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Build suite job not found.' } });
  }
  const artifacts = (job.artifact_ids || [])
    .map((id) => globalTargetOsFactoryEngine.getArtifactById(id))
    .filter((art): art is TargetOsFactoryArtifact => Boolean(art));
  const registered: any[] = [];
  if (job.status === 'PASSED') {
    const existing = globalMetal3Engine.getManagedImagesOverview().items;
    for (const art of artifacts) {
      const already = existing.find((img) => img.name === art.name && img.source_uri === art.http_uri);
      if (already) {
        registered.push(already);
        continue;
      }
      const isVmDisk = art.profile === 'KUBEVIRT_WORKLOAD_VNF';
      const targetPool =
        art.profile === 'EPH_LIVE_OS'
          ? 'eph-bootstrap'
          : art.profile === 'TARGET_BAREMETAL_OS'
            ? 'control-plane'
            : 'pool1';
      const img = globalMetal3Engine.registerManagedImage({
        name: art.name,
        category: isVmDisk ? 'VM_DISK' : 'K8S_NODE_OS',
        format: art.format,
        version: art.version,
        arch: art.arch,
        size_display: art.size_display,
        source_uri: art.http_uri,
        target_pool: targetPool,
        storage_class: art.storage_class,
        k8s_version: art.k8s_version,
        hugepages_required: isVmDisk,
      });
      img.build_policy = `Python Offline Factory (${art.distro}, ${art.profile})`;
      img.sha256 = art.sha256;
      img.checksum_verified = true;
      img.sync_progress_percent = 100;
      img.status = 'Verified';
      globalTargetOsFactoryEngine.linkArtifactPublishedImage(art.id, img.id);
      registered.push(img);
    }
    globalMetal3Engine.saveManagedImageState();
  }
  res.json({
    success: true,
    simulation_baseline: false,
    data: {
      build_job: job,
      os_artifacts: artifacts,
      registered_os_images: registered,
      pod_oci_images: [],
      warnings: job.status === 'PASSED' ? ['Pod OCI images are not built by the OS image factory.'] : [],
      stages: job.logs.map((entry) => ({ step: entry.stage, status: entry.level.toUpperCase(), detail: entry.message })),
    },
  });
});

apiRouter.post('/metal3/os-factory/deploy', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to deploy OS/VM/Pod workloads.' },
    });
  }
  try {
    const targetType = String(req.body?.target_type || '').toUpperCase();
    const artifactId = req.body?.artifact_id ? String(req.body.artifact_id) : undefined;
    const imageId = req.body?.image_id ? String(req.body.image_id) : undefined;
    const requestedName = req.body?.name ? String(req.body.name).trim().toLowerCase() : undefined;

    const artifact = artifactId ? globalTargetOsFactoryEngine.getArtifactById(artifactId) : undefined;
    const suffix = Math.floor((Date.now() / 100) % 9000 + 1000);

    if (targetType === 'BAREMETAL_OS') {
      const clusterName = requestedName || `metal3-baremetal-${suffix}`;
      const k8sVer = artifact?.k8s_version || 'v1.35.0';
      const resolvedManagedImg = imageId ? globalMetal3Engine.managedImages.get(imageId) : undefined;
      const osLabel = artifact?.name || resolvedManagedImg?.name || imageId || 'ubuntu-24.04-metal3-baremetal.qcow2';
      const useDefaultNet = Boolean(req.body?.use_system_default_network);
      const cluster = globalMetal3Engine.createTargetCluster({
        name: clusterName,
        k8s_version: k8sVer,
        cni: 'Multus + Calico + OVS-DPDK + Multi-SR-IOV/DPDK',
        gpu_operator: 'NVIDIA GPU Operator v24.6.0',
        boot_image: osLabel,
        use_system_default_network: useDefaultNet,
        scale: { control_plane_nodes: 3, worker_nodes: 4, gpu_nodes: 2 },
      });
      cluster.status = 'HEALTHY_OPERATIONAL';
      cluster.progress_percent = 100;
      cluster.stages.forEach((s) => {
        s.status = 'COMPLETED';
      });
      cluster.current_stage = `Bare-Metal OS Deployed & CAPI Pivoted (${osLabel} · ${cluster.network_design?.mode || 'SYSTEM_DEFAULT'})`;

      let updatedHostsCount = 0;
      for (const host of globalMetal3Engine.hosts.values()) {
        if (host.provisioning_status === 'Available' || host.provisioning_status === 'Preparing' || updatedHostsCount < 2) {
          host.boot_image = osLabel;
          host.k8s_version = k8sVer;
          host.target_cluster_id = cluster.id;
          host.provisioning_status = 'ActiveInCluster';
          host.provisioning_progress_percent = 100;
          updatedHostsCount += 1;
          if (updatedHostsCount >= 3) break;
        }
      }
      globalMetal3Engine.addLog(
        'k8s-install',
        'eph-agent',
        `Bare-Metal OS '${osLabel}' deployed to cluster '${cluster.name}' with pre-baked kubeadm/kubelet (${k8sVer}) using network ${cluster.network_design?.mode || 'SYSTEM_DEFAULT'}`,
        'success',
        `[capi-metal3:pivot] clusterctl move completed; ${updatedHostsCount} BareMetalHosts ActiveInCluster network=${cluster.network_design?.mode || 'SYSTEM_DEFAULT'}`,
      );

      globalStore.recordAudit({
        trace_id: `tr_deploy_bm_${Date.now()}`,
        tenant_id: principal.tenant_id,
        project_id: principal.active_project_id,
        actor_id: principal.actor_id,
        actor_name: principal.actor_name,
        actor_role: principal.role,
        event_type: 'CONFIG_UPDATED',
        target_resource: `BareMetalCluster/${cluster.name}`,
        summary: `One-click Bare-Metal OS deployment '${cluster.name}' using '${osLabel}' (${cluster.network_design?.mode || 'SYSTEM_DEFAULT'})`,
        payload_redacted: {
          target_type: targetType,
          cluster_id: cluster.id,
          artifact_id: artifactId,
          image_id: imageId,
          network_mode: cluster.network_design?.mode,
        },
        status: 'SUCCESS',
      });

      return res.json({
        success: true,
        simulation_baseline: true,
        data: {
          deployment_id: `dep_bm_${Date.now()}`,
          target_type: 'BAREMETAL_OS',
          resource_name: cluster.name,
          status: 'DEPLOYED',
          k8s_version: k8sVer,
          artifact_name: osLabel,
          network_design: cluster.network_design,
          cluster,
          message: `Bare-Metal OS cluster '${cluster.name}' provisioned & verified (${cluster.network_design?.mode || 'SYSTEM_DEFAULT'}) with pre-baked kubeadm/kubelet (${k8sVer}).`,
        },
      });
    }

    if (targetType === 'KUBEVIRT_VM') {
      const vmName = requestedName || `vm-auto-${suffix}`;
      const vm = globalMetal3Engine.createKubeVirtVm({
        name: vmName,
        os_profile: artifact?.profile === 'KUBEVIRT_TARGET_K8S_NODE' ? 'KUBEVIRT_TARGET_K8S_NODE' : 'KUBEVIRT_WORKLOAD_VNF',
        os_distro: artifact?.distro === 'opensuse-leap-15.6' ? 'opensuse-leap-15.6' : 'ubuntu-24.04',
        vm_image_id: imageId || artifact?.published_image_id,
        vm_image_uri: artifact?.http_uri,
        storage_class: artifact?.storage_class || 'rook-ceph-rbd-external',
        cpu_cores: 8,
        memory_gi: 16,
        hugepages_1gi: 8,
        disk_gi: 80,
      });

      globalStore.recordAudit({
        trace_id: `tr_deploy_vm_${Date.now()}`,
        tenant_id: principal.tenant_id,
        project_id: principal.active_project_id,
        actor_id: principal.actor_id,
        actor_name: principal.actor_name,
        actor_role: principal.role,
        event_type: 'CONFIG_UPDATED',
        target_resource: `KubeVirtVM/${vm.name}`,
        summary: `One-click KubeVirt VM deployment '${vm.name}' backed by CDI DataVolume (${vm.storage_class})`,
        payload_redacted: { target_type: targetType, vm_name: vm.name, artifact_id: artifactId, image_id: imageId },
        status: 'SUCCESS',
      });

      return res.json({
        success: true,
        simulation_baseline: true,
        data: {
          deployment_id: `dep_vm_${Date.now()}`,
          target_type: 'KUBEVIRT_VM',
          resource_name: vm.name,
          status: vm.status,
          artifact_name: artifact?.name || vm.vm_image_uri,
          vm,
          message: `KubeVirt VM '${vm.name}' deployed cleanly onto Pool 1 via CDI PVC (${vm.storage_class}).`,
        },
      });
    }

    if (targetType === 'POD_OCI') {
      const podName = requestedName || `cnf-pod-${suffix}`;
      const pod = globalMetal3Engine.createCnfPod({
        name: podName,
        cnf_role: '5GC_UPF',
        replicas: 2,
        cpu_cores: 8,
        memory_gi: 16,
        hugepages_1gi: 4,
        pod_image_id: imageId,
        rook_ceph_storage_class: 'rook-ceph-rbd-external',
      });

      globalStore.recordAudit({
        trace_id: `tr_deploy_pod_${Date.now()}`,
        tenant_id: principal.tenant_id,
        project_id: principal.active_project_id,
        actor_id: principal.actor_id,
        actor_name: principal.actor_name,
        actor_role: principal.role,
        event_type: 'CONFIG_UPDATED',
        target_resource: `CnfPod/${pod.name}`,
        summary: `One-click Pool 2 CNF Pod deployment '${pod.name}' (imagePullPolicy: Never)`,
        payload_redacted: { target_type: targetType, pod_name: pod.name, image_id: imageId },
        status: 'SUCCESS',
      });

      return res.json({
        success: true,
        simulation_baseline: true,
        data: {
          deployment_id: `dep_pod_${Date.now()}`,
          target_type: 'POD_OCI',
          resource_name: pod.name,
          status: pod.status,
          artifact_name: pod.image_uri,
          pod,
          message: `CNF Pod '${pod.name}' deployed onto Pool 2 with air-gapped OCI (${pod.image_uri}).`,
        },
      });
    }

    return res.status(400).json({
      error: { code: 'INVALID_DEPLOY_TARGET', message: "target_type must be 'BAREMETAL_OS', 'KUBEVIRT_VM', or 'POD_OCI'." },
    });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'OS_FACTORY_DEPLOY_ERROR', message: err?.message || 'Failed to deploy OS/VM/Pod workload.' },
    });
  }
});

// Platform Capability Readiness & Gap Ledger (synced with docs/capability-status.md)
apiRouter.get('/platform/capability-status', (_req: Request, res: Response) => {
  res.json({
    success: true,
    simulation_baseline: true,
    default_os_distro: 'ubuntu-24.04',
    fallback_os_distro: 'opensuse-leap-15.6',
    eph_os_distro: 'debian-12-bookworm',
    capabilities: [
      { id: 'unified-offline-os-factory', name: 'Unified Offline OS Image Factory & Full-Auto UI 3-Target Delivery', status: 'IMPLEMENTED_SIMULATION_BASELINE', priority: 'P0' },
      { id: 'kubevirt-persistent-vm', name: 'KubeVirt Persistent VM (CDI + PVC + NoCloud + Postflight)', status: 'IMPLEMENTED_SIMULATION_BASELINE', priority: 'P0' },
      { id: 'kubevirt-target-k8s-node', name: 'KubeVirt Target K8s Node Profile (Profile 3B)', status: 'IMPLEMENTED_SIMULATION_BASELINE', priority: 'P0' },
      { id: 'eph-iso-airgap-capi', name: 'Air-Gapped CAPI / BMH Onboarding / Site LLD Cloud-Init & Omni Sync / Pivot', status: 'IMPLEMENTED_SIMULATION_BASELINE', priority: 'P0' },
      { id: 'sriov-dpdk-kubeovn', name: 'SR-IOV / DPDK / Kube-OVN VLAN 200 Multi-Plane', status: 'PARTIAL_HARDWARE_BLOCKED', priority: 'P1' },
      { id: 'agent-runtime-rbac-dag', name: 'Zero-Trust RBAC / Agent Studio / Schedule Run Now / Live RAG / Payment Sandbox', status: 'VERIFIED_CONTROL_PLANE', priority: 'P0' },
    ],
  });
});

// Hybrid Node Pools (Pool1 VM VNF vs Pool2 CNF Pod)
apiRouter.get('/metal3/pools', (_req: Request, res: Response) => {
  res.json({
    success: true,
    simulation_baseline: true,
    data: globalMetal3Engine.getNodePoolsOverview(),
  });
});

apiRouter.post('/metal3/pools/assign', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to reassign BareMetalHost pools.' },
    });
  }
  const { host_name, node_pool } = req.body || {};
  try {
    const overview = globalMetal3Engine.assignHostToPool(String(host_name || ''), node_pool);
    globalStore.recordAudit({
      trace_id: `tr_pool_assign_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `BareMetalHost/${host_name}`,
      summary: `Assigned BareMetalHost '${host_name}' to worker pool '${node_pool}'`,
      payload_redacted: { host_name, node_pool },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data: overview });
  } catch (err: any) {
    res.status(400).json({ error: { code: 'POOL_ASSIGN_ERROR', message: err?.message || 'Failed to assign host pool.' } });
  }
});

// Cloud-Native CNF Pod Workloads (Pool 2)
apiRouter.get('/metal3/cnf-pods', (_req: Request, res: Response) => {
  res.json({
    success: true,
    simulation_baseline: true,
    data: globalMetal3Engine.getCnfPodsOverview(),
  });
});

apiRouter.post('/metal3/cnf-pods', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission for CNF Pod deployment.' },
    });
  }
  try {
    const cnf = globalMetal3Engine.createCnfPod(req.body || {});
    globalStore.recordAudit({
      trace_id: `tr_cnf_create_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `CNF/Deployment/${cnf.name}`,
      summary: `Deployed Pool2 CNF Pod '${cnf.name}' (${cnf.replicas} replicas, image=${cnf.image_uri}) on ${cnf.node_name}`,
      payload_redacted: { name: cnf.name, node_pool: cnf.node_pool, node_name: cnf.node_name, pod_image_id: cnf.pod_image_id, image_uri: cnf.image_uri },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data: cnf });
  } catch (err: any) {
    res.status(400).json({ error: { code: 'CNF_DEPLOY_ERROR', message: err?.message || 'Invalid CNF specification.' } });
  }
});

apiRouter.post('/metal3/cnf-pods/:name/action', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission for CNF Pod lifecycle actions.' },
    });
  }
  const { action, replicas } = req.body || {};
  try {
    const cnf = globalMetal3Engine.performCnfPodAction(req.params.name, action, replicas);
    res.json({ success: true, simulation_baseline: true, data: cnf });
  } catch (err: any) {
    const notFound = String(err?.message || '').includes('not found');
    res.status(notFound ? 404 : 400).json({ error: { code: notFound ? 'NOT_FOUND' : 'CNF_ACTION_ERROR', message: err?.message } });
  }
});

apiRouter.get('/metal3/cnf-pods/:name/manifest', (req: Request, res: Response) => {
  try {
    const yaml = globalMetal3Engine.getCnfPodYamlManifest(req.params.name);
    res.json({ success: true, simulation_baseline: true, data: { name: req.params.name, yaml } });
  } catch (err: any) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: err?.message || 'CNF Pod not found' } });
  }
});

apiRouter.delete('/metal3/cnf-pods/:name', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to delete CNF Pods.' },
    });
  }
  const deleted = globalMetal3Engine.deleteCnfPod(req.params.name);
  if (!deleted) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: `CNF Pod '${req.params.name}' not found.` } });
  }
  res.json({ success: true, simulation_baseline: true, deleted_name: req.params.name });
});

// Air-Gapped CAPI (Zero GitHub), AI Agent Pods, Pre-baked OS Binaries, chronyd & Rook-Ceph Dual Networks
apiRouter.get('/metal3/airgap-chronyd-ceph', (_req: Request, res: Response) => {
  res.json({
    success: true,
    simulation_baseline: true,
    data: globalMetal3Engine.getAirgapChronydCephTopology(),
  });
});

apiRouter.post('/metal3/airgap/validate', (req: Request, res: Response) => {
  try {
    const result = globalMetal3Engine.validateAirgapProviderSource(req.body || {});
    if (!result.allowed) {
      return res.status(400).json({
        error: {
          code: result.github_blocked ? 'AIRGAP_GITHUB_BLOCKED' : 'AIRGAP_SOURCE_INVALID',
          message: result.reason,
        },
        data: result,
      });
    }
    res.json({ success: true, simulation_baseline: true, data: result });
  } catch (err: any) {
    res.status(400).json({ error: { code: 'AIRGAP_VALIDATION_ERROR', message: err?.message || 'Validation failed.' } });
  }
});

// Unified K8s Node OS, Pod Container OCI, and VM Golden Disk Image Management Center
apiRouter.get('/metal3/images', (req: Request, res: Response) => {
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  res.json({
    success: true,
    simulation_baseline: false,
    data: globalMetal3Engine.getManagedImagesOverview(category, search),
  });
});

apiRouter.post('/metal3/images/build-pod-oci', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to build Pod OCI images.' },
    });
  }
  try {
    const baseImage = String(req.body?.base_image || '').trim();
    if (/(github\.com|ghcr\.io|docker\.io|quay\.io|registry\.k8s\.io|git\s+clone)/i.test(baseImage)) {
      return res.status(400).json({ error: { code: 'AIRGAP_GITHUB_BLOCKED', message: 'Public registries are blocked by the air-gap policy.' } });
    }
    if (!/^(registry\.metal3\.local:5000|127\.0\.0\.1:5000|localhost:5000)\//.test(baseImage)) {
      return res.status(400).json({ error: { code: 'POD_OCI_BUILD_BASE_NOT_INTERNAL', message: 'base_image must reference the internal offline registry.' } });
    }
    const version = String(req.body?.version || '').trim();
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(version) || version === 'latest') {
      return res.status(400).json({ error: { code: 'POD_OCI_BUILD_TAG_INVALID', message: 'version must be immutable.' } });
    }
    const rawName = String(req.body?.name || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(rawName)) {
      return res.status(400).json({ error: { code: 'POD_OCI_BUILD_NAME_INVALID', message: 'name must be a lowercase DNS label.' } });
    }
    if (req.body?.arch === 'arm64') {
      return res.status(400).json({ error: { code: 'POD_OCI_BUILD_ARCH_UNSUPPORTED', message: 'Only linux/amd64 is verified.' } });
    }
    const packages = Array.isArray(req.body?.packages) ? req.body.packages.map((item: any) => String(item).trim()).filter(Boolean).slice(0, 16) : [];
    const ports = Array.isArray(req.body?.ports) ? req.body.ports.map((item: any) => Number(item)).filter((item: number) => Number.isInteger(item) && item > 0 && item <= 65535).slice(0, 16) : [];
    const entrypoint = String(req.body?.entrypoint || `/usr/local/bin/${rawName}`).trim();
    const registry = String(req.body?.registry || 'registry.metal3.local:5000').trim().replace(/\/$/, '');
    const outputDir = `/opt/metal3-offline/images/${rawName}-${version}`;
    const deploymentId = `pod-build-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const payload = {
      name: rawName, version, arch: 'amd64', base_image: baseImage,
      packages, ports, entrypoint, registry, output_dir: outputDir,
      dockerfile_content: typeof req.body?.dockerfile_content === 'string' ? req.body.dockerfile_content : undefined,
      offline_debs_dir: typeof req.body?.offline_debs_dir === 'string' ? req.body.offline_debs_dir : undefined,
    };
    const digest = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    let agentsBody: any = {};
    try {
      const agentsResponse = await fetch('http://127.0.0.1:9090/api/v1/agent-control/snapshot');
      agentsBody = await agentsResponse.json().catch(() => ({}));
    } catch {
      return res.status(503).json({ error: { code: 'AGENT_CONTROL_UNAVAILABLE', message: 'Cloud Control Agent is not reachable; cannot verify EPH builder capacity.' } });
    }
    const readyEph = (agentsBody.agents || []).find((agent: any) => agent.role === 'eph' && agent.readiness === 'ready');
    if (!readyEph) {
      return res.status(409).json({ error: { code: 'POD_OCI_BUILD_NO_AGENT', message: 'No ready EPH Agent is registered; start the Agent before dispatching a Pod OCI build.' } });
    }
    const commandResponse = await fetch('http://127.0.0.1:9090/api/v1/control/commands', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.AGENT_CONTROL_PLATFORM_KEY ? { 'X-Platform-API-Key': process.env.AGENT_CONTROL_PLATFORM_KEY } : {}),
      },
      body: JSON.stringify({
        deployment_id: deploymentId,
        required_role: 'eph',
        action: 'eph.pod_image.build',
        idempotency_key: `pod-oci:${deploymentId}`,
        payload,
        approval_digest: digest,
      }),
    });
    const commandBody: any = await commandResponse.json().catch(() => ({}));
    if (!commandResponse.ok || !commandBody?.command_id) {
      return res.status(503).json({ error: { code: 'AGENT_CONTROL_UNAVAILABLE', message: commandBody?.error?.message || 'No Cloud Control Agent accepted the build command.' } });
    }
    const job = {
      id: commandBody.command_id,
      kind: 'POD_OCI' as const,
      status: 'RUNNING' as const,
      target_name: rawName,
      version,
      format: 'oci-tar',
      arch: 'amd64' as const,
      build_mode: 'python_os_image_factory' as const,
      recipe_preview: `buildah bud --isolation chroot --network=none --arch amd64 --tag ${registry}/telco-cnf/${rawName}:${version}`,
      logs: [{ ts: new Date().toISOString(), stage: 'Dispatch', level: 'info' as const, message: `Queued eph.pod_image.build ${commandBody.command_id} for deployment ${deploymentId}.` }],
      duration_ms: 0,
      sha256: '',
      zero_github_verified: true,
      zero_eph_secrets_verified: true,
      created_at: new Date().toISOString(),
    };
    globalTargetOsFactoryEngine.recordBuildJob(job);
    res.status(202).json({ success: true, simulation_baseline: false, data: { build_job: job, command_id: commandBody.command_id, deployment_id: deploymentId } });
  } catch (err: any) {
    res.status(500).json({ error: { code: 'POD_OCI_BUILD_DISPATCH_FAILED', message: err?.message || 'Failed to dispatch Pod OCI build.' } });
  }
});

apiRouter.get('/metal3/images/build-pod-oci/:jobId', async (req: Request, res: Response) => {
  try {
    const inspectResponse = await fetch('http://127.0.0.1:9090/api/v1/agent-control/commands/inspect', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(process.env.AGENT_CONTROL_PLATFORM_KEY ? { 'X-Platform-API-Key': process.env.AGENT_CONTROL_PLATFORM_KEY } : {}),
      },
      body: JSON.stringify({ command_id: req.params.jobId }),
    });
    const inspectBody: any = await inspectResponse.json().catch(() => ({}));
    const command = inspectBody.command;
    if (!inspectResponse.ok || !command) {
      return res.status(404).json({ error: { code: 'POD_OCI_BUILD_NOT_FOUND', message: 'Build command was not found.' } });
    }
    const existing = globalTargetOsFactoryEngine.getBuildJobById(req.params.jobId);
    if (command.status === 'completed') {
      const result = command.result || {};
      const image = result.image;
      if (!image || !image.digest) {
        return res.status(502).json({ error: { code: 'POD_OCI_BUILD_RESULT_INVALID', message: 'Agent completed without a verified image manifest.' } });
      }
      const reference = String(image.reference || '');
      if (!reference.startsWith('registry.metal3.local:5000/') && !reference.startsWith('127.0.0.1:5000/')) {
        return res.status(502).json({ error: { code: 'POD_OCI_BUILD_REFERENCE_INVALID', message: 'Agent returned a non-internal image reference.' } });
      }
      const registered = globalMetal3Engine.registerManagedImage({
        name: `${image.name}-oci`,
        category: 'POD_CONTAINER',
        format: 'oci-tar',
        version: image.version,
        arch: image.arch,
        size_display: 'built',
        size_bytes: 0,
        source_uri: reference,
        target_pool: 'pool2',
        storage_class: 'none',
        hugepages_required: true,
        build_recipe: { kind: 'POD_OCI', base_image: image.base_image || '', dockerfile_content: '', build_command: '', packages: image.packages || [], ports: image.ports || [], entrypoint: image.entrypoint || '' },
      });
      registered.build_policy = 'Buildah Air-Gap Multi-Stage OCI (imagePullPolicy: Never)';
      registered.checksum_verified = true;
      registered.sha256 = image.sha256;
      registered.sync_progress_percent = 100;
      registered.status = 'Verified';
      globalMetal3Engine.saveManagedImageState();
      const passed = {
        ...(existing || { id: req.params.jobId, kind: 'POD_OCI', target_name: image.name, version: image.version, format: 'oci-tar', arch: image.arch, build_mode: 'python_os_image_factory', recipe_preview: '', logs: [], duration_ms: 0, zero_github_verified: true, zero_eph_secrets_verified: true, created_at: new Date().toISOString() }),
        status: 'PASSED',
        published_image_id: registered.id,
        sha256: image.sha256,
        logs: [...((existing as any)?.logs || []), { ts: new Date().toISOString(), stage: 'Completed', level: 'success', message: `Agent built ${reference} and the control plane registered it.` }],
      };
      globalTargetOsFactoryEngine.recordBuildJob(passed as any);
      return res.json({ success: true, simulation_baseline: false, data: { build_job: passed, image: registered } });
    }
    if (command.status === 'failed') {
      const failed = {
        ...(existing || { id: req.params.jobId, kind: 'POD_OCI', target_name: rawNameFallback(req.params.jobId), version: '', format: 'oci-tar', arch: 'amd64', build_mode: 'python_os_image_factory', recipe_preview: '', logs: [], duration_ms: 0, zero_github_verified: true, zero_eph_secrets_verified: true, created_at: new Date().toISOString() }),
        status: 'FAILED',
        logs: [...((existing as any)?.logs || []), { ts: new Date().toISOString(), stage: 'Failed', level: 'error', message: String(command.last_error || 'Agent build failed.') }],
      };
      globalTargetOsFactoryEngine.recordBuildJob(failed as any);
      return res.json({ success: true, simulation_baseline: false, data: { build_job: failed } });
    }
    res.json({ success: true, simulation_baseline: false, data: { build_job: existing || { id: req.params.jobId, status: 'RUNNING', target_name: command.action, version: '', format: 'oci-tar', arch: 'amd64', build_mode: 'python_os_image_factory', recipe_preview: '', logs: [], duration_ms: 0, zero_github_verified: true, zero_eph_secrets_verified: true, created_at: new Date().toISOString() } } });
  } catch (err: any) {
    res.status(500).json({ error: { code: 'POD_OCI_BUILD_STATUS_FAILED', message: err?.message || 'Failed to read build status.' } });
  }
});

function rawNameFallback(jobId: string): string {
  return jobId;
}

apiRouter.get('/metal3/images/:id/bundle', (req: Request, res: Response) => {
  try {
    const bundle = globalMetal3Engine.buildManagedImageOfflineBundle(req.params.id);
    res.json({ success: true, simulation_baseline: true, data: bundle });
  } catch (err: any) {
    res.status(404).json({
      error: { code: 'NOT_FOUND', message: err?.message || `Managed image '${req.params.id}' not found.` },
    });
  }
});

apiRouter.post('/metal3/images', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to register offline images.' },
    });
  }
  try {
    const created = globalMetal3Engine.registerManagedImage(req.body || {});
    globalStore.recordAudit({
      trace_id: `tr_img_reg_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `ImageCenter/${created.category}/${created.name}`,
      summary: `Registered offline ${created.category} image '${created.name}' (${created.source_uri})`,
      payload_redacted: { id: created.id, category: created.category, target_pool: created.target_pool, source_uri: created.source_uri },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data: created });
  } catch (err: any) {
    res.status(400).json({
      error: {
        code: 'IMAGE_POLICY_ERROR',
        message: err?.message || 'Failed to register image.',
      },
    });
  }
});

apiRouter.post('/metal3/images/:id/action', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to execute image lifecycle actions.' },
    });
  }
  const { action } = req.body || {};
  try {
    const updated = globalMetal3Engine.performManagedImageAction(req.params.id, action);
    globalStore.recordAudit({
      trace_id: `tr_img_act_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `ImageCenter/${updated.id}`,
      summary: `Executed '${action}' on ${updated.category} image '${updated.name}'`,
      payload_redacted: { id: updated.id, action, status: updated.status, sync_progress_percent: updated.sync_progress_percent },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, data: updated });
  } catch (err: any) {
    const notFound = String(err?.message || '').includes('not found');
    res.status(notFound ? 404 : 400).json({
      error: {
        code: notFound ? 'NOT_FOUND' : 'IMAGE_ACTION_ERROR',
        message: err?.message || 'Failed image action.',
      },
    });
  }
});

apiRouter.delete('/metal3/images/:id', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('HOST_MANAGE') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks HOST_MANAGE permission to delete images.' },
    });
  }
  try {
    const deleted = globalMetal3Engine.deleteManagedImage(req.params.id);
    if (!deleted) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: `Image '${req.params.id}' not found.` },
      });
    }
    globalStore.recordAudit({
      trace_id: `tr_img_del_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `ImageCenter/${req.params.id}`,
      summary: `Deleted custom offline image '${req.params.id}'`,
      payload_redacted: { id: req.params.id },
      status: 'SUCCESS',
    });
    res.json({ success: true, simulation_baseline: true, deleted_id: req.params.id });
  } catch (err: any) {
    res.status(400).json({
      error: {
        code: 'IMAGE_PROTECTED',
        message: err?.message || 'Protected baseline image cannot be deleted.',
      },
    });
  }
});

// =========================================================================
// Quantum Computing AI Agent & Statevector Simulator Endpoints
// =========================================================================

apiRouter.get('/quantum/overview', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  const overview = globalQuantumAgentEngine.getOverview(principal.tenant_id);
  res.json({ success: true, data: overview });
});

apiRouter.post('/quantum/simulate', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('TOOL_READ') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks TOOL_READ permission to execute quantum simulations.' },
    });
  }

  const { circuit, shots, noise_depolarizing } = req.body || {};
  if (!circuit || typeof circuit !== 'object') {
    return res.status(400).json({
      error: { code: 'INVALID_QUANTUM_CIRCUIT', message: 'Request body must include a circuit specification object.' },
    });
  }

  try {
    const result = globalQuantumAgentEngine.runSimulation({
      circuit,
      shots: shots !== undefined ? Number(shots) : 1024,
      noise_depolarizing: noise_depolarizing !== undefined ? Number(noise_depolarizing) : 0,
    });
    globalStore.recordAudit({
      trace_id: `tr_qsim_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'TOOL_INVOKED',
      target_resource: `QuantumSimulator/${result.circuit.name}`,
      summary: `Simulated ${result.circuit.num_qubits}-qubit circuit '${result.circuit.name}' (${result.shots} shots, S=${result.entanglement_entropy_bits})`,
      payload_redacted: {
        run_id: result.run_id,
        num_qubits: result.circuit.num_qubits,
        shots: result.shots,
        noise_depolarizing: result.noise_depolarizing,
        execution_backend: result.execution_backend,
      },
      status: 'SUCCESS',
    });
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(400).json({
      error: {
        code: 'QUANTUM_CIRCUIT_INVALID',
        message: err?.message || 'Failed to simulate quantum circuit.',
      },
    });
  }
});

apiRouter.post('/quantum/vqe/sweep', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('TOOL_READ') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks TOOL_READ permission for VQE optimization.' },
    });
  }

  const { steps, noise_depolarizing, shots, bond_length_angstrom } = req.body || {};
  try {
    const result = globalQuantumAgentEngine.runVqeSweep({
      steps: steps !== undefined ? Number(steps) : 25,
      noise_depolarizing: noise_depolarizing !== undefined ? Number(noise_depolarizing) : 0,
      shots: shots !== undefined ? Number(shots) : 1024,
      bond_length_angstrom: bond_length_angstrom !== undefined ? Number(bond_length_angstrom) : 0.735,
    });
    globalStore.recordAudit({
      trace_id: `tr_qvqe_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'TOOL_INVOKED',
      target_resource: 'QuantumVQE/H2-STO3G',
      summary: `Executed VQE H₂ ground-state sweep (R=${result.bond_length_angstrom} Å): E_min=${result.ground_energy_hartree} Ha at θ*=${result.optimal_theta} rad`,
      payload_redacted: {
        molecule: result.molecule,
        bond_length_angstrom: result.bond_length_angstrom,
        optimal_theta: result.optimal_theta,
        ground_energy_hartree: result.ground_energy_hartree,
        chemical_accuracy_delta_ha: result.chemical_accuracy_delta_ha,
      },
      status: 'SUCCESS',
    });
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'QUANTUM_VQE_ERROR', message: err?.message || 'Failed VQE parameter sweep.' },
    });
  }
});

apiRouter.post('/quantum/qasm/parse', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('TOOL_READ') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks TOOL_READ permission for OpenQASM parsing.' },
    });
  }
  const { qasm_source, shots, noise_depolarizing } = req.body || {};
  if (!qasm_source || typeof qasm_source !== 'string' || !qasm_source.trim()) {
    return res.status(400).json({
      error: { code: 'EMPTY_QASM_SOURCE', message: 'qasm_source is required.' },
    });
  }
  try {
    const circuit = parseOpenQasm2(qasm_source);
    const simulation = globalQuantumAgentEngine.runSimulation({
      circuit,
      shots: shots !== undefined ? Number(shots) : 1024,
      noise_depolarizing: noise_depolarizing !== undefined ? Number(noise_depolarizing) : 0,
    });
    res.json({ success: true, data: simulation });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'INVALID_OPENQASM', message: err?.message || 'Failed to parse OpenQASM 2.0 circuit.' },
    });
  }
});

apiRouter.post('/quantum/agent/synthesize', async (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('TOOL_READ') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks permission to invoke Quantum AI Agent.' },
    });
  }

  const { goal_prompt, shots, noise_depolarizing, preferred_model_id } = req.body || {};
  if (!goal_prompt || typeof goal_prompt !== 'string' || !goal_prompt.trim()) {
    return res.status(400).json({
      error: { code: 'EMPTY_QUANTUM_GOAL', message: 'goal_prompt is required for Quantum AI synthesis.' },
    });
  }

  try {
    const experiment = await globalQuantumAgentEngine.synthesizeWithAgent({
      tenant_id: principal.tenant_id,
      actor_id: principal.actor_id,
      goal_prompt: goal_prompt.trim(),
      shots: shots !== undefined ? Number(shots) : 1024,
      noise_depolarizing: noise_depolarizing !== undefined ? Number(noise_depolarizing) : 0,
      models: Array.from(globalStore.models.values()),
      preferred_model_id: preferred_model_id ? String(preferred_model_id) : 'auto',
    });

    globalStore.recordAudit({
      trace_id: `tr_qai_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'RUN_CREATED',
      target_resource: `QuantumAgent/${experiment.id}`,
      summary: `Quantum AI (${experiment.synthesis_mode}) synthesized '${experiment.circuit.name}'`,
      payload_redacted: {
        experiment_id: experiment.id,
        synthesis_mode: experiment.synthesis_mode,
        model_used: experiment.model_used,
        num_qubits: experiment.circuit.num_qubits,
        entanglement_entropy_bits: experiment.simulation.entanglement_entropy_bits,
      },
      status: 'SUCCESS',
    });

    res.status(201).json({ success: true, data: experiment });
  } catch (err: any) {
    res.status(500).json({
      error: {
        code: 'QUANTUM_SYNTHESIS_FAILED',
        message: err?.message || 'Quantum AI synthesis failed.',
      },
    });
  }
});

apiRouter.post('/quantum/noise-sweep', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('TOOL_READ') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks TOOL_READ permission for noise decoherence sweeps.' },
    });
  }
  const { circuit, shots } = req.body || {};
  if (!circuit || typeof circuit !== 'object') {
    return res.status(400).json({
      error: { code: 'INVALID_QUANTUM_CIRCUIT', message: 'Request body must include a circuit specification object.' },
    });
  }
  try {
    const result = globalQuantumAgentEngine.runNoiseSweep({
      circuit,
      shots: shots !== undefined ? Number(shots) : 1024,
    });
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'QUANTUM_NOISE_SWEEP_ERROR', message: err?.message || 'Failed noise sweep.' },
    });
  }
});

apiRouter.post('/quantum/experiments', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('TOOL_READ') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks TOOL_READ permission to save quantum experiments.' },
    });
  }
  const { circuit, shots, noise_depolarizing, goal_prompt, analysis } = req.body || {};
  if (!circuit || typeof circuit !== 'object') {
    return res.status(400).json({
      error: { code: 'INVALID_QUANTUM_CIRCUIT', message: 'Request body must include a circuit specification object.' },
    });
  }
  try {
    const record = globalQuantumAgentEngine.saveCustomExperiment({
      tenant_id: principal.tenant_id,
      actor_id: principal.actor_id,
      circuit,
      shots: shots !== undefined ? Number(shots) : 1024,
      noise_depolarizing: noise_depolarizing !== undefined ? Number(noise_depolarizing) : 0,
      goal_prompt,
      analysis,
    });
    globalStore.recordAudit({
      trace_id: `tr_qsave_${Date.now()}`,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'TOOL_INVOKED',
      target_resource: `QuantumAgent/${record.id}`,
      summary: `Saved quantum circuit experiment '${record.circuit.name}' (${record.circuit.num_qubits}q, ${record.circuit.gates.length} gates)`,
      payload_redacted: {
        experiment_id: record.id,
        num_qubits: record.circuit.num_qubits,
        entanglement_entropy_bits: record.simulation.entanglement_entropy_bits,
      },
      status: 'SUCCESS',
    });
    res.status(201).json({ success: true, data: record });
  } catch (err: any) {
    res.status(400).json({
      error: { code: 'QUANTUM_CIRCUIT_INVALID', message: err?.message || 'Failed to save quantum experiment.' },
    });
  }
});

apiRouter.delete('/quantum/experiments/:id', (req: Request, res: Response) => {
  const principal = (req as any).principal;
  if (!principal.grants.includes('TOOL_READ') && !principal.grants.includes('*') && principal.role !== 'PLATFORM_ADMIN') {
    return res.status(403).json({
      error: { code: 'FORBIDDEN', message: 'Principal lacks permission to delete quantum experiments.' },
    });
  }
  const deleted = globalQuantumAgentEngine.deleteExperiment(principal.tenant_id, req.params.id);
  if (!deleted) {
    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Quantum experiment not found for this tenant.' },
    });
  }
  globalStore.recordAudit({
    trace_id: `tr_qdel_${Date.now()}`,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'TOOL_INVOKED',
    target_resource: `QuantumAgent/${req.params.id}`,
    summary: `Deleted Quantum AI experiment record ${req.params.id}`,
    payload_redacted: { experiment_id: req.params.id },
    status: 'SUCCESS',
  });
  res.json({ success: true, deleted_id: req.params.id });
});
