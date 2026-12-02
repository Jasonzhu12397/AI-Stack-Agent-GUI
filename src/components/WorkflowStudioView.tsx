import React, { useEffect, useState } from 'react';
import { WorkflowDefinition, ToolDefinition, ModelConfig } from '../contracts/types';
import { DifyHubTemplateMeta } from '../domain/difyWorkflowHub';
import {
  GitBranch,
  Play,
  CheckCircle2,
  AlertTriangle,
  Lock,
  Layers,
  ArrowRight,
  ShieldAlert,
  Cpu,
  Terminal,
  Activity,
  Download,
  Upload,
  RefreshCw,
  ExternalLink,
  FileCode2,
  Sparkles,
  Copy,
  Check,
  X,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { apiFetch } from '../utils/apiClient';

interface WorkflowStudioViewProps {
  workflows: WorkflowDefinition[];
  tools: ToolDefinition[];
  models: ModelConfig[];
  onValidateDAG: (wfId: string) => Promise<any>;
  onPublishWorkflow: (wfId: string) => Promise<void>;
  onRunWorkflow?: (wfId: string, inputParams?: Record<string, any>) => Promise<any>;
  onTriggerRun: (inputQuery?: string) => void;
  onRefreshWorkflows?: () => Promise<void> | void;
}

export const WorkflowStudioView: React.FC<WorkflowStudioViewProps> = ({
  workflows,
  onValidateDAG,
  onPublishWorkflow,
  onRunWorkflow,
  onTriggerRun,
  onRefreshWorkflows,
}) => {
  const { t, language } = useLanguage();
  const [viewTab, setViewTab] = useState<'dag' | 'difyhub'>('dag');
  const [selectedWfId, setSelectedWfId] = useState<string>(workflows[0]?.id || '');
  const wf = workflows.find((w) => w.id === selectedWfId) || workflows[0];

  const [validationResult, setValidationResult] = useState<any>(null);
  const [isValidating, setIsValidating] = useState(false);
  const [isRunningWf, setIsRunningWf] = useState(false);
  const [wfRunResult, setWfRunResult] = useState<any>(null);
  const [wfError, setWfError] = useState<string | null>(null);
  const [publishStatus, setPublishStatus] = useState('');

  // DifyHub State
  const [difyTemplates, setDifyTemplates] = useState<DifyHubTemplateMeta[]>([]);
  const [syncedFromGithub, setSyncedFromGithub] = useState(false);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [difyCategory, setDifyCategory] = useState<string>('all');
  const [importingPath, setImportingPath] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);

  // Dify DSL Import / Export Modal State
  const [showDslModal, setShowDslModal] = useState<'import' | 'export' | null>(null);
  const [dslText, setDslText] = useState('');
  const [dslCustomName, setDslCustomName] = useState('');
  const [dslBusy, setDslBusy] = useState(false);
  const [copiedDsl, setCopiedDsl] = useState(false);

  const loadDifyCatalog = async (liveSync = false) => {
    setLoadingCatalog(true);
    try {
      const res = await apiFetch<{
        data: { templates: DifyHubTemplateMeta[]; syncedFromGithub: boolean };
      }>(`/workflows/difyhub/catalog${liveSync ? '?sync=true' : ''}`);
      if (res?.data?.templates) {
        setDifyTemplates(res.data.templates);
        setSyncedFromGithub(Boolean(res.data.syncedFromGithub));
      }
    } catch (err: any) {
      setWfError(err?.message || '获取 difyhub/workflows 模板目录失败');
    } finally {
      setLoadingCatalog(false);
    }
  };

  useEffect(() => {
    void loadDifyCatalog(false);
  }, []);

  const handleValidate = async () => {
    if (!wf) return;
    setIsValidating(true);
    setWfError(null);
    try {
      const res = await onValidateDAG(wf.id);
      setValidationResult(res);
    } catch (err: any) {
      setWfError(err?.message || 'Validation failed');
    } finally {
      setIsValidating(false);
    }
  };

  const handlePublish = async () => {
    if (!wf) return;
    setWfError(null);
    try {
      await onPublishWorkflow(wf.id);
      setPublishStatus(t.publishedNotice);
      setTimeout(() => setPublishStatus(''), 4000);
    } catch (err: any) {
      setWfError(err?.message || 'Publish failed');
    }
  };

  const handleExecuteDAG = async () => {
    if (!wf) return;
    setIsRunningWf(true);
    setWfError(null);
    try {
      if (onRunWorkflow) {
        const runData = await onRunWorkflow(wf.id, { target_cluster: 'cluster-prod-gpu-k8s', kahn_parallel: true });
        setWfRunResult(runData);
      } else {
        onTriggerRun(`Execute workflow DAG ${wf.name}`);
      }
    } catch (err: any) {
      setWfError(err?.message || 'Workflow execution failed');
    } finally {
      setIsRunningWf(false);
    }
  };

  const handleImportDifyHubTemplate = async (tpl: DifyHubTemplateMeta) => {
    setImportingPath(tpl.repo_path);
    setWfError(null);
    setImportNotice(null);
    try {
      const res = await apiFetch<{
        data: { workflow: WorkflowDefinition; validation: any; fetch_source: string };
      }>('/workflows/difyhub/import-template', {
        method: 'POST',
        body: { repo_path: tpl.repo_path, custom_name: language === 'zh' ? tpl.name_zh : tpl.name },
      });
      if (onRefreshWorkflows) await onRefreshWorkflows();
      setSelectedWfId(res.data.workflow.id);
      setValidationResult(res.data.validation);
      setImportNotice(
        `已成功从 difyhub/workflows (${res.data.fetch_source === 'github_raw' ? 'GitHub 实时源' : '本地内置镜像'}) 导入「${res.data.workflow.name}」，包含 ${res.data.workflow.current_draft.nodes.length} 个 DAG 节点。`,
      );
      setViewTab('dag');
    } catch (err: any) {
      setWfError(err?.message || '导入 difyhub/workflows 模板失败');
    } finally {
      setImportingPath(null);
    }
  };

  const handleImportCustomDsl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dslText.trim()) return;
    setDslBusy(true);
    setWfError(null);
    try {
      const res = await apiFetch<{
        data: { workflow: WorkflowDefinition; validation: any };
      }>('/workflows/difyhub/import-dsl', {
        method: 'POST',
        body: { dsl_content: dslText, name: dslCustomName.trim() || undefined },
      });
      if (onRefreshWorkflows) await onRefreshWorkflows();
      setSelectedWfId(res.data.workflow.id);
      setValidationResult(res.data.validation);
      setImportNotice(`已成功解析 Dify DSL 并生成工作流「${res.data.workflow.name}」。`);
      setShowDslModal(null);
      setViewTab('dag');
    } catch (err: any) {
      setWfError(err?.message || '解析 Dify DSL 失败');
    } finally {
      setDslBusy(false);
    }
  };

  const handleOpenExportDsl = async () => {
    if (!wf) return;
    try {
      const res = await apiFetch<{ data: { dsl: string } }>(`/workflows/${encodeURIComponent(wf.id)}/dify-dsl`);
      setDslText(res.data.dsl);
      setShowDslModal('export');
    } catch (err: any) {
      setWfError(err?.message || '导出 Dify DSL 失败');
    }
  };

  const getNodeIcon = (type: string) => {
    switch (type) {
      case 'START':
        return <Play className="w-4 h-4 text-emerald-400" />;
      case 'LLM':
        return <Cpu className="w-4 h-4 text-cyan-400" />;
      case 'TOOL':
        return <Terminal className="w-4 h-4 text-indigo-400" />;
      case 'HUMAN_APPROVAL':
        return <ShieldAlert className="w-4 h-4 text-amber-400" />;
      case 'CONDITION':
        return <GitBranch className="w-4 h-4 text-violet-400" />;
      case 'END':
        return <CheckCircle2 className="w-4 h-4 text-rose-400" />;
      default:
        return <Layers className="w-4 h-4 text-slate-400" />;
    }
  };

  const filteredTemplates =
    difyCategory === 'all' ? difyTemplates : difyTemplates.filter((item) => item.category === difyCategory);

  return (
    <div className="space-y-5">
      {/* Sub-view switcher: Active DAG vs difyhub/workflows Library */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setViewTab('dag')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
              viewTab === 'dag'
                ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                : 'bg-slate-900 border border-slate-800 text-slate-300 hover:border-slate-700'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>工作流 DAG 编排 ({workflows.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setViewTab('difyhub')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
              viewTab === 'difyhub'
                ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                : 'bg-slate-900 border border-slate-800 text-slate-300 hover:border-slate-700'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            <span>DifyHub 模板库 (difyhub/workflows)</span>
            <span className="px-1.5 py-0.2 rounded bg-slate-800 text-[10px] font-mono">
              {difyTemplates.length}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setDslText('');
              setDslCustomName('');
              setShowDslModal('import');
            }}
            className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5 text-cyan-400" />
            <span>导入 Dify DSL (YAML/JSON)</span>
          </button>

          {wf && (
            <button
              type="button"
              onClick={() => void handleOpenExportDsl()}
              className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              <span>导出 Dify DSL (.yml)</span>
            </button>
          )}
        </div>
      </div>

      {importNotice && (
        <div className="p-3 rounded-xl bg-emerald-950/40 border border-emerald-800/70 text-xs text-emerald-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{importNotice}</span>
          </div>
          <button type="button" onClick={() => setImportNotice(null)} className="text-slate-400 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {wfError && (
        <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-800 text-xs text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{wfError}</span>
        </div>
      )}

      {/* TAB 1: DifyHub Community Workflows Repository */}
      {viewTab === 'difyhub' && (
        <div className="space-y-4">
          <div className="p-4 rounded-xl border border-slate-800 bg-slate-900/70 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white">DifyHub 官方社区工作流库</h2>
                <a
                  href="https://github.com/difyhub/workflows"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] font-mono text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1"
                >
                  <span>github.com/difyhub/workflows</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
                {syncedFromGithub && (
                  <span className="px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-800 text-[10px] font-mono text-emerald-300">
                    GitHub Live Synced
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-1">
                直接兼容 Dify DSL (.yml / .dsl) 规范，支持一键拉取转换为本平台可执行的有向无环图 (DAG) 并进行拓扑校验与运行。
              </p>
            </div>

            <button
              type="button"
              disabled={loadingCatalog}
              onClick={() => void loadDifyCatalog(true)}
              className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 hover:bg-slate-800 text-xs text-slate-200 inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingCatalog ? 'animate-spin' : ''}`} />
              <span>{loadingCatalog ? '同步 GitHub 中...' : '同步 GitHub 仓库目录'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 'all', label: '全部模板' },
              { id: 'data-analysis', label: '数据分析 (SQL/图表)' },
              { id: 'image-generation', label: '图像生成 (Flux)' },
              { id: 'text-processing', label: '文本处理 (摘要)' },
              { id: 'vision', label: '视觉理解 (OCR/菜谱)' },
            ].map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setDifyCategory(cat.id)}
                className={`px-3 py-1.5 rounded-lg text-xs border transition cursor-pointer ${
                  difyCategory === cat.id
                    ? 'bg-indigo-600/20 border-indigo-500 text-indigo-200'
                    : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredTemplates.map((tpl) => (
              <div
                key={tpl.id}
                className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 flex flex-col justify-between gap-3 hover:border-indigo-500/60 transition"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-cyan-400">
                        {tpl.category_zh}
                      </span>
                      <h3 className="text-sm font-semibold text-white mt-1.5">
                        {language === 'zh' ? tpl.name_zh : tpl.name}
                      </h3>
                    </div>
                    <a
                      href={tpl.github_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-slate-400 hover:text-indigo-300 inline-flex items-center gap-1 shrink-0"
                    >
                      <FileCode2 className="w-3.5 h-3.5" />
                      <span>源码</span>
                    </a>
                  </div>

                  <p className="text-xs text-slate-400 leading-relaxed">
                    {language === 'zh' ? tpl.description_zh : tpl.description}
                  </p>

                  <div className="text-[10px] font-mono text-slate-500 truncate">{tpl.repo_path}</div>

                  <div className="flex flex-wrap gap-1">
                    {tpl.tags.map((tg) => (
                      <span
                        key={tg}
                        className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-[10px] text-slate-300"
                      >
                        {tg}
                      </span>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={importingPath === tpl.repo_path}
                  onClick={() => void handleImportDifyHubTemplate(tpl)}
                  className="w-full py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{importingPath === tpl.repo_path ? '正在解析 Dify DSL...' : '一键导入并转换为 DAG'}</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 2: Active Workflow DAG Studio */}
      {viewTab === 'dag' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-4 rounded-xl bg-slate-900 border border-slate-800">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-violet-600/30 border border-violet-500/40 flex items-center justify-center text-violet-400">
                <GitBranch className="w-4 h-4" />
              </div>
              <div>
                <div className="text-xs font-semibold text-slate-300">{t.wfTitle}</div>
                <select
                  value={wf?.id || ''}
                  onChange={(e) => {
                    setSelectedWfId(e.target.value);
                    setValidationResult(null);
                    setWfRunResult(null);
                    setWfError(null);
                  }}
                  className="mt-0.5 bg-slate-950 border border-slate-700 rounded px-2.5 py-1 text-xs text-white font-medium focus:outline-none focus:border-indigo-500"
                >
                  {workflows.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.active_version || 'Draft'})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {publishStatus && (
                <span className="text-xs text-emerald-400 font-mono flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {publishStatus}
                </span>
              )}
              <button
                type="button"
                onClick={() => void handleValidate()}
                disabled={isValidating}
                className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium border border-slate-700 flex items-center gap-1.5 transition cursor-pointer"
              >
                <Activity className="w-3.5 h-3.5 text-cyan-400" />
                {isValidating ? '...' : t.btnValidateDAG}
              </button>
              <button
                type="button"
                onClick={() => void handlePublish()}
                className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-indigo-300 text-xs font-medium border border-indigo-700/60 flex items-center gap-1.5 transition cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
                {t.btnPublishWf}
              </button>
              <button
                type="button"
                onClick={() => void handleExecuteDAG()}
                disabled={isRunningWf}
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                {isRunningWf
                  ? language === 'zh'
                    ? '执行 DAG 中...'
                    : 'Running DAG...'
                  : language === 'zh'
                    ? '执行工作流 DAG'
                    : 'Run Workflow DAG'}
              </button>
            </div>
          </div>

          <div className="p-6 rounded-2xl bg-slate-950 border border-slate-800 relative overflow-hidden">
            <div className="flex items-center justify-between mb-4 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-white">{wf?.name || t.wfPipelineTitle}</h3>
                <p className="text-xs text-slate-400">{wf?.description || t.wfPipelineSub}</p>
              </div>
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                {wf?.current_draft.nodes.length || 0} {t.nodesCount} / {wf?.current_draft.edges.length || 0}{' '}
                {t.edgesCount}
              </span>
            </div>

            <div className="flex flex-col md:flex-row items-center justify-between gap-4 py-8 overflow-x-auto">
              {wf?.current_draft.nodes.map((node, index) => {
                const isLast = index === wf.current_draft.nodes.length - 1;
                return (
                  <React.Fragment key={node.id}>
                    <div className="flex-shrink-0 w-52 p-4 rounded-xl bg-slate-900 border border-slate-700/80 hover:border-indigo-500 transition relative">
                      <div className="flex items-center justify-between mb-2">
                        <div className="w-7 h-7 rounded-lg bg-slate-950 flex items-center justify-center border border-slate-800">
                          {getNodeIcon(node.type)}
                        </div>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-950 text-slate-400 border border-slate-800 font-semibold">
                          {node.config?.dify_type ? `${node.type} · ${node.config.dify_type}` : node.type}
                        </span>
                      </div>

                      <div className="text-xs font-bold text-white tracking-tight truncate">{node.name}</div>
                      <div className="text-[10px] text-slate-400 font-mono mt-1 truncate">ID: {node.id}</div>

                      {node.type === 'HUMAN_APPROVAL' && (
                        <div className="mt-2 text-[10px] text-amber-400 bg-amber-950/40 border border-amber-900/60 p-1.5 rounded flex items-center gap-1 font-mono">
                          <span>Gate: SHA Plan Hash</span>
                        </div>
                      )}

                      {node.type === 'TOOL' && (
                        <div className="mt-2 text-[10px] text-indigo-300 bg-indigo-950/40 border border-indigo-900/60 p-1.5 rounded flex items-center gap-1 font-mono truncate">
                          <span>Tool: {node.config.tool_id || 'dify_tool'}</span>
                        </div>
                      )}
                    </div>

                    {!isLast && (
                      <div className="flex-shrink-0 text-slate-600 rotate-90 md:rotate-0 my-2 md:my-0">
                        <ArrowRight className="w-5 h-5 text-indigo-400" />
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>

            {validationResult && (
              <div className="mt-6 p-4 rounded-xl bg-slate-900/90 border border-slate-800 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-200">{t.dagDiagnosticsTitle}</span>
                  <span
                    className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${
                      validationResult.is_valid
                        ? 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                        : 'bg-rose-950 text-rose-400 border border-rose-800'
                    }`}
                  >
                    {validationResult.is_valid ? t.dagValidBadge : t.dagInvalidBadge}
                  </span>
                </div>

                {validationResult.is_valid ? (
                  <div className="space-y-1 text-slate-300">
                    <p className="text-[11px] text-emerald-400">{t.dagValidDesc}</p>
                    <div className="text-[11px] font-mono text-slate-400 mt-2">
                      {t.topologicalLayers}
                      <div className="mt-1 flex flex-wrap gap-2">
                        {validationResult.execution_layers?.map((layer: string[], idx: number) => (
                          <span key={idx} className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-cyan-400">
                            Layer {idx + 1}: [{layer.join(', ')}]
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1 text-rose-400 text-[11px]">
                    {validationResult.errors?.map((err: string, i: number) => (
                      <div key={i} className="flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>{err}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {wfRunResult && (
              <div className="mt-6 p-4 rounded-xl bg-slate-900/90 border border-emerald-800/60 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    <span>{language === 'zh' ? 'DAG 工作流执行完成' : 'DAG Execution Completed'}</span>
                  </div>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800">
                    {wfRunResult.state} • {wfRunResult.id}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-300">
                  Trace: {wfRunResult.trace_id} | Tokens: {wfRunResult.total_tokens ?? 0}
                </div>
                <div className="text-xs text-slate-200 bg-slate-950 border border-slate-800 rounded p-2.5">
                  {wfRunResult.final_output?.summary || wfRunResult.output_result}
                </div>
                {Array.isArray(wfRunResult.steps) && wfRunResult.steps.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {wfRunResult.steps.map((st: any) => (
                      <span
                        key={st.step_id}
                        className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-[11px] font-mono text-cyan-300"
                      >
                        {st.step_name} ({st.state})
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Dify DSL Import / Export Modal */}
      {showDslModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-sm font-semibold text-white">
                {showDslModal === 'import' ? '导入 Dify DSL (YAML / JSON)' : `导出 Dify DSL (${wf?.name})`}
              </h3>
              <button
                type="button"
                onClick={() => setShowDslModal(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {showDslModal === 'import' ? (
              <form onSubmit={(e) => void handleImportCustomDsl(e)} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <input
                    type="text"
                    value={dslCustomName}
                    onChange={(e) => setDslCustomName(e.target.value)}
                    placeholder="工作流名称（留空则自动读取 DSL 中的 app.name）"
                    className="flex-1 px-3 py-2 rounded-lg border border-slate-700 bg-slate-900 text-xs text-white"
                  />
                  <label className="px-3 py-2 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-indigo-300 cursor-pointer">
                    <span>选择本地 .yml / .dsl 文件</span>
                    <input
                      type="file"
                      accept=".yml,.yaml,.dsl,.json"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        void file.text().then((txt) => setDslText(txt));
                      }}
                    />
                  </label>
                </div>

                <textarea
                  rows={12}
                  required
                  value={dslText}
                  onChange={(e) => setDslText(e.target.value)}
                  placeholder="粘贴 Dify workflow.yml / .dsl 内容..."
                  className="w-full p-3 rounded-lg border border-slate-700 bg-slate-900 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
                />

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowDslModal(null)}
                    className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-300"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={dslBusy}
                    className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
                  >
                    {dslBusy ? '解析转换中...' : '解析并创建 DAG 工作流'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-3">
                <textarea
                  rows={14}
                  readOnly
                  value={dslText}
                  className="w-full p-3 rounded-lg border border-slate-800 bg-slate-900 text-xs font-mono text-cyan-300"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(dslText);
                      setCopiedDsl(true);
                      setTimeout(() => setCopiedDsl(false), 1500);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    {copiedDsl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedDsl ? '已复制 DSL' : '复制 Dify DSL'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
