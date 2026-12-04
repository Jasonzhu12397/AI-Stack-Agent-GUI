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
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [pluginPickerOpen, setPluginPickerOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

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
                errorMessage: err?.message || '上传失败',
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
        dragOver ? 'ring-2 ring-[#00A971]/60 bg-emerald-50/40' : ''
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
        <div className="rounded-2xl border border-slate-300 bg-white focus-within:border-[#00A971] shadow-2xs transition-colors p-3 space-y-2.5">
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
                  {att.status === 'uploading' && <span className="text-[11px] text-[#3B5F82]">上传中…</span>}
                  {att.status === 'failed' && att.retryFile && (
                    <button
                      type="button"
                      onClick={() => void uploadSingleFile(att.retryFile!, att.localId)}
                      title={att.errorMessage}
                      className="inline-flex items-center gap-0.5 text-[11px] text-rose-600 hover:text-rose-800 underline"
                    >
                      <RefreshCw className="w-3 h-3" />
                      重试
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`移除附件 ${att.name}`}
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
                    aria-label={`移除资料引用 ${kref.title}`}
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
                      aria-label={`移除技能 ${s?.name || sid}`}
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
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-emerald-200 bg-emerald-50 text-[#00875A]"
                  >
                    <Plug className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                    <span>{t?.name || tid}</span>
                    <button
                      type="button"
                      aria-label={`移除插件 ${t?.name || tid}`}
                      onClick={() => onToggleTool(tid)}
                      className="text-emerald-700 hover:text-emerald-900"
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
                ? '向外部 AI 发送任何问题、编程与修 Bug 请求或文档分析… (Enter 发送，Shift+Enter 换行)'
                : '输入问答内容、资料分析请求，或下发 EPH / Target-Agent 集群与工作流任务… (Enter 发送，Shift+Enter 换行)'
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
                    `${draft ? `${draft}\n\n` : ''}目标：\n- 验证环境：${activeTargetId}\n- 预期步骤：1) 检查健康与 chronyd 同步 2) 校验 CNI / 服务策略 3) 输出诊断报告`,
                  )
                }
              />

              <ContextSelector
                executionTargets={executionTargets}
                activeTargetId={activeTargetId}
                onSelectTarget={onSelectTarget}
                projects={projects}
                activeProjectId={activeProjectId}
                onSelectProject={onSelectProject}
              />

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
                aria-label="选择模型与推理档位"
                value={executionMode === 'deep' && selectedModelId === 'auto' ? 'deep::auto' : `${selectedModelId === 'auto' ? 'auto' : executionMode}::${selectedModelId || 'auto'}`}
                onChange={(e) => {
                  const [modePart, modelPart] = e.target.value.split('::');
                  onSelectExecutionMode((modePart as any) || 'auto');
                  onSelectModel(modelPart || 'auto');
                }}
                className="h-8 max-w-[220px] px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-700 focus:outline-none focus:border-[#00A971] truncate"
              >
                <option value="auto::auto">Auto (智能自动路由)</option>
                <option value="deep::auto">Auto · 深度推理档位</option>
                {(
                  [
                    { key: 'OPENAI', label: 'OpenAI' },
                    { key: 'QWEN', label: '通义千问 (Qwen)' },
                    { key: 'DOUBAO', label: '字节豆包 (Doubao)' },
                    { key: 'DEEPSEEK', label: 'DeepSeek' },
                    { key: 'GOOGLE_GEMINI', label: 'Google Gemini' },
                    { key: 'FAKE', label: '本地沙箱' },
                  ] as const
                ).map((group) => {
                  const items = models.filter((m) => m.provider === group.key);
                  if (items.length === 0) return null;
                  return (
                    <optgroup key={group.key} label={group.label}>
                      {items.map((m) => (
                        <option key={m.id} value={`balanced::${m.id}`} disabled={!m.is_active}>
                          {m.name} {m.is_fake ? '' : m.configured ? '(直连已配)' : '(需配置Key)'}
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
                  <span>停止</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canSend}
                  onClick={onSend}
                  className={`h-8 px-3.5 inline-flex items-center gap-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                    canSend
                      ? 'bg-[#00A971] hover:bg-[#009463] text-white'
                      : 'bg-slate-100 text-slate-400 cursor-not-allowed border border-slate-200'
                  }`}
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{isSubmitting ? '发送中…' : '发送'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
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
    reader.onerror = () => reject(new Error('读取本地文件失败'));
    reader.readAsDataURL(file);
  });
}
