import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles, Search, Check, ExternalLink } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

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
  const { language } = useLanguage();
  const isZh = language === 'zh';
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
            ? 'border-[#00A971] bg-emerald-50 text-[#00875A]'
            : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700'
        }`}
      >
        <Sparkles className={`w-3.5 h-3.5 ${selectedSkillIds.length > 0 ? 'text-[#00A971]' : 'text-[#3B5F82]'}`} />
        <span>{(isZh ? '技能' : 'Skills') + (selectedSkillIds.length > 0 ? ` (${selectedSkillIds.length})` : '')}</span>
      </button>

      {open && (
        <div className="absolute bottom-10 left-0 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white shadow-xl p-2.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-900">{isZh ? '可用技能目录 (Skills)' : 'Available Skills'}</span>
            <button
              type="button"
              onClick={() => {
                onOpenChange(false);
                onOpenCapabilitiesManager();
              }}
              className="inline-flex items-center gap-1 text-[11px] text-[#00875A] hover:text-[#00A971] whitespace-nowrap"
            >
              <span>{isZh ? '管理' : 'Manage'}</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={isZh ? '搜索技能名称或类别...' : 'Search skill name or category...'}
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-800 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#00A971]"
            />
          </div>

          <div className="max-h-60 overflow-y-auto space-y-1">
            {filtered.length === 0 ? (
              <div className="py-4 text-center text-slate-400">{isZh ? '没有匹配的授权技能' : 'No matching authorized skills'}</div>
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
                        ? 'border-[#00A971] bg-emerald-50 text-[#00875A]'
                        : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium truncate">{s.name}</span>
                      {selected && <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">{s.description}</div>
                    <div className="text-[10px] font-mono text-slate-400 mt-1">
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
