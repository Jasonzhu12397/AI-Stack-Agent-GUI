import React, { useState } from 'react';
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
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

interface AgentStudioViewProps {
  agents: AgentDefinition[];
  tools: ToolDefinition[];
  models: ModelConfig[];
  onUpdateAgent: (id: string, draft: any) => Promise<void>;
  onPublishAgent: (id: string) => Promise<void>;
  onRunAgent: (id: string, inputQuery: string) => Promise<Run | null>;
  onCreateAgent: (name: string, description: string) => Promise<void>;
  latestRun: Run | null;
}

export const AgentStudioView: React.FC<AgentStudioViewProps> = ({
  agents,
  tools,
  models,
  onUpdateAgent,
  onPublishAgent,
  onRunAgent,
  onCreateAgent,
  latestRun,
}) => {
  const { t } = useLanguage();
  const [selectedAgentId, setSelectedAgentId] = useState<string>(agents[0]?.id || '');
  const agent = agents.find(a => a.id === selectedAgentId) || agents[0];

  const [prompt, setPrompt] = useState(agent?.current_draft.system_prompt || '');
  const [modelId, setModelId] = useState(agent?.current_draft.model_id || 'fake_fast_model');
  const [whitelist, setWhitelist] = useState<string[]>(agent?.current_draft.tool_whitelist || []);
  const [maxSteps, setMaxSteps] = useState(agent?.current_draft.max_steps || 5);
  const [budgetLimit, setBudgetLimit] = useState(agent?.current_draft.budget_limit_usd || 1.0);

  const [inputQuery, setInputQuery] = useState(
    'Calculate memory shortfall for 16 nodes and check diagnostic database'
  );
  const [isRunning, setIsRunning] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [saveNotification, setSaveNotification] = useState('');
  const [activeRun, setActiveRun] = useState<Run | null>(latestRun);

  // Sync state if selected agent changes
  React.useEffect(() => {
    if (agent) {
      setPrompt(agent.current_draft.system_prompt);
      setModelId(agent.current_draft.model_id);
      setWhitelist(agent.current_draft.tool_whitelist);
      setMaxSteps(agent.current_draft.max_steps);
      setBudgetLimit(agent.current_draft.budget_limit_usd);
    }
  }, [selectedAgentId]);

  const toggleToolWhitelist = (toolId: string) => {
    if (whitelist.includes(toolId)) {
      setWhitelist(whitelist.filter(id => id !== toolId));
    } else {
      setWhitelist([...whitelist, toolId]);
    }
  };

  const handleSaveDraft = async () => {
    if (!agent) return;
    await onUpdateAgent(agent.id, {
      system_prompt: prompt,
      model_id: modelId,
      tool_whitelist: whitelist,
      max_steps: maxSteps,
      budget_limit_usd: budgetLimit,
    });
    setSaveNotification(t.savedNotice);
    setTimeout(() => setSaveNotification(''), 3000);
  };

  const handlePublish = async () => {
    if (!agent) return;
    setIsPublishing(true);
    try {
      await onPublishAgent(agent.id);
      setSaveNotification(t.publishedNotice);
      setTimeout(() => setSaveNotification(''), 4000);
    } finally {
      setIsPublishing(false);
    }
  };

  const handleExecute = async () => {
    if (!agent) return;
    setIsRunning(true);
    try {
      const run = await onRunAgent(agent.id, inputQuery);
      if (run) {
        setActiveRun(run);
      }
    } finally {
      setIsRunning(false);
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

        <div className="flex items-center gap-2">
          {saveNotification && (
            <span className="text-xs text-[#00875A] font-mono flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {saveNotification}
            </span>
          )}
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
            className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-60"
          >
            <Lock className="w-3.5 h-3.5" />
            {isPublishing ? t.btnFreezing : t.btnPublishRelease}
          </button>
        </div>
      </div>

      {/* Main Grid: Editor on Left, Playground on Right */}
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
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.is_fake ? 'Fake' : 'Live'})
                    </option>
                  ))}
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
                    <div
                      key={tItem.id}
                      onClick={() => toggleToolWhitelist(tItem.id)}
                      className={`p-2.5 rounded-lg border text-xs cursor-pointer flex items-center justify-between transition ${
                        isChecked
                          ? 'bg-emerald-50 border-[#00A971] text-[#00875A]'
                          : 'bg-slate-50 border-slate-200 text-slate-600 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => {}}
                          className="rounded border-slate-300 text-[#00A971] focus:ring-0"
                        />
                        <span className="font-medium text-slate-800 truncate">{tItem.name}</span>
                      </div>
                      <span
                        className={`text-[9px] font-mono px-1 py-0.5 rounded ${
                          isHighRisk
                            ? 'bg-rose-50 text-rose-700 border border-rose-200'
                            : 'bg-white text-slate-500 border border-slate-200'
                        }`}
                      >
                        {tItem.risk}
                      </span>
                    </div>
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
              {agent?.published_versions?.map((v) => (
                <div
                  key={v.version}
                  className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs flex items-center justify-between"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-[#3B5F82] font-mono">{v.version}</span>
                      <span className="text-[10px] text-slate-500">by {v.published_by}</span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                      Hash: {v.snapshot.snapshot_hash}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] text-[#00875A] font-mono bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                      {t.lockedBadge}
                    </span>
                  </div>
                </div>
              ))}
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
                  <div className="text-xs font-semibold text-slate-800">
                    {t.runOutputTitle}: <span className="font-mono text-[#3B5F82]">{activeRun.id}</span>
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
                        <pre className="text-[10px] font-mono bg-slate-50 border border-slate-200 p-2 rounded text-slate-700 overflow-x-auto max-h-24">
                          {typeof st.output === 'string' ? st.output : JSON.stringify(st.output, null, 2)}
                        </pre>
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
          </div>
        </div>
      </div>
    </div>
  );
};
