import React, { useState } from 'react';
import { Menu, PanelRightOpen, Pencil, Check, AlertTriangle, RefreshCw } from 'lucide-react';
import { ChatRunDetails, ConversationRecord, PersonalAgentProfile } from '../../contracts/chat';
import { useLanguage } from '../../context/LanguageContext';

interface ChatHeaderProps {
  conversation: ConversationRecord | null;
  activePersonalAgent?: PersonalAgentProfile | null;
  sectionLabel?: string;
  activeRun: ChatRunDetails | null;
  projectName?: string;
  onToggleMobileNav: () => void;
  onRenameConversation: (conversationId: string, nextTitle: string) => Promise<void>;
  onOpenTaskDetails: (run: ChatRunDetails) => void;
  globalError?: { code: string; message: string; request_id?: string } | null;
  onRetrySync?: () => void;
}

export const ChatHeader: React.FC<ChatHeaderProps> = ({
  conversation,
  activePersonalAgent,
  sectionLabel,
  activeRun,
  projectName,
  onToggleMobileNav,
  onRenameConversation,
  onOpenTaskDetails,
  globalError,
  onRetrySync,
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');

  const startEdit = () => {
    if (!conversation) return;
    setDraftTitle(conversation.title);
    setEditing(true);
  };

  const commitEdit = async () => {
    if (!conversation) return;
    const trimmed = draftTitle.trim();
    setEditing(false);
    if (trimmed && trimmed !== conversation.title) {
      await onRenameConversation(conversation.id, trimmed);
    }
  };

  const defaultHeaderTitle =
    sectionLabel ||
    (activePersonalAgent
      ? `${activePersonalAgent.name} Agent`
      : 'Nova Agent');

  return (
    <header className="shrink-0 border-b border-slate-200 bg-white">
      <div className="h-14 px-4 sm:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onToggleMobileNav}
            aria-label={isZh ? '展开导航栏' : 'Open navigation'}
            className="md:hidden p-2 rounded-lg text-slate-600 hover:bg-slate-100 transition-colors shrink-0"
          >
            <Menu className="w-4 h-4" />
          </button>

          {editing ? (
            <div className="flex items-center gap-2 min-w-0">
              <input
                type="text"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void commitEdit();
                  if (e.key === 'Escape') setEditing(false);
                }}
                autoFocus
                className="px-2.5 py-1 rounded-lg border border-[#2563EB] bg-white text-sm text-slate-900 focus:outline-none w-64 max-w-full"
              />
              <button
                type="button"
                onClick={() => void commitEdit()}
                aria-label={isZh ? '保存标题' : 'Save title'}
                className="p-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-sm sm:text-base font-semibold text-slate-900 truncate">
                {conversation?.title || defaultHeaderTitle}
              </h1>
              {conversation && (
                <button
                  type="button"
                  onClick={startEdit}
                  aria-label={isZh ? '重命名当前会话' : 'Rename conversation'}
                  className="p-1 rounded text-slate-400 hover:text-slate-800 hover:bg-slate-100 transition-colors shrink-0 cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              )}
              {conversation && (
                <div className="hidden sm:flex items-center gap-2 text-xs text-slate-500 shrink-0">
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-slate-700">
                    {conversation.personal_agent_name || activePersonalAgent?.name || 'Nova'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {conversation.mode === 'task'
                      ? isZh
                        ? '自主委派'
                        : 'Agent Delegation'
                      : isZh
                        ? '智能对话'
                        : 'Agent Chat'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="truncate max-w-[160px]">{projectName || conversation.project_id}</span>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {activeRun && (
            <button
              type="button"
              onClick={() => onOpenTaskDetails(activeRun)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 transition-colors whitespace-nowrap shadow-2xs cursor-pointer"
            >
              <PanelRightOpen className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>{isZh ? '执行追踪' : 'Run Trace'}</span>
            </button>
          )}
        </div>
      </div>

      {globalError && (
        <div className="px-4 sm:px-6 py-2 border-t border-rose-200 bg-rose-50 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-700">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
            <span>
              {globalError.code}: {globalError.message}
              {globalError.request_id ? ` (request_id: ${globalError.request_id})` : ''}
            </span>
          </div>
          {onRetrySync && (
            <button
              type="button"
              onClick={onRetrySync}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white font-medium whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3" />
              <span>{isZh ? '重试' : 'Retry'}</span>
            </button>
          )}
        </div>
      )}
    </header>
  );
};
