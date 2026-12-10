import React, { useEffect, useRef, useState } from 'react';
import { Monitor, FolderKanban, Check, AlertTriangle, Globe, Server, ChevronDown } from 'lucide-react';
import { ExecutionTargetInfo } from '../../contracts/chat';
import { ProjectInfo } from '../../contracts/types';
import { useLanguage } from '../../context/LanguageContext';

interface ContextSelectorProps {
  executionTargets: ExecutionTargetInfo[];
  activeTargetId: string;
  onSelectTarget: (targetId: string) => void;
  projects: ProjectInfo[];
  activeProjectId: string;
  onSelectProject: (projectId: string) => void;
}

export const ContextSelector: React.FC<ContextSelectorProps> = ({
  executionTargets,
  activeTargetId,
  onSelectTarget,
  projects,
  activeProjectId,
  onSelectProject,
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const [openMenu, setOpenMenu] = useState<'target' | 'project' | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  const currentTarget = executionTargets.find((t) => t.id === activeTargetId) || executionTargets[0];
  const currentProject = projects.find((p) => p.id === activeProjectId) || projects[0];

  const renderTargetIcon = (kind?: ExecutionTargetInfo['kind']) => {
    if (kind === 'EXTERNAL_AI') return <Globe className="w-3.5 h-3.5 text-[#3B5F82] shrink-0" />;
    if (kind === 'INFRA_BOOTSTRAP' || kind === 'INFRA_TARGET') {
      return <Server className="w-3.5 h-3.5 text-[#00A971] shrink-0" />;
    }
    return <Monitor className="w-3.5 h-3.5 text-[#00875A] shrink-0" />;
  };

  const targetDisplayName = isZh
    ? currentTarget?.name_zh || currentTarget?.name || '外部 AI · 通用对话'
    : currentTarget?.name || 'External AI · General Chat';
  const targetDisplayDesc = isZh
    ? currentTarget?.description_zh || currentTarget?.description || currentTarget?.endpoint
    : currentTarget?.description || currentTarget?.endpoint;

  return (
    <div className="flex items-center gap-1.5 relative" ref={rootRef}>
      {/* Execution Environment / Chat Mode Selector */}
      <div className="relative">
        <button
          type="button"
          aria-label={isZh ? '切换对话模式或执行环境' : 'Switch conversation target or execution environment'}
          onClick={() => setOpenMenu((m) => (m === 'target' ? null : 'target'))}
          className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 transition-colors whitespace-nowrap shrink-0 max-w-[220px]"
          title={targetDisplayDesc || targetDisplayName}
        >
          {renderTargetIcon(currentTarget?.kind)}
          <span className="truncate">{targetDisplayName}</span>
          <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
        </button>

        {openMenu === 'target' && (
          <div className="absolute bottom-10 left-0 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white shadow-xl p-2 space-y-1 text-xs">
            <div className="px-2 py-1 text-[11px] font-semibold text-slate-500">
              {isZh ? '选择对话模式 / 执行环境' : 'Select Chat Mode / Execution Target'}
            </div>
            {executionTargets.map((target) => {
              const selected = target.id === activeTargetId;
              const tName = isZh ? target.name_zh : target.name;
              const tDesc = isZh ? target.description_zh || target.description : target.description;
              const tReason = isZh ? target.unavailable_reason_zh || target.unavailable_reason : target.unavailable_reason;
              return (
                <button
                  key={target.id}
                  type="button"
                  disabled={!target.available}
                  onClick={() => {
                    if (!target.available) return;
                    onSelectTarget(target.id);
                    setOpenMenu(null);
                  }}
                  className={`w-full text-left p-2 rounded-lg border transition-colors ${
                    !target.available
                      ? 'border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed'
                      : selected
                      ? 'border-[#00A971] bg-emerald-50 text-[#00875A]'
                      : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-medium min-w-0">
                      {renderTargetIcon(target.kind)}
                      <span className="truncate">{tName}</span>
                    </span>
                    {target.available ? (
                      selected ? (
                        <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
                      ) : (
                        <span className="text-[10px] font-mono text-[#00875A] shrink-0">
                          {isZh ? '在线' : 'ONLINE'}
                        </span>
                      )
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] text-amber-600 shrink-0">
                        <AlertTriangle className="w-3 h-3" />
                        {isZh ? '不可用' : 'Unavailable'}
                      </span>
                    )}
                  </div>
                  {(tDesc || target.endpoint) && (
                    <div className="text-[11px] text-slate-500 mt-1 leading-snug">
                      {tDesc || target.endpoint}
                    </div>
                  )}
                  {!target.available && tReason && (
                    <div className="text-[11px] text-amber-700 mt-1 leading-snug">{tReason}</div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Project Context Selector */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpenMenu((m) => (m === 'project' ? null : 'project'))}
          className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 transition-colors whitespace-nowrap shrink-0 max-w-[170px]"
          title={currentProject?.description}
        >
          <FolderKanban className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          <span className="truncate">{currentProject?.name || activeProjectId}</span>
        </button>

        {openMenu === 'project' && (
          <div className="absolute bottom-10 left-0 z-40 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white shadow-xl p-2 space-y-1 text-xs">
            <div className="px-2 py-1 text-[11px] font-semibold text-slate-500">
              {isZh ? '项目上下文 (隔离知识库与权限策略)' : 'Project Context (Scoped KB & Policy)'}
            </div>
            {projects.map((prj) => {
              const selected = prj.id === activeProjectId;
              return (
                <button
                  key={prj.id}
                  type="button"
                  onClick={() => {
                    onSelectProject(prj.id);
                    setOpenMenu(null);
                  }}
                  className={`w-full text-left p-2 rounded-lg border transition-colors ${
                    selected
                      ? 'border-[#00A971] bg-emerald-50 text-[#00875A]'
                      : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium truncate">{prj.name}</span>
                    {selected && <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">{prj.description}</div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
