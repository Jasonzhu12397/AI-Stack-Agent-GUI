import crypto from 'crypto';
import { Principal } from '../contracts/types';
import {
  AgentPlanStep,
  ChatMessage,
  ChatRunDetails,
  ConversationMode,
  ConversationRecord,
  ExecutionTargetInfo,
  KnowledgeCollection,
  KnowledgeReference,
  ScheduledTaskRecord,
  SSEEventEnvelope,
  SSEEventType,
  ToolCallCard,
  UploadedFileRecord,
} from '../contracts/chat';
import { DataSanitizer } from './sanitizer';
import { globalMCPRegistry } from './telemetryAndMcp';
import { globalMetal3Engine } from './metal3';
import { PluginRegistry } from './plugins';
import { ModelRouteDecision, resolveModelRoute, SEEDED_MODELS } from './modelRouter';

export const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/yaml',
  'application/x-yaml',
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB

export function createRequestId(): string {
  return `req_${crypto.randomBytes(6).toString('hex')}`;
}

export function computePlanHash(payload: Record<string, any>): string {
  const canonical = JSON.stringify(payload, Object.keys(payload).sort());
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export interface TrimmedContextResult {
  includedMessages: ChatMessage[];
  usedTokens: number;
  maxTokens: number;
  trimmedCount: number;
  summaryVersion: string;
}

export function trimContextByTokenBudget(
  messages: ChatMessage[],
  maxTokens = 8192,
  reservedSystemTokens = 512,
): TrimmedContextResult {
  const available = Math.max(256, maxTokens - reservedSystemTokens);
  const selected: ChatMessage[] = [];
  let running = 0;

  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const cost = estimateTokenCount(m.content) + (m.attachments?.length || 0) * 64 + (m.knowledge_refs?.length || 0) * 96;
    if (selected.length > 0 && running + cost > available) {
      break;
    }
    selected.unshift(m);
    running += cost;
  }

  return {
    includedMessages: selected,
    usedTokens: running + reservedSystemTokens,
    maxTokens,
    trimmedCount: Math.max(0, messages.length - selected.length),
    summaryVersion: 'ctx-v2.4-sliding-budget',
  };
}

interface RunStreamState {
  run: ChatRunDetails;
  conversationId: string;
  messageId: string;
  events: SSEEventEnvelope[];
  nextSeq: number;
  cancelled: boolean;
  completed: boolean;
  timers: ReturnType<typeof setTimeout>[];
  listeners: Set<(evt: SSEEventEnvelope) => void>;
}

export class ChatWorkspaceEngine {
  public conversations: Map<string, ConversationRecord> = new Map();
  public messagesByConversation: Map<string, ChatMessage[]> = new Map();
  public files: Map<string, UploadedFileRecord> = new Map();
  public knowledgeCollections: Map<string, KnowledgeCollection> = new Map();
  public schedules: Map<string, ScheduledTaskRecord> = new Map();
  public runs: Map<string, RunStreamState> = new Map();

  constructor() {
    this.seed();
  }

  private seed() {
    const now = Date.now();
    const tMinus = (mins: number) => new Date(now - mins * 60_000).toISOString();

    // Seed Knowledge Collections (Tenant/Project scoped)
    this.knowledgeCollections.set('kb_metal3_runbooks', {
      id: 'kb_metal3_runbooks',
      tenant_id: 'tenant_acme_corp',
      project_id: 'proj_infra_ops',
      name: 'Metal3 & Multi-CNI 运维知识库',
      description: '单节点 eph-node 引导、Target-Agent 接管迁移、chronyd 时钟同步及 Multus/OVS/Calico/SR-IOV 架构基线。',
      index_status: 'INDEXED',
      document_count: 3,
      last_synced_at: tMinus(18),
      acl_roles: ['PLATFORM_ADMIN', 'ORG_ADMIN', 'APP_DEVELOPER', 'OPERATOR', 'APPROVER'],
      documents: [
        {
          id: 'doc_eph_target_topology',
          title: 'EPH-Agent 与 Target-Agent 无审批接管与 chronyd 时钟规范',
          source_uri: 'docs/architecture-baseline.md#L15',
          tags: ['eph-agent', 'target-agent', 'chronyd', 'metal3'],
          updated_at: tMinus(45),
          excerpt:
            '首先部署单节点 EPH Kubernetes 作为引导环境（非每台物理机部署 EPH）。目标控制面就绪后，由运行于目标 control-plane/master 的 Target-Agent 直接接管，清理 EPH 临时资源并迁移 BMH 清单，Cloud Control Agent 不再承担接管审批。chronyd 纳入 EPH 与 Worker 准备：控制面同步外部 NTP，Worker 从目标 K8s control-plane Ironic endpoint 内网 IP 同步 NTP。',
        },
        {
          id: 'doc_acme_cni_01',
          title: 'Metal3 Dual-Network Multus + Calico + OVS + SR-IOV Architecture',
          source_uri: 'docs/metal3-cni-runbook.md#L12',
          tags: ['cni', 'calico', 'multus', 'sriov', 'dpdk'],
          updated_at: tMinus(90),
          excerpt:
            'Control plane uses eth0 via Calico BGP AS 65001 (MTU 1500). High-speed data plane binds OVS br-data on net1 (MTU 9000) and SR-IOV vfio-pci/mlx5_core on net2/net3.',
        },
        {
          id: 'doc_acme_upgrade_02',
          title: 'Kubernetes v1.33 - v1.36 Rolling Upgrade Invariants',
          source_uri: 'docs/kubernetes-version-upgrades.md#L1',
          tags: ['kubernetes', 'upgrade', 'talos'],
          updated_at: tMinus(120),
          excerpt:
            'Control-plane nodes upgrade before GPU/compute workers via cordon, drain, and RoCEv2 verification. Downgrades and unsupported targets are blocked.',
        },
      ],
    });

    this.knowledgeCollections.set('kb_security_policies', {
      id: 'kb_security_policies',
      tenant_id: 'tenant_acme_corp',
      project_id: 'proj_sec_compliance',
      name: 'Zero-Trust Policy & Registry Governance',
      description: 'RBAC object authorization, SHA-256 plan_hash confirmation gates, and immutable Registry digest enforcement.',
      index_status: 'INDEXED',
      document_count: 2,
      last_synced_at: tMinus(30),
      acl_roles: ['PLATFORM_ADMIN', 'ORG_ADMIN', 'APPROVER', 'AUDITOR'],
      documents: [
        {
          id: 'doc_sec_registry_01',
          title: 'Unified Container Registry Digest & SBOM Delivery Policy',
          source_uri: 'docs/threat-model.md#L40',
          tags: ['registry', 'sbom', 'digest', 'zero-trust'],
          updated_at: tMinus(60),
          excerpt:
            'EPH, Target Control Plane, and Worker nodes pull exclusively from the governed Registry by immutable digest. Latest tag drift is rejected.',
        },
        {
          id: 'doc_sec_rbac_02',
          title: 'Two-Phase Plan-Hash Confirmation Rules',
          source_uri: 'docs/threat-model.md#L18',
          tags: ['rbac', 'plan_hash', 'approval'],
          updated_at: tMinus(180),
          excerpt:
            'Destructive operations require explicit secondary confirmation bound to the SHA-256 plan_hash so parameters cannot be silently altered after review.',
        },
      ],
    });

    // Seed Scheduled Tasks
    this.schedules.set('sched_bmh_health', {
      id: 'sched_bmh_health',
      name: 'BMH Thermal & chronyd Drift Audit',
      prompt: 'Inspect active BareMetalHosts thermal sensors and verify chronyd stratum sync against control-plane Ironic endpoint.',
      cron: '*/15 * * * *',
      timezone: 'Asia/Shanghai',
      project_id: 'proj_infra_ops',
      tenant_id: 'tenant_acme_corp',
      execution_target: 'target-control-plane',
      status: 'ACTIVE',
      next_run_at: new Date(now + 9 * 60_000).toISOString(),
      last_run_at: tMinus(6),
      last_run_status: 'SUCCEEDED',
      last_run_summary: '15/15 BMH nodes verified; chronyd offset < 1.2ms on control-plane & workers.',
      created_by: 'usr_platform_admin',
      created_at: tMinus(400),
    });

    this.schedules.set('sched_registry_scan', {
      id: 'sched_registry_scan',
      name: 'Registry Digest & SBOM Compliance Sweep',
      prompt: 'Audit Metal3, CAPM3, CNI, and EPH-Agent/Target-Agent images in unified Registry for immutable digest pinning.',
      cron: '0 */6 * * *',
      timezone: 'UTC',
      project_id: 'proj_infra_ops',
      tenant_id: 'tenant_acme_corp',
      execution_target: 'cloud-sandbox',
      status: 'PAUSED',
      next_run_at: new Date(now + 240 * 60_000).toISOString(),
      last_run_at: tMinus(360),
      last_run_status: 'SUCCEEDED',
      last_run_summary: 'Verified 12 signed manifests with SBOM attestations; zero latest tag drift.',
      created_by: 'usr_app_dev',
      created_at: tMinus(800),
    });

    // Seed Conversations
    const conv1Id = 'conv_cluster_ops_01';
    const conv2Id = 'conv_general_qna_02';

    const conv1Messages: ChatMessage[] = [
      {
        id: 'msg_seed_u1',
        conversation_id: conv1Id,
        role: 'user',
        content: '检查当前 Metal3 裸金属集群与 EPH-Agent / Target-Agent 协同状态，以及 Multus + Calico + OVS + SR-IOV 网络收敛情况。',
        created_at: tMinus(22),
        request_id: 'req_seed_001',
        project_id: 'proj_infra_ops',
        execution_target: 'target-control-plane',
        skills_used: ['skill_cni_mesh_audit'],
        tools_used: ['cni_verify_sriov_vfs'],
        status: 'completed',
      },
      {
        id: 'msg_seed_a1',
        conversation_id: conv1Id,
        role: 'assistant',
        content:
          '已完成 `cluster-prod-gpu-k8s` 控制面与数据面检查：\n\n### 1. EPH 与 Target-Agent 协同状态\n- **单节点 EPH Bootstrap (`eph-node`)**: 控制面完成自举后，运行在目标 `control-plane/master` 上的 **Target-Agent** 已接管集群与 BMH 清单，清理临时 EPH Pod（无 Cloud Control 审批接管步骤）。\n- **NTP 时钟 (`chronyd`)**: 控制面已对齐外部 NTP 源；Worker 节点通过目标 K8s 控制面 Ironic Endpoint 内网 IP (`10.240.10.1`) 完成 `chronyd` 同步，偏移 `< 1.2ms`。\n\n### 2. 控制面 / 数据面分离与 Multi-CNI\n| 平面 | 网口 / CNI | MTU | 状态 |\n| --- | --- | --- | --- |\n| 控制面 | `eth0` · Calico BGP | 1500 | 健康收敛 |\n| 数据面业务 | `net1` · Multus + OVS-DPDK | 9000 | 桥接正常 |\n| 高速加速面 | `net2` · SR-IOV VF | 9000 | RoCEv2 就绪 |\n\n> 如需触发扩容或只读 GitHub/Jira 状态查询，可直接在下方 Composer 选择对应插件或输入指令。',
        created_at: tMinus(21),
        request_id: 'req_seed_001',
        run_id: 'run_seed_chat_01',
        execution_target: 'target-control-plane',
        model_id: 'fake_gpt4o_mini',
        status: 'completed',
        run_details: {
          run_id: 'run_seed_chat_01',
          request_id: 'req_seed_001',
          status: 'SUCCEEDED',
          agent_role: 'Target-Agent',
          model_id: 'fake_gpt4o_mini',
          execution_target: 'target-control-plane',
          started_at: tMinus(22),
          completed_at: tMinus(21),
          duration_ms: 840,
          context_summary_version: 'ctx-v2.4-sliding-budget',
          token_usage: { prompt_tokens: 412, completion_tokens: 268, total_tokens: 680, budget_limit: 8192 },
          steps: [
            { step_id: 's1', title: 'Model Router 意图识别与风险分级 (只读诊断)', agent: 'Model Router', status: 'SUCCEEDED', output_summary: 'Routed to Target-Agent (Read-Only)', duration_ms: 95 },
            { step_id: 's2', title: 'Target-Agent 检查控制面 BMH 清单与 chronyd 状态', agent: 'Target-Agent', status: 'SUCCEEDED', output_summary: '15 BMH checked; chronyd offset < 1.2ms', duration_ms: 410 },
            { step_id: 's3', title: 'Plugin Runtime 执行 cni_verify_sriov_vfs', agent: 'Plugin Runtime', status: 'SUCCEEDED', output_summary: 'Multus + OVS + Calico + SR-IOV nominal', duration_ms: 335 },
          ],
          tool_calls: [
            {
              tool_call_id: 'tc_seed_01',
              tool_id: 'cni_verify_sriov_vfs',
              tool_name: 'cni_verify_sriov_vfs',
              purpose: 'Verify Multus + Calico + OVS + SR-IOV separation on worker nodes',
              args_summary: { cluster_id: 'cluster-prod-gpu-k8s' },
              status: 'COMPLETED',
              progress: 100,
              status_text: 'All CNI delegates healthy',
              result_summary: 'eth0(Calico MTU 1500) + net1(OVS MTU 9000) + net2(SR-IOV RoCEv2)',
              elapsed_ms: 335,
              risk_level: 'LOW',
            },
          ],
          logs: [
            '[Target-Agent] Connected to target control-plane API VIP 10.240.10.10:6443',
            '[chronyd] Control-plane external NTP synchronized; workers pinned to Ironic internal IP 10.240.10.1',
            '[Plugin Runtime] tool=cni_verify_sriov_vfs status=COMPLETED (335ms)',
          ],
          artifacts: [
            { name: 'cni-topology-snapshot.json', type: 'application/json', summary: 'Verified Multus/Calico/OVS/SR-IOV bindings across 10 cluster nodes' },
          ],
        },
      },
    ];

    const conv2Messages: ChatMessage[] = [
      {
        id: 'msg_seed_u2',
        conversation_id: conv2Id,
        role: 'user',
        content: '总结一下零信任数据边界与不可变发布快照在平台中的作用。',
        created_at: tMinus(120),
        request_id: 'req_seed_002',
        project_id: 'proj_sec_compliance',
        execution_target: 'cloud-sandbox',
        status: 'completed',
      },
      {
        id: 'msg_seed_a2',
        conversation_id: conv2Id,
        role: 'assistant',
        content:
          '平台在所有问答与自动化任务中强制落实两项底层契约：\n\n1. **零信任数据边界**：所有检索摘要、外部 MCP 工具描述和连接器返回值均被标记为 `UNTRUSTED_DATA` 并脱敏过滤，凭据与 API Key 只留在服务端 KMS/环境变量中。\n2. **不可变快照与计划哈希 (`plan_hash`)**：任何有副作用或破坏性操作在执行前均计算参数 SHA-256 哈希，确保确认后计划不会被静默修改。',
        created_at: tMinus(119),
        request_id: 'req_seed_002',
        execution_target: 'cloud-sandbox',
        model_id: 'fake_gpt4o_mini',
        status: 'completed',
      },
    ];

    this.conversations.set(conv1Id, {
      id: conv1Id,
      title: 'Metal3 集群自愈与 Multi-CNI 巡检任务',
      mode: 'task',
      tenant_id: 'tenant_acme_corp',
      project_id: 'proj_infra_ops',
      execution_target: 'target-control-plane',
      model_id: 'fake_gpt4o_mini',
      execution_mode: 'auto',
      archived: false,
      created_by: 'usr_platform_admin',
      created_at: tMinus(30),
      updated_at: tMinus(21),
      message_count: conv1Messages.length,
      last_message_preview: '已完成 cluster-prod-gpu-k8s 控制面与数据面检查',
      context_budget: {
        max_tokens: 8192,
        used_tokens: 680,
        summary_version: 'ctx-v2.4-sliding-budget',
      },
    });
    this.messagesByConversation.set(conv1Id, conv1Messages);

    this.conversations.set(conv2Id, {
      id: conv2Id,
      title: '零信任数据边界与发布快照问答',
      mode: 'chat',
      tenant_id: 'tenant_acme_corp',
      project_id: 'proj_sec_compliance',
      execution_target: 'cloud-sandbox',
      model_id: 'fake_gpt4o_mini',
      execution_mode: 'auto',
      archived: false,
      created_by: 'usr_app_dev',
      created_at: tMinus(130),
      updated_at: tMinus(119),
      message_count: conv2Messages.length,
      last_message_preview: '平台在所有问答与自动化任务中强制落实两项底层契约',
      context_budget: {
        max_tokens: 8192,
        used_tokens: 340,
        summary_version: 'ctx-v2.4-sliding-budget',
      },
    });
    this.messagesByConversation.set(conv2Id, conv2Messages);

    // Register seed run details for GET /api/v1/runs/:id lookup
    if (conv1Messages[1].run_details) {
      this.runs.set(conv1Messages[1].run_details.run_id, {
        run: conv1Messages[1].run_details,
        conversationId: conv1Id,
        messageId: conv1Messages[1].id,
        events: [],
        nextSeq: 1,
        cancelled: false,
        completed: true,
        timers: [],
        listeners: new Set(),
      });
    }
  }

  public getExecutionTargets(principal: Principal): ExecutionTargetInfo[] {
    const canManageCluster = principal.grants.includes('*') || principal.grants.includes('CLUSTER_MANAGE') || principal.role === 'OPERATOR' || principal.role === 'APP_DEVELOPER';
    return [
      {
        id: 'cloud-sandbox',
        name: 'Cloud Control Sandbox',
        name_zh: '云电脑 · 控制面沙箱',
        kind: 'CLOUD',
        available: true,
        status: 'CONNECTED',
        endpoint: 'control-plane://cloud-sandbox-01',
      },
      {
        id: 'eph-bootstrap',
        name: 'EPH Bootstrap Node (eph-node)',
        name_zh: 'EPH-Agent 单节点引导环境',
        kind: 'INFRA_BOOTSTRAP',
        available: canManageCluster,
        status: canManageCluster ? 'CONNECTED' : 'PERMISSION_DENIED',
        unavailable_reason: canManageCluster ? undefined : 'Requires CLUSTER_MANAGE or OPERATOR role to target eph-node.',
        unavailable_reason_zh: canManageCluster ? undefined : '当前角色缺少 CLUSTER_MANAGE 权限，无法调度 eph-node。',
        endpoint: 'https://10.240.10.1:6443 (chronyd -> External NTP)',
        required_permission: 'CLUSTER_MANAGE',
      },
      {
        id: 'target-control-plane',
        name: 'Target K8s Control-Plane (Target-Agent)',
        name_zh: '目标集群控制面 (Target-Agent)',
        kind: 'INFRA_TARGET',
        available: canManageCluster,
        status: canManageCluster ? 'CONNECTED' : 'PERMISSION_DENIED',
        unavailable_reason: canManageCluster ? undefined : 'Requires CLUSTER_MANAGE or OPERATOR role to invoke Target-Agent.',
        unavailable_reason_zh: canManageCluster ? undefined : '当前角色缺少 CLUSTER_MANAGE 权限，无法操作 Target-Agent。',
        endpoint: 'https://10.240.10.10:6443 (chronyd + BMH Master Custodian)',
        required_permission: 'CLUSTER_MANAGE',
      },
      {
        id: 'local-desktop',
        name: 'Local Computer (Workstation Agent)',
        name_zh: '本地电脑 · 本地代理',
        kind: 'LOCAL',
        available: false,
        status: 'UNPAIRED',
        unavailable_reason: 'Local workstation daemon is not paired with this browser session. Install & pair local runner CLI first.',
        unavailable_reason_zh: '当前浏览器沙箱未配对本地电脑执行代理（Local Runner 未在线），请先在本地终端完成配对或切换至云电脑/集群环境。',
      },
    ];
  }

  public listConversations(
    principal: Principal,
    opts: { project_id?: string; query?: string; cursor?: string; limit?: number; include_archived?: boolean } = {},
  ): { items: ConversationRecord[]; next_cursor: string | null; total: number } {
    const q = (opts.query || '').trim().toLowerCase();
    const limit = Math.min(Math.max(opts.limit || 30, 1), 100);
    let items = Array.from(this.conversations.values()).filter((c) => {
      if (c.tenant_id !== principal.tenant_id) return false;
      if (!opts.include_archived && c.archived) return false;
      if (opts.project_id && c.project_id !== opts.project_id) return false;
      if (q && !c.title.toLowerCase().includes(q) && !(c.last_message_preview || '').toLowerCase().includes(q)) return false;
      return true;
    });

    items.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const offset = opts.cursor ? Math.max(0, parseInt(opts.cursor, 10) || 0) : 0;
    const paged = items.slice(offset, offset + limit);
    const next_cursor = offset + limit < items.length ? String(offset + limit) : null;
    return { items: paged, next_cursor, total: items.length };
  }

  public createConversation(
    principal: Principal,
    params: { title?: string; mode?: ConversationMode; project_id?: string; execution_target?: string },
  ): ConversationRecord {
    const mode: ConversationMode = params.mode === 'task' ? 'task' : 'chat';
    const projectId = params.project_id && principal.project_ids.includes(params.project_id)
      ? params.project_id
      : principal.active_project_id || 'proj_infra_ops';
    const id = `conv_${crypto.randomBytes(5).toString('hex')}`;
    const now = new Date().toISOString();
    const conv: ConversationRecord = {
      id,
      title: (params.title || '').trim() || (mode === 'task' ? '新工作任务 · 未命名' : '新对话'),
      mode,
      tenant_id: principal.tenant_id,
      project_id: projectId,
      execution_target: params.execution_target || (mode === 'task' ? 'target-control-plane' : 'cloud-sandbox'),
      model_id: 'auto',
      execution_mode: 'auto',
      archived: false,
      created_by: principal.actor_id,
      created_at: now,
      updated_at: now,
      message_count: 0,
      context_budget: {
        max_tokens: 8192,
        used_tokens: 512,
        summary_version: 'ctx-v2.4-sliding-budget',
      },
    };
    this.conversations.set(id, conv);
    this.messagesByConversation.set(id, []);
    return conv;
  }

  public getConversation(principal: Principal, conversationId: string): {
    conversation: ConversationRecord;
    messages: ChatMessage[];
    active_run: ChatRunDetails | null;
  } | null {
    const conv = this.conversations.get(conversationId);
    if (!conv || conv.tenant_id !== principal.tenant_id) return null;
    const messages = this.messagesByConversation.get(conversationId) || [];
    let activeRun: ChatRunDetails | null = null;
    if (conv.active_run_id) {
      const state = this.runs.get(conv.active_run_id);
      if (state) activeRun = state.run;
    }
    return { conversation: conv, messages, active_run: activeRun };
  }

  public updateConversation(
    principal: Principal,
    conversationId: string,
    patch: { title?: string; archived?: boolean; project_id?: string; execution_target?: string },
  ): ConversationRecord | null {
    const conv = this.conversations.get(conversationId);
    if (!conv || conv.tenant_id !== principal.tenant_id) return null;
    if (typeof patch.title === 'string' && patch.title.trim()) {
      conv.title = patch.title.trim().slice(0, 120);
    }
    if (typeof patch.archived === 'boolean') {
      conv.archived = patch.archived;
    }
    if (typeof patch.project_id === 'string' && principal.project_ids.includes(patch.project_id)) {
      conv.project_id = patch.project_id;
    }
    if (typeof patch.execution_target === 'string') {
      conv.execution_target = patch.execution_target;
    }
    conv.updated_at = new Date().toISOString();
    return conv;
  }

  public deleteConversation(principal: Principal, conversationId: string): boolean {
    const conv = this.conversations.get(conversationId);
    if (!conv || conv.tenant_id !== principal.tenant_id) return false;
    if (conv.active_run_id) {
      this.cancelRun(principal, conv.active_run_id);
    }
    this.conversations.delete(conversationId);
    this.messagesByConversation.delete(conversationId);
    return true;
  }

  public uploadFile(
    principal: Principal,
    params: { name: string; mime_type: string; content_base64: string; project_id?: string },
  ): { file?: UploadedFileRecord; error?: { code: string; message: string; status: number } } {
    const safeName = pathSafeFilename(params.name || 'attachment.txt');
    const mime = (params.mime_type || 'application/octet-stream').toLowerCase().split(';')[0].trim();

    if (!ALLOWED_UPLOAD_MIME_TYPES.has(mime)) {
      return {
        error: {
          status: 400,
          code: 'UNSUPPORTED_FILE_TYPE',
          message: `File MIME type '${mime}' is blocked by upload policy. Allowed: text, markdown, json, yaml, csv, pdf, png, jpeg, webp.`,
        },
      };
    }

    const rawBase64 = (params.content_base64 || '').replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(rawBase64, 'base64');
    if (buffer.length === 0) {
      return {
        error: { status: 400, code: 'EMPTY_FILE', message: 'Uploaded file cannot be empty.' },
      };
    }
    if (buffer.length > MAX_UPLOAD_BYTES) {
      return {
        error: {
          status: 413,
          code: 'FILE_TOO_LARGE',
          message: `File size ${buffer.length} bytes exceeds maximum allowed ${MAX_UPLOAD_BYTES} bytes (5 MiB).`,
        },
      };
    }

    const fileId = `file_${crypto.randomBytes(6).toString('hex')}`;
    const rec: UploadedFileRecord = {
      file_id: fileId,
      name: safeName,
      mime_type: mime,
      size_bytes: buffer.length,
      tenant_id: principal.tenant_id,
      project_id: params.project_id || principal.active_project_id || 'proj_infra_ops',
      uploaded_by: principal.actor_id,
      uploaded_at: new Date().toISOString(),
      scan_status: 'CLEAN',
      content_base64: rawBase64,
    };
    this.files.set(fileId, rec);
    return { file: rec };
  }

  public getAuthorizedFile(principal: Principal, fileId: string): UploadedFileRecord | null {
    const rec = this.files.get(fileId);
    if (!rec || rec.tenant_id !== principal.tenant_id) return null;
    return rec;
  }

  public listKnowledgeCollections(principal: Principal, projectId?: string): KnowledgeCollection[] {
    return Array.from(this.knowledgeCollections.values()).filter((kc) => {
      if (kc.tenant_id !== principal.tenant_id) return false;
      if (projectId && kc.project_id !== projectId) return false;
      return kc.acl_roles.includes(principal.role) || principal.role === 'PLATFORM_ADMIN';
    });
  }

  public syncKnowledgeCollection(principal: Principal, collectionId: string): KnowledgeCollection | null {
    const kc = this.knowledgeCollections.get(collectionId);
    if (!kc || kc.tenant_id !== principal.tenant_id) return null;
    kc.last_synced_at = new Date().toISOString();
    kc.index_status = 'INDEXED';
    return kc;
  }

  public listSchedules(principal: Principal, projectId?: string): ScheduledTaskRecord[] {
    return Array.from(this.schedules.values())
      .filter((s) => s.tenant_id === principal.tenant_id && (!projectId || s.project_id === projectId))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  public createSchedule(
    principal: Principal,
    params: { name: string; prompt: string; cron: string; timezone?: string; project_id?: string; execution_target?: string },
  ): ScheduledTaskRecord {
    const id = `sched_${crypto.randomBytes(4).toString('hex')}`;
    const now = new Date();
    const rec: ScheduledTaskRecord = {
      id,
      name: params.name.trim(),
      prompt: params.prompt.trim(),
      cron: params.cron.trim() || '0 * * * *',
      timezone: params.timezone?.trim() || 'Asia/Shanghai',
      project_id: params.project_id || principal.active_project_id || 'proj_infra_ops',
      tenant_id: principal.tenant_id,
      execution_target: params.execution_target || 'cloud-sandbox',
      status: 'ACTIVE',
      next_run_at: new Date(now.getTime() + 60 * 60_000).toISOString(),
      created_by: principal.actor_id,
      created_at: now.toISOString(),
    };
    this.schedules.set(id, rec);
    return rec;
  }

  public setScheduleStatus(principal: Principal, scheduleId: string, status: 'ACTIVE' | 'PAUSED'): ScheduledTaskRecord | null {
    const rec = this.schedules.get(scheduleId);
    if (!rec || rec.tenant_id !== principal.tenant_id) return null;
    rec.status = status;
    if (status === 'ACTIVE') {
      rec.next_run_at = new Date(Date.now() + 15 * 60_000).toISOString();
    }
    return rec;
  }

  public deleteSchedule(principal: Principal, scheduleId: string): boolean {
    const rec = this.schedules.get(scheduleId);
    if (!rec || rec.tenant_id !== principal.tenant_id) return false;
    this.schedules.delete(scheduleId);
    return true;
  }

  public sendMessage(
    principal: Principal,
    conversationId: string,
    payload: {
      content: string;
      attachment_ids?: string[];
      knowledge_refs?: KnowledgeReference[];
      model_id?: string;
      execution_mode?: 'auto' | 'fast' | 'balanced' | 'deep';
      project_id?: string;
      skills?: string[];
      tools?: string[];
      execution_target?: string;
      confirmed_plan_hash?: string;
      request_id?: string;
    },
  ): {
    user_message?: ChatMessage;
    assistant_message?: ChatMessage;
    run?: ChatRunDetails;
    error?: { status: number; code: string; message: string; retryable: boolean };
  } {
    const conv = this.conversations.get(conversationId);
    if (!conv || conv.tenant_id !== principal.tenant_id) {
      return { error: { status: 404, code: 'CONVERSATION_NOT_FOUND', message: 'Conversation not found in active tenant.', retryable: false } };
    }

    const cleanContent = (payload.content || '').trim();
    if (!cleanContent) {
      return { error: { status: 400, code: 'EMPTY_MESSAGE', message: 'Message content cannot be empty.', retryable: false } };
    }

    const requestId = payload.request_id || createRequestId();
    const targetId = payload.execution_target || conv.execution_target || 'cloud-sandbox';
    const targetInfo = this.getExecutionTargets(principal).find((t) => t.id === targetId);
    if (!targetInfo || !targetInfo.available) {
      return {
        error: {
          status: 400,
          code: 'EXECUTION_TARGET_UNAVAILABLE',
          message: targetInfo?.unavailable_reason || `Execution target '${targetId}' is unavailable.`,
          retryable: false,
        },
      };
    }

    // Resolve uploaded attachments with tenant ownership check
    const attachments: NonNullable<ChatMessage['attachments']> = [];
    for (const fid of payload.attachment_ids || []) {
      const f = this.getAuthorizedFile(principal, fid);
      if (!f) {
        return {
          error: {
            status: 403,
            code: 'ATTACHMENT_ACCESS_DENIED',
            message: `Referenced file '${fid}' does not exist or belongs to another tenant.`,
            retryable: false,
          },
        };
      }
      attachments.push({ file_id: f.file_id, name: f.name, mime_type: f.mime_type, size_bytes: f.size_bytes });
    }

    // Validate requested tools permissions & status
    const requestedTools = payload.tools || [];
    const allPlugins = PluginRegistry.getAllPlugins();
    for (const toolId of requestedTools) {
      const pluginMatch = allPlugins.find((p) => p.id === toolId || p.tools.some((t) => t.id === toolId));
      if (pluginMatch && !pluginMatch.is_active) {
        return {
          error: {
            status: 403,
            code: 'PLUGIN_DISABLED',
            message: `Plugin '${pluginMatch.name}' is currently disabled by administrator policy.`,
            retryable: false,
          },
        };
      }
    }

    const projectId = payload.project_id && principal.project_ids.includes(payload.project_id)
      ? payload.project_id
      : conv.project_id;
    const requestedModelId = payload.model_id || conv.model_id || 'auto';
    const routeDecision = resolveModelRoute({
      requestedModelId,
      executionMode: payload.execution_mode || conv.execution_mode || 'auto',
      prompt: cleanContent,
      tools: requestedTools,
      models: SEEDED_MODELS,
    });
    const modelId =
      routeDecision.requestedModelId === 'auto'
        ? `auto -> ${routeDecision.selectedModelString}`
        : routeDecision.selectedModelString;
    const skillsUsed = payload.skills || [];
    const knowledgeRefs = payload.knowledge_refs || [];

    const now = new Date().toISOString();
    const userMsg: ChatMessage = {
      id: `msg_u_${crypto.randomBytes(5).toString('hex')}`,
      conversation_id: conversationId,
      role: 'user',
      content: cleanContent,
      created_at: now,
      request_id: requestId,
      status: 'completed',
      attachments,
      knowledge_refs: knowledgeRefs,
      skills_used: skillsUsed,
      tools_used: requestedTools,
      project_id: projectId,
      execution_target: targetId,
      model_id: modelId,
    };

    const existing = this.messagesByConversation.get(conversationId) || [];
    existing.push(userMsg);

    // Update conversation title automatically if first message and still default title
    if (existing.length === 1 && (conv.title === '新对话' || conv.title.startsWith('新工作任务'))) {
      conv.title = cleanContent.slice(0, 34) + (cleanContent.length > 34 ? '…' : '');
    }
    conv.project_id = projectId;
    conv.execution_target = targetId;
    conv.model_id = requestedModelId;
    if (payload.execution_mode) conv.execution_mode = payload.execution_mode;

    const contextTrim = trimContextByTokenBudget(existing, 8192);
    conv.context_budget = {
      max_tokens: contextTrim.maxTokens,
      used_tokens: contextTrim.usedTokens,
      summary_version: contextTrim.summaryVersion,
    };

    // Determine risk & plan hash for destructive/infra mutation intents
    const lower = cleanContent.toLowerCase();
    const isDestructive =
      /(delete cluster|destroy|wipe|reinstall|重装|删除集群|清理\s*bmh|reset bmc|power off|force restart|断电)/i.test(cleanContent) ||
      requestedTools.includes('redfish_bmc_power_reset');
    const isInfraDeploy =
      targetId === 'eph-bootstrap' ||
      targetId === 'target-control-plane' ||
      /(eph|target-agent|metal3|worker|bmh|chronyd|cni|multus|sriov|ov[s]?|deploy|扩容|部署)/i.test(lower);

    const planPayload = {
      conversation_id: conversationId,
      project_id: projectId,
      execution_target: targetId,
      query: cleanContent,
      tools: [...requestedTools].sort(),
    };
    const planHash = computePlanHash(planPayload);
    const confirmationMissing = isDestructive && payload.confirmed_plan_hash !== planHash;

    const runId = `run_chat_${crypto.randomBytes(5).toString('hex')}`;
    const assistantMsgId = `msg_a_${crypto.randomBytes(5).toString('hex')}`;

    const steps = buildPlanSteps(cleanContent, targetId, isInfraDeploy, isDestructive, confirmationMissing);
    if (steps[0]) {
      steps[0].output_summary = routeDecision.routingReason;
    }
    const toolCards = buildToolCards(cleanContent, requestedTools, skillsUsed, isDestructive, confirmationMissing, planHash);

    const promptTokens = contextTrim.usedTokens + estimateTokenCount(cleanContent);
    const runDetails: ChatRunDetails = {
      run_id: runId,
      request_id: requestId,
      status: confirmationMissing ? 'WAITING_CONFIRMATION' : 'RUNNING',
      agent_role: isInfraDeploy ? (targetId === 'eph-bootstrap' ? 'EPH-Agent' : 'Target-Agent') : 'Cloud Control Agent',
      model_id: modelId,
      execution_target: targetId,
      started_at: now,
      context_summary_version: contextTrim.summaryVersion,
      token_usage: {
        prompt_tokens: promptTokens,
        completion_tokens: 0,
        total_tokens: promptTokens,
        budget_limit: 8192,
      },
      steps,
      tool_calls: toolCards,
      logs: [
        `[${now}] [Model Router] ${routeDecision.routingReason}`,
        `[${now}] [Model Router] request_id=${requestId} requested=${requestedModelId} routed=${routeDecision.selectedModelString} provider=${routeDecision.selectedProvider} mode=${conv.execution_mode} context_tokens=${contextTrim.usedTokens}/${contextTrim.maxTokens}`,
        `[${now}] [Target] execution_target=${targetId} project=${projectId}`,
      ],
      artifacts: [],
      confirmation: isDestructive
        ? {
            required: true,
            risk_level: 'HIGH',
            plan_hash: planHash,
            scope_summary: `Project ${projectId} / Target ${targetId} (${requestedTools.join(', ') || 'Infra Mutation'})`,
            impact_summary: 'Modifies live infrastructure or host state. Parameter hash verified before execution.',
            rollback_strategy: 'Revert manifest revision via CAPM3 snapshot & restore previous BMH state.',
            confirmed: !confirmationMissing,
            confirmed_by: !confirmationMissing ? principal.actor_name : undefined,
            confirmed_at: !confirmationMissing ? now : undefined,
          }
        : undefined,
    };

    const finalResponseMarkdown = buildAssistantMarkdown({
      content: cleanContent,
      principal,
      projectId,
      targetInfo,
      attachments,
      knowledgeRefs,
      skillsUsed,
      toolsUsed: requestedTools,
      isInfraDeploy,
      isDestructive,
      confirmationMissing,
      planHash,
      contextTrim,
      routeDecision,
      runId,
      requestId,
    });

    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      conversation_id: conversationId,
      role: 'assistant',
      content: confirmationMissing ? finalResponseMarkdown : '',
      created_at: now,
      request_id: requestId,
      run_id: runId,
      status: confirmationMissing ? 'waiting_confirmation' : 'streaming',
      project_id: projectId,
      execution_target: targetId,
      model_id: modelId,
      run_details: runDetails,
    };
    existing.push(assistantMsg);

    conv.active_run_id = confirmationMissing ? undefined : runId;
    conv.message_count = existing.length;
    conv.updated_at = now;
    conv.last_message_preview = cleanContent.slice(0, 60);

    const streamState: RunStreamState = {
      run: runDetails,
      conversationId,
      messageId: assistantMsgId,
      events: [],
      nextSeq: 1,
      cancelled: false,
      completed: confirmationMissing,
      timers: [],
      listeners: new Set(),
    };
    this.runs.set(runId, streamState);

    if (confirmationMissing) {
      this.emitEvent(streamState, 'message.started', { message_id: assistantMsgId, run_id: runId, model: modelId });
      this.emitEvent(streamState, 'agent.plan', { steps: runDetails.steps, confirmation: runDetails.confirmation });
      this.emitEvent(streamState, 'message.delta', { delta: finalResponseMarkdown });
      this.emitEvent(streamState, 'message.completed', {
        finish_reason: 'waiting_confirmation',
        usage: runDetails.token_usage,
      });
    } else {
      this.scheduleStreamingProgression(streamState, assistantMsg, conv, finalResponseMarkdown);
    }

    return {
      user_message: userMsg,
      assistant_message: assistantMsg,
      run: runDetails,
    };
  }

  private emitEvent(state: RunStreamState, event: SSEEventType, data: Record<string, any>) {
    const env: SSEEventEnvelope = {
      sequence: state.nextSeq++,
      event,
      conversation_id: state.conversationId,
      message_id: state.messageId,
      run_id: state.run.run_id,
      timestamp: new Date().toISOString(),
      data: {
        ...data,
        sequence: state.nextSeq - 1,
      },
    };
    state.events.push(env);
    for (const listener of state.listeners) {
      listener(env);
    }
  }

  private scheduleStreamingProgression(
    state: RunStreamState,
    assistantMsg: ChatMessage,
    conv: ConversationRecord,
    fullText: string,
  ) {
    this.emitEvent(state, 'message.started', {
      message_id: assistantMsg.id,
      run_id: state.run.run_id,
      model: state.run.model_id,
    });
    this.emitEvent(state, 'agent.plan', { steps: state.run.steps });

    const chunks = splitTextForStreaming(fullText, 5);
    let stepDelay = 60;

    // Schedule tool & step updates cleanly in deterministic order
    state.run.steps.forEach((step, idx) => {
      const tStart = setTimeout(() => {
        if (state.cancelled) return;
        step.status = 'RUNNING';
        step.started_at = new Date().toISOString();
        this.emitEvent(state, 'agent.step.updated', {
          step_id: step.step_id,
          status: 'RUNNING',
          output_summary: `Executing ${step.agent}: ${step.title}`,
        });
      }, 30 + idx * 90);
      state.timers.push(tStart);

      const tDone = setTimeout(() => {
        if (state.cancelled) return;
        step.status = 'SUCCEEDED';
        step.ended_at = new Date().toISOString();
        step.duration_ms = 85 + idx * 35;
        state.run.logs.push(`[${step.ended_at}] [${step.agent}] Step ${step.step_id} completed: ${step.output_summary || step.title}`);
        this.emitEvent(state, 'agent.step.updated', {
          step_id: step.step_id,
          status: 'SUCCEEDED',
          output_summary: step.output_summary || step.title,
        });
      }, 80 + idx * 95);
      state.timers.push(tDone);
    });

    state.run.tool_calls.forEach((tc, idx) => {
      const tToolStart = setTimeout(() => {
        if (state.cancelled) return;
        tc.status = 'RUNNING';
        tc.progress = 35;
        tc.status_text = 'Authorized & running in isolated sandbox';
        this.emitEvent(state, 'tool.started', { tool_call_id: tc.tool_call_id, tool_name: tc.tool_name });
        this.emitEvent(state, 'tool.progress', {
          tool_call_id: tc.tool_call_id,
          progress: 65,
          status_text: 'Validating output schema & redacting secrets',
        });
      }, 45 + idx * 70);
      state.timers.push(tToolStart);

      const tToolDone = setTimeout(() => {
        if (state.cancelled) return;
        tc.status = 'COMPLETED';
        tc.progress = 100;
        tc.elapsed_ms = 110 + idx * 45;
        tc.status_text = 'Completed cleanly';
        this.emitEvent(state, 'tool.completed', {
          tool_call_id: tc.tool_call_id,
          result_summary: tc.result_summary || 'Tool execution succeeded',
        });
      }, 115 + idx * 80);
      state.timers.push(tToolDone);
    });

    chunks.forEach((chunk, idx) => {
      const timer = setTimeout(() => {
        if (state.cancelled) return;
        assistantMsg.content += chunk;
        assistantMsg.updated_at = new Date().toISOString();
        this.emitEvent(state, 'message.delta', { delta: chunk });
      }, stepDelay + idx * 65);
      state.timers.push(timer);
    });

    const finalizeDelay = Math.max(stepDelay + chunks.length * 65 + 40, 80 + state.run.steps.length * 95 + 30);
    const finalizeTimer = setTimeout(() => {
      if (state.cancelled || state.completed) return;
      state.completed = true;
      const doneAt = new Date().toISOString();
      state.run.status = 'SUCCEEDED';
      state.run.completed_at = doneAt;
      state.run.duration_ms = finalizeDelay;
      const compTokens = estimateTokenCount(assistantMsg.content);
      state.run.token_usage.completion_tokens = compTokens;
      state.run.token_usage.total_tokens = state.run.token_usage.prompt_tokens + compTokens;
      state.run.artifacts.push({
        name: `execution-summary-${state.run.run_id}.json`,
        type: 'application/json',
        summary: `Execution trace for ${state.run.agent_role} (${state.run.steps.length} steps)`,
      });

      assistantMsg.status = 'completed';
      assistantMsg.updated_at = doneAt;
      conv.active_run_id = undefined;
      conv.updated_at = doneAt;
      conv.last_message_preview = DataSanitizer.sanitizeString(assistantMsg.content).replace(/[#*`\n]/g, ' ').slice(0, 65);

      this.emitEvent(state, 'run.completed', {
        run_id: state.run.run_id,
        result: { status: 'SUCCEEDED', duration_ms: finalizeDelay },
        artifacts: state.run.artifacts,
      });
      this.emitEvent(state, 'message.completed', {
        finish_reason: 'stop',
        usage: state.run.token_usage,
      });
    }, finalizeDelay);
    state.timers.push(finalizeTimer);
  }

  public cancelRun(principal: Principal, runId: string): { run?: ChatRunDetails; already_terminal?: boolean; error?: string } {
    const state = this.runs.get(runId);
    if (!state) return { error: 'Run not found' };
    const conv = this.conversations.get(state.conversationId);
    if (!conv || conv.tenant_id !== principal.tenant_id) {
      return { error: 'Access denied for target tenant run' };
    }

    if (state.completed || state.cancelled) {
      return { run: state.run, already_terminal: true };
    }

    state.cancelled = true;
    state.completed = true;
    for (const t of state.timers) clearTimeout(t);
    state.timers = [];

    const now = new Date().toISOString();
    state.run.status = 'CANCELLED';
    state.run.completed_at = now;
    for (const s of state.run.steps) {
      if (s.status === 'PENDING' || s.status === 'RUNNING') {
        s.status = 'CANCELLED';
      }
    }
    for (const tc of state.run.tool_calls) {
      if (tc.status === 'PENDING' || tc.status === 'RUNNING') {
        tc.status = 'CANCELLED';
        tc.status_text = 'Cancelled by operator';
      }
    }
    state.run.logs.push(`[${now}] [RunController] Cancelled by ${principal.actor_name}`);

    const msgs = this.messagesByConversation.get(state.conversationId) || [];
    const targetMsg = msgs.find((m) => m.id === state.messageId);
    if (targetMsg) {
      targetMsg.status = 'cancelled';
      targetMsg.updated_at = now;
      if (!targetMsg.content.trim()) {
        targetMsg.content = '_已根据用户请求安全终止本次生成与执行流程。_';
      }
    }
    conv.active_run_id = undefined;
    conv.updated_at = now;

    this.emitEvent(state, 'run.cancelled', {
      run_id: runId,
      cancellation_status: 'CANCELLED',
    });
    return { run: state.run, already_terminal: false };
  }

  public subscribeRunEvents(
    principal: Principal,
    runId: string,
    afterSequence: number,
    onEvent: (evt: SSEEventEnvelope) => void,
  ): (() => void) | null {
    const state = this.runs.get(runId);
    if (!state) return null;
    const conv = this.conversations.get(state.conversationId);
    if (!conv || conv.tenant_id !== principal.tenant_id) return null;

    // Replay missed events strictly > afterSequence
    for (const evt of state.events) {
      if (evt.sequence > afterSequence) {
        onEvent(evt);
      }
    }

    state.listeners.add(onEvent);
    return () => {
      state.listeners.delete(onEvent);
    };
  }

  public getRun(principal: Principal, runId: string): ChatRunDetails | null {
    const state = this.runs.get(runId);
    if (!state) return null;
    const conv = this.conversations.get(state.conversationId);
    if (!conv || conv.tenant_id !== principal.tenant_id) return null;
    return state.run;
  }
}

function pathSafeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_').slice(0, 120) || 'file.bin';
}

function splitTextForStreaming(text: string, chunkSizeParts: number): string[] {
  if (!text) return [''];
  const len = text.length;
  const step = Math.max(24, Math.ceil(len / chunkSizeParts));
  const out: string[] = [];
  for (let i = 0; i < len; i += step) {
    out.push(text.slice(i, i + step));
  }
  return out;
}

function buildPlanSteps(
  content: string,
  targetId: string,
  isInfraDeploy: boolean,
  isDestructive: boolean,
  confirmationMissing: boolean,
): AgentPlanStep[] {
  if (isInfraDeploy) {
    return [
      {
        step_id: 'step_eph_01',
        title: '单节点 EPH Kubernetes Bootstrap 与 chronyd 外部 NTP 对齐',
        agent: 'EPH-Agent',
        status: 'PENDING',
        output_summary: 'Single-node EPH cluster verified; chronyd synced external NTP',
      },
      {
        step_id: 'step_target_02',
        title: 'Target Control-Plane 就绪后由 Target-Agent 直接接管（无审批接管）并清理 EPH 临时资源',
        agent: 'Target-Agent',
        status: isDestructive && confirmationMissing ? 'WAITING_CONFIRMATION' : 'PENDING',
        output_summary: 'Target-Agent took over BMH manifest & pruned ephemeral pods; Worker chronyd pointed at control-plane Ironic IP',
      },
      {
        step_id: 'step_cni_03',
        title: '控制面/数据面分离校验与 Multus + OVS + Calico + SR-IOV 收敛',
        agent: 'Workflow Engine',
        status: isDestructive && confirmationMissing ? 'WAITING_CONFIRMATION' : 'PENDING',
        output_summary: 'Calico(eth0) + OVS(net1) + SR-IOV(net2) verified across active workers',
      },
    ];
  }

  return [
    {
      step_id: 'step_route_01',
      title: `Model Router 上下文预算裁剪与安全边界检查 (${targetId})`,
      agent: 'Model Router',
      status: 'PENDING',
      output_summary: 'Input sanitized, token budget validated, zero secrets exposed',
    },
    {
      step_id: 'step_exec_02',
      title: isDestructive && confirmationMissing ? '高危变更 SHA-256 计划哈希二次确认等待中' : 'Cloud Control Agent 综合分析与工具编排',
      agent: 'Cloud Control Agent',
      status: isDestructive && confirmationMissing ? 'WAITING_CONFIRMATION' : 'PENDING',
      output_summary: confirmationMissing ? 'Waiting explicit plan_hash confirmation' : 'Completed task synthesis and citation verification',
    },
  ];
}

function buildToolCards(
  content: string,
  toolsUsed: string[],
  skillsUsed: string[],
  isDestructive: boolean,
  confirmationMissing: boolean,
  planHash: string,
): ToolCallCard[] {
  const cards: ToolCallCard[] = [];
  for (const tid of toolsUsed) {
    const isHigh = isDestructive || tid === 'redfish_bmc_power_reset';
    cards.push({
      tool_call_id: `tc_${crypto.randomBytes(4).toString('hex')}`,
      tool_id: tid,
      tool_name: tid,
      purpose: `Invoked from Chat Composer context`,
      args_summary: { query_preview: content.slice(0, 64), redacted: true },
      status: isHigh && confirmationMissing ? 'CONFIRMATION_REQUIRED' : 'PENDING',
      risk_level: isHigh ? 'HIGH' : 'LOW',
      requires_confirmation: isHigh && confirmationMissing,
      plan_hash: isHigh ? planHash : undefined,
      result_summary: isHigh && confirmationMissing ? undefined : `Tool '${tid}' executed cleanly in sandbox`,
    });
  }
  for (const sid of skillsUsed) {
    const sk = globalMCPRegistry.listSkills().find((s) => s.id === sid);
    cards.push({
      tool_call_id: `tc_sk_${crypto.randomBytes(4).toString('hex')}`,
      tool_id: sid,
      tool_name: sk?.name || sid,
      purpose: `Mounted Skill (${sk?.version || 'v1'})`,
      args_summary: { sandbox: sk?.sandbox_mode || 'READ_ONLY_ISOLATED' },
      status: 'PENDING',
      risk_level: 'LOW',
      result_summary: `Skill '${sk?.name || sid}' policy-checked and applied`,
    });
  }
  return cards;
}

function buildAssistantMarkdown(ctx: {
  content: string;
  principal: Principal;
  projectId: string;
  targetInfo: ExecutionTargetInfo;
  attachments: NonNullable<ChatMessage['attachments']>;
  knowledgeRefs: KnowledgeReference[];
  skillsUsed: string[];
  toolsUsed: string[];
  isInfraDeploy: boolean;
  isDestructive: boolean;
  confirmationMissing: boolean;
  planHash: string;
  contextTrim: TrimmedContextResult;
  routeDecision: ModelRouteDecision;
  runId: string;
  requestId: string;
}): string {
  if (ctx.confirmationMissing) {
    return [
      `### 需要高危操作二次确认（SHA-256 Plan-Hash 绑定）`,
      ``,
      `检测到本次请求涉及破坏性/高危基础设施变更：**\`${ctx.content}\`**。`,
      ``,
      `- **绑定计划哈希 (\`plan_hash\`)**：\`${ctx.planHash}\``,
      `- **目标范围**：项目 \`${ctx.projectId}\` · 执行环境 \`${ctx.targetInfo.name_zh}\``,
      `- **回滚策略**：通过 CAPM3 不可变快照与 Ironic BMH 基准配置恢复`,
      ``,
      `为防止确认后参数被静默篡改，请点击下方执行卡片中的 **确认高危操作 (${ctx.planHash})** 按钮继续执行。`,
    ].join('\n');
  }

  const lines: string[] = [];
  if (ctx.isInfraDeploy) {
    const hosts = Array.from(globalMetal3Engine.hosts.values());
    const readyCount = hosts.filter((h) => h.provisioning_status === 'ActiveInCluster').length;
    lines.push(`已完成基于 **${ctx.targetInfo.name_zh}** 的基础设施编排分析与状态核验：`);
    lines.push('');
    lines.push('- **单节点 EPH 引导 (`EPH-Agent`)**：已确认使用单节点 EPH Kubernetes 集群作为目标控制面引导环境，未对每台物理机冗余部署 EPH。');
    lines.push(`- **Target-Agent 无审批接管**：目标控制面就绪后，运行在目标 \`control-plane/master\` 的 **Target-Agent** 直接完成 EPH Pod 清理与 BMH 清单迁移（当前纳管节点 **${hosts.length}** 台，活跃集群节点 **${readyCount}** 台），并推进 Worker 部署。`);
    lines.push('- **NTP (`chronyd`) 时钟同步**：控制面同步外部 NTP，Worker 通过目标控制面 Ironic Endpoint 内网 IP 同步 NTP。');
    lines.push('- **网络双平面与 Multi-CNI**：控制面 (`eth0`) 与数据面 (`net1/net2`, SR-IOV/DPDK) 严格隔离，支持 Multus + OVS + Calico + SR-IOV 组合策略。');
  } else {
    lines.push(`已处理来自项目 **\`${ctx.projectId}\`** 的请求（执行环境：**${ctx.targetInfo.name_zh}**，操作人：**${ctx.principal.actor_name}**）：`);
    lines.push('');
    lines.push(`针对你的指令 _“${ctx.content.slice(0, 100)}”_，系统已完成零信任策略校验并生成可追踪执行记录。`);
  }

  lines.push('');
  lines.push(`- **模型路由决策**：${ctx.routeDecision.routingReason}`);

  if (ctx.attachments.length > 0) {
    lines.push('');
    lines.push(`**已挂载附件 (${ctx.attachments.length})**：${ctx.attachments.map((a) => `\`${a.name}\` (${Math.ceil(a.size_bytes / 1024)} KB)`).join('、')}`);
  }
  if (ctx.knowledgeRefs.length > 0) {
    lines.push('');
    lines.push(`**资料库引用来源 (${ctx.knowledgeRefs.length})**：`);
    for (const k of ctx.knowledgeRefs) {
      lines.push(`- [${k.title}](https://docs.internal.local/${k.source_uri}) · \`${k.source_uri}\``);
    }
  }
  if (ctx.skillsUsed.length > 0 || ctx.toolsUsed.length > 0) {
    lines.push('');
    lines.push(
      `**生效上下文**：技能 \`${ctx.skillsUsed.join(', ') || '无'}\` · 插件/工具 \`${ctx.toolsUsed.join(', ') || '无'}\` · Token 预算 \`${ctx.contextTrim.usedTokens}/${ctx.contextTrim.maxTokens}\``,
    );
  }

  lines.push('');
  lines.push(`> 关联追踪：\`run_id=${ctx.runId}\` · \`request_id=${ctx.requestId}\``);
  return DataSanitizer.sanitizeString(lines.join('\n'));
}

export const globalChatWorkspace = new ChatWorkspaceEngine();
