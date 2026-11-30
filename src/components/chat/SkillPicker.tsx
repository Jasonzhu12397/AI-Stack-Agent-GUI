import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles, Search, Check, ExternalLink } from 'lucide-react';

export interface SkillItem {
  id: string;
  name: string;
  version: string;
  category: string;
  description: string;
  allowed_tools?: string[];
  mounted_agents?: string[];
  sandbox_mode?: string;
}

interface SkillPickerProps {
  skills: SkillItem[];
  selectedSkillIds: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onToggleSkill: (skillId: string) => void;
  onOpenCapabilitiesManager: () => void;
}

export const SkillPicker: React.FC<SkillPickerProps> = ({
  skills,
  selectedSkillIds,
  open,
  onOpenChange,
  onToggleSkill,
  onOpenCapabilitiesManager,
}) => {
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onOpenChange(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onOpenChange]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q),
    );
  }, [skills, query]);

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        className={`h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg border text-xs transition-colors whitespace-nowrap shrink-0 ${
          selectedSkillIds.length > 0
            ? 'border-indigo-500/60 bg-indigo-950/50 text-indigo-200'
            : 'border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300'
        }`}
      >
        <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
        <span>技能{selectedSkillIds.length > 0 ? ` (${selectedSkillIds.length})` : ''}</span>
      </button>

      {open && (
        <div className="absolute bottom-10 left-0 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-slate-900 shadow-2xl p-2.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-white">可用技能目录 (Skills)</span>
            <button
              type="button"
              onClick={() => {
                onOpenChange(false);
                onOpenCapabilitiesManager();
              }}
              className="inline-flex items-center gap-1 text-[11px] text-indigo-400 hover:text-indigo-300 whitespace-nowrap"
            >
              <span>管理</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索技能名称或类别..."
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="max-h-60 overflow-y-auto space-y-1">
            {filtered.length === 0 ? (
              <div className="py-4 text-center text-slate-500">没有匹配的授权技能</div>
            ) : (
              filtered.map((s) => {
                const selected = selectedSkillIds.includes(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onToggleSkill(s.id)}
                    className={`w-full text-left p-2 rounded-lg border transition-colors ${
                      selected
                        ? 'border-indigo-500/50 bg-indigo-600/20 text-white'
                        : 'border-slate-800/80 bg-slate-950/60 hover:bg-slate-800/80 text-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium truncate">{s.name}</span>
                      {selected && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5 line-clamp-2">{s.description}</div>
                    <div className="text-[10px] font-mono text-slate-500 mt-1">
                      {s.version} · {s.category} · {s.sandbox_mode || 'SANDBOXED'}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
