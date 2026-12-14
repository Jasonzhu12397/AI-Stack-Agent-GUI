import React, { useState } from 'react';
import { Search, Trash2, Pencil, Check, MessageSquare, Cpu } from 'lucide-react';
import { ConversationRecord } from '../../contracts/chat';
import { useLanguage } from '../../context/LanguageContext';

interface ConversationListProps {
  conversations: ConversationRecord[];
  activeConversationId: string | null;
  loading: boolean;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onSelectConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => Promise<void>;
  onDeleteConversation: (id: string) => Promise<void>;
}

export const ConversationList: React.FC<ConversationListProps> = ({
  conversations,
  activeConversationId,
  loading,
  searchQuery,
  onSearchChange,
  onSelectConversation,
  onRenameConversation,
  onDeleteConversation,
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  return (
    <div className="flex-1 min-h-0 flex flex-col space-y-2">
      {/* Search box */}
      <div className="px-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={isZh ? '搜索历史会话...' : 'Search conversations...'}
            aria-label={isZh ? '搜索历史会话' : 'Search conversations'}
            className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#2563EB]"
          />
        </div>
      </div>

      {/* Scrollable Conversations */}
      <div className="flex-1 overflow-y-auto px-2 space-y-0.5">
        {loading ? (
          <div className="px-2 space-y-2 py-2">
            <div className="h-9 rounded-lg bg-slate-100" />
            <div className="h-9 rounded-lg bg-slate-100" />
            <div className="h-9 rounded-lg bg-slate-100" />
          </div>
        ) : conversations.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-slate-400">
            {searchQuery
              ? isZh
                ? '未找到匹配的历史会话'
                : 'No matching conversations found'
              : isZh
                ? '暂无最近会话'
                : 'No recent conversations'}
          </div>
        ) : (
          conversations.map((conv) => {
            const isActive = conv.id === activeConversationId;
            const isEditing = editingId === conv.id;
            const isConfirmingDelete = confirmDeleteId === conv.id;

            return (
              <div
                key={conv.id}
                className={`group rounded-lg transition-colors ${
                  isActive ? 'bg-blue-50 text-[#1D4ED8] font-medium' : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                {isEditing ? (
                  <div className="flex items-center gap-1 p-1.5">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          void onRenameConversation(conv.id, editTitle.trim() || conv.title);
                          setEditingId(null);
                        }
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                      autoFocus
                      className="flex-1 min-w-0 px-2 py-1 rounded bg-white border border-[#2563EB] text-xs text-slate-900 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        void onRenameConversation(conv.id, editTitle.trim() || conv.title);
                        setEditingId(null);
                      }}
                      aria-label={isZh ? '确认重命名' : 'Confirm rename'}
                      className="p-1 rounded bg-[#2563EB] text-white"
                    >
                      <Check className="w-3 h-3" />
                    </button>
                  </div>
                ) : isConfirmingDelete ? (
                  <div className="flex items-center justify-between gap-2 px-2.5 py-2 text-[11px] bg-rose-50 rounded-lg border border-rose-200">
                    <span className="text-rose-700 truncate">{isZh ? '确认删除？' : 'Delete chat?'}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          void onDeleteConversation(conv.id);
                        }}
                        className="px-2 py-0.5 rounded bg-rose-600 text-white font-medium"
                      >
                        {isZh ? '删除' : 'Delete'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2 py-0.5 rounded border border-slate-200 bg-white text-slate-600"
                      >
                        {isZh ? '取消' : 'Cancel'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-1 px-2.5 py-2">
                    <button
                      type="button"
                      onClick={() => onSelectConversation(conv.id)}
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      {conv.mode === 'task' ? (
                        <Cpu className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-[#2563EB]' : 'text-[#3B5F82]'}`} />
                      ) : (
                        <MessageSquare className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-[#2563EB]' : 'text-slate-400'}`} />
                      )}
                      <span className="text-xs truncate">{conv.title}</span>
                    </button>

                    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 shrink-0">
                      <button
                        type="button"
                        aria-label={isZh ? `重命名会话 ${conv.title}` : `Rename ${conv.title}`}
                        onClick={() => {
                          setEditingId(conv.id);
                          setEditTitle(conv.title);
                        }}
                        className="p-1 rounded hover:bg-slate-200 text-slate-500 hover:text-slate-900"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={isZh ? `删除会话 ${conv.title}` : `Delete ${conv.title}`}
                        onClick={() => setConfirmDeleteId(conv.id)}
                        className="p-1 rounded hover:bg-rose-50 text-slate-500 hover:text-rose-600"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
