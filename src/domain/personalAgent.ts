import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  ExecutionTargetInfo,
  PersonalAgentProfile,
  PersonalAgentWorkspaceState,
  PersonalAutonomyLevel,
  PersonalMemoryCategory,
  PersonalMemoryItem,
} from '../contracts/chat';
import { Principal } from '../contracts/types';

interface TenantPersonalStore {
  active_agent_id: string;
  profiles: PersonalAgentProfile[];
  memories: PersonalMemoryItem[];
}

const VALID_AUTONOMY: Set<PersonalAutonomyLevel> = new Set(['SUPERVISED', 'BALANCED', 'AUTONOMOUS']);
const VALID_CATEGORIES: Set<PersonalMemoryCategory> = new Set(['preference', 'fact', 'rule', 'context']);
const VALID_TARGETS: Set<ExecutionTargetInfo['id']> = new Set([
  'external-ai',
  'cloud-sandbox',
  'eph-bootstrap',
  'target-control-plane',
  'local-desktop',
]);

export class PersonalAgentEngine {
  private storesByTenant: Map<string, TenantPersonalStore> = new Map();
  private persistFilePath: string | null;

  constructor(persistFilePath?: string | null) {
    const isTestProcess =
      process.env.NODE_ENV === 'test' ||
      process.argv.some((arg) => arg.includes('.test.ts') || arg === '--test');
    if (persistFilePath === null || (persistFilePath === undefined && isTestProcess)) {
      this.persistFilePath = null;
    } else {
      this.persistFilePath =
        persistFilePath || path.resolve(process.cwd(), '.data', 'personal-agent.json');
      this.loadFromDisk();
    }
  }

  public reset(): void {
    this.storesByTenant.clear();
    if (this.persistFilePath && fs.existsSync(this.persistFilePath)) {
      try {
        fs.unlinkSync(this.persistFilePath);
      } catch {
        // ignore cleanup error
      }
    }
  }

  public getStorageStatus() {
    let profilesCount = 0;
    let memoriesCount = 0;
    for (const store of this.storesByTenant.values()) {
      profilesCount += store.profiles.length;
      memoriesCount += store.memories.length;
    }
    return {
      backend: this.persistFilePath ? ('file_wal' as const) : ('memory' as const),
      file_path: this.persistFilePath,
      tenants_count: this.storesByTenant.size,
      profiles_count: profilesCount,
      memories_count: memoriesCount,
    };
  }

  private loadFromDisk(): void {
    if (!this.persistFilePath || !fs.existsSync(this.persistFilePath)) return;
    try {
      const raw = fs.readFileSync(this.persistFilePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, TenantPersonalStore>;
      if (parsed && typeof parsed === 'object') {
        for (const [tenantId, store] of Object.entries(parsed)) {
          if (store && Array.isArray(store.profiles) && Array.isArray(store.memories)) {
            this.storesByTenant.set(tenantId, store);
          }
        }
      }
    } catch {
      // corrupt file ignored; falls back to seed
    }
  }

  private saveToDisk(): void {
    if (!this.persistFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistFilePath), { recursive: true });
      const serializable: Record<string, TenantPersonalStore> = {};
      for (const [k, v] of this.storesByTenant.entries()) {
        serializable[k] = v;
      }
      fs.writeFileSync(this.persistFilePath, JSON.stringify(serializable, null, 2), 'utf-8');
    } catch {
      // non-fatal disk persistence warning
    }
  }

  private ensureTenantStore(tenantId: string): TenantPersonalStore {
    let store = this.storesByTenant.get(tenantId);
    if (!store) {
      store = this.createSeedStore(tenantId);
      this.storesByTenant.set(tenantId, store);
      this.saveToDisk();
    } else {
      const seeded = this.createSeedStore(tenantId);
      const newlyAddedBuiltins = new Set<string>();
      for (const sp of seeded.profiles) {
        if (sp.is_builtin && !store.profiles.some((p) => p.id === sp.id)) {
          store.profiles.push(sp);
          newlyAddedBuiltins.add(sp.id);
        }
      }
      if (newlyAddedBuiltins.size > 0) {
        for (const sm of seeded.memories) {
          if (sm.agent_id && newlyAddedBuiltins.has(sm.agent_id) && !store.memories.some((m) => m.id === sm.id)) {
            store.memories.push(sm);
          }
        }
        this.saveToDisk();
      }
    }
    if (!store.profiles.some((p) => p.id === store!.active_agent_id) && store.profiles.length > 0) {
      store.active_agent_id = store.profiles[0].id;
    }
    return store;
  }

  private createSeedStore(tenantId: string): TenantPersonalStore {
    const now = new Date().toISOString();
    const profiles: PersonalAgentProfile[] = [
      {
        id: 'pa_nova',
        tenant_id: tenantId,
        name: 'Nova',
        role_title: 'Personal Copilot & Systems Architect',
        role_title_zh: '全能个人智能代理 · 研发与系统架构',
        avatar_initials: 'NV',
        accent_color: '#2563EB',
        persona_prompt:
          '你是用户的专属 Personal Agent（Nova）。以精准、简洁、结果导向的方式协助软件开发、系统设计、排错分析与日常协同；优先复用已固定的长期记忆，不输出多余套话。',
        autonomy_level: 'BALANCED',
        default_target_id: 'external-ai',
        default_model_id: 'auto',
        preferred_project_id: 'proj_infra_ops',
        bound_skill_ids: [],
        bound_tool_ids: [],
        is_builtin: true,
        created_at: now,
        updated_at: now,
      },
      {
        id: 'pa_atlas',
        tenant_id: tenantId,
        name: 'Atlas',
        role_title: 'Metal3 BareMetal & K8s SRE Agent',
        role_title_zh: '基础设施与 Metal3 裸金属运维代理',
        avatar_initials: 'AT',
        accent_color: '#1D4ED8',
        persona_prompt:
          '你是专精于 Metal3、Single-Node EPH + Target-Agent 无审批接管、Zero-GitHub 离线源、chronyd 层级时钟与 Pool1(VM)/Pool2(CNF) 的 SRE 个人代理。破坏性动作严格绑定 SHA-256 plan_hash 确认。',
        autonomy_level: 'SUPERVISED',
        default_target_id: 'target-control-plane',
        default_model_id: 'auto',
        preferred_project_id: 'proj_infra_ops',
        bound_skill_ids: ['skill_metal3_triage', 'skill_cni_mesh_audit'],
        bound_tool_ids: ['cni_verify_sriov_vfs', 'metal3_inspect_pools_and_ceph'],
        is_builtin: true,
        created_at: now,
        updated_at: now,
      },
      {
        id: 'pa_lyra',
        tenant_id: tenantId,
        name: 'Lyra',
        role_title: 'Knowledge & Workflow Orchestrator',
        role_title_zh: '知识研报与工作流编排代理',
        avatar_initials: 'LY',
        accent_color: '#0F766E',
        persona_prompt:
          '你是聚焦个人知识库整理、文档研判、定时任务规划与 DifyHub DAG 工作流编排的个人代理，输出结构化、引用清晰且可审计。',
        autonomy_level: 'AUTONOMOUS',
        default_target_id: 'cloud-sandbox',
        default_model_id: 'auto',
        preferred_project_id: 'proj_sec_compliance',
        bound_skill_ids: [],
        bound_tool_ids: [],
        is_builtin: true,
        created_at: now,
        updated_at: now,
      },
      {
        id: 'pa_qubit',
        tenant_id: tenantId,
        name: 'Qubit',
        role_title: 'Quantum Computing & Circuit Architect Agent',
        role_title_zh: '量子计算算法与电路仿真 AI 代理',
        avatar_initials: 'QB',
        accent_color: '#0284C7',
        persona_prompt:
          '你是量子计算 AI 代理（Qubit），精通量子门分解、Bell/GHZ 纠缠、Grover 振幅放大、QFT 量子傅里叶变换、VQE 变分化学求解与 OpenQASM 2.0/Qiskit 线路编译。所有仿真严格区分复振幅状态向量计算与真实 QPU 硬件边界。',
        autonomy_level: 'BALANCED',
        default_target_id: 'cloud-sandbox',
        default_model_id: 'auto',
        preferred_project_id: 'proj_ai_analytics',
        bound_skill_ids: [],
        bound_tool_ids: ['quantum_circuit_simulate', 'quantum_vqe_optimize'],
        is_builtin: true,
        created_at: now,
        updated_at: now,
      },
    ];

    const memories: PersonalMemoryItem[] = [
      {
        id: 'mem_seed_pref_lang',
        tenant_id: tenantId,
        agent_id: null,
        category: 'preference',
        content: '默认采用简洁结构化表达，优先给出可直接落地的命令、排查路径或 TypeScript/Go 代码实现。',
        pinned: true,
        source: 'user-preference',
        created_at: now,
        updated_at: now,
      },
      {
        id: 'mem_seed_atlas_airgap',
        tenant_id: tenantId,
        agent_id: 'pa_atlas',
        category: 'rule',
        content: '所有 Kubernetes 与 Metal3/CAPI 编排严禁访问 github.com，强制使用本地离线源与 registry.metal3.local:5000。',
        pinned: true,
        source: 'infra-baseline',
        created_at: now,
        updated_at: now,
      },
      {
        id: 'mem_seed_atlas_pools',
        tenant_id: tenantId,
        agent_id: 'pa_atlas',
        category: 'fact',
        content: 'Pool 1 专用于 KubeVirt 3PP VNF 虚机，Pool 2 专用于云原生 CNF Pod；Worker chronyd 统一指向 Ironic IP 10.240.10.20。',
        pinned: true,
        source: 'infra-baseline',
        created_at: now,
        updated_at: now,
      },
      {
        id: 'mem_seed_nova_context',
        tenant_id: tenantId,
        agent_id: 'pa_nova',
        category: 'context',
        content: '优先使用强类型契约、最小权限边界与服务端隔离凭据，避免前端硬编码密钥或状态冗余。',
        pinned: false,
        source: 'engineering-standard',
        created_at: now,
        updated_at: now,
      },
      {
        id: 'mem_seed_qubit_sim',
        tenant_id: tenantId,
        agent_id: 'pa_qubit',
        category: 'rule',
        content: '量子线路输出需给出 OpenQASM 2.0 语法、态矢量纠缠熵及采样分布，并显式标注当前为经典 Statevector 模拟器基线。',
        pinned: true,
        source: 'quantum-lab-baseline',
        created_at: now,
        updated_at: now,
      },
    ];

    return {
      active_agent_id: 'pa_nova',
      profiles,
      memories,
    };
  }

  public getState(principal: Principal): PersonalAgentWorkspaceState {
    const store = this.ensureTenantStore(principal.tenant_id);
    const active = store.profiles.find((p) => p.id === store.active_agent_id) || store.profiles[0];
    const memories = [...store.memories].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updated_at.localeCompare(a.updated_at);
    });
    return {
      active_agent_id: active.id,
      active_agent: active,
      profiles: [...store.profiles],
      memories,
      stats: {
        total_profiles: store.profiles.length,
        total_memories: memories.length,
        pinned_memories: memories.filter((m) => m.pinned).length,
      },
    };
  }

  public getActiveProfile(principal: Principal, agentIdOverride?: string): PersonalAgentProfile {
    const store = this.ensureTenantStore(principal.tenant_id);
    if (agentIdOverride) {
      const found = store.profiles.find((p) => p.id === agentIdOverride);
      if (found) return found;
    }
    return store.profiles.find((p) => p.id === store.active_agent_id) || store.profiles[0];
  }

  public createProfile(
    principal: Principal,
    input: {
      name: string;
      role_title?: string;
      role_title_zh?: string;
      persona_prompt: string;
      autonomy_level?: PersonalAutonomyLevel;
      default_target_id?: ExecutionTargetInfo['id'];
      default_model_id?: string;
      preferred_project_id?: string;
      bound_skill_ids?: string[];
      bound_tool_ids?: string[];
      activate?: boolean;
    },
  ): PersonalAgentProfile {
    const store = this.ensureTenantStore(principal.tenant_id);
    const name = String(input.name || '').trim();
    const personaPrompt = String(input.persona_prompt || '').trim();
    if (!name) throw new Error('Personal agent name is required.');
    if (!personaPrompt) throw new Error('Personal agent persona prompt is required.');

    const now = new Date().toISOString();
    const id = `pa_custom_${crypto.randomBytes(4).toString('hex')}`;
    const initials = name
      .replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '')
      .slice(0, 2)
      .toUpperCase() || 'PA';

    const profile: PersonalAgentProfile = {
      id,
      tenant_id: principal.tenant_id,
      name: name.slice(0, 48),
      role_title: String(input.role_title || name).trim().slice(0, 80),
      role_title_zh: String(input.role_title_zh || input.role_title || `${name} · 自定义个人代理`).trim().slice(0, 80),
      avatar_initials: initials,
      accent_color: '#2563EB',
      persona_prompt: personaPrompt.slice(0, 2000),
      autonomy_level:
        input.autonomy_level && VALID_AUTONOMY.has(input.autonomy_level)
          ? input.autonomy_level
          : 'BALANCED',
      default_target_id:
        input.default_target_id && VALID_TARGETS.has(input.default_target_id)
          ? input.default_target_id
          : 'external-ai',
      default_model_id: String(input.default_model_id || 'auto').trim() || 'auto',
      preferred_project_id:
        input.preferred_project_id && principal.project_ids.includes(input.preferred_project_id)
          ? input.preferred_project_id
          : principal.active_project_id || 'proj_infra_ops',
      bound_skill_ids: Array.isArray(input.bound_skill_ids) ? [...new Set(input.bound_skill_ids)] : [],
      bound_tool_ids: Array.isArray(input.bound_tool_ids) ? [...new Set(input.bound_tool_ids)] : [],
      is_builtin: false,
      created_at: now,
      updated_at: now,
    };

    store.profiles.push(profile);
    if (input.activate !== false) {
      store.active_agent_id = profile.id;
    }
    this.saveToDisk();
    return profile;
  }

  public updateProfile(
    principal: Principal,
    profileId: string,
    patch: Partial<{
      name: string;
      role_title: string;
      role_title_zh: string;
      persona_prompt: string;
      autonomy_level: PersonalAutonomyLevel;
      default_target_id: ExecutionTargetInfo['id'];
      default_model_id: string;
      preferred_project_id: string;
      bound_skill_ids: string[];
      bound_tool_ids: string[];
    }>,
  ): PersonalAgentProfile | null {
    const store = this.ensureTenantStore(principal.tenant_id);
    const profile = store.profiles.find((p) => p.id === profileId);
    if (!profile) return null;

    if (typeof patch.name === 'string' && patch.name.trim()) {
      profile.name = patch.name.trim().slice(0, 48);
      profile.avatar_initials =
        profile.name.replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, '').slice(0, 2).toUpperCase() || profile.avatar_initials;
    }
    if (typeof patch.role_title === 'string' && patch.role_title.trim()) {
      profile.role_title = patch.role_title.trim().slice(0, 80);
    }
    if (typeof patch.role_title_zh === 'string' && patch.role_title_zh.trim()) {
      profile.role_title_zh = patch.role_title_zh.trim().slice(0, 80);
    }
    if (typeof patch.persona_prompt === 'string' && patch.persona_prompt.trim()) {
      profile.persona_prompt = patch.persona_prompt.trim().slice(0, 2000);
    }
    if (patch.autonomy_level && VALID_AUTONOMY.has(patch.autonomy_level)) {
      profile.autonomy_level = patch.autonomy_level;
    }
    if (patch.default_target_id && VALID_TARGETS.has(patch.default_target_id)) {
      profile.default_target_id = patch.default_target_id;
    }
    if (typeof patch.default_model_id === 'string' && patch.default_model_id.trim()) {
      profile.default_model_id = patch.default_model_id.trim();
    }
    if (
      typeof patch.preferred_project_id === 'string' &&
      principal.project_ids.includes(patch.preferred_project_id)
    ) {
      profile.preferred_project_id = patch.preferred_project_id;
    }
    if (Array.isArray(patch.bound_skill_ids)) {
      profile.bound_skill_ids = [...new Set(patch.bound_skill_ids.map((s) => String(s).trim()).filter(Boolean))];
    }
    if (Array.isArray(patch.bound_tool_ids)) {
      profile.bound_tool_ids = [...new Set(patch.bound_tool_ids.map((t) => String(t).trim()).filter(Boolean))];
    }

    profile.updated_at = new Date().toISOString();
    this.saveToDisk();
    return profile;
  }

  public activateProfile(principal: Principal, profileId: string): PersonalAgentProfile | null {
    const store = this.ensureTenantStore(principal.tenant_id);
    const profile = store.profiles.find((p) => p.id === profileId);
    if (!profile) return null;
    store.active_agent_id = profile.id;
    this.saveToDisk();
    return profile;
  }

  public deleteProfile(principal: Principal, profileId: string): { deleted: boolean; error?: string } {
    const store = this.ensureTenantStore(principal.tenant_id);
    const idx = store.profiles.findIndex((p) => p.id === profileId);
    if (idx < 0) return { deleted: false, error: 'Personal agent profile not found.' };
    if (store.profiles[idx].is_builtin) {
      return { deleted: false, error: 'Built-in personal agent profiles cannot be deleted.' };
    }
    store.profiles.splice(idx, 1);
    store.memories = store.memories.filter((m) => m.agent_id !== profileId);
    if (store.active_agent_id === profileId && store.profiles.length > 0) {
      store.active_agent_id = store.profiles[0].id;
    }
    this.saveToDisk();
    return { deleted: true };
  }

  public addMemory(
    principal: Principal,
    input: {
      agent_id?: string | null;
      category?: PersonalMemoryCategory;
      content: string;
      pinned?: boolean;
      source?: string;
    },
  ): PersonalMemoryItem {
    const store = this.ensureTenantStore(principal.tenant_id);
    const cleanContent = String(input.content || '').trim();
    if (!cleanContent) {
      throw new Error('Memory content cannot be empty.');
    }
    const category: PersonalMemoryCategory =
      input.category && VALID_CATEGORIES.has(input.category) ? input.category : 'fact';

    let agentId: string | null = null;
    if (input.agent_id) {
      if (!store.profiles.some((p) => p.id === input.agent_id)) {
        throw new Error('Specified agent_id does not exist in active tenant.');
      }
      agentId = input.agent_id;
    }

    const now = new Date().toISOString();
    const item: PersonalMemoryItem = {
      id: `mem_${crypto.randomBytes(5).toString('hex')}`,
      tenant_id: principal.tenant_id,
      agent_id: agentId,
      category,
      content: cleanContent.slice(0, 600),
      pinned: input.pinned !== undefined ? Boolean(input.pinned) : true,
      source: String(input.source || 'user-authored').trim().slice(0, 48),
      created_at: now,
      updated_at: now,
    };
    store.memories.unshift(item);
    this.saveToDisk();
    return item;
  }

  public updateMemory(
    principal: Principal,
    memoryId: string,
    patch: Partial<{ content: string; pinned: boolean; category: PersonalMemoryCategory; agent_id: string | null }>,
  ): PersonalMemoryItem | null {
    const store = this.ensureTenantStore(principal.tenant_id);
    const item = store.memories.find((m) => m.id === memoryId);
    if (!item) return null;

    if (typeof patch.content === 'string' && patch.content.trim()) {
      item.content = patch.content.trim().slice(0, 600);
    }
    if (typeof patch.pinned === 'boolean') {
      item.pinned = patch.pinned;
    }
    if (patch.category && VALID_CATEGORIES.has(patch.category)) {
      item.category = patch.category;
    }
    if (patch.agent_id !== undefined) {
      item.agent_id =
        patch.agent_id === null || patch.agent_id === '' ? null : String(patch.agent_id);
    }
    item.updated_at = new Date().toISOString();
    this.saveToDisk();
    return item;
  }

  public deleteMemory(principal: Principal, memoryId: string): boolean {
    const store = this.ensureTenantStore(principal.tenant_id);
    const idx = store.memories.findIndex((m) => m.id === memoryId);
    if (idx < 0) return false;
    store.memories.splice(idx, 1);
    this.saveToDisk();
    return true;
  }

  public buildPromptContext(
    principal: Principal,
    agentIdOverride?: string,
  ): {
    profile: PersonalAgentProfile;
    relevantMemories: PersonalMemoryItem[];
    promptBlock: string;
  } {
    const store = this.ensureTenantStore(principal.tenant_id);
    const profile = this.getActiveProfile(principal, agentIdOverride);

    const relevantMemories = store.memories
      .filter((m) => m.agent_id === null || m.agent_id === profile.id)
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updated_at.localeCompare(a.updated_at);
      })
      .slice(0, 8);

    const autonomyInstruction =
      profile.autonomy_level === 'SUPERVISED'
        ? 'Autonomy=SUPERVISED: 高风险操作或集群变更前必须清晰列出影响与确认点。'
        : profile.autonomy_level === 'AUTONOMOUS'
          ? 'Autonomy=AUTONOMOUS: 在只读与已授权策略范围内主动完成分析、验证并给出最终结论，高危变更仍严格走 SHA-256 plan_hash 确认。'
          : 'Autonomy=BALANCED: 自动收集诊断线索，涉及关键状态变更前明确提示。';

    const memoryLines =
      relevantMemories.length > 0
        ? relevantMemories.map((m) => `- [${m.category}${m.pinned ? ':pinned' : ''}] ${m.content}`).join('\n')
        : '- (暂无已保存长期记忆)';

    const promptBlock = [
      `[Personal Agent 上下文]`,
      `- 当前代理: ${profile.name} (${profile.role_title_zh})`,
      `- 角色设定: ${profile.persona_prompt}`,
      `- 自治策略: ${autonomyInstruction}`,
      `[个人长期记忆]\n${memoryLines}`,
    ].join('\n');

    return { profile, relevantMemories, promptBlock };
  }
}

export const globalPersonalAgentEngine = new PersonalAgentEngine();
