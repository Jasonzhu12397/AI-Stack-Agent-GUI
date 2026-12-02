import React, { useState } from 'react';
import {
  Briefcase,
  MessageSquarePlus,
  LayoutDashboard,
  Clock,
  Blocks,
  BookOpen,
  MoreHorizontal,
  ChevronDown,
  ChevronUp,
  Server,
  ShieldCheck,
  Users,
  Code2,
  ScrollText,
  Check,
  X,
  LogIn,
  LogOut,
  GitBranch,
} from 'lucide-react';
import { ConversationRecord } from '../../contracts/chat';
import { Principal, ProjectInfo } from '../../contracts/types';
import { AuthenticatedUserProfile } from '../AuthModal';
import { ConversationList } from './ConversationList';

export type WorkspaceSection =
  | 'chat'
  | 'workspace'
  | 'schedules'
  | 'capabilities'
  | 'knowledge';

interface NavigationSidebarProps {
  activeSection: WorkspaceSection;
  activeWorkspaceSubtab: string;
  onSelectSection: (section: WorkspaceSection, workspaceSubtab?: string) => void;
  onNewWorkTask: () => void;
  onNewChat: () => void;
  conversations: ConversationRecord[];
  activeConversationId: string | null;
  loadingConversations: boolean;
  conversationSearch: string;
  onConversationSearchChange: (q: string) => void;
  onSelectConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => Promise<void>;
  onDeleteConversation: (id: string) => Promise<void>;
  projects: ProjectInfo[];
  activeProjectId: string;
  onSelectProject: (id: string) => void;
  currentPrincipal: Principal | null;
  authUser?: AuthenticatedUserProfile | null;
  principals: Principal[];
  onSwitchPrincipal: (actorId: string) => void;
  onOpenAuthModal: () => void;
  onLogout: () => void;
  language: 'zh' | 'en';
  onSetLanguage: (lang: 'zh' | 'en') => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export const NavigationSidebar: React.FC<NavigationSidebarProps> = ({
  activeSection,
  activeWorkspaceSubtab,
  onSelectSection,
  onNewWorkTask,
  onNewChat,
  conversations,
  activeConversationId,
  loadingConversations,
  conversationSearch,
  onConversationSearchChange,
  onSelectConversation,
  onRenameConversation,
  onDeleteConversation,
  projects,
  activeProjectId,
  onSelectProject,
  currentPrincipal,
  authUser,
  principals,
  onSwitchPrincipal,
  onOpenAuthModal,
  onLogout,
  language,
  onSetLanguage,
  mobileOpen,
  onCloseMobile,
}) => {
  const [showMore, setShowMore] = useState(false);
  const [showPrincipals, setShowPrincipals] = useState(false);

  const navContent = (
    <aside className="w-[268px] shrink-0 h-full bg-slate-950 border-r border-slate-800/80 flex flex-col select-none">
      {/* Brand Wordmark */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800/80 shrink-0">
        <button
          type="button"
          onClick={() => {
            onSelectSection('chat');
            onCloseMobile();
          }}
          className="text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          AI Agent Studio
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="关闭侧边栏"
          className="md:hidden p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Primary Creation Buttons */}
      <div className="p-3 space-y-1.5 shrink-0">
        <button
          type="button"
          onClick={() => {
            onNewWorkTask();
            onCloseMobile();
          }}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors whitespace-nowrap"
        >
          <Briefcase className="w-4 h-4 shrink-0" />
          <span>新工作任务</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-800 bg-slate-900/70 hover:bg-slate-800 text-slate-100 text-xs font-medium transition-colors whitespace-nowrap"
        >
          <MessageSquarePlus className="w-4 h-4 text-indigo-400 shrink-0" />
          <span>新对话</span>
        </button>
      </div>

      {/* Core Navigation Entries */}
      <nav aria-label="主导航" className="px-2 space-y-0.5 shrink-0">
        <button
          type="button"
          onClick={() => {
            onSelectSection('workspace', 'dashboard');
            onCloseMobile();
          }}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
            activeSection === 'workspace'
              ? 'bg-slate-800 text-white'
              : 'text-slate-300 hover:bg-slate-900 hover:text-white'
          }`}
        >
          <LayoutDashboard className="w-4 h-4 text-slate-400 shrink-0" />
          <span>工作台</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectSection('schedules');
            onCloseMobile();
          }}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
            activeSection === 'schedules'
              ? 'bg-slate-800 text-white'
              : 'text-slate-300 hover:bg-slate-900 hover:text-white'
          }`}
        >
          <Clock className="w-4 h-4 text-slate-400 shrink-0" />
          <span>定时任务</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectSection('capabilities');
            onCloseMobile();
          }}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
            activeSection === 'capabilities'
              ? 'bg-slate-800 text-white'
              : 'text-slate-300 hover:bg-slate-900 hover:text-white'
          }`}
        >
          <Blocks className="w-4 h-4 text-slate-400 shrink-0" />
          <span>插件·技能·伙伴</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectSection('knowledge');
            onCloseMobile();
          }}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
            activeSection === 'knowledge'
              ? 'bg-slate-800 text-white'
              : 'text-slate-300 hover:bg-slate-900 hover:text-white'
          }`}
        >
          <BookOpen className="w-4 h-4 text-slate-400 shrink-0" />
          <span>资料库</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectSection('workspace', 'workflows');
            onCloseMobile();
          }}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
            activeSection === 'workspace' && activeWorkspaceSubtab === 'workflows'
              ? 'bg-slate-800 text-white'
              : 'text-slate-300 hover:bg-slate-900 hover:text-white'
          }`}
        >
          <GitBranch className="w-4 h-4 text-violet-400 shrink-0" />
          <span>工作流 · DifyHub</span>
        </button>

        {/* More Entry Accordion */}
        <div>
          <button
            type="button"
            onClick={() => setShowMore((v) => !v)}
            aria-expanded={showMore}
            className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium text-slate-300 hover:bg-slate-900 hover:text-white transition-colors whitespace-nowrap"
          >
            <span className="flex items-center gap-2.5">
              <MoreHorizontal className="w-4 h-4 text-slate-400 shrink-0" />
              <span>更多入口</span>
            </span>
            {showMore ? <ChevronUp className="w-3.5 h-3.5 text-slate-500" /> : <ChevronDown className="w-3.5 h-3.5 text-slate-500" />}
          </button>

          {showMore && (
            <div className="pl-5 pr-1 py-1 space-y-0.5">
              {[
                { id: 'metal3', label: 'Metal3 裸金属集群', icon: Server },
                { id: 'workflows', label: '工作流 DAG 编排', icon: LayoutDashboard },
                { id: 'approvals', label: '治理与高危审批', icon: ShieldCheck },
                { id: 'org', label: '组织与 RBAC 权限', icon: Users },
                { id: 'backend', label: '后端架构 & API', icon: Code2 },
                { id: 'audits', label: '不可变审计追踪', icon: ScrollText },
              ].map((sub) => {
                const Icon = sub.icon;
                const active = activeSection === 'workspace' && activeWorkspaceSubtab === sub.id;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => {
                      onSelectSection('workspace', sub.id);
                      onCloseMobile();
                    }}
                    className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-xs transition-colors whitespace-nowrap ${
                      active ? 'bg-indigo-600/20 text-indigo-300' : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{sub.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </nav>

      {/* Project Filter + Recent Conversations */}
      <div className="mt-3 pt-3 border-t border-slate-800/80 flex-1 min-h-0 flex flex-col space-y-2">
        <div className="px-3 flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] font-semibold text-slate-400">项目与最近会话</span>
          <select
            aria-label="按项目筛选会话"
            value={activeProjectId}
            onChange={(e) => onSelectProject(e.target.value)}
            className="max-w-[130px] truncate rounded border border-slate-800 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-300 focus:outline-none focus:border-indigo-500"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <ConversationList
          conversations={conversations}
          activeConversationId={activeSection === 'chat' ? activeConversationId : null}
          loading={loadingConversations}
          searchQuery={conversationSearch}
          onSearchChange={onConversationSearchChange}
          onSelectConversation={(id) => {
            onSelectConversation(id);
            onCloseMobile();
          }}
          onRenameConversation={onRenameConversation}
          onDeleteConversation={onDeleteConversation}
        />
      </div>

      {/* Bottom Principal, Self-Auth & Language Controls */}
      <div className="border-t border-slate-800/80 p-2.5 shrink-0 relative space-y-2">
        {authUser ? (
          <div className="px-2.5 py-1.5 rounded-lg border border-emerald-800/60 bg-emerald-950/25 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-emerald-200 truncate">
                已登录: {authUser.name}
              </div>
              <div className="text-[10px] font-mono text-emerald-400/90 truncate">
                {authUser.phone || authUser.email}
              </div>
            </div>
            <button
              type="button"
              onClick={onLogout}
              title="退出当前账号"
              className="p-1.5 rounded-md text-slate-300 hover:text-rose-300 hover:bg-rose-950/40 shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onOpenAuthModal}
            className="w-full py-1.5 px-2.5 rounded-lg border border-indigo-500/40 bg-indigo-950/30 hover:bg-indigo-900/40 text-indigo-200 text-xs font-medium flex items-center justify-center gap-1.5 transition"
          >
            <LogIn className="w-3.5 h-3.5 text-indigo-400" />
            <span>注册 / 登录 (手机 · 邮箱)</span>
          </button>
        )}

        {showPrincipals && !authUser && (
          <div className="absolute bottom-24 left-2.5 right-2.5 z-50 rounded-xl border border-slate-700 bg-slate-900 shadow-2xl p-2 space-y-1">
            <div className="px-2 py-1 text-[11px] font-semibold text-slate-400">
              切换预置演示身份 (服务端鉴权)
            </div>
            {principals.map((p) => {
              const current = p.actor_id === currentPrincipal?.actor_id;
              return (
                <button
                  key={p.actor_id}
                  type="button"
                  onClick={() => {
                    onSwitchPrincipal(p.actor_id);
                    setShowPrincipals(false);
                  }}
                  className={`w-full text-left px-2 py-1.5 rounded-lg text-xs flex items-center justify-between ${
                    current ? 'bg-indigo-600/20 text-white' : 'hover:bg-slate-800 text-slate-300'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-medium truncate">{p.actor_name}</div>
                    <div className="text-[10px] font-mono text-indigo-400">{p.role}</div>
                  </div>
                  {current && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
                </button>
              );
            })}
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              if (!authUser) setShowPrincipals((v) => !v);
              else onOpenAuthModal();
            }}
            className="flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-900 text-left transition-colors"
          >
            <div className="w-7 h-7 rounded-full bg-indigo-950 border border-indigo-700/70 flex items-center justify-center text-xs font-bold text-indigo-300 shrink-0">
              {currentPrincipal?.actor_name?.[0] || 'U'}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-200 truncate">
                {currentPrincipal?.actor_name || 'Elena Rostova'}
              </div>
              <div className="text-[10px] font-mono text-slate-400 truncate">
                {currentPrincipal?.role || 'PLATFORM_ADMIN'}
              </div>
            </div>
          </button>

          <div className="flex items-center border border-slate-800 rounded-lg p-0.5 text-[11px] font-mono shrink-0">
            <button
              type="button"
              onClick={() => onSetLanguage('zh')}
              className={`px-1.5 py-0.5 rounded ${
                language === 'zh' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              中
            </button>
            <button
              type="button"
              onClick={() => onSetLanguage('en')}
              className={`px-1.5 py-0.5 rounded ${
                language === 'en' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              EN
            </button>
          </div>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden md:block h-full shrink-0">{navContent}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex bg-black/60">
          {navContent}
          <div className="flex-1" onClick={onCloseMobile} />
        </div>
      )}
    </>
  );
};
