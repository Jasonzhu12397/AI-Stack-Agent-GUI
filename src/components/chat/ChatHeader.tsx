import React, { useState } from 'react';
import { Menu, PanelRightOpen, Pencil, Check, AlertTriangle, RefreshCw } from 'lucide-react';
import { ChatRunDetails, ConversationRecord } from '../../contracts/chat';

interface ChatHeaderProps {
  conversation: ConversationRecord | null;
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
  activeRun,
  projectName,
  onToggleMobileNav,
  onRenameConversation,
  onOpenTaskDetails,
  globalError,
  onRetrySync,
}) => {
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

  return (
    <header className="shrink-0 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
      <div className="h-14 px-4 sm:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onToggleMobileNav}
            aria-label="展开导航栏"
            className="md:hidden p-2 rounded-lg text-slate-300 hover:bg-slate-800 transition-colors shrink-0"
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
                className="px-2.5 py-1 rounded-lg border border-indigo-500 bg-slate-900 text-sm text-white focus:outline-none w-64 max-w-full"
              />
              <button
                type="button"
                onClick={() => void commitEdit()}
                aria-label="保存标题"
                className="p-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-sm sm:text-base font-semibold text-white truncate">
                {conversation?.title || 'AI-Agent-Stack Chat Workspace'}
              </h1>
              {conversation && (
                <button
                  type="button"
                  onClick={startEdit}
                  aria-label="重命名当前会话"
                  className="p-1 rounded text-slate-500 hover:text-slate-200 hover:bg-slate-800 transition-colors shrink-0"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              )}
              {conversation && (
                <div className="hidden sm:flex items-center gap-2 text-xs text-slate-400 shrink-0">
                  <span aria-hidden="true">·</span>
                  <span>{conversation.mode === 'task' ? '工作任务' : '对话'}</span>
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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-200 transition-colors whitespace-nowrap"
            >
              <PanelRightOpen className="w-3.5 h-3.5 text-indigo-400" />
              <span>任务详情</span>
            </button>
          )}
        </div>
      </div>

      {globalError && (
        <div className="px-4 sm:px-6 py-2 border-t border-rose-900/60 bg-rose-950/40 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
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
              <span>重试</span>
            </button>
          )}
        </div>
      )}
    </header>
  );
};
