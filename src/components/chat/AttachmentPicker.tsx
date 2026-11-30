import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  Upload,
  BookOpen,
  Sparkles,
  Plug,
  Target,
  FilePenLine,
  ChevronRight,
  Check,
} from 'lucide-react';
import { KnowledgeCollection, KnowledgeReference } from '../../contracts/chat';

interface AttachmentPickerProps {
  collections: KnowledgeCollection[];
  selectedKnowledgeRefs: KnowledgeReference[];
  onTriggerFileUpload: () => void;
  onToggleKnowledgeRef: (ref: KnowledgeReference) => void;
  onOpenSkillPicker: () => void;
  onOpenPluginPicker: () => void;
  onInsertPlanTemplate: () => void;
}

export const AttachmentPicker: React.FC<AttachmentPickerProps> = ({
  collections,
  selectedKnowledgeRefs,
  onTriggerFileUpload,
  onToggleKnowledgeRef,
  onOpenSkillPicker,
  onOpenPluginPicker,
  onInsertPlanTemplate,
}) => {
  const [open, setOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'menu' | 'knowledge'>('menu');
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setViewMode('menu');
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setViewMode('menu');
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setViewMode('menu');
        }}
        aria-label="打开添加菜单"
        aria-expanded={open}
        className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 transition-colors"
        title="添加文件、资料库、技能或任务模板"
      >
        <Plus className="w-4 h-4" />
      </button>

      {open && (
        <div
          className="absolute bottom-11 left-0 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
          role="menu"
        >
          {viewMode === 'menu' ? (
            <div className="p-1.5 space-y-0.5 text-xs">
              <div className="px-2.5 py-1.5 text-[11px] font-medium text-slate-400">
                添加上下文与能力
              </div>

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onTriggerFileUpload();
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-slate-800 text-slate-100 text-left transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  <Upload className="w-4 h-4 text-indigo-400" />
                  <span>上传文件 / 图片</span>
                </span>
                <span className="text-[11px] text-slate-500">≤ 5MB</span>
              </button>

              <button
                type="button"
                onClick={() => setViewMode('knowledge')}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-slate-800 text-slate-100 text-left transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  <BookOpen className="w-4 h-4 text-cyan-400" />
                  <span>资料库文件</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
              </button>

              <div className="my-1 border-t border-slate-800" />

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenSkillPicker();
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-slate-800 text-slate-100 text-left transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  <Sparkles className="w-4 h-4 text-indigo-400" />
                  <span>选择技能 (Skills)</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenPluginPicker();
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-slate-800 text-slate-100 text-left transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  <Plug className="w-4 h-4 text-emerald-400" />
                  <span>选择插件 / 连接器</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onInsertPlanTemplate();
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-slate-800 text-slate-100 text-left transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  <Target className="w-4 h-4 text-amber-400" />
                  <span>设定任务目标与计划</span>
                </span>
                <span className="text-[11px] text-slate-500">模板</span>
              </button>

              <div
                aria-disabled="true"
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-slate-500 cursor-not-allowed"
                title="创作资料编辑器尚未配置后端发布管道"
              >
                <span className="flex items-center gap-2.5">
                  <FilePenLine className="w-4 h-4 text-slate-600" />
                  <span>创作资料</span>
                </span>
                <span className="text-[11px] text-slate-500">未配置 · Coming soon</span>
              </div>
            </div>
          ) : (
            <div className="p-2.5 space-y-2 text-xs max-h-80 overflow-y-auto">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <button
                  type="button"
                  onClick={() => setViewMode('menu')}
                  className="text-indigo-400 hover:text-indigo-300 font-medium"
                >
                  ← 返回菜单
                </button>
                <span className="text-[11px] text-slate-400">已授权资料库</span>
              </div>

              {collections.length === 0 ? (
                <div className="py-4 text-center text-slate-500">
                  当前项目下暂无可读资料库集合
                </div>
              ) : (
                collections.map((col) => (
                  <div key={col.id} className="space-y-1">
                    <div className="text-[11px] font-semibold text-slate-300 px-1 pt-1">
                      {col.name} · {col.index_status}
                    </div>
                    {col.documents.map((doc) => {
                      const active = selectedKnowledgeRefs.some((r) => r.document_id === doc.id);
                      return (
                        <button
                          key={doc.id}
                          type="button"
                          onClick={() => {
                            onToggleKnowledgeRef({
                              collection_id: col.id,
                              document_id: doc.id,
                              title: doc.title,
                              source_uri: doc.source_uri,
                              snippet: doc.excerpt,
                            });
                          }}
                          className={`w-full flex items-start justify-between gap-2 px-2 py-1.5 rounded-lg text-left transition-colors ${
                            active
                              ? 'bg-indigo-600/20 text-white border border-indigo-500/40'
                              : 'hover:bg-slate-800 text-slate-300 border border-transparent'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-medium truncate">{doc.title}</div>
                            <div className="text-[11px] font-mono text-slate-500 truncate">{doc.source_uri}</div>
                          </div>
                          {active && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0 mt-0.5" />}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
