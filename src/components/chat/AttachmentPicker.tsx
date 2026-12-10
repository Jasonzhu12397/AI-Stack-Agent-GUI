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
import { useLanguage } from '../../context/LanguageContext';

interface AttachmentPickerProps {
  collections: KnowledgeCollection[];
  selectedKnowledgeRefs: KnowledgeReference[];
  onTriggerFileUpload: () => void;
  onToggleKnowledgeRef: (ref: KnowledgeReference) => void;
  onOpenSkillPicker: () => void;
  onOpenPluginPicker: () => void;
  onInsertPlanTemplate: () => void;
  onOpenAuthorDocModal: () => void;
}

export const AttachmentPicker: React.FC<AttachmentPickerProps> = ({
  collections,
  selectedKnowledgeRefs,
  onTriggerFileUpload,
  onToggleKnowledgeRef,
  onOpenSkillPicker,
  onOpenPluginPicker,
  onInsertPlanTemplate,
  onOpenAuthorDocModal,
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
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
        aria-label={isZh ? '打开添加菜单' : 'Open attachment & capability menu'}
        aria-expanded={open}
        className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 transition-colors"
        title={isZh ? '添加文件、资料库、技能或任务模板' : 'Attach files, knowledge, skills, or plan templates'}
      >
        <Plus className="w-4 h-4" />
      </button>

      {open && (
        <div
          className="absolute bottom-11 left-0 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
          role="menu"
        >
          {viewMode === 'menu' ? (
            <div className="p-1.5 space-y-0.5 text-xs">
              <div className="px-2.5 py-1.5 text-[11px] font-medium text-slate-500">
                {isZh ? '添加上下文与能力' : 'Add Context & Capabilities'}
              </div>

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onTriggerFileUpload();
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-slate-100 text-slate-800 text-left transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  <Upload className="w-4 h-4 text-[#00A971]" />
                  <span>{isZh ? '上传文件 / 图片' : 'Upload File / Image'}</span>
                </span>
                <span className="text-[11px] text-slate-400">≤ 5MB</span>
              </button>

              <button
                type="button"
                onClick={() => setViewMode('knowledge')}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-slate-100 text-slate-800 text-left transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  <BookOpen className="w-4 h-4 text-[#3B5F82]" />
                  <span>{isZh ? '资料库文件' : 'Knowledge Documents'}</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
              </button>

              <div className="my-1 border-t border-slate-200" />

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenSkillPicker();
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-slate-100 text-slate-800 text-left transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  <Sparkles className="w-4 h-4 text-[#3B5F82]" />
                  <span>{isZh ? '选择技能 (Skills)' : 'Select Skills'}</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenPluginPicker();
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-slate-100 text-slate-800 text-left transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  <Plug className="w-4 h-4 text-[#00A971]" />
                  <span>{isZh ? '选择插件 / 连接器' : 'Select Plugins / Connectors'}</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onInsertPlanTemplate();
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-slate-100 text-slate-800 text-left transition-colors"
              >
                <span className="flex items-center gap-2.5">
                  <Target className="w-4 h-4 text-amber-600" />
                  <span>{isZh ? '设定任务目标与计划' : 'Insert Task Goal & Plan'}</span>
                </span>
                <span className="text-[11px] text-slate-400">{isZh ? '模板' : 'Template'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenAuthorDocModal();
                }}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-slate-100 text-slate-800 text-left transition-colors cursor-pointer"
                title={isZh ? '创作新资料并立即发布至当前项目知识库索引' : 'Author a markdown knowledge document and index immediately'}
              >
                <span className="flex items-center gap-2.5">
                  <FilePenLine className="w-4 h-4 text-[#00A971]" />
                  <span>{isZh ? '创作资料 (发布至知识库)' : 'Author Document (Publish to RAG)'}</span>
                </span>
                <span className="text-[11px] text-[#00875A] font-medium">{isZh ? '实时索引' : 'Live Index'}</span>
              </button>
            </div>
          ) : (
            <div className="p-2.5 space-y-2 text-xs max-h-80 overflow-y-auto">
              <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                <button
                  type="button"
                  onClick={() => setViewMode('menu')}
                  className="text-[#00875A] hover:text-[#00A971] font-medium"
                >
                  {isZh ? '← 返回菜单' : '← Back'}
                </button>
                <span className="text-[11px] text-slate-500">{isZh ? '已授权资料库' : 'Authorized Collections'}</span>
              </div>

              {collections.length === 0 ? (
                <div className="py-4 text-center text-slate-400">
                  {isZh ? '当前项目下暂无可读资料库集合' : 'No readable knowledge collections in this project'}
                </div>
              ) : (
                collections.map((col) => (
                  <div key={col.id} className="space-y-1">
                    <div className="text-[11px] font-semibold text-slate-700 px-1 pt-1">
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
                              ? 'bg-emerald-50 text-[#00875A] border border-emerald-200'
                              : 'hover:bg-slate-50 text-slate-700 border border-transparent'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-medium truncate">{doc.title}</div>
                            <div className="text-[11px] font-mono text-slate-400 truncate">{doc.source_uri}</div>
                          </div>
                          {active && <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0 mt-0.5" />}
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
