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
  HardDrive,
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
  const isZh = language === 'zh';

  const navContent = (
    <aside className="w-[268px] shrink-0 h-full bg-white border-r border-slate-200 flex flex-col select-none">
      {/* Brand Wordmark */}
      <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200 shrink-0">
        <button
          type="button"
          onClick={() => {
            onSelectSection('chat');
            onCloseMobile();
          }}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          AI Agent Studio
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label={isZh ? '关闭侧边栏' : 'Close sidebar'}
          className="md:hidden p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100"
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
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold transition-colors whitespace-nowrap"
        >
          <Briefcase className="w-4 h-4 shrink-0" />
          <span>{isZh ? '新工作任务' : 'New Work Task'}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-medium transition-colors whitespace-nowrap"
        >
          <MessageSquarePlus className="w-4 h-4 text-[#00A971] shrink-0" />
          <span>{isZh ? '新对话' : 'New Chat'}</span>
        </button>
      </div>

      {/* Core Navigation Entries */}
      <nav aria-label={isZh ? '主导航' : 'Primary Navigation'} className="px-2 space-y-0.5 shrink-0">
        <button
          type="button"
          onClick={() => {
            onSelectSection('workspace', 'dashboard');
            onCloseMobile();
          }}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
            activeSection === 'workspace' && activeWorkspaceSubtab !== 'workflows'
              ? 'bg-emerald-50 text-[#00875A] font-semibold'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <LayoutDashboard className={`w-4 h-4 shrink-0 ${activeSection === 'workspace' && activeWorkspaceSubtab !== 'workflows' ? 'text-[#00A971]' : 'text-slate-500'}`} />
          <span>{isZh ? '工作台' : 'Workspace'}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectSection('schedules');
            onCloseMobile();
          }}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
            activeSection === 'schedules'
              ? 'bg-emerald-50 text-[#00875A] font-semibold'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <Clock className={`w-4 h-4 shrink-0 ${activeSection === 'schedules' ? 'text-[#00A971]' : 'text-slate-500'}`} />
          <span>{isZh ? '定时任务' : 'Schedules'}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectSection('capabilities');
            onCloseMobile();
          }}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
            activeSection === 'capabilities'
              ? 'bg-emerald-50 text-[#00875A] font-semibold'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <Blocks className={`w-4 h-4 shrink-0 ${activeSection === 'capabilities' ? 'text-[#00A971]' : 'text-slate-500'}`} />
          <span>{isZh ? '插件·技能·伙伴' : 'Plugins · Skills'}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectSection('knowledge');
            onCloseMobile();
          }}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
            activeSection === 'knowledge'
              ? 'bg-emerald-50 text-[#00875A] font-semibold'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <BookOpen className={`w-4 h-4 shrink-0 ${activeSection === 'knowledge' ? 'text-[#00A971]' : 'text-slate-500'}`} />
          <span>{isZh ? '资料库' : 'Knowledge'}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSelectSection('workspace', 'workflows');
            onCloseMobile();
          }}
          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
            activeSection === 'workspace' && activeWorkspaceSubtab === 'workflows'
              ? 'bg-emerald-50 text-[#00875A] font-semibold'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <GitBranch className={`w-4 h-4 shrink-0 ${activeSection === 'workspace' && activeWorkspaceSubtab === 'workflows' ? 'text-[#00A971]' : 'text-[#3B5F82]'}`} />
          <span>{isZh ? '工作流 · DifyHub' : 'Workflows · DifyHub'}</span>
        </button>

        {/* More Entry Accordion */}
        <div>
          <button
            type="button"
            onClick={() => setShowMore((v) => !v)}
            aria-expanded={showMore}
            className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors whitespace-nowrap"
          >
            <span className="flex items-center gap-2.5">
              <MoreHorizontal className="w-4 h-4 text-slate-500 shrink-0" />
              <span>{isZh ? '更多入口' : 'More'}</span>
            </span>
            {showMore ? <ChevronUp className="w-3.5 h-3.5 text-slate-400" /> : <ChevronDown className="w-3.5 h-3.5 text-slate-400" />}
          </button>

          {showMore && (
            <div className="pl-5 pr-1 py-1 space-y-0.5">
              {[
                { id: 'metal3', label: isZh ? 'Metal3 裸金属集群' : 'Metal3 BareMetal Fleet', icon: Server },
                { id: 'metal3-images', label: isZh ? '镜像中心 · K8s/Pod/VM' : 'Image Center · K8s/Pod/VM', icon: HardDrive },
                { id: 'workflows', label: isZh ? '工作流 DAG 编排' : 'Workflow DAG Studio', icon: LayoutDashboard },
                { id: 'approvals', label: isZh ? '治理与高危审批' : 'Governance & Approvals', icon: ShieldCheck },
                { id: 'org', label: isZh ? '组织与 RBAC 权限' : 'Org & RBAC', icon: Users },
                { id: 'backend', label: isZh ? '后端架构 & API' : 'Backend & API', icon: Code2 },
                { id: 'audits', label: isZh ? '不可变审计追踪' : 'Immutable Audit Trail', icon: ScrollText },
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
                      active ? 'bg-emerald-50 text-[#00875A] font-semibold' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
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
      <div className="mt-3 pt-3 border-t border-slate-200 flex-1 min-h-0 flex flex-col space-y-2">
        <div className="px-3 flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] font-semibold text-slate-500">
            {isZh ? '项目与最近会话' : 'Projects & Chats'}
          </span>
          <select
            aria-label={isZh ? '按项目筛选会话' : 'Filter conversations by project'}
            value={activeProjectId}
            onChange={(e) => onSelectProject(e.target.value)}
            className="max-w-[130px] truncate rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-700 focus:outline-none focus:border-[#00A971]"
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
      <div className="border-t border-slate-200 p-2.5 shrink-0 relative space-y-2">
        {authUser ? (
          <div className="px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-[#00875A] truncate">
                {isZh ? `已登录: ${authUser.name}` : `Signed in: ${authUser.name}`}
              </div>
              <div className="text-[10px] font-mono text-emerald-700 truncate">
                {authUser.phone || authUser.email}
              </div>
            </div>
            <button
              type="button"
              onClick={onLogout}
              title={isZh ? '退出当前账号' : 'Sign out'}
              className="p-1.5 rounded-md text-slate-500 hover:text-rose-600 hover:bg-rose-50 shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onOpenAuthModal}
            className="w-full py-1.5 px-2.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-[#00875A] text-xs font-medium flex items-center justify-center gap-1.5 transition"
          >
            <LogIn className="w-3.5 h-3.5 text-[#00A971]" />
            <span>{isZh ? '注册 / 登录 (手机 · 邮箱)' : 'Sign In / Register'}</span>
          </button>
        )}

        {showPrincipals && !authUser && (
          <div className="absolute bottom-24 left-2.5 right-2.5 z-50 rounded-xl border border-slate-200 bg-white shadow-xl p-2 space-y-1">
            <div className="px-2 py-1 text-[11px] font-semibold text-slate-500">
              {isZh ? '切换预置演示身份 (服务端鉴权)' : 'Switch Demo Principal (Server Auth)'}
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
                    current ? 'bg-emerald-50 text-[#00875A] font-medium' : 'hover:bg-slate-100 text-slate-700'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-medium truncate">{p.actor_name}</div>
                    <div className="text-[10px] font-mono text-[#3B5F82]">{p.role}</div>
                  </div>
                  {current && <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />}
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
            className="flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-100 text-left transition-colors"
          >
            <div className="w-7 h-7 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center text-xs font-bold text-[#00A971] shrink-0">
              {currentPrincipal?.actor_name?.[0] || 'U'}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-800 truncate">
                {currentPrincipal?.actor_name || 'Elena Rostova'}
              </div>
              <div className="text-[10px] font-mono text-slate-500 truncate">
                {currentPrincipal?.role || 'PLATFORM_ADMIN'}
              </div>
            </div>
          </button>

          <div className="flex items-center border border-slate-200 bg-slate-50 rounded-lg p-0.5 text-[11px] font-mono shrink-0">
            <button
              type="button"
              onClick={() => onSetLanguage('zh')}
              className={`px-1.5 py-0.5 rounded ${
                language === 'zh' ? 'bg-[#00A971] text-white' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              中
            </button>
            <button
              type="button"
              onClick={() => onSetLanguage('en')}
              className={`px-1.5 py-0.5 rounded ${
                language === 'en' ? 'bg-[#00A971] text-white' : 'text-slate-500 hover:text-slate-900'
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
        <div className="fixed inset-0 z-50 md:hidden flex bg-slate-900/40">
          {navContent}
          <div className="flex-1" onClick={onCloseMobile} />
        </div>
      )}
    </>
  );
};
