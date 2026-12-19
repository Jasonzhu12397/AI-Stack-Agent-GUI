import React, { useRef, useState } from 'react';
import {
  Send,
  Square,
  X,
  FileText,
  BookOpen,
  Sparkles,
  Plug,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import {
  ExecutionTargetInfo,
  KnowledgeCollection,
  KnowledgeReference,
} from '../../contracts/chat';
import { ModelConfig, ProjectInfo, ToolDefinition } from '../../contracts/types';
import { AttachmentPicker } from './AttachmentPicker';
import { ContextSelector } from './ContextSelector';
import { SkillItem, SkillPicker } from './SkillPicker';
import { PluginPicker, PublicOAuthProviderSummary } from './PluginPicker';
import { apiFetch } from '../../utils/apiClient';
import { useLanguage } from '../../context/LanguageContext';

export interface DraftAttachment {
  localId: string;
  file_id?: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  status: 'uploading' | 'ready' | 'failed';
  errorMessage?: string;
  retryFile?: File;
}

interface ComposerProps {
  draft: string;
  onChangeDraft: (text: string) => void;
  attachments: DraftAttachment[];
  onChangeAttachments: React.Dispatch<React.SetStateAction<DraftAttachment[]>>;
  knowledgeRefs: KnowledgeReference[];
  onToggleKnowledgeRef: (ref: KnowledgeReference) => void;
  collections: KnowledgeCollection[];
  executionTargets: ExecutionTargetInfo[];
  activeTargetId: string;
  onSelectTarget: (id: string) => void;
  projects: ProjectInfo[];
  activeProjectId: string;
  onSelectProject: (id: string) => void;
  skills: SkillItem[];
  selectedSkillIds: string[];
  onToggleSkill: (id: string) => void;
  tools: ToolDefinition[];
  selectedToolIds: string[];
  oauthProviders?: PublicOAuthProviderSummary[];
  onToggleTool: (id: string) => void;
  onEnableTool?: (id: string) => void;
  onStartPluginOAuth?: (pluginId: string) => void;
  models: ModelConfig[];
  selectedModelId: string;
  onSelectModel: (id: string) => void;
  executionMode: 'auto' | 'fast' | 'balanced' | 'deep';
  onSelectExecutionMode: (mode: 'auto' | 'fast' | 'balanced' | 'deep') => void;
  isSubmitting: boolean;
  activeRunId?: string | null;
  onSend: () => void;
  onStopRun: (runId: string) => void;
  onOpenCapabilitiesManager: () => void;
  onKnowledgeDocCreated?: () => void;
  showInfrastructureControls?: boolean;
}

export const Composer: React.FC<ComposerProps> = ({
  draft,
  onChangeDraft,
  attachments,
  onChangeAttachments,
  knowledgeRefs,
  onToggleKnowledgeRef,
  collections,
  executionTargets,
  activeTargetId,
  onSelectTarget,
  projects,
  activeProjectId,
  onSelectProject,
  skills,
  selectedSkillIds,
  onToggleSkill,
  tools,
  selectedToolIds,
  oauthProviders = [],
  onToggleTool,
  onEnableTool,
  onStartPluginOAuth,
  models,
  selectedModelId,
  onSelectModel,
  executionMode,
  onSelectExecutionMode,
  isSubmitting,
  activeRunId,
  onSend,
  onStopRun,
  onOpenCapabilitiesManager,
  onKnowledgeDocCreated,
  showInfrastructureControls = true,
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [pluginPickerOpen, setPluginPickerOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [authorModalOpen, setAuthorModalOpen] = useState(false);
  const [authorCollectionId, setAuthorCollectionId] = useState('');
  const [authorTitle, setAuthorTitle] = useState('');
  const [authorTags, setAuthorTags] = useState('runbook,ops');
  const [authorContent, setAuthorContent] = useState('');
  const [authorSubmitting, setAuthorSubmitting] = useState(false);
  const [authorError, setAuthorError] = useState<string | null>(null);

  const handlePublishAuthoredDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authorTitle.trim() || !authorContent.trim()) return;
    setAuthorSubmitting(true);
    setAuthorError(null);
    try {
      const res = await apiFetch<{ data: { collection: KnowledgeCollection; document: KnowledgeCollection['documents'][number] } }>('/knowledge/documents', {
        method: 'POST',
        body: {
          collection_id: authorCollectionId || collections[0]?.id,
          title: authorTitle.trim(),
          tags: authorTags,
          content: authorContent.trim(),
        },
      });
      if (res?.data?.document && res?.data?.collection) {
        onToggleKnowledgeRef({
          collection_id: res.data.collection.id,
          document_id: res.data.document.id,
          title: res.data.document.title,
          source_uri: res.data.document.source_uri,
          snippet: res.data.document.excerpt,
        });
        onKnowledgeDocCreated?.();
        setAuthorTitle('');
        setAuthorContent('');
        setAuthorModalOpen(false);
      }
    } catch (err: any) {
      setAuthorError(err?.message || (isZh ? '发布资料失败' : 'Failed to publish document'));
    } finally {
      setAuthorSubmitting(false);
    }
  };

  const uploadSingleFile = async (file: File, existingLocalId?: string) => {
    const localId = existingLocalId || `up_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const placeholder: DraftAttachment = {
      localId,
      name: file.name,
      mime_type: file.type || 'application/octet-stream',
      size_bytes: file.size,
      status: 'uploading',
      retryFile: file,
    };

    onChangeAttachments((prev) => {
      const idx = prev.findIndex((p) => p.localId === localId);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = placeholder;
        return copy;
      }
      return [...prev, placeholder];
    });

    try {
      const contentBase64 = await readFileAsBase64(file);
      const res = await apiFetch<{ file_id: string; data: any }>('/files', {
        method: 'POST',
        body: {
          name: file.name,
          mime_type: file.type || 'text/plain',
          content_base64: contentBase64,
          project_id: activeProjectId,
        },
      });
      onChangeAttachments((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? {
                ...item,
                file_id: res.file_id,
                status: 'ready',
                errorMessage: undefined,
              }
            : item,
        ),
      );
    } catch (err: any) {
      onChangeAttachments((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? {
                ...item,
                status: 'failed',
                errorMessage: err?.message || (isZh ? '上传失败' : 'Upload failed'),
              }
            : item,
        ),
      );
    }
  };

  const handleFilesSelected = (fileList: FileList | null) => {
    if (!fileList) return;
    Array.from(fileList).forEach((f) => void uploadSingleFile(f));
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      handleFilesSelected(files);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!isSubmitting && !activeRunId && draft.trim()) {
        onSend();
      }
    }
  };

  const hasUploading = attachments.some((a) => a.status === 'uploading');
  const canSend = Boolean(draft.trim()) && !isSubmitting && !activeRunId && !hasUploading;

  return (
    <div
      className={`shrink-0 border-t border-slate-200 bg-white px-4 sm:px-8 py-3 transition-colors ${
        dragOver ? 'ring-2 ring-[#2563EB]/60 bg-blue-50/40' : ''
      }`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        handleFilesSelected(e.dataTransfer?.files || null);
      }}
    >
      <div className="max-w-4xl mx-auto">
        <div className="rounded-2xl border border-slate-300 bg-white focus-within:border-[#2563EB] shadow-2xs transition-colors p-3 space-y-2.5">
          {/* Active Context Tags (Attachments, Knowledge Refs, Skills, Plugins) */}
          {(attachments.length > 0 ||
            knowledgeRefs.length > 0 ||
            selectedSkillIds.length > 0 ||
            selectedToolIds.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {attachments.map((att) => (
                <div
                  key={att.localId}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border ${
                    att.status === 'failed'
                      ? 'border-rose-200 bg-rose-50 text-rose-700'
                      : 'border-slate-200 bg-slate-50 text-slate-700'
                  }`}
                >
                  {att.status === 'failed' ? (
                    <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                  ) : (
                    <FileText className="w-3.5 h-3.5 text-[#3B5F82] shrink-0" />
                  )}
                  <span className="truncate max-w-[140px]">{att.name}</span>
                  {att.status === 'uploading' && (
                    <span className="text-[11px] text-[#3B5F82]">{isZh ? '上传中…' : 'Uploading…'}</span>
                  )}
                  {att.status === 'failed' && att.retryFile && (
                    <button
                      type="button"
                      onClick={() => void uploadSingleFile(att.retryFile!, att.localId)}
                      title={att.errorMessage}
                      className="inline-flex items-center gap-0.5 text-[11px] text-rose-600 hover:text-rose-800 underline"
                    >
                      <RefreshCw className="w-3 h-3" />
                      {isZh ? '重试' : 'Retry'}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={isZh ? `移除附件 ${att.name}` : `Remove attachment ${att.name}`}
                    onClick={() =>
                      onChangeAttachments((prev) => prev.filter((item) => item.localId !== att.localId))
                    }
                    className="text-slate-400 hover:text-slate-800"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}

              {knowledgeRefs.map((kref) => (
                <div
                  key={kref.document_id}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-sky-200 bg-sky-50 text-sky-800"
                >
                  <BookOpen className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                  <span className="truncate max-w-[160px]">{kref.title}</span>
                  <button
                    type="button"
                    aria-label={isZh ? `移除资料引用 ${kref.title}` : `Remove reference ${kref.title}`}
                    onClick={() => onToggleKnowledgeRef(kref)}
                    className="text-sky-600 hover:text-sky-900"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}

              {selectedSkillIds.map((sid) => {
                const s = skills.find((item) => item.id === sid);
                return (
                  <div
                    key={sid}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-100 text-slate-800"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#3B5F82] shrink-0" />
                    <span>{s?.name || sid}</span>
                    <button
                      type="button"
                      aria-label={isZh ? `移除技能 ${s?.name || sid}` : `Remove skill ${s?.name || sid}`}
                      onClick={() => onToggleSkill(sid)}
                      className="text-slate-500 hover:text-slate-900"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}

              {selectedToolIds.map((tid) => {
                const t = tools.find((item) => item.id === tid);
                return (
                  <div
                    key={tid}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-blue-200 bg-blue-50 text-[#1D4ED8]"
                  >
                    <Plug className="w-3.5 h-3.5 text-[#2563EB] shrink-0" />
                    <span>{t?.name || tid}</span>
                    <button
                      type="button"
                      aria-label={isZh ? `移除插件 ${t?.name || tid}` : `Remove plugin ${t?.name || tid}`}
                      onClick={() => onToggleTool(tid)}
                      className="text-blue-700 hover:text-blue-900"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Textarea */}
          <textarea
            value={draft}
            onChange={(e) => onChangeDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            rows={2}
            placeholder={
              activeTargetId === 'external-ai'
                ? isZh
                  ? '向你的 Personal Agent 下达编程、架构设计、文档解读或协作指令… (Enter 发送，Shift+Enter 换行)'
                  : 'Ask your Personal Agent anything: coding, design, analysis, or delegation… (Enter to send, Shift+Enter for newline)'
                : isZh
                  ? '向 Personal Agent 委派问题分析，或调度 EPH / Target-Agent 集群与工作流… (Enter 发送，Shift+Enter 换行)'
                  : 'Ask your Personal Agent or dispatch EPH / Target-Agent & workflow execution… (Enter to send, Shift+Enter for newline)'
            }
            className="w-full resize-none bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none leading-relaxed max-h-40"
          />

          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              handleFilesSelected(e.target.files);
              e.target.value = '';
            }}
          />

          {/* Bottom Control Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-200">
            <div className="flex flex-wrap items-center gap-1.5">
              <AttachmentPicker
                collections={collections}
                selectedKnowledgeRefs={knowledgeRefs}
                onTriggerFileUpload={() => fileInputRef.current?.click()}
                onToggleKnowledgeRef={onToggleKnowledgeRef}
                onOpenSkillPicker={() => {
                  setPluginPickerOpen(false);
                  setSkillPickerOpen(true);
                }}
                onOpenPluginPicker={() => {
                  setSkillPickerOpen(false);
                  setPluginPickerOpen(true);
                }}
                onInsertPlanTemplate={() =>
                  onChangeDraft(
                    isZh
                      ? `${draft ? `${draft}\n\n` : ''}目标：\n- 验证环境：${activeTargetId}\n- 预期步骤：1) 检查健康与 chronyd 同步 2) 校验 CNI / 服务策略 3) 输出诊断报告`
                      : `${draft ? `${draft}\n\n` : ''}Goal:\n- Target environment: ${activeTargetId}\n- Planned steps: 1) Check health & chronyd sync 2) Validate CNI / service policies 3) Output diagnostic report`,
                  )
                }
                onOpenAuthorDocModal={() => {
                  setAuthorError(null);
                  setAuthorCollectionId(collections[0]?.id || '');
                  setAuthorModalOpen(true);
                }}
              />

              {showInfrastructureControls && (
                <ContextSelector
                  executionTargets={executionTargets}
                  activeTargetId={activeTargetId}
                  onSelectTarget={onSelectTarget}
                  projects={projects}
                  activeProjectId={activeProjectId}
                  onSelectProject={onSelectProject}
                />
              )}

              <SkillPicker
                skills={skills}
                selectedSkillIds={selectedSkillIds}
                open={skillPickerOpen}
                onOpenChange={(v) => {
                  setSkillPickerOpen(v);
                  if (v) setPluginPickerOpen(false);
                }}
                onToggleSkill={onToggleSkill}
                onOpenCapabilitiesManager={onOpenCapabilitiesManager}
              />

              <PluginPicker
                tools={tools}
                selectedToolIds={selectedToolIds}
                oauthProviders={oauthProviders}
                open={pluginPickerOpen}
                onOpenChange={(v) => {
                  setPluginPickerOpen(v);
                  if (v) setSkillPickerOpen(false);
                }}
                onToggleTool={onToggleTool}
                onAuthorizeOrEnableTool={onEnableTool}
                onStartPluginOAuth={onStartPluginOAuth}
                onOpenCapabilitiesManager={onOpenCapabilitiesManager}
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {/* Auto / Multi-Provider Models (OpenAI, Qwen, Doubao, DeepSeek, Gemini) */}
              <select
                aria-label={isZh ? '选择模型与推理档位' : 'Select model & reasoning tier'}
                value={executionMode === 'deep' && selectedModelId === 'auto' ? 'deep::auto' : `${selectedModelId === 'auto' ? 'auto' : executionMode}::${selectedModelId || 'auto'}`}
                onChange={(e) => {
                  const [modePart, modelPart] = e.target.value.split('::');
                  onSelectExecutionMode((modePart as any) || 'auto');
                  onSelectModel(modelPart || 'auto');
                }}
                className="h-8 max-w-[220px] px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-700 focus:outline-none focus:border-[#2563EB] truncate"
              >
                <option value="auto::auto">{isZh ? 'Auto (智能自动路由)' : 'Auto (Smart Routing)'}</option>
                <option value="deep::auto">{isZh ? 'Auto · 深度推理档位' : 'Auto · Deep Reasoning'}</option>
                {(
                  [
                    { key: 'OPENAI', label: 'OpenAI' },
                    { key: 'QWEN', label: isZh ? '通义千问 (Qwen)' : 'Alibaba Qwen' },
                    { key: 'DOUBAO', label: isZh ? '字节豆包 (Doubao)' : 'ByteDance Doubao' },
                    { key: 'DEEPSEEK', label: 'DeepSeek' },
                    { key: 'GOOGLE_GEMINI', label: 'Google Gemini' },
                    { key: 'OLLAMA', label: isZh ? '本地 Ollama (CPU)' : 'Local Ollama (CPU)' },
                    { key: 'VLLM', label: isZh ? '本地 vLLM (GPU)' : 'Local vLLM (GPU)' },
                  ] as const
                ).map((group) => {
                  const items = models.filter((m) => m.provider === group.key && m.configured && m.is_active);
                  if (items.length === 0) return null;
                  return (
                    <optgroup key={group.key} label={group.label}>
                      {items.map((m) => (
                        <option key={m.id} value={`balanced::${m.id}`} disabled={!m.is_active}>
                          {m.name} · {m.model_string}
                        </option>
                      ))}
                    </optgroup>
                  );
                })}
              </select>

              {activeRunId ? (
                <button
                  type="button"
                  onClick={() => onStopRun(activeRunId)}
                  className="h-8 px-3.5 inline-flex items-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>{isZh ? '停止' : 'Stop'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canSend}
                  onClick={onSend}
                  className={`h-8 px-3.5 inline-flex items-center gap-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    canSend
                      ? 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white'
                      : 'bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-200'
                  }`}
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{isSubmitting ? (isZh ? '发送中…' : 'Sending…') : (isZh ? '发送' : 'Send')}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {authorModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handlePublishAuthoredDoc}
            className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden text-xs"
          >
            <div className="px-5 py-3.5 bg-[#0F172A] text-white flex items-center justify-between">
              <div className="font-semibold flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-blue-300" />
                <span>{isZh ? '创作知识库资料并附加至当前会话' : 'Author Knowledge Document & Attach to Chat'}</span>
              </div>
              <button type="button" onClick={() => setAuthorModalOpen(false)} className="text-white/80 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              {authorError && (
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700">{authorError}</div>
              )}
              {collections.length > 0 && (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">{isZh ? '目标资料库集合' : 'Target Collection'}</label>
                  <select
                    value={authorCollectionId}
                    onChange={(e) => setAuthorCollectionId(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-900"
                  >
                    {collections.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">{isZh ? '资料标题 *' : 'Document Title *'}</label>
                  <input
                    type="text"
                    required
                    value={authorTitle}
                    onChange={(e) => setAuthorTitle(e.target.value)}
                    placeholder={isZh ? '例如：SR-IOV 网卡巡检规范' : 'e.g. SR-IOV NIC Inspection Runbook'}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">{isZh ? '检索标签 (逗号分隔)' : 'Tags (comma-separated)'}</label>
                  <input
                    type="text"
                    value={authorTags}
                    onChange={(e) => setAuthorTags(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 font-mono text-slate-900"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">{isZh ? '正文内容 (Markdown / Runbook) *' : 'Content (Markdown / Runbook) *'}</label>
                <textarea
                  rows={5}
                  required
                  value={authorContent}
                  onChange={(e) => setAuthorContent(e.target.value)}
                  placeholder={isZh ? '输入操作步骤、故障排查手册或架构基线说明，提交后将自动更新 RAG 索引并挂载到本次提问…' : 'Write procedures or runbook markdown; publishes to RAG index and attaches to prompt…'}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-slate-900"
                />
              </div>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAuthorModalOpen(false)}
                className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-medium cursor-pointer"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={authorSubmitting}
                className="px-4 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {authorSubmitting ? (isZh ? '发布中…' : 'Publishing…') : (isZh ? '发布并引用' : 'Publish & Attach')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('Failed to read local file'));
    reader.readAsDataURL(file);
  });
}
