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
  Plus,
  Trash2,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { apiFetch } from '../utils/apiClient';

interface WorkflowStudioViewProps {
  workflows: WorkflowDefinition[];
  tools: ToolDefinition[];
  models: ModelConfig[];
  onCreateWorkflow?: (payload: { name: string; description?: string; nodes: any[]; edges: any[] }) => Promise<{ data: WorkflowDefinition; validation: any } | null>;
  onDeleteWorkflow?: (id: string) => Promise<void>;
  onValidateDAG: (wfId: string) => Promise<any>;
  onPublishWorkflow: (wfId: string) => Promise<void>;
  onRunWorkflow?: (wfId: string, inputParams?: Record<string, any>) => Promise<any>;
  onTriggerRun: (inputQuery?: string) => void;
  onRefreshWorkflows?: () => Promise<void> | void;
}

export const WorkflowStudioView: React.FC<WorkflowStudioViewProps> = ({
  workflows,
  tools,
  models,
  onCreateWorkflow,
  onDeleteWorkflow,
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

  React.useEffect(() => {
    if (!workflows.some((w) => w.id === selectedWfId) && workflows[0]?.id) {
      setSelectedWfId(workflows[0].id);
    }
  }, [workflows, selectedWfId]);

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

  // Custom Multi-Node DAG Builder Modal State
  const [showCreateWfModal, setShowCreateWfModal] = useState(false);
  const [newWfName, setNewWfName] = useState('');
  const [newWfDesc, setNewWfDesc] = useState('');
  const [newWfSteps, setNewWfSteps] = useState<
    Array<{ name: string; type: 'LLM' | 'TOOL' | 'HUMAN_APPROVAL' | 'CONDITION'; targetId: string }>
  >([
    { name: 'AI Diagnostics Step', type: 'LLM', targetId: models[0]?.id || 'fake_fast_model' },
    { name: 'Safety Tool Check', type: 'TOOL', targetId: tools[0]?.id || 'fake_calculator' },
  ]);
  const [creatingWf, setCreatingWf] = useState(false);
  const [deletingWf, setDeletingWf] = useState(false);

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
      setWfError(err?.message || (language === 'zh' ? '获取 difyhub/workflows 模板目录失败' : 'Failed to load difyhub/workflows catalog'));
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
        language === 'zh'
          ? `已成功从 difyhub/workflows (${res.data.fetch_source === 'github_raw' ? 'GitHub 实时源' : '本地内置镜像'}) 导入「${res.data.workflow.name}」，包含 ${res.data.workflow.current_draft.nodes.length} 个 DAG 节点。`
          : `Imported "${res.data.workflow.name}" (${res.data.workflow.current_draft.nodes.length} DAG nodes) from difyhub/workflows (${res.data.fetch_source === 'github_raw' ? 'GitHub Live' : 'Local Mirror'}).`,
      );
      setViewTab('dag');
    } catch (err: any) {
      setWfError(err?.message || (language === 'zh' ? '导入 difyhub/workflows 模板失败' : 'Failed to import difyhub/workflows template'));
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
      setImportNotice(
        language === 'zh'
          ? `已成功解析 Dify DSL 并生成工作流「${res.data.workflow.name}」。`
          : `Parsed Dify DSL and created workflow "${res.data.workflow.name}".`,
      );
      setShowDslModal(null);
      setViewTab('dag');
    } catch (err: any) {
      setWfError(err?.message || (language === 'zh' ? '解析 Dify DSL 失败' : 'Failed to parse Dify DSL'));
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
      setWfError(err?.message || (language === 'zh' ? '导出 Dify DSL 失败' : 'Failed to export Dify DSL'));
    }
  };

  const getNodeIcon = (type: string) => {
    switch (type) {
      case 'START':
        return <Play className="w-4 h-4 text-[#00A971]" />;
      case 'LLM':
        return <Cpu className="w-4 h-4 text-[#3B5F82]" />;
      case 'TOOL':
        return <Terminal className="w-4 h-4 text-[#00875A]" />;
      case 'HUMAN_APPROVAL':
        return <ShieldAlert className="w-4 h-4 text-amber-600" />;
      case 'CONDITION':
        return <GitBranch className="w-4 h-4 text-sky-600" />;
      case 'END':
        return <CheckCircle2 className="w-4 h-4 text-rose-600" />;
      default:
        return <Layers className="w-4 h-4 text-slate-500" />;
    }
  };

  const filteredTemplates =
    difyCategory === 'all' ? difyTemplates : difyTemplates.filter((item) => item.category === difyCategory);

  const handleDownloadDslFile = () => {
    const blob = new Blob([dslText], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${wf?.id || 'workflow'}-dify.yml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const canDeleteWfDraft = Boolean(
    wf &&
      onDeleteWorkflow &&
      !wf.active_version &&
      wf.published_versions.length === 0 &&
      wf.id !== 'wf_cluster_incident_response',
  );

  const handleCreateCustomWf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateWorkflow || !newWfName.trim() || newWfSteps.length === 0) return;
    setCreatingWf(true);
    setWfError(null);
    try {
      const nodes: any[] = [
        { id: 'start_1', name: 'Start', type: 'START', config: {}, position: { x: 40, y: 150 } },
        ...newWfSteps.map((st, idx) => ({
          id: `step_${idx + 1}`,
          name: st.name.trim() || `Step ${idx + 1}`,
          type: st.type,
          config:
            st.type === 'LLM'
              ? { model_id: st.targetId || 'fake_fast_model' }
              : st.type === 'TOOL'
                ? { tool_id: st.targetId || 'fake_calculator' }
                : {},
          position: { x: 220 + idx * 200, y: 150 },
        })),
        {
          id: 'end_1',
          name: 'Output Sink',
          type: 'END',
          config: {},
          position: { x: 240 + newWfSteps.length * 200, y: 150 },
        },
      ];
      const edges = nodes.slice(0, -1).map((n, idx) => ({
        id: `edge_${idx + 1}`,
        source: n.id,
        target: nodes[idx + 1].id,
      }));

      const res = await onCreateWorkflow({
        name: newWfName.trim(),
        description: newWfDesc.trim() || undefined,
        nodes,
        edges,
      });
      if (res?.data?.id) {
        setSelectedWfId(res.data.id);
      }
      if (res?.validation) {
        setValidationResult(res.validation);
      }
      setNewWfName('');
      setNewWfDesc('');
      setShowCreateWfModal(false);
      setViewTab('dag');
      setImportNotice(
        language === 'zh'
          ? `已创建自定义 DAG 工作流「${res?.data?.name || newWfName.trim()}」并通过 Kahn 拓扑校验。`
          : `Created custom DAG workflow "${res?.data?.name || newWfName.trim()}" and validated Kahn layers.`,
      );
    } catch (err: any) {
      setWfError(err?.message || (language === 'zh' ? '创建工作流失败' : 'Failed to create workflow'));
    } finally {
      setCreatingWf(false);
    }
  };

  const handleDeleteWfDraft = async () => {
    if (!wf || !onDeleteWorkflow || !canDeleteWfDraft) return;
    setDeletingWf(true);
    setWfError(null);
    try {
      const remaining = workflows.find((w) => w.id !== wf.id)?.id || '';
      await onDeleteWorkflow(wf.id);
      setSelectedWfId(remaining);
      setValidationResult(null);
      setWfRunResult(null);
      setImportNotice(language === 'zh' ? '已删除工作流草稿' : 'Deleted workflow draft');
    } catch (err: any) {
      setWfError(err?.message || (language === 'zh' ? '删除工作流草稿失败' : 'Failed to delete workflow draft'));
    } finally {
      setDeletingWf(false);
    }
  };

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
                ? 'bg-[#00A971] text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <GitBranch className="w-3.5 h-3.5" />
            <span>{language === 'zh' ? `工作流 DAG 编排 (${workflows.length})` : `Workflow DAG Studio (${workflows.length})`}</span>
          </button>

          <button
            type="button"
            onClick={() => setViewTab('difyhub')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
              viewTab === 'difyhub'
                ? 'bg-[#00A971] text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Sparkles className={`w-3.5 h-3.5 ${viewTab === 'difyhub' ? 'text-white' : 'text-amber-500'}`} />
            <span>{language === 'zh' ? 'DifyHub 模板库 (difyhub/workflows)' : 'DifyHub Templates (difyhub/workflows)'}</span>
            <span className={`px-1.5 py-0.2 rounded text-[10px] font-mono ${viewTab === 'difyhub' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'}`}>
              {difyTemplates.length}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onCreateWorkflow && (
            <button
              type="button"
              onClick={() => setShowCreateWfModal(true)}
              className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{language === 'zh' ? '新建 DAG 工作流' : 'New DAG Workflow'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setDslText('');
              setDslCustomName('');
              setShowDslModal('import');
            }}
            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5 text-[#3B5F82]" />
            <span>{language === 'zh' ? '导入 Dify DSL (YAML/JSON)' : 'Import Dify DSL (YAML/JSON)'}</span>
          </button>

          {wf && (
            <button
              type="button"
              onClick={() => void handleOpenExportDsl()}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[#00A971]" />
              <span>{language === 'zh' ? '导出 Dify DSL (.yml)' : 'Export Dify DSL (.yml)'}</span>
            </button>
          )}
        </div>
      </div>

      {importNotice && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-[#00875A] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#00A971] shrink-0" />
            <span>{importNotice}</span>
          </div>
          <button type="button" onClick={() => setImportNotice(null)} className="text-slate-400 hover:text-slate-800">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {wfError && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{wfError}</span>
        </div>
      )}

      {/* TAB 1: DifyHub Community Workflows Repository */}
      {viewTab === 'difyhub' && (
        <div className="space-y-4">
          <div className="p-4 rounded-xl border border-slate-200 bg-white flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  {language === 'zh' ? 'DifyHub 官方社区工作流库' : 'DifyHub Community Workflows'}
                </h2>
                <a
                  href="https://github.com/difyhub/workflows"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] font-mono text-[#00875A] hover:text-[#00A971] inline-flex items-center gap-1"
                >
                  <span>github.com/difyhub/workflows</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
                {syncedFromGithub && (
                  <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-mono text-[#00875A]">
                    GitHub Live Synced
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-600 mt-1">
                {language === 'zh'
                  ? '直接兼容 Dify DSL (.yml / .dsl) 规范，支持一键拉取转换为本平台可执行的有向无环图 (DAG) 并进行拓扑校验与运行。'
                  : 'Directly compatible with Dify DSL (.yml / .dsl) specs; one-click convert into an executable DAG with topological validation.'}
              </p>
            </div>

            <button
              type="button"
              disabled={loadingCatalog}
              onClick={() => void loadDifyCatalog(true)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingCatalog ? 'animate-spin' : ''}`} />
              <span>
                {loadingCatalog
                  ? language === 'zh'
                    ? '同步 GitHub 中...'
                    : 'Syncing GitHub...'
                  : language === 'zh'
                    ? '同步 GitHub 仓库目录'
                    : 'Sync GitHub Catalog'}
              </span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 'all', label: language === 'zh' ? '全部模板' : 'All Templates' },
              { id: 'data-analysis', label: language === 'zh' ? '数据分析 (SQL/图表)' : 'Data Analysis (SQL/Charts)' },
              { id: 'image-generation', label: language === 'zh' ? '图像生成 (Flux)' : 'Image Generation (Flux)' },
              { id: 'text-processing', label: language === 'zh' ? '文本处理 (摘要)' : 'Text Processing (Summary)' },
              { id: 'vision', label: language === 'zh' ? '视觉理解 (OCR/菜谱)' : 'Vision (OCR/Visual)' },
            ].map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setDifyCategory(cat.id)}
                className={`px-3 py-1.5 rounded-lg text-xs border transition cursor-pointer ${
                  difyCategory === cat.id
                    ? 'bg-emerald-50 border-[#00A971] text-[#00875A] font-medium'
                    : 'bg-white border-slate-200 text-slate-600 hover:text-slate-900'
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
                className="p-4 rounded-xl border border-slate-200 bg-white flex flex-col justify-between gap-3 hover:border-[#00A971] transition"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#3B5F82]">
                        {language === 'zh' ? tpl.category_zh : tpl.category}
                      </span>
                      <h3 className="text-sm font-semibold text-slate-900 mt-1.5">
                        {language === 'zh' ? tpl.name_zh : tpl.name}
                      </h3>
                    </div>
                    <a
                      href={tpl.github_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-slate-500 hover:text-[#00875A] inline-flex items-center gap-1 shrink-0"
                    >
                      <FileCode2 className="w-3.5 h-3.5" />
                      <span>{language === 'zh' ? '外部链接' : 'Source'}</span>
                    </a>
                  </div>

                  <p className="text-xs text-slate-600 leading-relaxed">
                    {language === 'zh' ? tpl.description_zh : tpl.description}
                  </p>

                  <div className="text-[10px] font-mono text-slate-400 truncate">{tpl.repo_path}</div>

                  <div className="flex flex-wrap gap-1">
                    {tpl.tags.map((tg) => (
                      <span
                        key={tg}
                        className="px-1.5 py-0.5 rounded bg-slate-50 border border-slate-200 text-[10px] text-slate-600"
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
                  className="w-full py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {importingPath === tpl.repo_path
                      ? language === 'zh'
                        ? '正在解析 Dify DSL...'
                        : 'Parsing Dify DSL...'
                      : language === 'zh'
                        ? '一键导入并转换为 DAG'
                        : 'Import & Convert to DAG'}
                  </span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 2: Active Workflow DAG Studio */}
      {viewTab === 'dag' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-4 rounded-xl bg-white border border-slate-200 shadow-2xs">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center text-[#00A971]">
                <GitBranch className="w-4 h-4" />
              </div>
              <div>
                <div className="text-xs font-semibold text-slate-700">{t.wfTitle}</div>
                <select
                  value={wf?.id || ''}
                  onChange={(e) => {
                    setSelectedWfId(e.target.value);
                    setValidationResult(null);
                    setWfRunResult(null);
                    setWfError(null);
                  }}
                  className="mt-0.5 bg-slate-50 border border-slate-200 rounded px-2.5 py-1 text-xs text-slate-900 font-medium focus:outline-none focus:border-[#00A971]"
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
                <span className="text-xs text-[#00875A] font-mono flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {publishStatus}
                </span>
              )}
              <button
                type="button"
                onClick={() => void handleValidate()}
                disabled={isValidating}
                className="px-3.5 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium border border-slate-200 flex items-center gap-1.5 transition cursor-pointer"
              >
                <Activity className="w-3.5 h-3.5 text-[#3B5F82]" />
                {isValidating ? '...' : t.btnValidateDAG}
              </button>
              <button
                type="button"
                onClick={() => void handlePublish()}
                className="px-3.5 py-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00875A] text-xs font-medium border border-emerald-200 flex items-center gap-1.5 transition cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
                {t.btnPublishWf}
              </button>
              <button
                type="button"
                onClick={() => void handleExecuteDAG()}
                disabled={isRunningWf}
                className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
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
              {canDeleteWfDraft && (
                <button
                  type="button"
                  onClick={() => void handleDeleteWfDraft()}
                  disabled={deletingWf}
                  className="px-3 py-2 rounded-lg bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{deletingWf ? '...' : language === 'zh' ? '删除草稿' : 'Delete Draft'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="p-6 rounded-2xl bg-white border border-slate-200 shadow-2xs relative overflow-hidden">
            <div className="flex items-center justify-between mb-4 border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">{wf?.name || t.wfPipelineTitle}</h3>
                <p className="text-xs text-slate-500">{wf?.description || t.wfPipelineSub}</p>
              </div>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                {wf?.current_draft.nodes.length || 0} {t.nodesCount} / {wf?.current_draft.edges.length || 0}{' '}
                {t.edgesCount}
              </span>
            </div>

            <div className="flex flex-col md:flex-row items-center justify-between gap-4 py-8 overflow-x-auto">
              {wf?.current_draft.nodes.map((node, index) => {
                const isLast = index === wf.current_draft.nodes.length - 1;
                return (
                  <React.Fragment key={node.id}>
                    <div className="flex-shrink-0 w-52 p-4 rounded-xl bg-slate-50 border border-slate-200 hover:border-[#00A971] transition relative">
                      <div className="flex items-center justify-between mb-2">
                        <div className="w-7 h-7 rounded-lg bg-white flex items-center justify-center border border-slate-200">
                          {getNodeIcon(node.type)}
                        </div>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white text-slate-600 border border-slate-200 font-semibold">
                          {node.config?.dify_type ? `${node.type} · ${node.config.dify_type}` : node.type}
                        </span>
                      </div>

                      <div className="text-xs font-bold text-slate-900 tracking-tight truncate">{node.name}</div>
                      <div className="text-[10px] text-slate-500 font-mono mt-1 truncate">ID: {node.id}</div>

                      {node.type === 'HUMAN_APPROVAL' && (
                        <div className="mt-2 text-[10px] text-amber-800 bg-amber-50 border border-amber-200 p-1.5 rounded flex items-center gap-1 font-mono">
                          <span>Gate: SHA Plan Hash</span>
                        </div>
                      )}

                      {node.type === 'TOOL' && (
                        <div className="mt-2 text-[10px] text-[#00875A] bg-emerald-50 border border-emerald-200 p-1.5 rounded flex items-center gap-1 font-mono truncate">
                          <span>Tool: {node.config.tool_id || 'dify_tool'}</span>
                        </div>
                      )}
                    </div>

                    {!isLast && (
                      <div className="flex-shrink-0 text-slate-400 rotate-90 md:rotate-0 my-2 md:my-0">
                        <ArrowRight className="w-5 h-5 text-[#00A971]" />
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>

            {validationResult && (
              <div className="mt-6 p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900">{t.dagDiagnosticsTitle}</span>
                  <span
                    className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${
                      validationResult.is_valid
                        ? 'bg-emerald-50 text-[#00875A] border border-emerald-200'
                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                    }`}
                  >
                    {validationResult.is_valid ? t.dagValidBadge : t.dagInvalidBadge}
                  </span>
                </div>

                {validationResult.is_valid ? (
                  <div className="space-y-1 text-slate-700">
                    <p className="text-[11px] text-[#00875A]">{t.dagValidDesc}</p>
                    <div className="text-[11px] font-mono text-slate-500 mt-2">
                      {t.topologicalLayers}
                      <div className="mt-1 flex flex-wrap gap-2">
                        {validationResult.execution_layers?.map((layer: string[], idx: number) => (
                          <span key={idx} className="px-2 py-1 rounded bg-white border border-slate-200 text-[#3B5F82]">
                            Layer {idx + 1}: [{layer.join(', ')}]
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1 text-rose-700 text-[11px]">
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
              <div className="mt-6 p-4 rounded-xl bg-emerald-50/50 border border-emerald-200 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-semibold text-slate-900">
                    <CheckCircle2 className="w-4 h-4 text-[#00A971]" />
                    <span>{language === 'zh' ? 'DAG 工作流执行完成' : 'DAG Execution Completed'}</span>
                  </div>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200">
                    {wfRunResult.state} • {wfRunResult.id}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-600">
                  Trace: {wfRunResult.trace_id} | Tokens: {wfRunResult.total_tokens ?? 0}
                </div>
                <div className="text-xs text-slate-800 bg-white border border-slate-200 rounded p-2.5">
                  {wfRunResult.final_output?.summary || wfRunResult.output_result}
                </div>
                {Array.isArray(wfRunResult.steps) && wfRunResult.steps.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {wfRunResult.steps.map((st: any) => (
                      <span
                        key={st.step_id}
                        className="px-2 py-1 rounded bg-white border border-slate-200 text-[11px] font-mono text-[#3B5F82]"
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
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white shadow-2xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">
                {showDslModal === 'import'
                  ? language === 'zh'
                    ? '导入 Dify DSL (YAML / JSON)'
                    : 'Import Dify DSL (YAML / JSON)'
                  : language === 'zh'
                    ? `导出 Dify DSL (${wf?.name})`
                    : `Export Dify DSL (${wf?.name})`}
              </h3>
              <button
                type="button"
                onClick={() => setShowDslModal(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-900 hover:bg-slate-100"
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
                    placeholder={
                      language === 'zh'
                        ? '工作流名称（留空则自动读取 DSL 中的 app.name）'
                        : 'Workflow name (defaults to app.name from DSL)'
                    }
                    className="flex-1 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 focus:outline-none focus:border-[#00A971]"
                  />
                  <label className="px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-[#00875A] cursor-pointer">
                    <span>{language === 'zh' ? '选择本地 .yml / .dsl 文件' : 'Choose Local .yml / .dsl File'}</span>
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
                  rows={8}
                  required
                  value={dslText}
                  onChange={(e) => setDslText(e.target.value)}
                  placeholder={
                    language === 'zh'
                      ? '粘贴或上传 Dify workflow.yml / .dsl 文件内容以解析 DAG 拓扑...'
                      : 'Paste or upload Dify workflow.yml / .dsl content to parse DAG topology...'
                  }
                  className="w-full p-3 rounded-lg border border-slate-200 bg-slate-50 text-xs font-mono text-slate-800 focus:outline-none focus:bg-white focus:border-[#00A971]"
                />

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowDslModal(null)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-600"
                  >
                    {language === 'zh' ? '取消' : 'Cancel'}
                  </button>
                  <button
                    type="submit"
                    disabled={dslBusy}
                    className="px-4 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold"
                  >
                    {dslBusy
                      ? language === 'zh'
                        ? '解析转换中...'
                        : 'Parsing...'
                      : language === 'zh'
                        ? '解析并创建 DAG 工作流'
                        : 'Parse & Create DAG Workflow'}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2 text-xs">
                  <div className="font-semibold text-slate-900">
                    {language === 'zh' ? '已生成标准 Dify DSL 导出归档 (.yml)' : 'Standard Dify DSL Export Ready (.yml)'}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-[11px]">
                    <div className="p-2 rounded bg-white border border-slate-200">
                      <span className="text-slate-500 block">{language === 'zh' ? '工作流名称' : 'Workflow'}</span>
                      <span className="text-slate-900 font-semibold">{wf?.name}</span>
                    </div>
                    <div className="p-2 rounded bg-white border border-slate-200">
                      <span className="text-slate-500 block">{language === 'zh' ? 'DAG 节点 / 连线' : 'Nodes / Edges'}</span>
                      <span className="text-[#00875A] font-semibold">
                        {wf?.current_draft.nodes.length || 0} / {wf?.current_draft.edges.length || 0}
                      </span>
                    </div>
                    <div className="p-2 rounded bg-white border border-slate-200">
                      <span className="text-slate-500 block">{language === 'zh' ? '载荷大小' : 'Payload Size'}</span>
                      <span className="text-slate-900 font-semibold">{dslText.length} bytes</span>
                    </div>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(dslText);
                      setCopiedDsl(true);
                      setTimeout(() => setCopiedDsl(false), 1500);
                    }}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    {copiedDsl ? <Check className="w-3.5 h-3.5 text-[#00A971]" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedDsl ? (language === 'zh' ? '已复制 DSL' : 'Copied DSL') : language === 'zh' ? '复制到剪贴板' : 'Copy to Clipboard'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadDslFile}
                    className="px-3.5 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{language === 'zh' ? '下载 Dify DSL (.yml)' : 'Download Dify DSL (.yml)'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {showCreateWfModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateCustomWf}
            className="w-full max-w-xl rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden text-xs"
          >
            <div className="px-5 py-3.5 bg-[#3F6388] text-white flex items-center justify-between">
              <div className="font-semibold flex items-center gap-2">
                <GitBranch className="w-4 h-4 text-emerald-300" />
                <span>{language === 'zh' ? '自定义多节点 DAG 编排构建器' : 'Custom Multi-Node DAG Builder'}</span>
              </div>
              <button type="button" onClick={() => setShowCreateWfModal(false)} className="text-white/80 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 max-h-[75vh] overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">{language === 'zh' ? '工作流名称 *' : 'Workflow Name *'}</label>
                  <input
                    type="text"
                    required
                    value={newWfName}
                    onChange={(e) => setNewWfName(e.target.value)}
                    placeholder={language === 'zh' ? '例如：裸机健康巡检流水线' : 'e.g. BMH Audit Pipeline'}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">{language === 'zh' ? '描述' : 'Description'}</label>
                  <input
                    type="text"
                    value={newWfDesc}
                    onChange={(e) => setNewWfDesc(e.target.value)}
                    placeholder={language === 'zh' ? 'START -> 节点步骤 -> END' : 'START -> Custom Steps -> END'}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-slate-900"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">
                    {language === 'zh' ? `拓扑中间节点 (${newWfSteps.length} 步: START → Steps → END)` : `DAG Pipeline Steps (${newWfSteps.length}: START → Steps → END)`}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setNewWfSteps((prev) => [
                        ...prev,
                        { name: `Step ${prev.length + 1}`, type: 'TOOL', targetId: tools[0]?.id || 'fake_calculator' },
                      ])
                    }
                    className="px-2.5 py-1 rounded border border-emerald-200 bg-emerald-50 text-[#00875A] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{language === 'zh' ? '添加节点' : 'Add Step'}</span>
                  </button>
                </div>

                {newWfSteps.map((st, idx) => (
                  <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-2.5 rounded-lg border border-slate-200 bg-slate-50 items-center">
                    <span className="sm:col-span-1 font-mono text-[11px] text-slate-500">#{idx + 1}</span>
                    <input
                      type="text"
                      required
                      value={st.name}
                      onChange={(e) =>
                        setNewWfSteps((prev) => prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row)))
                      }
                      className="sm:col-span-5 px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-900"
                    />
                    <select
                      value={st.type}
                      onChange={(e) =>
                        setNewWfSteps((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, type: e.target.value as any } : row)),
                        )
                      }
                      className="sm:col-span-3 px-2 py-1 rounded border border-slate-300 bg-white text-slate-900 font-mono"
                    >
                      <option value="LLM">LLM</option>
                      <option value="TOOL">TOOL</option>
                      <option value="HUMAN_APPROVAL">HUMAN_APPROVAL</option>
                      <option value="CONDITION">CONDITION</option>
                    </select>
                    <select
                      value={st.targetId}
                      onChange={(e) =>
                        setNewWfSteps((prev) => prev.map((row, i) => (i === idx ? { ...row, targetId: e.target.value } : row)))
                      }
                      disabled={st.type !== 'LLM' && st.type !== 'TOOL'}
                      className="sm:col-span-2 px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 font-mono disabled:opacity-50"
                    >
                      {st.type === 'LLM'
                        ? (models.length > 0 ? models : [{ id: 'fake_fast_model', name: 'fake_fast_model' }]).map((m) => (
                            <option key={m.id} value={m.id}>{m.id}</option>
                          ))
                        : (tools.length > 0 ? tools : [{ id: 'fake_calculator', name: 'fake_calculator' }]).map((tl) => (
                            <option key={tl.id} value={tl.id}>{tl.id}</option>
                          ))}
                    </select>
                    <button
                      type="button"
                      disabled={newWfSteps.length <= 1}
                      onClick={() => setNewWfSteps((prev) => prev.filter((_, i) => i !== idx))}
                      className="sm:col-span-1 p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                      aria-label="Remove step"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateWfModal(false)}
                className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-medium cursor-pointer"
              >
                {language === 'zh' ? '取消' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={creatingWf}
                className="px-4 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {creatingWf ? (language === 'zh' ? '创建校验中…' : 'Creating…') : (language === 'zh' ? '创建并校验 DAG' : 'Create & Validate DAG')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
