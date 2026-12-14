import React, { useEffect, useState } from 'react';
import {
  Bot,
  Brain,
  Check,
  MessageSquarePlus,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Save,
  Search,
  Shield,
  Sparkles,
  Trash2,
  Plug,
  Cpu,
  X,
} from 'lucide-react';
import {
  ExecutionTargetInfo,
  PersonalAgentProfile,
  PersonalAgentWorkspaceState,
  PersonalAutonomyLevel,
  PersonalMemoryCategory,
} from '../contracts/chat';
import { ModelConfig, ProjectInfo, ToolDefinition } from '../contracts/types';
import { SkillItem } from './chat/SkillPicker';
import { apiFetch } from '../utils/apiClient';
import { useLanguage } from '../context/LanguageContext';
import { PersonalWechatPanel } from './PersonalWechatPanel';

interface PersonalAgentHubViewProps {
  personalState: PersonalAgentWorkspaceState | null;
  executionTargets: ExecutionTargetInfo[];
  projects: ProjectInfo[];
  models: ModelConfig[];
  skills: SkillItem[];
  tools: ToolDefinition[];
  onRefreshPersonalState: () => Promise<void>;
  onStartAgentSession: (profile: PersonalAgentProfile) => Promise<void> | void;
}

export const PersonalAgentHubView: React.FC<PersonalAgentHubViewProps> = ({
  personalState,
  executionTargets,
  projects,
  models,
  skills,
  tools,
  onRefreshPersonalState,
  onStartAgentSession,
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';

  const activeAgent = personalState?.active_agent || null;
  const profiles = personalState?.profiles || [];
  const memories = personalState?.memories || [];

  // Profile editor state synchronized to activeAgent
  const [editName, setEditName] = useState('');
  const [editRoleTitle, setEditRoleTitle] = useState('');
  const [editPersona, setEditPersona] = useState('');
  const [editAutonomy, setEditAutonomy] = useState<PersonalAutonomyLevel>('BALANCED');
  const [editTargetId, setEditTargetId] = useState<ExecutionTargetInfo['id']>('external-ai');
  const [editModelId, setEditModelId] = useState('auto');
  const [editProjectId, setEditProjectId] = useState('proj_infra_ops');
  const [editSkillIds, setEditSkillIds] = useState<string[]>([]);
  const [editToolIds, setEditToolIds] = useState<string[]>([]);
  const [savingProfile, setSavingProfile] = useState(false);

  // Create custom personal agent drawer
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRoleTitle, setNewRoleTitle] = useState('');
  const [newPersona, setNewPersona] = useState('');
  const [newAutonomy, setNewAutonomy] = useState<PersonalAutonomyLevel>('BALANCED');
  const [newTargetId, setNewTargetId] = useState<ExecutionTargetInfo['id']>('external-ai');
  const [creatingProfile, setCreatingProfile] = useState(false);

  // Memory creation & inline editing state
  const [memContent, setMemContent] = useState('');
  const [memCategory, setMemCategory] = useState<PersonalMemoryCategory>('preference');
  const [memScopeAgentId, setMemScopeAgentId] = useState<string>('active');
  const [memPinned, setMemPinned] = useState(true);
  const [savingMemory, setSavingMemory] = useState(false);
  const [memoryFilter, setMemoryFilter] = useState<'relevant' | 'all'>('relevant');
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editMemContent, setEditMemContent] = useState('');
  const [editMemCategory, setEditMemCategory] = useState<PersonalMemoryCategory>('preference');
  const [editMemScope, setEditMemScope] = useState<string>('active');
  const [savingEditMemory, setSavingEditMemory] = useState(false);

  // Tool search / expand state
  const [toolSearchQuery, setToolSearchQuery] = useState('');
  const [showAllTools, setShowAllTools] = useState(false);

  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!activeAgent) return;
    setEditName(activeAgent.name);
    setEditRoleTitle(isZh ? activeAgent.role_title_zh : activeAgent.role_title);
    setEditPersona(activeAgent.persona_prompt);
    setEditAutonomy(activeAgent.autonomy_level);
    setEditTargetId(activeAgent.default_target_id);
    setEditModelId(activeAgent.default_model_id || 'auto');
    setEditProjectId(activeAgent.preferred_project_id || 'proj_infra_ops');
    setEditSkillIds(activeAgent.bound_skill_ids || []);
    setEditToolIds(activeAgent.bound_tool_ids || []);
  }, [activeAgent, isZh]);

  const handleActivateProfile = async (profileId: string) => {
    setNotice(null);
    try {
      await apiFetch(`/personal-agent/profiles/${encodeURIComponent(profileId)}/activate`, {
        method: 'POST',
      });
      await onRefreshPersonalState();
      setNotice({
        type: 'success',
        text: isZh ? '已切换当前 Personal Agent，对话默认环境与能力绑定已同步。' : 'Switched active Personal Agent and synced workspace defaults.',
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to activate Personal Agent' });
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAgent) return;
    setSavingProfile(true);
    setNotice(null);
    try {
      await apiFetch(`/personal-agent/profiles/${encodeURIComponent(activeAgent.id)}`, {
        method: 'PUT',
        body: {
          name: editName.trim(),
          ...(isZh ? { role_title_zh: editRoleTitle.trim() } : { role_title: editRoleTitle.trim() }),
          persona_prompt: editPersona.trim(),
          autonomy_level: editAutonomy,
          default_target_id: editTargetId,
          default_model_id: editModelId,
          preferred_project_id: editProjectId,
          bound_skill_ids: editSkillIds,
          bound_tool_ids: editToolIds,
        },
      });
      await onRefreshPersonalState();
      setNotice({
        type: 'success',
        text: isZh ? 'Personal Agent 人设与自治策略已保存。' : 'Personal Agent configuration saved.',
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to save Personal Agent' });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCreateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newPersona.trim()) return;
    setCreatingProfile(true);
    setNotice(null);
    try {
      await apiFetch('/personal-agent/profiles', {
        method: 'POST',
        body: {
          name: newName.trim(),
          role_title: newRoleTitle.trim() || newName.trim(),
          role_title_zh: newRoleTitle.trim() || `${newName.trim()} · 个人代理`,
          persona_prompt: newPersona.trim(),
          autonomy_level: newAutonomy,
          default_target_id: newTargetId,
          activate: true,
        },
      });
      setNewName('');
      setNewRoleTitle('');
      setNewPersona('');
      setShowCreateForm(false);
      await onRefreshPersonalState();
      setNotice({
        type: 'success',
        text: isZh ? '已创建并激活新的 Personal Agent。' : 'Created and activated custom Personal Agent.',
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to create Personal Agent' });
    } finally {
      setCreatingProfile(false);
    }
  };

  const handleDeleteProfile = async (profileId: string) => {
    setNotice(null);
    try {
      await apiFetch(`/personal-agent/profiles/${encodeURIComponent(profileId)}`, { method: 'DELETE' });
      await onRefreshPersonalState();
      setNotice({
        type: 'success',
        text: isZh ? '已移除自定义 Personal Agent。' : 'Custom Personal Agent deleted.',
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to delete Personal Agent' });
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memContent.trim()) return;
    setSavingMemory(true);
    setNotice(null);
    try {
      await apiFetch('/personal-agent/memories', {
        method: 'POST',
        body: {
          agent_id: memScopeAgentId === 'global' ? null : activeAgent?.id || null,
          category: memCategory,
          content: memContent.trim(),
          pinned: memPinned,
        },
      });
      setMemContent('');
      await onRefreshPersonalState();
      setNotice({
        type: 'success',
        text: isZh ? '长期记忆已写入并将在后续对话中生效。' : 'Long-term memory saved for future sessions.',
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to add memory' });
    } finally {
      setSavingMemory(false);
    }
  };

  const handleToggleMemoryPin = async (id: string, pinned: boolean) => {
    try {
      await apiFetch(`/personal-agent/memories/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { pinned: !pinned },
      });
      await onRefreshPersonalState();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to update memory pin state' });
    }
  };

  const handleStartEditMemory = (mem: PersonalAgentWorkspaceState['memories'][number]) => {
    setEditingMemoryId(mem.id);
    setEditMemContent(mem.content);
    setEditMemCategory(mem.category);
    setEditMemScope(mem.agent_id === null ? 'global' : mem.agent_id);
  };

  const handleSaveEditMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMemoryId || !editMemContent.trim()) return;
    setSavingEditMemory(true);
    setNotice(null);
    try {
      await apiFetch(`/personal-agent/memories/${encodeURIComponent(editingMemoryId)}`, {
        method: 'PATCH',
        body: {
          content: editMemContent.trim(),
          category: editMemCategory,
          agent_id: editMemScope === 'global' ? null : editMemScope === 'active' ? activeAgent?.id || null : editMemScope,
        },
      });
      setEditingMemoryId(null);
      await onRefreshPersonalState();
      setNotice({
        type: 'success',
        text: isZh ? '已更新长期记忆条目。' : 'Long-term memory updated.',
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to update memory entry' });
    } finally {
      setSavingEditMemory(false);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    try {
      await apiFetch(`/personal-agent/memories/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (editingMemoryId === id) setEditingMemoryId(null);
      await onRefreshPersonalState();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to delete memory' });
    }
  };

  const visibleMemories = memories.filter((m) =>
    memoryFilter === 'all' ? true : m.agent_id === null || m.agent_id === activeAgent?.id,
  );

  const activeToolsList = tools.filter((t) => t.is_active);
  const searchedTools = toolSearchQuery.trim()
    ? activeToolsList.filter(
        (t) =>
          t.name.toLowerCase().includes(toolSearchQuery.trim().toLowerCase()) ||
          t.id.toLowerCase().includes(toolSearchQuery.trim().toLowerCase()) ||
          t.category.toLowerCase().includes(toolSearchQuery.trim().toLowerCase()),
      )
    : activeToolsList;
  const displayedTools = showAllTools || toolSearchQuery.trim() ? searchedTools : searchedTools.slice(0, 8);

  const profileMap = new Map(profiles.map((p) => [p.id, p.name]));

  const autonomyOptions: { id: PersonalAutonomyLevel; label: string; desc: string }[] = [
    {
      id: 'SUPERVISED',
      label: isZh ? '受控确认 (Supervised)' : 'Supervised',
      desc: isZh ? '关键变更前明确提示影响与回滚点' : 'Always outline impact before mutations',
    },
    {
      id: 'BALANCED',
      label: isZh ? '协同平衡 (Balanced)' : 'Balanced',
      desc: isZh ? '自动诊断与编码，高危操作严格确认' : 'Auto-diagnose, confirm high-risk actions',
    },
    {
      id: 'AUTONOMOUS',
      label: isZh ? '高自主推进 (Autonomous)' : 'Autonomous',
      desc: isZh ? '主动串联工具与知识库完成多步交付' : 'Proactively chain tools and knowledge',
    },
  ];

  const categoryLabels: Record<PersonalMemoryCategory, string> = {
    preference: isZh ? '个人偏好' : 'Preference',
    fact: isZh ? '环境事实' : 'Fact',
    rule: isZh ? '约束规则' : 'Rule',
    context: isZh ? '工作上下文' : 'Context',
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-[#F8FAFC]">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Hero Command Banner */}
        <section className="rounded-2xl bg-gradient-to-r from-[#0F172A] via-[#1E293B] to-[#1E3A5F] border border-slate-800 p-6 text-white shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <div className="text-[11px] font-mono uppercase tracking-wider text-blue-300">
                Personal Agent Workspace · {activeAgent?.autonomy_level || 'BALANCED'}
              </div>
              <h1 className="text-xl sm:text-2xl font-bold text-white flex items-center gap-2.5">
                <Bot className="w-6 h-6 text-blue-400 shrink-0" />
                <span>
                  {activeAgent
                    ? isZh
                      ? `${activeAgent.name} · ${activeAgent.role_title_zh}`
                      : `${activeAgent.name} · ${activeAgent.role_title}`
                    : isZh
                      ? 'Personal Agent 控制中心'
                      : 'Personal Agent Center'}
                </span>
              </h1>
              <p className="text-xs text-slate-300 leading-relaxed">
                {isZh
                  ? '面向个人智能助理与工程代理协同的一体化中心：配置专属 Agent 人设、自治边界、默认执行环境与长期记忆，并在每次会话中自动注入。'
                  : 'Unified Personal Agent hub for persona prompts, autonomy boundaries, execution targets, and persistent long-term memory automatically injected into sessions.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowCreateForm((v) => !v)}
                className="px-3.5 py-2 rounded-lg border border-white/20 bg-white/10 hover:bg-white/20 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isZh ? '新建个人代理' : 'New Personal Agent'}</span>
              </button>
              {activeAgent && (
                <button
                  type="button"
                  onClick={() => void onStartAgentSession(activeAgent)}
                  className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shadow-xs cursor-pointer transition-colors"
                >
                  <MessageSquarePlus className="w-4 h-4" />
                  <span>{isZh ? `与 ${activeAgent.name} 开启会话` : `Start Session with ${activeAgent.name}`}</span>
                </button>
              )}
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-white/10 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
            <div>
              <div className="text-slate-400 text-[11px]">{isZh ? '已配置个人代理' : 'Personal Agents'}</div>
              <div className="text-lg font-bold font-mono tabular-nums text-white mt-0.5">
                {personalState?.stats.total_profiles ?? profiles.length}
              </div>
            </div>
            <div>
              <div className="text-slate-400 text-[11px]">{isZh ? '已固定长期记忆' : 'Pinned Memories'}</div>
              <div className="text-lg font-bold font-mono tabular-nums text-blue-300 mt-0.5">
                {personalState?.stats.pinned_memories ?? 0} / {personalState?.stats.total_memories ?? 0}
              </div>
            </div>
            <div>
              <div className="text-slate-400 text-[11px]">{isZh ? '默认执行环境' : 'Default Target'}</div>
              <div className="text-sm font-mono font-semibold text-white mt-1 truncate">
                {activeAgent?.default_target_id || 'external-ai'}
              </div>
            </div>
            <div>
              <div className="text-slate-400 text-[11px]">{isZh ? '默认绑定能力' : 'Bound Capabilities'}</div>
              <div className="text-sm font-mono tabular-nums text-white mt-1">
                {(activeAgent?.bound_skill_ids.length || 0)} {isZh ? '技能' : 'Skills'} · {(activeAgent?.bound_tool_ids.length || 0)} {isZh ? '插件' : 'Tools'}
              </div>
            </div>
          </div>
        </section>

        <PersonalWechatPanel />

        {notice && (
          <div
            className={`rounded-xl border px-4 py-3 text-xs flex items-center justify-between gap-2 ${
              notice.type === 'success'
                ? 'border-blue-200 bg-blue-50 text-blue-800'
                : 'border-rose-200 bg-rose-50 text-rose-700'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-[11px] underline shrink-0 cursor-pointer"
            >
              {isZh ? '关闭' : 'Dismiss'}
            </button>
          </div>
        )}

        {/* Create Custom Personal Agent Inline Panel */}
        {showCreateForm && (
          <form
            onSubmit={handleCreateProfile}
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 text-xs shadow-2xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="text-sm font-semibold text-slate-900">
                {isZh ? '创建专属 Personal Agent' : 'Create Custom Personal Agent'}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block font-medium text-slate-700 mb-1">{isZh ? '代理名称 *' : 'Agent Name *'}</label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={isZh ? '例如：Orion' : 'e.g. Orion'}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:bg-white focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">{isZh ? '职责定位' : 'Role Title'}</label>
                <input
                  type="text"
                  value={newRoleTitle}
                  onChange={(e) => setNewRoleTitle(e.target.value)}
                  placeholder={isZh ? '例如：全栈代码审查与发布助手' : 'e.g. Code Review & Release Copilot'}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:bg-white focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">{isZh ? '默认执行环境' : 'Default Target'}</label>
                <select
                  value={newTargetId}
                  onChange={(e) => setNewTargetId(e.target.value as ExecutionTargetInfo['id'])}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:bg-white focus:border-[#2563EB]"
                >
                  {executionTargets
                    .filter((t) => t.available)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {isZh ? t.name_zh : t.name}
                      </option>
                    ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">{isZh ? '系统人设与行为约束 *' : 'Persona & Instructions *'}</label>
                <textarea
                  rows={3}
                  required
                  value={newPersona}
                  onChange={(e) => setNewPersona(e.target.value)}
                  placeholder={isZh ? '描述该 Personal Agent 的专注领域、输出风格与安全约束...' : 'Describe expertise, response style, and guardrails...'}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:bg-white focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">{isZh ? '自治模式' : 'Autonomy Mode'}</label>
                <select
                  value={newAutonomy}
                  onChange={(e) => setNewAutonomy(e.target.value as PersonalAutonomyLevel)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:bg-white focus:border-[#2563EB]"
                >
                  {autonomyOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={creatingProfile}
                className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {creatingProfile ? (isZh ? '创建中…' : 'Creating…') : (isZh ? '创建并激活' : 'Create & Activate')}
              </button>
            </div>
          </form>
        )}

        {/* Personal Agent Switcher Cards */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              {isZh ? '切换当前 Personal Agent' : 'Select Active Personal Agent'}
            </h2>
            <span className="text-xs text-slate-500">
              {isZh ? '切换后自动同步侧边栏新建会话默认执行环境与记忆上下文' : 'Syncs default execution target, bound tools, and memory'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {profiles.map((profile) => {
              const isActive = profile.id === activeAgent?.id;
              return (
                <div
                  key={profile.id}
                  className={`rounded-xl border p-4 flex flex-col justify-between gap-3 bg-white transition-colors ${
                    isActive ? 'border-[#2563EB] ring-1 ring-[#2563EB]/20' : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={`w-9 h-9 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${
                            isActive ? 'bg-[#2563EB] text-white' : 'bg-slate-100 text-slate-800 border border-slate-200'
                          }`}
                        >
                          {profile.avatar_initials}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900 truncate">{profile.name}</div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {isZh ? profile.role_title_zh : profile.role_title}
                          </div>
                        </div>
                      </div>
                      {!profile.is_builtin && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteProfile(profile.id)}
                          aria-label={isZh ? `删除个人代理 ${profile.name}` : `Delete ${profile.name}`}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">{profile.persona_prompt}</p>

                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums text-slate-500">
                      <span>{profile.autonomy_level}</span>
                      <span aria-hidden="true">·</span>
                      <span>{profile.default_target_id}</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                    {isActive ? (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#2563EB]">
                        <Check className="w-3.5 h-3.5" />
                        <span>{isZh ? '当前激活' : 'Active'}</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleActivateProfile(profile.id)}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-medium cursor-pointer transition-colors"
                      >
                        {isZh ? '设为当前代理' : 'Activate'}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void onStartAgentSession(profile)}
                      className="text-xs font-medium text-[#2563EB] hover:text-[#1D4ED8] whitespace-nowrap cursor-pointer"
                    >
                      {isZh ? '发起会话 →' : 'New Session →'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Two-Column Persona Config + Long-Term Memory Vault */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Active Agent Persona, Autonomy & Default Capabilities */}
          <form
            onSubmit={handleSaveProfile}
            className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5 space-y-5 text-xs shadow-2xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Shield className="w-4 h-4 text-[#2563EB]" />
                <span>{isZh ? '人设指令、自治边界与默认能力绑定' : 'Persona, Autonomy & Default Capabilities'}</span>
              </div>
              <button
                type="submit"
                disabled={savingProfile || !activeAgent}
                className="px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingProfile ? (isZh ? '保存中…' : 'Saving…') : (isZh ? '保存设置' : 'Save Settings')}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-medium text-slate-700 mb-1">{isZh ? '名称' : 'Name'}</label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:bg-white focus:border-[#2563EB]"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">{isZh ? '职责称谓' : 'Role Title'}</label>
                <input
                  type="text"
                  value={editRoleTitle}
                  onChange={(e) => setEditRoleTitle(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:bg-white focus:border-[#2563EB]"
                />
              </div>
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                {isZh ? '核心系统提示词 (Persona Prompt)' : 'Core Persona Prompt'}
              </label>
              <textarea
                rows={4}
                value={editPersona}
                onChange={(e) => setEditPersona(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:bg-white focus:border-[#2563EB] leading-relaxed"
              />
            </div>

            <div>
              <div className="font-medium text-slate-700 mb-2">{isZh ? '代理自治策略' : 'Autonomy Policy'}</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {autonomyOptions.map((opt) => {
                  const selected = editAutonomy === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setEditAutonomy(opt.id)}
                      className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer ${
                        selected
                          ? 'border-[#2563EB] bg-blue-50 text-blue-900'
                          : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700'
                      }`}
                    >
                      <div className="font-semibold">{opt.label}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">{opt.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1 flex items-center gap-1">
                  <Cpu className="w-3.5 h-3.5 text-slate-500" />
                  <span>{isZh ? '默认执行环境' : 'Default Target'}</span>
                </label>
                <select
                  value={editTargetId}
                  onChange={(e) => setEditTargetId(e.target.value as ExecutionTargetInfo['id'])}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#2563EB]"
                >
                  {executionTargets
                    .filter((t) => t.available)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {isZh ? t.name_zh : t.name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">{isZh ? '默认模型路由' : 'Default Model'}</label>
                <select
                  value={editModelId}
                  onChange={(e) => setEditModelId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#2563EB]"
                >
                  <option value="auto">{isZh ? 'Auto (智能路由)' : 'Auto (Smart Routing)'}</option>
                  {models
                    .filter((m) => m.is_active)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">{isZh ? '首选项目上下文' : 'Preferred Project'}</label>
                <select
                  value={editProjectId}
                  onChange={(e) => setEditProjectId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#2563EB]"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Bound Skills & Plugins */}
            <div className="space-y-3 pt-2 border-t border-slate-200">
              <div>
                <div className="font-medium text-slate-700 mb-2 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#2563EB]" />
                  <span>{isZh ? '默认挂载技能 (Skills)' : 'Default Bound Skills'}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {skills.map((sk) => {
                    const checked = editSkillIds.includes(sk.id);
                    return (
                      <label
                        key={sk.id}
                        className={`flex items-start gap-2 p-2 rounded-lg border cursor-pointer transition-colors ${
                          checked ? 'border-[#2563EB] bg-blue-50/70' : 'border-slate-200 bg-slate-50 hover:bg-slate-100'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setEditSkillIds((prev) =>
                              prev.includes(sk.id) ? prev.filter((x) => x !== sk.id) : [...prev, sk.id],
                            )
                          }
                          className="mt-0.5 rounded border-slate-300 text-[#2563EB]"
                        />
                        <div className="min-w-0">
                          <div className="font-medium text-slate-800 truncate">{sk.name}</div>
                          <div className="text-[11px] text-slate-500 line-clamp-1">{sk.description}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="font-medium text-slate-700 flex items-center gap-1.5">
                    <Plug className="w-3.5 h-3.5 text-[#2563EB]" />
                    <span>{isZh ? '默认允许调用工具 (Tools)' : 'Default Bound Tools'}</span>
                    <span className="font-mono text-[10px] text-slate-500">
                      ({editToolIds.length}/{activeToolsList.length})
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative">
                      <Search className="w-3 h-3 text-slate-400 absolute left-2 top-2" />
                      <input
                        type="text"
                        value={toolSearchQuery}
                        onChange={(e) => setToolSearchQuery(e.target.value)}
                        aria-label={isZh ? '筛选工具' : 'Filter tools'}
                        placeholder={isZh ? '搜索工具…' : 'Search tools…'}
                        className="pl-6 pr-2 py-1 rounded border border-slate-200 bg-slate-50 text-[11px] text-slate-800 w-36 focus:outline-none focus:bg-white focus:border-[#2563EB]"
                      />
                    </div>
                    {searchedTools.length > 8 && !toolSearchQuery.trim() && (
                      <button
                        type="button"
                        onClick={() => setShowAllTools((v) => !v)}
                        className="text-[11px] font-medium text-[#2563EB] hover:underline whitespace-nowrap cursor-pointer"
                      >
                        {showAllTools
                          ? isZh ? '收起部分' : 'Show top 8'
                          : isZh ? `展开全部 (${searchedTools.length})` : `Show all (${searchedTools.length})`}
                      </button>
                    )}
                  </div>
                </div>
                {displayedTools.length === 0 ? (
                  <div className="p-3 rounded-lg border border-slate-200 bg-slate-50 text-center text-slate-400 text-[11px]">
                    {isZh ? '未找到匹配的已启用工具。' : 'No matching active tools found.'}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-0.5">
                    {displayedTools.map((tl) => {
                      const checked = editToolIds.includes(tl.id);
                      return (
                        <label
                          key={tl.id}
                          className={`flex items-center justify-between gap-2 p-2 rounded-lg border cursor-pointer transition-colors ${
                            checked ? 'border-[#2563EB] bg-blue-50/70' : 'border-slate-200 bg-slate-50 hover:bg-slate-100'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setEditToolIds((prev) =>
                                  prev.includes(tl.id) ? prev.filter((x) => x !== tl.id) : [...prev, tl.id],
                                )
                              }
                              className="rounded border-slate-300 text-[#2563EB]"
                            />
                            <span className="font-medium text-slate-800 truncate">{tl.name}</span>
                          </span>
                          <span className="text-[10px] font-mono text-slate-400 shrink-0">{tl.risk}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </form>

          {/* Right Column: Personal Long-Term Memory Vault */}
          <section className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-5 space-y-4 text-xs shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Brain className="w-4 h-4 text-[#2563EB]" />
                <span>{isZh ? '个人长期记忆库' : 'Long-Term Memory Vault'}</span>
              </div>
              <div className="flex items-center border border-slate-200 rounded-lg p-0.5 bg-slate-50 text-[11px]">
                <button
                  type="button"
                  onClick={() => setMemoryFilter('relevant')}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    memoryFilter === 'relevant' ? 'bg-[#1E293B] text-white font-medium' : 'text-slate-600'
                  }`}
                >
                  {isZh ? '当前生效' : 'Relevant'}
                </button>
                <button
                  type="button"
                  onClick={() => setMemoryFilter('all')}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    memoryFilter === 'all' ? 'bg-[#1E293B] text-white font-medium' : 'text-slate-600'
                  }`}
                >
                  {isZh ? '全部记忆' : 'All'}
                </button>
              </div>
            </div>

            {/* Add Memory Form */}
            <form onSubmit={handleAddMemory} className="space-y-2.5 bg-slate-50 border border-slate-200 rounded-xl p-3">
              <div className="grid grid-cols-2 gap-2">
                <select
                  aria-label={isZh ? '记忆分类' : 'Memory category'}
                  value={memCategory}
                  onChange={(e) => setMemCategory(e.target.value as PersonalMemoryCategory)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-800"
                >
                  <option value="preference">{categoryLabels.preference}</option>
                  <option value="rule">{categoryLabels.rule}</option>
                  <option value="fact">{categoryLabels.fact}</option>
                  <option value="context">{categoryLabels.context}</option>
                </select>
                <select
                  aria-label={isZh ? '记忆作用域' : 'Memory scope'}
                  value={memScopeAgentId}
                  onChange={(e) => setMemScopeAgentId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-800"
                >
                  <option value="active">
                    {isZh ? `仅 ${activeAgent?.name || '当前代理'}` : `Only ${activeAgent?.name || 'Active Agent'}`}
                  </option>
                  <option value="global">{isZh ? '所有个人代理共享' : 'Shared Across All Agents'}</option>
                </select>
              </div>

              <textarea
                rows={2}
                required
                value={memContent}
                onChange={(e) => setMemContent(e.target.value)}
                placeholder={
                  isZh
                    ? '记录你的长期偏好、工程规范或固定事实（例如：默认输出 Go/TypeScript 代码差异与验证命令）...'
                    : 'Add persistent preference, engineering rule, or environment fact...'
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#2563EB]"
              />

              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={memPinned}
                    onChange={(e) => setMemPinned(e.target.checked)}
                    className="rounded border-slate-300 text-[#2563EB]"
                  />
                  <span>{isZh ? '置顶注入每次会话' : 'Pin to session prompt'}</span>
                </label>

                <button
                  type="submit"
                  disabled={savingMemory || !memContent.trim()}
                  className="px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{savingMemory ? (isZh ? '保存中…' : 'Saving…') : (isZh ? '写入记忆' : 'Save Memory')}</span>
                </button>
              </div>
            </form>

            {/* Memory List */}
            <div className="space-y-2.5 max-h-[480px] overflow-y-auto pr-0.5">
              {visibleMemories.length === 0 ? (
                <div className="py-8 text-center text-slate-400">
                  {isZh ? '暂无长期记忆条目，请在上方添加。' : 'No long-term memories yet.'}
                </div>
              ) : (
                visibleMemories.map((mem) => {
                  const isEditing = editingMemoryId === mem.id;
                  return (
                    <div
                      key={mem.id}
                      className={`rounded-xl border p-3 space-y-2 transition-colors ${
                        mem.pinned ? 'border-blue-200 bg-blue-50/40' : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500 font-mono">
                          <span className="font-sans font-semibold text-slate-700">{categoryLabels[mem.category]}</span>
                          <span aria-hidden="true">·</span>
                          <span>{mem.agent_id ? profileMap.get(mem.agent_id) || mem.agent_id : isZh ? '全局共享' : 'Global'}</span>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => (isEditing ? setEditingMemoryId(null) : handleStartEditMemory(mem))}
                            aria-label={isZh ? `编辑记忆条目 ${mem.id}` : `Edit memory ${mem.id}`}
                            title={isZh ? '编辑内容' : 'Edit memory'}
                            className={`p-1 rounded hover:bg-slate-200/70 cursor-pointer ${
                              isEditing ? 'text-[#2563EB]' : 'text-slate-400 hover:text-slate-700'
                            }`}
                          >
                            {isEditing ? <X className="w-3.5 h-3.5" /> : <Pencil className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleMemoryPin(mem.id, mem.pinned)}
                            aria-label={mem.pinned ? (isZh ? '取消置顶记忆' : 'Unpin memory') : (isZh ? '置顶记忆' : 'Pin memory')}
                            title={mem.pinned ? (isZh ? '取消置顶' : 'Unpin') : (isZh ? '置顶注入' : 'Pin')}
                            className={`p-1 rounded hover:bg-slate-200/70 cursor-pointer ${
                              mem.pinned ? 'text-[#2563EB]' : 'text-slate-400 hover:text-slate-700'
                            }`}
                          >
                            {mem.pinned ? <Pin className="w-3.5 h-3.5" /> : <PinOff className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteMemory(mem.id)}
                            aria-label={isZh ? `删除记忆条目 ${mem.id}` : `Delete memory ${mem.id}`}
                            className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {isEditing ? (
                        <form onSubmit={handleSaveEditMemory} className="space-y-2 pt-1">
                          <div className="grid grid-cols-2 gap-2">
                            <select
                              aria-label={isZh ? '编辑记忆分类' : 'Edit memory category'}
                              value={editMemCategory}
                              onChange={(e) => setEditMemCategory(e.target.value as PersonalMemoryCategory)}
                              className="px-2 py-1 rounded border border-slate-200 bg-white text-[11px] text-slate-800"
                            >
                              <option value="preference">{categoryLabels.preference}</option>
                              <option value="rule">{categoryLabels.rule}</option>
                              <option value="fact">{categoryLabels.fact}</option>
                              <option value="context">{categoryLabels.context}</option>
                            </select>
                            <select
                              aria-label={isZh ? '编辑记忆作用域' : 'Edit memory scope'}
                              value={editMemScope}
                              onChange={(e) => setEditMemScope(e.target.value)}
                              className="px-2 py-1 rounded border border-slate-200 bg-white text-[11px] text-slate-800"
                            >
                              <option value="global">{isZh ? '全局共享' : 'Global'}</option>
                              {profiles.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name}
                                </option>
                              ))}
                            </select>
                          </div>
                          <textarea
                            rows={2}
                            required
                            value={editMemContent}
                            onChange={(e) => setEditMemContent(e.target.value)}
                            className="w-full px-2.5 py-1.5 rounded border border-blue-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-[#2563EB]"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingMemoryId(null)}
                              className="px-2.5 py-1 rounded border border-slate-200 bg-white text-[11px] text-slate-600 cursor-pointer"
                            >
                              {isZh ? '取消' : 'Cancel'}
                            </button>
                            <button
                              type="submit"
                              disabled={savingEditMemory || !editMemContent.trim()}
                              className="px-3 py-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                            >
                              {savingEditMemory ? (isZh ? '保存中…' : 'Saving…') : (isZh ? '保存修改' : 'Save Changes')}
                            </button>
                          </div>
                        </form>
                      ) : (
                        <p className="text-xs text-slate-800 leading-relaxed break-words">{mem.content}</p>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
