import React, { useEffect, useState } from 'react';
import { AgentDefinition, ToolDefinition, ModelConfig, Run } from '../contracts/types';
import {
  Cpu,
  Play,
  Save,
  CheckCircle2,
  AlertCircle,
  Clock,
  Coins,
  History,
  Lock,
  Plus,
  Terminal,
  Shield,
  Layers,
  X,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

interface AgentStudioViewProps {
  agents: AgentDefinition[];
  tools: ToolDefinition[];
  models: ModelConfig[];
  runs?: Run[];
  onUpdateAgent: (id: string, draft: any) => Promise<void>;
  onPublishAgent: (id: string) => Promise<void>;
  onRollbackAgent?: (id: string, version: string) => Promise<void>;
  onRunAgent: (id: string, inputQuery: string) => Promise<Run | null>;
  onCreateAgent: (name: string, description: string) => Promise<AgentDefinition | null>;
  onDeleteAgent?: (id: string) => Promise<void>;
  onListAgentMemory?: (id: string) => Promise<any[]>;
  onCreateAgentMemory?: (id: string, payload: { kind: string; content: string; tags?: string[]; importance?: number }) => Promise<any>;
  onDeleteAgentMemory?: (id: string, memoryId: string) => Promise<void>;
  onConsolidateAgentMemory?: (id: string) => Promise<any>;
  onRunAgentEvaluation?: (id: string, cases: any[]) => Promise<any>;
  onLoadAgentEvaluations?: (id: string) => Promise<any[]>;
  onRunAgentTeam?: (id: string, goal: string, assignments: any[]) => Promise<any>;
  latestRun: Run | null;
}

export const AgentStudioView: React.FC<AgentStudioViewProps> = ({
  agents,
  tools,
  models,
  runs = [],
  onUpdateAgent,
  onPublishAgent,
  onRollbackAgent,
  onRunAgent,
  onCreateAgent,
  onDeleteAgent,
  onListAgentMemory,
  onCreateAgentMemory,
  onDeleteAgentMemory,
  onConsolidateAgentMemory,
  onRunAgentEvaluation,
  onLoadAgentEvaluations,
  onRunAgentTeam,
  latestRun,
}) => {
  const { t, language } = useLanguage();
  const isZh = language === 'zh';
  const [selectedAgentId, setSelectedAgentId] = useState<string>(agents[0]?.id || '');
  const agent = agents.find(a => a.id === selectedAgentId) || agents[0];

  useEffect(() => {
    let cancelled = false;
    if (!agent || !onLoadAgentEvaluations) return;
    onLoadAgentEvaluations(agent.id)
      .then(entries => { if (!cancelled) setEvaluationHistory(entries); })
      .catch(() => { if (!cancelled) setEvaluationHistory([]); });
    return () => { cancelled = true; };
  }, [agent?.id, onLoadAgentEvaluations]);

  const [agentName, setAgentName] = useState(agent?.name || '');
  const [agentDesc, setAgentDesc] = useState(agent?.description || '');
  const [prompt, setPrompt] = useState(agent?.current_draft.system_prompt || '');
  const [modelId, setModelId] = useState(agent?.current_draft.model_id || 'fake_fast_model');
  const [whitelist, setWhitelist] = useState<string[]>(agent?.current_draft.tool_whitelist || []);
  const [maxSteps, setMaxSteps] = useState(agent?.current_draft.max_steps || 5);
  const [budgetLimit, setBudgetLimit] = useState(agent?.current_draft.budget_limit_usd || 1.0);
  const [rollingBackVersion, setRollingBackVersion] = useState<string | null>(null);

  const [inputQuery, setInputQuery] = useState(
    'Calculate memory shortfall for 16 nodes and check diagnostic database'
  );
  const [isRunning, setIsRunning] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [saveNotification, setSaveNotification] = useState('');
  const [activeRun, setActiveRun] = useState<Run | null>(latestRun);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newAgentName, setNewAgentName] = useState('');
  const [newAgentDesc, setNewAgentDesc] = useState('');
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [deletingAgent, setDeletingAgent] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [memoryEntries, setMemoryEntries] = useState<any[]>([]);
  const [evaluationHistory, setEvaluationHistory] = useState<any[]>([]);
  const [memoryKind, setMemoryKind] = useState('SEMANTIC');
  const [memoryContent, setMemoryContent] = useState('');
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [evalCasesJson, setEvalCasesJson] = useState(
    JSON.stringify(
      [
        {
          name: 'smoke',
          input_query: 'Reply with the single word OK and nothing else.',
          expected_contains: ['OK'],
        },
      ],
      null,
      2,
    ),
  );
  const [evalResult, setEvalResult] = useState<any>(null);
  const [evalBusy, setEvalBusy] = useState(false);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [teamGoal, setTeamGoal] = useState('Inspect cluster health and report blocking risks.');
  const [teamAssignmentsJson, setTeamAssignmentsJson] = useState(
    JSON.stringify(
      [
        { assignment_id: 'inspect-network', member_agent_id: '', role: 'inspector', task: 'Check network fabric health.' },
      ],
      null,
      2,
    ),
  );
  const [teamResult, setTeamResult] = useState<any>(null);
  const [teamBusy, setTeamBusy] = useState(false);
  const [teamError, setTeamError] = useState<string | null>(null);

  React.useEffect(() => {
    if (!agents.some((a) => a.id === selectedAgentId) && agents[0]?.id) {
      setSelectedAgentId(agents[0].id);
    }
  }, [agents, selectedAgentId]);

  React.useEffect(() => {
    let cancelled = false;
    if (!agent?.id || !onListAgentMemory) {
      setMemoryEntries([]);
      return;
    }
    onListAgentMemory(agent.id)
      .then((entries) => { if (!cancelled) setMemoryEntries(Array.isArray(entries) ? entries : []); })
      .catch((err) => { if (!cancelled) setMemoryError(err?.message || 'Failed to load memory'); });
    return () => { cancelled = true; };
  }, [agent?.id, onListAgentMemory]);

  // Sync state if selected agent changes or gets updated
  React.useEffect(() => {
    if (agent) {
      setAgentName(agent.name);
      setAgentDesc(agent.description);
      setPrompt(agent.current_draft.system_prompt);
      setModelId(agent.current_draft.model_id);
      setWhitelist(agent.current_draft.tool_whitelist);
      setMaxSteps(agent.current_draft.max_steps);
      setBudgetLimit(agent.current_draft.budget_limit_usd);
    }
  }, [selectedAgentId, agent?.id, agent?.updated_at]);

  const toggleToolWhitelist = (toolId: string) => {
    if (whitelist.includes(toolId)) {
      setWhitelist(whitelist.filter(id => id !== toolId));
    } else {
      setWhitelist([...whitelist, toolId]);
    }
  };

  const handleSaveDraft = async () => {
    if (!agent) return;
    setActionError(null);
    try {
      await onUpdateAgent(agent.id, {
        name: agentName.trim() || agent.name,
        description: agentDesc.trim(),
        current_draft: {
          system_prompt: prompt,
          model_id: modelId,
          tool_whitelist: whitelist,
          max_steps: maxSteps,
          budget_limit_usd: budgetLimit,
        },
      });
      setSaveNotification(t.savedNotice);
      setTimeout(() => setSaveNotification(''), 3000);
    } catch (err: any) {
      setActionError(err?.message || (isZh ? '保存草稿失败' : 'Failed to save draft'));
    }
  };

  const handlePublish = async () => {
    if (!agent) return;
    setIsPublishing(true);
    setActionError(null);
    try {
      await onPublishAgent(agent.id);
      setSaveNotification(t.publishedNotice);
      setTimeout(() => setSaveNotification(''), 4000);
    } catch (err: any) {
      setActionError(err?.message || (isZh ? '发布不可变版本失败' : 'Failed to publish release'));
    } finally {
      setIsPublishing(false);
    }
  };

  const handleRollbackVersion = async (version: string) => {
    if (!agent || !onRollbackAgent) return;
    setRollingBackVersion(version);
    setActionError(null);
    try {
      await onRollbackAgent(agent.id, version);
      setSaveNotification(isZh ? `已切换激活版本 ${version}` : `Activated release ${version}`);
      setTimeout(() => setSaveNotification(''), 3500);
    } catch (err: any) {
      setActionError(err?.message || (isZh ? '回滚激活版本失败' : 'Failed to activate release'));
    } finally {
      setRollingBackVersion(null);
    }
  };

  const agentRunHistory = runs.filter((r) => r.target_type === 'AGENT' && r.target_id === agent?.id).slice(0, 6);

  const handleExecute = async () => {
    if (!agent) return;
    setIsRunning(true);
    setActionError(null);
    try {
      const run = await onRunAgent(agent.id, inputQuery);
      if (run) {
        setActiveRun(run);
      }
    } catch (err: any) {
      setActionError(err?.message || (isZh ? '执行智能体失败' : 'Failed to execute agent'));
    } finally {
      setIsRunning(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAgentName.trim()) return;
    setCreatingAgent(true);
    setCreateError(null);
    try {
      const created = await onCreateAgent(newAgentName.trim(), newAgentDesc.trim());
      if (created?.id) {
        setSelectedAgentId(created.id);
      }
      setNewAgentName('');
      setNewAgentDesc('');
      setShowCreateModal(false);
      setSaveNotification(isZh ? '已创建并切换至新智能体草稿' : 'Created & selected new agent draft');
      setTimeout(() => setSaveNotification(''), 3000);
    } catch (err: any) {
      setCreateError(err?.message || (isZh ? '创建智能体失败' : 'Failed to create agent'));
    } finally {
      setCreatingAgent(false);
    }
  };

  const canDeleteDraft = Boolean(
    agent &&
      onDeleteAgent &&
      !agent.active_version &&
      agent.published_versions.length === 0 &&
      agent.id !== 'agent_cluster_diag_01',
  );

  const handleDeleteDraft = async () => {
    if (!agent || !onDeleteAgent || !canDeleteDraft) return;
    setDeletingAgent(true);
    try {
      const remaining = agents.find((a) => a.id !== agent.id)?.id || '';
      await onDeleteAgent(agent.id);
      setSelectedAgentId(remaining);
      setSaveNotification(isZh ? '已删除智能体草稿' : 'Deleted agent draft');
      setTimeout(() => setSaveNotification(''), 3000);
    } catch (err: any) {
      setCreateError(err?.message || (isZh ? '删除草稿失败' : 'Failed to delete draft'));
    } finally {
      setDeletingAgent(false);
    }
  };

  const refreshMemory = async () => {
    if (!agent || !onListAgentMemory) return;
    try {
      setMemoryError(null);
      const entries = await onListAgentMemory(agent.id);
      setMemoryEntries(Array.isArray(entries) ? entries : []);
    } catch (err: any) {
      setMemoryError(err?.message || (isZh ? '读取记忆失败' : 'Failed to load memory'));
    }
  };

  const handleAddMemory = async () => {
    if (!agent || !onCreateAgentMemory || !memoryContent.trim()) return;
    setMemoryBusy(true);
    setMemoryError(null);
    try {
      await onCreateAgentMemory(agent.id, {
        kind: memoryKind,
        content: memoryContent.trim(),
        tags: ['studio'],
      });
      setMemoryContent('');
      await refreshMemory();
    } catch (err: any) {
      setMemoryError(err?.message || (isZh ? '写入记忆失败' : 'Failed to write memory'));
    } finally {
      setMemoryBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top selector */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-4 rounded-xl bg-white border border-slate-200 shadow-2xs">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center text-[#00A971]">
            <Cpu className="w-4 h-4" />
          </div>
          <div>
            <div className="text-xs font-semibold text-slate-700">{t.activeAgent}</div>
            <select
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
              className="mt-0.5 bg-slate-50 border border-slate-200 rounded px-2.5 py-1 text-xs text-slate-900 font-medium focus:outline-none focus:border-[#00A971]"
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.active_version || 'Draft Only'})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {saveNotification && (
            <span className="text-xs text-[#00875A] font-mono flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {saveNotification}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setCreateError(null);
              setShowCreateModal(true);
            }}
            className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium border border-slate-200 flex items-center gap-1.5 transition cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-[#00A971]" />
            <span>{isZh ? '新建智能体' : 'New Agent'}</span>
          </button>
          <button
            onClick={handleSaveDraft}
            className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium border border-slate-200 flex items-center gap-1.5 transition"
          >
            <Save className="w-3.5 h-3.5" />
            {t.btnSaveDraft}
          </button>
          <button
            onClick={handlePublish}
            disabled={isPublishing}
            className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-60 cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" />
            {isPublishing ? t.btnFreezing : t.btnPublishRelease}
          </button>
          {canDeleteDraft && (
            <button
              type="button"
              onClick={() => void handleDeleteDraft()}
              disabled={deletingAgent}
              className="px-3 py-1.5 rounded-lg bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-60 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{deletingAgent ? '...' : isZh ? '删除草稿' : 'Delete Draft'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Grid: Editor on Left, Playground on Right */}
      {actionError && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center justify-between">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-rose-500 hover:text-rose-800 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Draft Configuration */}
        <div className="lg:col-span-7 space-y-4">
          <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h2 className="text-sm font-semibold text-slate-900">{t.activeAgent}</h2>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                {t.draftStatus}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {isZh ? '智能体名称' : 'Agent Name'}
                </label>
                <input
                  type="text"
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-900 focus:outline-none focus:bg-white focus:border-[#00A971]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {isZh ? '职责描述' : 'Description'}
                </label>
                <input
                  type="text"
                  value={agentDesc}
                  onChange={(e) => setAgentDesc(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-900 focus:outline-none focus:bg-white focus:border-[#00A971]"
                />
              </div>
            </div>

            {/* System Prompt */}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                {t.systemPromptLabel}
              </label>
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={4}
                className="w-full bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-900 font-mono focus:outline-none focus:bg-white focus:border-[#00A971]"
                placeholder="Define role, constraints, tool invocation strategy..."
              />
            </div>

            {/* Model & Budget Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs text-slate-600 mb-1">{t.modelProviderLabel}</label>
                <select
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-[#00A971]"
                >
                  {models.map((m) => {
                    const displayName = isZh
                      ? m.name
                      : m.id === 'auto'
                        ? 'Auto (Smart Routing)'
                        : m.name
                            .replace('(通义千问)', '(Alibaba Qwen)')
                            .replace('(豆包)', '(ByteDance)')
                            .replace('(智能自动路由)', '(Smart Routing)');
                    return (
                      <option key={m.id} value={m.id}>
                        {displayName} (
                        {m.is_fake
                          ? isZh ? '沙箱' : 'Sandbox'
                          : m.configured
                            ? isZh ? '实时就绪' : 'Live Ready'
                            : isZh ? '未配密钥/沙箱降级' : 'Unconfigured / Fallback'}
                        )
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-600 mb-1">{t.maxStepsLabel}</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={maxSteps}
                  onChange={(e) => setMaxSteps(parseInt(e.target.value, 10))}
                  className="w-full bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] font-mono"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-600 mb-1">{t.budgetLimitLabel}</label>
                <input
                  type="number"
                  step="0.1"
                  value={budgetLimit}
                  onChange={(e) => setBudgetLimit(parseFloat(e.target.value))}
                  className="w-full bg-slate-50 border border-slate-200 rounded px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] font-mono"
                />
              </div>
            </div>

            {/* Tool Whitelist Checkboxes */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs font-medium text-slate-700">
                  {t.toolWhitelistLabel}
                </label>
                <span className="text-[11px] text-slate-500 font-mono">
                  {whitelist.length} of {tools.length} {t.activeToolsCount}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {tools.map((tItem) => {
                  const isChecked = whitelist.includes(tItem.id);
                  const isHighRisk = tItem.risk === 'HIGH' || tItem.risk === 'CRITICAL';
                  return (
                    <label
                      key={tItem.id}
                      className={`p-2.5 rounded-lg border text-xs cursor-pointer flex items-center justify-between transition ${
                        isChecked
                          ? 'bg-emerald-50 border-[#00A971] text-[#00875A]'
                          : 'bg-slate-50 border-slate-200 text-slate-600 hover:border-slate-300'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleToolWhitelist(tItem.id)}
                          className="rounded border-slate-300 text-[#00A971] focus:ring-0"
                        />
                        <span className="font-medium text-slate-800 truncate">{tItem.name}</span>
                      </span>
                      <span
                        className={`text-[9px] font-mono px-1 py-0.5 rounded shrink-0 ${
                          isHighRisk
                            ? 'bg-rose-50 text-rose-700 border border-rose-200'
                            : 'bg-white text-slate-500 border border-slate-200'
                        }`}
                      >
                        {tItem.risk}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Immutable Release History */}
          <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                <History className="w-4 h-4 text-[#00A971]" />
                <span>{t.releaseHistoryTitle} ({agent?.published_versions?.length || 0})</span>
              </div>
              <span className="text-[10px] text-slate-500">{t.releaseHistorySub}</span>
            </div>

            <div className="space-y-2">
              {agent?.published_versions
                ?.slice()
                .reverse()
                .map((v) => {
                  const isCurrentActive = v.version === agent.active_version;
                  return (
                    <div
                      key={v.version}
                      className={`p-2.5 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 ${
                        isCurrentActive ? 'bg-emerald-50/40 border-[#00A971]/60' : 'bg-slate-50 border-slate-200'
                      }`}
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-[#3B5F82] font-mono">{v.version}</span>
                          <span className="text-[10px] text-slate-500">by {v.published_by}</span>
                          {isCurrentActive && (
                            <span className="text-[10px] font-mono text-[#00875A] font-semibold">
                              ● ACTIVE
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                          Hash: {v.snapshot.snapshot_hash}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {onRollbackAgent && !isCurrentActive && (
                          <button
                            type="button"
                            disabled={rollingBackVersion === v.version}
                            onClick={() => void handleRollbackVersion(v.version)}
                            className="px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <RotateCcw className="w-3 h-3 text-[#3B5F82]" />
                            <span>{rollingBackVersion === v.version ? '...' : isZh ? '回滚激活' : 'Activate'}</span>
                          </button>
                        )}
                        <span className="text-[10px] text-[#00875A] font-mono bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                          {t.lockedBadge}
                        </span>
                      </div>
                    </div>
                  );
                })}
              {(!agent?.published_versions || agent.published_versions.length === 0) && (
                <div className="text-xs text-slate-400 italic p-2">
                  {t.noReleases}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column: Execution Playground & Live Trace */}
        <div className="lg:col-span-5 space-y-4">
          <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[#00A971]" />
                <h2 className="text-sm font-semibold text-slate-900">{t.playgroundTitle}</h2>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200">
                {t.sandboxedBadge}
              </span>
            </div>

            {/* Input Query */}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                {t.testPromptLabel}
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={inputQuery}
                  onChange={(e) => setInputQuery(e.target.value)}
                  className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-900 focus:outline-none focus:bg-white focus:border-[#00A971] font-mono"
                  placeholder="Ask agent to perform a task..."
                />
                <button
                  onClick={handleExecute}
                  disabled={isRunning || !agent?.published_versions?.length}
                  className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  {isRunning ? '...' : t.btnRun}
                </button>
              </div>
              {!agent?.published_versions?.length && (
                <p className="text-[11px] text-amber-600 mt-1 flex items-center gap-1">
                  <AlertCircle className="w-3 h-3" />
                  {t.publishRequiredMsg}
                </p>
              )}
            </div>

            {/* Live Run Result Box */}
            {activeRun && (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                  <div className="text-xs font-semibold text-slate-800 flex items-center gap-2">
                    <span>
                      {t.runOutputTitle}: <span className="font-mono text-[#3B5F82]">{activeRun.id}</span>
                    </span>
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                        activeRun.execution_mode === 'live'
                          ? 'bg-sky-50 text-sky-700 border-sky-200'
                          : 'bg-slate-100 text-slate-600 border-slate-200'
                      }`}
                    >
                      {activeRun.execution_mode === 'live' ? 'LIVE LLM' : 'MOCK SANDBOX'}
                    </span>
                  </div>
                  <span
                    className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${
                      activeRun.state === 'SUCCEEDED'
                        ? 'bg-emerald-50 text-[#00875A] border border-emerald-200'
                        : activeRun.state === 'WAITING_APPROVAL'
                        ? 'bg-amber-50 text-amber-700 border border-amber-200'
                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                    }`}
                  >
                    {activeRun.state}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-[11px] font-mono text-slate-500">
                  <div>Trace ID: <span className="text-slate-800">{activeRun.trace_id}</span></div>
                  <div>Tokens: <span className="text-[#3B5F82]">{activeRun.total_tokens}</span></div>
                  <div>Cost: <span className="text-[#00875A]">${activeRun.total_cost_usd?.toFixed(6)}</span></div>
                  <div>Steps: <span className="text-slate-800">{activeRun.steps?.length}</span></div>
                </div>

                {/* Steps Details */}
                <div className="space-y-2 mt-2">
                  <div className="text-[11px] font-semibold text-slate-700">{t.executionSteps}</div>
                  {activeRun.steps?.map((st, i) => (
                    <div
                      key={st.step_id || i}
                      className="p-2.5 rounded bg-white border border-slate-200 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-800 flex items-center gap-1.5">
                          <span className="w-4 h-4 rounded bg-slate-100 flex items-center justify-center text-[10px] text-slate-500 font-mono">
                            {i + 1}
                          </span>
                          {st.step_name}
                        </span>
                        <span className="text-[10px] font-mono text-[#3B5F82]">{st.node_type}</span>
                      </div>

                      {st.token_usage && (
                        <div className="text-[10px] text-slate-500 font-mono">
                          Usage: {st.token_usage.total_tokens} tokens (~${st.token_usage.estimated_cost_usd.toFixed(6)})
                        </div>
                      )}

                      {st.output && (
                        <div className="text-[10px] font-mono bg-slate-50 border border-slate-200 p-2 rounded text-slate-700 overflow-x-auto max-h-24 whitespace-pre-wrap break-words">
                          {typeof st.output === 'string' ? st.output : JSON.stringify(st.output, null, 2)}
                        </div>
                      )}

                      {st.policy_decision && (
                        <div className="text-[10px] text-slate-500 font-mono">
                          Policy: <span className="text-[#00875A] font-semibold">{st.policy_decision.decision}</span> ({st.policy_decision.reason})
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Final summary */}
                {activeRun.final_output && (
                  <div className="p-2.5 rounded bg-emerald-50 border border-emerald-200 text-xs text-[#00875A]">
                    <span className="font-semibold">{t.finalOutputLabel}: </span>
                    {activeRun.final_output.summary || JSON.stringify(activeRun.final_output)}
                  </div>
                )}
              </div>
            )}

            {/* Agent Historical Runs */}
            <div className="pt-3 border-t border-slate-200 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-800">
                <span>{isZh ? `历史执行记录 (${agentRunHistory.length})` : `Agent Run History (${agentRunHistory.length})`}</span>
                <span className="text-[10px] font-mono text-slate-400">{agent?.id}</span>
              </div>
              {agentRunHistory.length === 0 ? (
                <div className="text-[11px] text-slate-400 italic">
                  {isZh ? '暂无该智能体的历史执行记录。' : 'No recorded runs for this agent yet.'}
                </div>
              ) : (
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {agentRunHistory.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setActiveRun(r)}
                      className={`w-full text-left p-2 rounded-lg border text-[11px] flex items-center justify-between gap-2 cursor-pointer transition ${
                        activeRun?.id === r.id
                          ? 'border-[#00A971] bg-emerald-50/50'
                          : 'border-slate-200 bg-slate-50 hover:bg-slate-100'
                      }`}
                    >
                      <span className="font-mono text-slate-800 truncate">{r.id}</span>
                      <span className="flex items-center gap-2 shrink-0 font-mono text-[10px] tabular-nums">
                        <span className="text-slate-500">{r.target_version}</span>
                        <span className={r.state === 'SUCCEEDED' ? 'text-[#00875A] font-semibold' : 'text-amber-700 font-semibold'}>
                          {r.state}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Layered long-term memory */}
          <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-[#00A971]" />
                <h2 className="text-sm font-semibold text-slate-900">
                  {isZh ? '分层长期记忆' : 'Layered Long-term Memory'}
                </h2>
              </div>
              <div className="flex items-center gap-2">
                {onConsolidateAgentMemory && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (!agent) return;
                      setMemoryBusy(true);
                      try {
                        await onConsolidateAgentMemory(agent.id);
                        await refreshMemory();
                      } catch (err: any) {
                        setMemoryError(err?.message || 'Consolidation failed');
                      } finally {
                        setMemoryBusy(false);
                      }
                    }}
                    disabled={memoryBusy}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] border border-slate-200 disabled:opacity-50 cursor-pointer"
                  >
                    {isZh ? '去重整理' : 'Consolidate'}
                  </button>
                )}
                <span className="text-[10px] font-mono text-slate-400">{memoryEntries.length}</span>
              </div>
            </div>

            {memoryError && (
              <div className="text-[11px] text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                {memoryError}
              </div>
            )}

            <div className="flex gap-2">
              <select
                value={memoryKind}
                onChange={(e) => setMemoryKind(e.target.value)}
                className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-2 text-[11px] text-slate-800 focus:outline-none"
              >
                {['SESSION', 'WORKING', 'EPISODIC', 'SEMANTIC', 'PROCEDURAL'].map((kind) => (
                  <option key={kind} value={kind}>{kind}</option>
                ))}
              </select>
              <input
                value={memoryContent}
                onChange={(e) => setMemoryContent(e.target.value)}
                placeholder={isZh ? '写入一条长期事实或成功流程…' : 'Write a durable fact or successful procedure…'}
                className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-900 focus:outline-none focus:bg-white focus:border-[#00A971]"
              />
              <button
                type="button"
                onClick={() => void handleAddMemory()}
                disabled={memoryBusy || !memoryContent.trim() || !onCreateAgentMemory}
                className="px-3 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {memoryEntries.length === 0 ? (
              <div className="text-[11px] text-slate-400 italic">
                {isZh ? '暂无长期记忆。运行对话后会自动写入 EPISODIC。' : 'No long-term memory yet. Runs write EPISODIC entries automatically.'}
              </div>
            ) : (
              <div className="space-y-1.5 max-h-56 overflow-y-auto">
                {memoryEntries.slice(0, 12).map((entry) => (
                  <div key={entry.id} className="p-2 rounded-lg border border-slate-200 bg-slate-50 text-[11px] space-y-1">
                    <div className="flex items-center justify-between gap-2 font-mono">
                      <span className="text-[#3B5F82] font-semibold">{entry.kind}</span>
                      <span className="flex items-center gap-2">
                        <span className="text-slate-400">{Number(entry.importance || 0).toFixed(2)}</span>
                        {onDeleteAgentMemory && (
                          <button
                            type="button"
                            onClick={async () => {
                              if (!agent) return;
                              setMemoryBusy(true);
                              try {
                                await onDeleteAgentMemory(agent.id, entry.id);
                                await refreshMemory();
                              } catch (err: any) {
                                setMemoryError(err?.message || 'Delete failed');
                              } finally {
                                setMemoryBusy(false);
                              }
                            }}
                            className="text-rose-500 hover:text-rose-700 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </span>
                    </div>
                    <div className="text-slate-700 whitespace-pre-wrap break-words">{entry.content}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Assertion-based quality evaluation */}
          <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-[#00A971]" />
                <h2 className="text-sm font-semibold text-slate-900">
                  {isZh ? '智能体质量评测' : 'Agent Quality Evaluation'}
                </h2>
              </div>
              <button
                type="button"
                onClick={async () => {
                  if (!agent || !onRunAgentEvaluation) return;
                  setEvalBusy(true);
                  setEvalError(null);
                  setEvalResult(null);
                  try {
                    const cases = JSON.parse(evalCasesJson);
                    if (!Array.isArray(cases) || cases.length === 0) {
                      throw new Error(isZh ? '评测用例必须是非空数组' : 'cases must be a non-empty array');
                    }
                    const result = await onRunAgentEvaluation(agent.id, cases);
                    setEvalResult(result);
                    if (onLoadAgentEvaluations) {
                      const entries = await onLoadAgentEvaluations(agent.id);
                      setEvaluationHistory(entries);
                    }
                  } catch (err: any) {
                    setEvalError(err?.message || (isZh ? '评测失败' : 'Evaluation failed'));
                  } finally {
                    setEvalBusy(false);
                  }
                }}
                disabled={evalBusy || !onRunAgentEvaluation}
                className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {evalBusy ? '...' : isZh ? '运行评测' : 'Run Evaluation'}
              </button>
            </div>

            {evalError && (
              <div className="text-[11px] text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                {evalError}
              </div>
            )}

            <textarea
              rows={5}
              value={evalCasesJson}
              onChange={(e) => setEvalCasesJson(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-[11px] font-mono text-slate-800 focus:outline-none focus:bg-white focus:border-[#00A971]"
            />

            {evalResult && (
              <div className={`p-3 rounded-lg border text-[11px] space-y-1 ${
                evalResult.evaluation?.passed
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}>
                <div className="font-semibold font-mono">
                  {evalResult.evaluation?.passed ? 'PASS' : 'REJECTED'} · {evalResult.evaluation?.passed_cases}/{evalResult.evaluation?.total}
                  {' '}({(Number(evalResult.evaluation?.pass_rate || 0) * 100).toFixed(0)}%)
                </div>
                {evalResult.evaluation?.gate_reason && (
                  <div className="font-mono">{evalResult.evaluation.gate_reason}</div>
                )}
              </div>
            )}

            {evaluationHistory.length > 0 && (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-slate-500">
                  {isZh ? '历史评测记录' : 'Evaluation history'} ({evaluationHistory.length})
                </div>
                <div className="max-h-40 overflow-y-auto space-y-1">
                  {evaluationHistory.slice(0, 10).map((entry: any) => (
                    <div
                      key={entry.id}
                      className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg border text-[11px] font-mono ${
                        entry.passed
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                          : 'bg-rose-50 border-rose-200 text-rose-700'
                      }`}
                    >
                      <span>{entry.version}</span>
                      <span>{entry.passed ? 'PASS' : 'FAIL'} · {entry.passed_cases}/{entry.total}</span>
                      <span>{new Date(entry.created_at).toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Multi-agent team delegation */}
          <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-[#00A971]" />
                <h2 className="text-sm font-semibold text-slate-900">
                  {isZh ? '多 Agent 协作' : 'Agent Team Delegation'}
                </h2>
              </div>
              <button
                type="button"
                onClick={async () => {
                  if (!agent || !onRunAgentTeam) return;
                  setTeamBusy(true);
                  setTeamError(null);
                  setTeamResult(null);
                  try {
                    const assignments = JSON.parse(teamAssignmentsJson);
                    if (!Array.isArray(assignments) || assignments.length === 0) {
                      throw new Error(isZh ? '协作任务必须是非空数组' : 'assignments must be a non-empty array');
                    }
                    const normalized = assignments.map((item: any, index: number) => ({
                      assignment_id: item.assignment_id || `assignment-${index + 1}`,
                      agent_id: item.agent_id || item.member_agent_id,
                      role: item.role || 'member',
                      task: item.task,
                      arguments: item.arguments,
                    }));
                    if (normalized.some((item: any) => !item.agent_id || !item.task)) {
                      throw new Error(isZh ? '每个任务都必须提供 agent_id 和 task' : 'Each assignment needs agent_id and task');
                    }
                    const result = await onRunAgentTeam(agent.id, teamGoal, normalized);
                    setTeamResult(result);
                  } catch (err: any) {
                    setTeamError(err?.message || (isZh ? '协作执行失败' : 'Team run failed'));
                  } finally {
                    setTeamBusy(false);
                  }
                }}
                disabled={teamBusy || !onRunAgentTeam}
                className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {teamBusy ? '...' : isZh ? '执行协作' : 'Run Team'}
              </button>
            </div>

            {teamError && (
              <div className="text-[11px] text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                {teamError}
              </div>
            )}

            <input
              value={teamGoal}
              onChange={(e) => setTeamGoal(e.target.value)}
              placeholder={isZh ? '主 Agent 总体目标' : 'Lead agent goal'}
              className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs text-slate-900 focus:outline-none focus:bg-white focus:border-[#00A971]"
            />
            <textarea
              rows={5}
              value={teamAssignmentsJson}
              onChange={(e) => setTeamAssignmentsJson(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-[11px] font-mono text-slate-800 focus:outline-none focus:bg-white focus:border-[#00A971]"
            />

            {teamResult && (
              <div className="p-3 rounded-lg border border-slate-200 bg-slate-50 text-[11px] space-y-1">
                <div className="font-mono font-semibold text-slate-800">
                  {teamResult.status} · {teamResult.results?.length || 0} members
                </div>
                <div className="text-slate-600">{teamResult.summary}</div>
                {(teamResult.results || []).map((member: any) => (
                  <div key={member.assignment_id} className="font-mono text-slate-700">
                    {member.assignment_id}: {member.status} {member.error ? `(${member.error})` : ''}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateSubmit}
            className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-xl p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Cpu className="w-4 h-4 text-[#00A971]" />
                <span>{isZh ? '新建智能体 (Create Agent)' : 'Create New Agent'}</span>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {createError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
                {createError}
              </div>
            )}

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                {isZh ? '智能体名称' : 'Agent Name'}
              </label>
              <input
                type="text"
                required
                value={newAgentName}
                onChange={(e) => setNewAgentName(e.target.value)}
                placeholder={isZh ? '例如：裸金属巡检与告警自愈 Agent' : 'e.g. Baremetal Inspection & Remediation Agent'}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700 mb-1">
                {isZh ? '职责描述' : 'Description'}
              </label>
              <textarea
                rows={3}
                value={newAgentDesc}
                onChange={(e) => setNewAgentDesc(e.target.value)}
                placeholder={isZh ? '描述该智能体负责的工具白名单、合规边界与核心能力…' : 'Describe core responsibilities, tool whitelist, and guardrails...'}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-3.5 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={creatingAgent}
                className="px-4 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] disabled:opacity-50 text-white font-semibold cursor-pointer"
              >
                {creatingAgent
                  ? isZh ? '创建中…' : 'Creating…'
                  : isZh ? '创建智能体' : 'Create Agent'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
