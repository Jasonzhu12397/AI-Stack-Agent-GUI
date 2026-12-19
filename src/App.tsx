import React, { useState, useEffect, useRef, useCallback } from 'react';
import { LanguageProvider, useLanguage } from './context/LanguageContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { NavigationSidebar, WorkspaceSection } from './components/chat/NavigationSidebar';
import { ChatHeader } from './components/chat/ChatHeader';
import { MessageTimeline } from './components/chat/MessageTimeline';
import { Composer, DraftAttachment } from './components/chat/Composer';
import { ModelGatewayDialog } from './components/chat/ModelGatewayDialog';
import { TaskDetailsDrawer } from './components/chat/TaskDetailsDrawer';
import { shouldShowExecutionCard } from './components/chat/ExecutionCard';
import { canAccessInfrastructureSurface } from './domain/accessControl';
import { SkillItem } from './components/chat/SkillPicker';
import { WorkspaceControlPlaneView } from './components/WorkspaceControlPlaneView';
import { SchedulesView } from './components/SchedulesView';
import { KnowledgeLibraryView } from './components/KnowledgeLibraryView';
import { IntegrationHubView } from './components/IntegrationHubView';
import { PersonalAgentHubView } from './components/PersonalAgentHubView';
import { QuantumAgentView } from './components/QuantumAgentView';
import { OAuthProviderDetail } from './components/PluginOAuthPanel';
import { AuthModal, AuthenticatedUserProfile } from './components/AuthModal';
import {
  Principal,
  TenantInfo,
  ProjectInfo,
  UserMember,
  UserRole,
  ModelConfig,
  ToolDefinition,
  AgentDefinition,
  WorkflowDefinition,
  Run,
  ApprovalRecord,
  AuditEvent,
} from './contracts/types';
import {
  ChatMessage,
  ChatRunDetails,
  ConversationMode,
  ConversationRecord,
  ExecutionTargetInfo,
  KnowledgeCollection,
  KnowledgeReference,
  PersonalAgentProfile,
  PersonalAgentWorkspaceState,
  SSEEventEnvelope,
} from './contracts/chat';
import {
  apiFetch,
  setActiveActorHeader,
  setAuthSessionToken,
  subscribeRunSSE,
} from './utils/apiClient';

interface ParsedLocation {
  section: WorkspaceSection;
  conversationId: string | null;
  workspaceSubtab: string;
}

function parseUrlLocation(pathname: string): ParsedLocation {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean.startsWith('/chat/')) {
    const cid = decodeURIComponent(clean.slice('/chat/'.length));
    return { section: 'chat', conversationId: cid || null, workspaceSubtab: 'dashboard' };
  }
  if (clean === '/workspace') {
    return { section: 'workspace', conversationId: null, workspaceSubtab: 'dashboard' };
  }
  if (clean.startsWith('/workspace/')) {
    const sub = decodeURIComponent(clean.slice('/workspace/'.length)) || 'dashboard';
    return { section: 'workspace', conversationId: null, workspaceSubtab: sub };
  }
  if (clean === '/personal-agent') {
    return { section: 'personal', conversationId: null, workspaceSubtab: 'dashboard' };
  }
  if (clean === '/quantum') {
    return { section: 'quantum', conversationId: null, workspaceSubtab: 'dashboard' };
  }
  if (clean === '/schedules') {
    return { section: 'schedules', conversationId: null, workspaceSubtab: 'dashboard' };
  }
  if (clean === '/capabilities') {
    return { section: 'capabilities', conversationId: null, workspaceSubtab: 'dashboard' };
  }
  if (clean === '/knowledge') {
    return { section: 'knowledge', conversationId: null, workspaceSubtab: 'dashboard' };
  }
  return { section: 'workspace', conversationId: null, workspaceSubtab: 'dashboard' };
}

function AppContent() {
  const { language, setLanguage } = useLanguage();
  const initialRoute = parseUrlLocation(window.location.pathname);

  // Navigation & Route state
  const [activeSection, setActiveSection] = useState<WorkspaceSection>(initialRoute.section);
  const [activeWorkspaceSubtab, setActiveWorkspaceSubtab] = useState<string>(initialRoute.workspaceSubtab);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Global Platform State
  const [loadingBootstrap, setLoadingBootstrap] = useState(true);
  const [globalError, setGlobalError] = useState<{ code: string; message: string; request_id?: string } | null>(null);
  const [health, setHealth] = useState<any>(null);
  const [currentPrincipal, setCurrentPrincipal] = useState<Principal | null>(null);
  const [principals, setPrincipals] = useState<Principal[]>([]);
  const [tenants, setTenants] = useState<TenantInfo[]>([]);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>('proj_infra_ops');
  const [members, setMembers] = useState<UserMember[]>([]);
  const [models, setModels] = useState<ModelConfig[]>([]);
  const [modelGatewayOpen, setModelGatewayOpen] = useState(false);
  const [tools, setTools] = useState<ToolDefinition[]>([]);
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [agents, setAgents] = useState<AgentDefinition[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [audits, setAudits] = useState<AuditEvent[]>([]);
  const [metrics, setMetrics] = useState<any>(null);
  const [latestRun, setLatestRun] = useState<Run | null>(null);
  const [loadingRun, setLoadingRun] = useState(false);

  // Chat Workspace State
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [loadingConversations, setLoadingConversations] = useState(true);
  const [conversationSearch, setConversationSearch] = useState('');
  const [activeConversationId, setActiveConversationId] = useState<string | null>(initialRoute.conversationId);
  const [activeConversation, setActiveConversation] = useState<ConversationRecord | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [executionTargets, setExecutionTargets] = useState<ExecutionTargetInfo[]>([]);
  const [knowledgeCollections, setKnowledgeCollections] = useState<KnowledgeCollection[]>([]);
  const [personalState, setPersonalState] = useState<PersonalAgentWorkspaceState | null>(null);
  const initialPersonalSyncDoneRef = useRef(false);

  // Composer & Per-Conversation Context State
  const [draftsByConv, setDraftsByConv] = useState<Record<string, string>>({});
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [knowledgeRefs, setKnowledgeRefs] = useState<KnowledgeReference[]>([]);
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [selectedToolIds, setSelectedToolIds] = useState<string[]>([]);
  const [activeTargetId, setActiveTargetId] = useState<string>('external-ai');
  const [selectedModelId, setSelectedModelId] = useState<string>('auto');
  const [executionMode, setExecutionMode] = useState<'auto' | 'fast' | 'balanced' | 'deep'>('auto');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Plugin OAuth 2.0 State
  const [oauthProviders, setOauthProviders] = useState<OAuthProviderDetail[]>([]);
  const [oauthNotice, setOauthNotice] = useState<{
    type: 'info' | 'error' | 'success';
    message: string;
    redirectUri?: string;
    requiredEnv?: string[];
    dashboardUrl?: string;
  } | null>(null);
  const [requestedCapSubTab, setRequestedCapSubTab] = useState<'catalog' | 'external_ai' | 'oauth' | 'maps' | 'weather' | 'domestic' | 'mcp' | null>(null);
  const [authUser, setAuthUser] = useState<AuthenticatedUserProfile | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const canAccessControlPlane = canAccessInfrastructureSurface({
    authenticated: Boolean(authUser),
    role: authUser?.role || currentPrincipal?.role,
  });

  useEffect(() => {
    if (!canAccessControlPlane) {
      if (activeSection === 'workspace') {
        setActiveSection('chat');
        navigateBrowser('chat');
      }
      setModelGatewayOpen(false);
    }
  }, [canAccessControlPlane, activeSection]);

  // Streaming & Task Drawer State
  const [activeChatRunId, setActiveChatRunId] = useState<string | null>(null);
  const [disconnectedRunId, setDisconnectedRunId] = useState<string | null>(null);
  const [drawerRun, setDrawerRun] = useState<ChatRunDetails | null>(null);
  const sseUnsubRef = useRef<(() => void) | null>(null);
  const lastSeqRef = useRef<number>(0);

  const navigateBrowser = useCallback((section: WorkspaceSection, opts?: { conversationId?: string | null; subtab?: string }) => {
    let nextPath = '/';
    if (section === 'chat' && opts?.conversationId) {
      nextPath = `/chat/${encodeURIComponent(opts.conversationId)}`;
    } else if (section === 'personal') {
      nextPath = '/personal-agent';
    } else if (section === 'quantum') {
      nextPath = '/quantum';
    } else if (section === 'workspace') {
      const sub = opts?.subtab || 'dashboard';
      nextPath = sub === 'dashboard' ? '/workspace' : `/workspace/${encodeURIComponent(sub)}`;
    } else if (section === 'schedules') {
      nextPath = '/schedules';
    } else if (section === 'capabilities') {
      nextPath = '/capabilities';
    } else if (section === 'knowledge') {
      nextPath = '/knowledge';
    }
    if (window.location.pathname !== nextPath) {
      window.history.pushState({ section, ...opts }, '', nextPath);
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseUrlLocation(window.location.pathname);
      setActiveSection(parsed.section);
      setActiveWorkspaceSubtab(parsed.workspaceSubtab);
      if (parsed.section === 'chat' && parsed.conversationId) {
        setActiveConversationId(parsed.conversationId);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const syncDefaultsFromPersonalAgent = useCallback((profile?: PersonalAgentProfile | null) => {
    if (!profile) return;
    setActiveTargetId(profile.default_target_id || 'external-ai');
    setSelectedModelId(profile.default_model_id || 'auto');
    if (profile.preferred_project_id) {
      setActiveProjectId(profile.preferred_project_id);
    }
    // Personal-agent bindings are advisory only. Never pre-fill the Chat
    // Composer with skills/tools the user did not explicitly select.
    setSelectedSkillIds([]);
    setSelectedToolIds([]);
  }, []);

  const fetchAllPlatformData = useCallback(async () => {
    try {
      setGlobalError(null);
      const [
        healthRes,
        meRes,
        principalsRes,
        tenantsRes,
        projectsRes,
        membersRes,
        modelsRes,
        toolsRes,
        skillsRes,
        agentsRes,
        workflowsRes,
        runsRes,
        approvalsRes,
        auditsRes,
        metricsRes,
        targetsRes,
        kbRes,
        oauthRes,
        personalRes,
      ] = await Promise.all([
        apiFetch('/health').catch(() => null),
        apiFetch('/principals/me').catch(() => null),
        apiFetch('/principals').catch(() => null),
        apiFetch('/tenants').catch(() => null),
        apiFetch('/projects').catch(() => null),
        apiFetch('/members').catch(() => null),
        apiFetch('/models').catch(() => null),
        apiFetch('/tools').catch(() => null),
        apiFetch('/skills').catch(() => null),
        apiFetch('/agents').catch(() => null),
        apiFetch('/workflows').catch(() => null),
        apiFetch('/runs').catch(() => null),
        apiFetch('/approvals').catch(() => null),
        apiFetch('/audits').catch(() => null),
        apiFetch('/metrics').catch(() => null),
        apiFetch('/execution-targets').catch(() => null),
        apiFetch('/knowledge/collections').catch(() => null),
        apiFetch('/plugins/oauth/providers').catch(() => null),
        apiFetch<{ data: PersonalAgentWorkspaceState }>('/personal-agent').catch(() => null),
      ]);

      if (healthRes) setHealth(healthRes);
      if (meRes?.data) {
        setCurrentPrincipal(meRes.data);
        setActiveActorHeader(meRes.data.actor_id);
      }
      if (principalsRes?.data) setPrincipals(principalsRes.data);
      if (tenantsRes?.data) setTenants(tenantsRes.data);
      if (projectsRes?.data) {
        setProjects(projectsRes.data);
        if (projectsRes.data.length > 0 && !projectsRes.data.some((p: ProjectInfo) => p.id === activeProjectId)) {
          setActiveProjectId(projectsRes.data[0].id);
        }
      }
      if (membersRes?.data) setMembers(membersRes.data);
      if (modelsRes?.data) {
        setModels(modelsRes.data);
        if (modelsRes.data.length > 0) {
          setSelectedModelId((prev) =>
            prev || (modelsRes.data.some((m: ModelConfig) => m.id === 'auto') ? 'auto' : modelsRes.data[0].id),
          );
        }
      }
      if (toolsRes?.data) setTools(toolsRes.data);
      if (skillsRes?.data) setSkills(skillsRes.data);
      if (agentsRes?.data) setAgents(agentsRes.data);
      if (workflowsRes?.data) setWorkflows(workflowsRes.data);
      if (runsRes?.data) {
        setRuns(runsRes.data);
        if (runsRes.data.length > 0) {
          setLatestRun((prev) => prev || runsRes.data[0]);
        }
      }
      if (approvalsRes?.data) setApprovals(approvalsRes.data);
      if (auditsRes?.data) setAudits(auditsRes.data);
      if (metricsRes?.data) setMetrics(metricsRes.data);
      if (targetsRes?.data) setExecutionTargets(targetsRes.data);
      if (kbRes?.data) setKnowledgeCollections(kbRes.data);
      if (oauthRes?.data) setOauthProviders(oauthRes.data);
      if (personalRes?.data) {
        setPersonalState(personalRes.data);
        if (!initialPersonalSyncDoneRef.current && !initialRoute.conversationId) {
          initialPersonalSyncDoneRef.current = true;
          syncDefaultsFromPersonalAgent(personalRes.data.active_agent);
        }
      }
    } catch (err: any) {
      setGlobalError({
        code: err?.code || 'BOOTSTRAP_ERROR',
        message: err?.message || (language === 'zh' ? '无法加载控制面初始化数据' : 'Failed to load control-plane bootstrap data'),
        request_id: err?.request_id,
      });
    } finally {
      setLoadingBootstrap(false);
    }
  }, [activeProjectId, initialRoute.conversationId, language, syncDefaultsFromPersonalAgent]);

  const refreshPersonalState = useCallback(async (syncDefaults = true) => {
    try {
      const res = await apiFetch<{ data: PersonalAgentWorkspaceState }>('/personal-agent');
      if (res?.data) {
        setPersonalState(res.data);
        if (syncDefaults) {
          syncDefaultsFromPersonalAgent(res.data.active_agent);
        }
      }
    } catch {
      // non-fatal
    }
  }, [syncDefaultsFromPersonalAgent]);

  const refreshOAuthProviders = useCallback(async () => {
    try {
      const res = await apiFetch<{ data: OAuthProviderDetail[] }>('/plugins/oauth/providers');
      if (res?.data) setOauthProviders(res.data);
    } catch {
      // non-fatal
    }
  }, []);

  const refreshKnowledgeCollections = useCallback(async () => {
    try {
      const kbRes = await apiFetch<{ data: KnowledgeCollection[] }>('/knowledge/collections');
      if (kbRes?.data) setKnowledgeCollections(kbRes.data);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    const handleOAuthMessage = (event: MessageEvent) => {
      const origin = event.origin || '';
      const validOrigin =
        origin === window.location.origin ||
        origin.endsWith('.run.app') ||
        origin.includes('localhost') ||
        origin.includes('127.0.0.1');
      if (!validOrigin) return;

      const payload = event.data;
      if (!payload || typeof payload !== 'object') return;
      if (payload.type === 'OAUTH_AUTH_SUCCESS') {
        setOauthNotice({
          type: 'success',
          message: payload.message || (language === 'zh' ? 'OAuth 2.0 授权成功，令牌已安全保管在服务端。' : 'OAuth 2.0 authorization succeeded; token stored securely on server.'),
        });
        void refreshOAuthProviders();
        void fetchAllPlatformData();
      } else if (payload.type === 'OAUTH_AUTH_ERROR') {
        setOauthNotice({
          type: 'error',
          message: payload.message || (language === 'zh'
            ? `OAuth 2.0 授权未完成 (${payload.error_code || 'OAUTH_ERROR'})`
            : `OAuth 2.0 authorization incomplete (${payload.error_code || 'OAUTH_ERROR'})`),
        });
      }
    };

    window.addEventListener('message', handleOAuthMessage);
    return () => window.removeEventListener('message', handleOAuthMessage);
  }, [fetchAllPlatformData, refreshOAuthProviders, language]);

  const handleStartPluginOAuth = async (pluginId: string) => {
    setOauthNotice(null);
    const knownProvider = oauthProviders.find((p) => p.plugin_id === pluginId);
    if (knownProvider && knownProvider.oauth_ready === false) {
      if (knownProvider.status === 'CONNECTED') {
        setOauthNotice({
          type: 'success',
          message:
            language === 'zh'
              ? `GitHub 已通过服务端 Token Vault 的 PAT 完成连接${knownProvider.account_label ? `（${knownProvider.account_label}）` : ''}，无需配置 GITHUB_OAUTH_CLIENT_ID / SECRET 即可使用。若要切换为标准 OAuth App，请在下方登记 Client ID 与 Secret。`
              : `GitHub is connected through the server Token Vault PAT${knownProvider.account_label ? ` (${knownProvider.account_label})` : ''}; no GITHUB_OAUTH_CLIENT_ID / SECRET is required. Register a Client ID and Secret below only if you want the standard OAuth App flow.`,
        });
        setActiveSection('capabilities');
        setRequestedCapSubTab('oauth');
        navigateBrowser('capabilities');
        return;
      }
      const missingEnvs: string[] = [];
      if (!knownProvider.client_configured) missingEnvs.push(knownProvider.client_id_env);
      if (!knownProvider.secret_configured) missingEnvs.push(knownProvider.client_secret_env);
      setOauthNotice({
        type: 'info',
        message:
          language === 'zh'
            ? `${knownProvider.name_zh} 尚未配置完整的服务端 OAuth 凭据。请按下方回调地址完成第三方 OAuth 应用登记并注入 Secrets；如暂不配置 Secrets，管理员可直接点击卡片上的「PAT 免 Secrets 连接」完成绑定。`
            : `${knownProvider.name} server OAuth credentials are not configured yet. Register the callback URLs below in your OAuth app, or use "Connect via PAT" directly without Secrets.`,
        redirectUri: knownProvider.redirect_uri,
        requiredEnv: missingEnvs.length > 0 ? missingEnvs : [knownProvider.client_id_env, knownProvider.client_secret_env],
        dashboardUrl: knownProvider.dashboard_url,
      });
      setActiveSection('capabilities');
      setRequestedCapSubTab('oauth');
      navigateBrowser('capabilities');
      return;
    }
    try {
      const res = await apiFetch<{
        data: { url: string; state: string; redirect_uri: string; scopes: string[]; provider: string };
      }>(`/plugins/${encodeURIComponent(pluginId)}/oauth/url`);
      const authUrl = res?.data?.url;
      if (!authUrl) {
        setOauthNotice({
          type: 'error',
          message: language === 'zh' ? '服务端未返回有效的 OAuth 2.0 授权地址。' : 'Server did not return a valid OAuth 2.0 authorization URL.',
        });
        return;
      }

      const popup = window.open(authUrl, 'oauth_popup', 'width=600,height=700,noopener=no');
      if (!popup) {
        setOauthNotice({
          type: 'info',
          message: language === 'zh'
            ? `浏览器拦截了弹窗，请允许弹窗或复制此授权链接前往完成授权：${authUrl}`
            : `Popup blocked by browser. Allow popups or open authorization link: ${authUrl}`,
          redirectUri: res.data.redirect_uri,
        });
        setActiveSection('capabilities');
        setRequestedCapSubTab('oauth');
        navigateBrowser('capabilities');
      } else {
        setOauthNotice({
          type: 'info',
          message: language === 'zh'
            ? '已在外部安全窗口打开第三方 OAuth 2.0 授权页，授权完成后将自动同步状态。'
            : 'Opened third-party OAuth 2.0 authorization page in an external window; status will sync automatically.',
          redirectUri: res.data.redirect_uri,
        });
      }
    } catch (err: any) {
      setOauthNotice({
        type: 'error',
        message: err?.message || (language === 'zh' ? '无法发起 OAuth 2.0 授权' : 'Unable to initiate OAuth 2.0 authorization'),
        redirectUri: err?.details?.redirect_uri,
        requiredEnv: err?.details?.required_env,
        dashboardUrl: err?.details?.dashboard_url,
      });
      setActiveSection('capabilities');
      setRequestedCapSubTab('oauth');
      navigateBrowser('capabilities');
    }
  };

  const fetchConversations = useCallback(async (search = conversationSearch) => {
    setLoadingConversations(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('query', search.trim());
      const res = await apiFetch<{ items: ConversationRecord[] }>(`/conversations?${qs.toString()}`);
      const items = res.items || [];
      setConversations(items);
      return items;
    } catch (err: any) {
      setGlobalError({
        code: err?.code || 'CONVERSATION_LIST_ERROR',
        message: err?.message || (language === 'zh' ? '获取会话列表失败' : 'Failed to fetch conversation list'),
        request_id: err?.request_id,
      });
      return [];
    } finally {
      setLoadingConversations(false);
    }
  }, [conversationSearch, language]);

  const applySSEEvent = useCallback((env: SSEEventEnvelope) => {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== env.message_id) return m;
        const next: ChatMessage = {
          ...m,
          run_details: m.run_details
            ? {
                ...m.run_details,
                steps: [...m.run_details.steps],
                tool_calls: [...m.run_details.tool_calls],
                logs: [...m.run_details.logs],
                artifacts: [...m.run_details.artifacts],
                token_usage: { ...m.run_details.token_usage },
              }
            : undefined,
        };

        switch (env.event) {
          case 'message.delta':
            next.content = `${next.content}${env.data.delta || ''}`;
            next.status = 'streaming';
            break;
          case 'agent.plan':
            if (next.run_details && Array.isArray(env.data.steps)) {
              next.run_details.steps = env.data.steps;
            }
            break;
          case 'agent.step.updated':
            if (next.run_details) {
              next.run_details.steps = next.run_details.steps.map((s) =>
                s.step_id === env.data.step_id
                  ? { ...s, status: env.data.status, output_summary: env.data.output_summary || s.output_summary }
                  : s,
              );
            }
            break;
          case 'tool.started':
            if (next.run_details) {
              next.run_details.tool_calls = next.run_details.tool_calls.map((tc) =>
                tc.tool_call_id === env.data.tool_call_id ? { ...tc, status: 'RUNNING' } : tc,
              );
            }
            break;
          case 'tool.progress':
            if (next.run_details) {
              next.run_details.tool_calls = next.run_details.tool_calls.map((tc) =>
                tc.tool_call_id === env.data.tool_call_id
                  ? { ...tc, progress: env.data.progress, status_text: env.data.status_text }
                  : tc,
              );
            }
            break;
          case 'tool.completed':
            if (next.run_details) {
              next.run_details.tool_calls = next.run_details.tool_calls.map((tc) =>
                tc.tool_call_id === env.data.tool_call_id
                  ? { ...tc, status: 'COMPLETED', progress: 100, result_summary: env.data.result_summary || tc.result_summary }
                  : tc,
              );
            }
            break;
          case 'run.completed':
            if (next.run_details) {
              next.run_details.status = 'SUCCEEDED';
              next.run_details.duration_ms = env.data.result?.duration_ms;
              if (Array.isArray(env.data.artifacts)) {
                next.run_details.artifacts = env.data.artifacts;
              }
            }
            break;
          case 'message.completed':
            next.status = env.data.finish_reason === 'waiting_confirmation' ? 'waiting_confirmation' : 'completed';
            if (next.run_details && env.data.usage) {
              next.run_details.token_usage = env.data.usage;
            }
            break;
          case 'message.failed':
            next.status = 'failed';
            next.error = {
              code: env.data.error_code || 'RUN_FAILED',
              message: env.data.message || (language === 'zh' ? '执行失败' : 'Execution failed'),
              request_id: env.data.request_id || next.request_id,
              retryable: true,
            };
            if (next.run_details) next.run_details.status = 'FAILED';
            break;
          case 'run.cancelled':
            next.status = 'cancelled';
            if (next.run_details) next.run_details.status = 'CANCELLED';
            break;
        }

        if (next.run_details) {
          setDrawerRun((cur) => (cur?.run_id === next.run_details?.run_id ? next.run_details! : cur));
        }
        return next;
      }),
    );

    if (env.event === 'message.completed' || env.event === 'run.cancelled' || env.event === 'message.failed') {
      setActiveChatRunId((cur) => (cur === env.run_id ? null : cur));
      setDisconnectedRunId((cur) => (cur === env.run_id ? null : cur));
      void fetchConversations();
    }
  }, [fetchConversations]);

  const activeConvIdRef = useRef<string | null>(activeConversationId);
  activeConvIdRef.current = activeConversationId;

  const reconcileConversationRun = useCallback(async (conversationId: string, runId: string) => {
    try {
      const res = await apiFetch<{
        data: { conversation: ConversationRecord; messages: ChatMessage[]; active_run: ChatRunDetails | null };
      }>(`/conversations/${encodeURIComponent(conversationId)}`);
      if (!res?.data?.messages) return;

      const targetMsg = res.data.messages.find((m) => m.run_id === runId);
      const isTerminal =
        !targetMsg ||
        targetMsg.status === 'completed' ||
        targetMsg.status === 'failed' ||
        targetMsg.status === 'cancelled' ||
        targetMsg.status === 'waiting_confirmation' ||
        (targetMsg.run_details && targetMsg.run_details.status !== 'RUNNING');

      if (activeConvIdRef.current === conversationId) {
        setMessages(res.data.messages);
        setActiveConversation(res.data.conversation);
        if (targetMsg?.run_details) {
          setDrawerRun((cur) => (cur?.run_id === runId ? targetMsg.run_details! : cur));
        }
      }

      if (isTerminal) {
        setActiveChatRunId((cur) => (cur === runId ? null : cur));
        setDisconnectedRunId((cur) => (cur === runId ? null : cur));
        void fetchConversations();
      }
    } catch {
      // non-fatal background reconcile
    }
  }, [fetchConversations]);

  useEffect(() => {
    if (!activeChatRunId || !activeConversationId) return;
    const convId = activeConversationId;
    const runId = activeChatRunId;
    const timer = setInterval(() => {
      void reconcileConversationRun(convId, runId);
    }, 2500);
    return () => clearInterval(timer);
  }, [activeChatRunId, activeConversationId, reconcileConversationRun]);

  const attachRunStream = useCallback((runId: string, conversationId: string, cursor = 0) => {
    sseUnsubRef.current?.();
    lastSeqRef.current = cursor;
    setActiveChatRunId(runId);
    setDisconnectedRunId(null);

    const unsub = subscribeRunSSE(runId, {
      cursor,
      onEvent: (env) => {
        if (typeof env.sequence === 'number') {
          lastSeqRef.current = Math.max(lastSeqRef.current, env.sequence);
        }
        applySSEEvent(env);
      },
      onError: () => {
        setDisconnectedRunId(runId);
        void reconcileConversationRun(conversationId, runId);
      },
      onClose: () => {
        void reconcileConversationRun(conversationId, runId);
      },
    });
    sseUnsubRef.current = unsub;
  }, [applySSEEvent, reconcileConversationRun]);

  const loadConversationDetail = useCallback(async (conversationId: string) => {
    sseUnsubRef.current?.();
    sseUnsubRef.current = null;
    setLoadingMessages(true);
    setMessages([]);
    setActiveChatRunId(null);
    setDisconnectedRunId(null);

    try {
      const res = await apiFetch<{
        data: { conversation: ConversationRecord; messages: ChatMessage[]; active_run: ChatRunDetails | null };
      }>(`/conversations/${encodeURIComponent(conversationId)}`);

      const { conversation, messages: loadedMsgs, active_run } = res.data;
      setActiveConversation(conversation);
      setMessages(loadedMsgs || []);
      setActiveProjectId(conversation.project_id);
      setActiveTargetId(conversation.execution_target || 'external-ai');
      setSelectedModelId(
        !conversation.model_id ||
          conversation.model_id === 'fake_gpt4o_mini' ||
          conversation.model_id === 'model_gemini_2_5_pro' ||
          conversation.model_id === 'gemini-2.5-pro'
          ? 'auto'
          : conversation.model_id,
      );
      setExecutionMode(conversation.execution_mode || 'auto');

      if (active_run && active_run.status === 'RUNNING') {
        attachRunStream(active_run.run_id, conversationId, 0);
      }
    } catch (err: any) {
      setGlobalError({
        code: err?.code || 'CONVERSATION_LOAD_ERROR',
        message: err?.message || (language === 'zh' ? '恢复会话失败' : 'Failed to load conversation'),
        request_id: err?.request_id,
      });
    } finally {
      setLoadingMessages(false);
    }
  }, [attachRunStream, language]);

  // Initial load & URL recovery
  useEffect(() => {
    void (async () => {
      await fetchAllPlatformData();
      const list = await fetchConversations('');
      if (initialRoute.section === 'chat' && initialRoute.conversationId) {
        const targetId = list.some((c) => c.id === initialRoute.conversationId)
          ? initialRoute.conversationId
          : null;
        if (targetId) {
          setActiveConversationId(targetId);
          await loadConversationDetail(targetId);
        }
      }
    })();

    return () => {
      sseUnsubRef.current?.();
    };
  }, []);

  // Live search filter debounce
  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchConversations(conversationSearch);
    }, 180);
    return () => clearTimeout(timer);
  }, [conversationSearch, fetchConversations]);

  // Create new Personal Agent session (automatically activates override if specified)
  const handleCreateAgentSession = async (profileOverride?: PersonalAgentProfile) => {
    const targetProfile = profileOverride || personalState?.active_agent || null;
    try {
      if (profileOverride && personalState?.active_agent_id !== profileOverride.id) {
        await apiFetch(`/personal-agent/profiles/${encodeURIComponent(profileOverride.id)}/activate`, {
          method: 'POST',
        });
        await refreshPersonalState(true);
      } else if (targetProfile) {
        syncDefaultsFromPersonalAgent(targetProfile);
      }

      const targetId = targetProfile?.default_target_id || activeTargetId || 'external-ai';
      const inferredMode: ConversationMode =
        targetId === 'target-control-plane' || targetId === 'eph-bootstrap' ? 'task' : 'chat';

      const res = await apiFetch<{ conversation_id: string; data: ConversationRecord }>('/conversations', {
        method: 'POST',
        body: {
          mode: inferredMode,
          project_id: targetProfile?.preferred_project_id || activeProjectId,
          execution_target: targetId,
          model_id: targetProfile?.default_model_id || selectedModelId,
          personal_agent_id: targetProfile?.id,
        },
      });
      await fetchConversations(conversationSearch);
      setActiveSection('chat');
      setActiveConversationId(res.conversation_id);
      navigateBrowser('chat', { conversationId: res.conversation_id });
      await loadConversationDetail(res.conversation_id);
    } catch (err: any) {
      setGlobalError({
        code: err?.code || 'CREATE_CONVERSATION_FAILED',
        message: err?.message || (language === 'zh' ? '新建智能体会话失败' : 'Failed to create agent session'),
        request_id: err?.request_id,
      });
    }
  };

  const handleSelectConversation = async (conversationId: string) => {
    setActiveSection('chat');
    setActiveConversationId(conversationId);
    navigateBrowser('chat', { conversationId });
    await loadConversationDetail(conversationId);
  };

  const handleRenameConversation = async (conversationId: string, title: string) => {
    try {
      await apiFetch(`/conversations/${encodeURIComponent(conversationId)}`, {
        method: 'PATCH',
        body: { title },
      });
      await fetchConversations(conversationSearch);
      if (activeConversationId === conversationId) {
        setActiveConversation((prev) => (prev ? { ...prev, title } : prev));
      }
    } catch (err: any) {
      setGlobalError({
        code: err?.code || 'RENAME_FAILED',
        message: err?.message || (language === 'zh' ? '重命名会话失败' : 'Failed to rename conversation'),
        request_id: err?.request_id,
      });
    }
  };

  const handleDeleteConversation = async (conversationId: string) => {
    try {
      await apiFetch(`/conversations/${encodeURIComponent(conversationId)}`, { method: 'DELETE' });
      const nextList = await fetchConversations(conversationSearch);
      if (activeConversationId === conversationId) {
        const nextId = nextList[0]?.id || null;
        setActiveConversationId(nextId);
        navigateBrowser('chat', { conversationId: nextId });
        if (nextId) {
          await loadConversationDetail(nextId);
        } else {
          setActiveConversation(null);
          setMessages([]);
        }
      }
    } catch (err: any) {
      setGlobalError({
        code: err?.code || 'DELETE_FAILED',
        message: err?.message || (language === 'zh' ? '删除会话失败' : 'Failed to delete conversation'),
        request_id: err?.request_id,
      });
    }
  };

  // Submit Chat Message (or confirmed_plan_hash retry)
  const submitMessage = async (opts: {
    contentOverride?: string;
    targetOverride?: string;
    confirmedPlanHash?: string;
  } = {}) => {
    const convKey = activeConversationId || '__new__';
    const rawText = (opts.contentOverride ?? draftsByConv[convKey] ?? '').trim();
    if (!rawText || isSubmitting) return;

    setIsSubmitting(true);
    setGlobalError(null);

    try {
      const requestedTargetId = opts.targetOverride || activeTargetId;
      const infrastructureTarget = ['target-control-plane', 'eph-bootstrap', 'local-runner'].includes(
        requestedTargetId,
      );
      const resolvedTargetId =
        infrastructureTarget && !canAccessControlPlane ? 'cloud-sandbox' : requestedTargetId;
      const resolvedPersonalAgentId =
        activeConversation?.personal_agent_id || personalState?.active_agent_id;
      let targetConvId = activeConversationId;
      if (!targetConvId) {
        const created = await apiFetch<{ conversation_id: string }>('/conversations', {
          method: 'POST',
          body: {
            mode:
              resolvedTargetId === 'target-control-plane' || resolvedTargetId === 'eph-bootstrap'
                ? 'task'
                : 'chat',
            project_id: activeProjectId,
            execution_target: resolvedTargetId,
            model_id: selectedModelId,
            personal_agent_id: resolvedPersonalAgentId,
          },
        });
        targetConvId = created.conversation_id;
        setActiveConversationId(targetConvId);
        navigateBrowser('chat', { conversationId: targetConvId });
      }

      const readyAttachmentIds = attachments
        .filter((a) => a.status === 'ready' && a.file_id)
        .map((a) => a.file_id!);

      const res = await apiFetch<{
        request_id: string;
        run_id: string;
        data: { user_message: ChatMessage; assistant_message: ChatMessage; run: ChatRunDetails };
      }>(`/conversations/${encodeURIComponent(targetConvId)}/messages`, {
        method: 'POST',
        body: {
          content: rawText,
          attachments: readyAttachmentIds,
          knowledge_refs: knowledgeRefs,
          model: selectedModelId,
          execution_mode: executionMode,
          project_id: activeProjectId,
          skills: selectedSkillIds,
          tools: selectedToolIds,
          execution_target: resolvedTargetId,
          personal_agent_id: resolvedPersonalAgentId,
          confirmed_plan_hash: opts.confirmedPlanHash,
        },
      });

      // Clear draft ONLY after confirmed 201 persistence
      if (!opts.contentOverride) {
        setDraftsByConv((prev) => ({ ...prev, [convKey]: '', [targetConvId!]: '' }));
        setAttachments([]);
      }

      setMessages((prev) => [...prev, res.data.user_message, res.data.assistant_message]);
      await fetchConversations(conversationSearch);

      if (res.data.run.status === 'RUNNING') {
        attachRunStream(res.run_id, targetConvId, 0);
      }
    } catch (err: any) {
      // Preserve draft on failure and surface structured diagnostic error
      setGlobalError({
        code: err?.code || 'MESSAGE_SEND_FAILED',
        message: err?.message || (language === 'zh' ? '发送消息失败' : 'Failed to send message'),
        request_id: err?.request_id,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleStopRun = async (runId: string) => {
    try {
      const res = await apiFetch<{ data: ChatRunDetails }>(`/runs/${encodeURIComponent(runId)}/cancel`, {
        method: 'POST',
      });
      sseUnsubRef.current?.();
      setActiveChatRunId(null);
      setDisconnectedRunId(null);
      setMessages((prev) =>
        prev.map((m) =>
          m.run_id === runId
            ? {
                ...m,
                status: 'cancelled',
                run_details: res.data || (m.run_details ? { ...m.run_details, status: 'CANCELLED' } : undefined),
              }
            : m,
        ),
      );
      if (drawerRun?.run_id === runId && res.data) {
        setDrawerRun(res.data);
      }
      await fetchConversations(conversationSearch);
    } catch (err: any) {
      setGlobalError({
        code: err?.code || 'CANCEL_FAILED',
        message: err?.message || (language === 'zh' ? '停止运行失败' : 'Failed to stop run'),
        request_id: err?.request_id,
      });
    }
  };

  const handleFeedback = async (messageId: string, feedback: 'up' | 'down' | null) => {
    if (!activeConversationId) return;
    setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, feedback } : m)));
    try {
      await apiFetch(`/conversations/${encodeURIComponent(activeConversationId)}/messages/${encodeURIComponent(messageId)}/feedback`, {
        method: 'PATCH',
        body: { feedback },
      });
    } catch {
      // non-fatal
    }
  };

  const handleRegenerate = (assistantMsg: ChatMessage) => {
    const idx = messages.findIndex((m) => m.id === assistantMsg.id);
    for (let i = idx - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        void submitMessage({ contentOverride: messages[i].content });
        return;
      }
    }
  };

  const handleConfirmPlanHash = (assistantMsg: ChatMessage, planHash: string) => {
    const idx = messages.findIndex((m) => m.id === assistantMsg.id);
    for (let i = idx - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        void submitMessage({
          contentOverride: messages[i].content,
          confirmedPlanHash: planHash,
        });
        return;
      }
    }
  };

  // Existing control plane handlers (for Workspace & Capabilities views)
  const handleSwitchPrincipal = async (actorId: string) => {
    try {
      const res = await apiFetch<{ data: Principal }>('/principals/switch', {
        method: 'POST',
        body: { actor_id: actorId },
      });
      if (res.data) {
        setCurrentPrincipal(res.data);
        setActiveActorHeader(res.data.actor_id);
        await fetchAllPlatformData();
        await fetchConversations(conversationSearch);
      }
    } catch (err: any) {
      setGlobalError({
        code: err?.code || 'SWITCH_PRINCIPAL_FAILED',
        message: err?.message || (language === 'zh' ? '切换身份失败' : 'Failed to switch principal'),
        request_id: err?.request_id,
      });
    }
  };

  const handleAuthSuccess = async (payload: {
    token: string;
    user: AuthenticatedUserProfile;
    principal: Principal;
  }) => {
    setAuthSessionToken(payload.token);
    setActiveActorHeader(null);
    setAuthUser(payload.user);
    setCurrentPrincipal(payload.principal);
    await fetchAllPlatformData();
    await fetchConversations(conversationSearch);
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } catch {
      // non-fatal
    }
    setAuthSessionToken(null);
    setAuthUser(null);
    await fetchAllPlatformData();
    await fetchConversations(conversationSearch);
  };

  const handleInviteMember = async (data: { name: string; email: string; role: UserRole; project_ids: string[] }) => {
    await apiFetch('/members', { method: 'POST', body: data });
    await fetchAllPlatformData();
  };

  const handleRevokeMember = async (userId: string) => {
    await apiFetch(`/members/${encodeURIComponent(userId)}/revoke`, { method: 'POST' });
    await fetchAllPlatformData();
  };

  const handleUpdateAgent = async (
    id: string,
    payload: { name?: string; description?: string; current_draft?: any } | any,
  ) => {
    const body =
      payload && typeof payload === 'object' && ('current_draft' in payload || 'name' in payload || 'description' in payload)
        ? payload
        : { current_draft: payload };
    await apiFetch(`/agents/${encodeURIComponent(id)}`, { method: 'PUT', body });
    await fetchAllPlatformData();
  };

  const handleListAgentMemory = async (id: string): Promise<any[]> => {
    const res = await apiFetch<{ entries?: any[] }>(`/agents/${encodeURIComponent(id)}/memory`);
    return Array.isArray(res.entries) ? res.entries : [];
  };

  const handleCreateAgentMemory = async (
    id: string,
    payload: { kind: string; content: string; tags?: string[]; importance?: number },
  ) => {
    return apiFetch(`/agents/${encodeURIComponent(id)}/memory`, { method: 'POST', body: payload });
  };

  const handleDeleteAgentMemory = async (id: string, memoryId: string) => {
    await apiFetch(`/agents/${encodeURIComponent(id)}/memory/${encodeURIComponent(memoryId)}`, { method: 'DELETE' });
  };

  const handleConsolidateAgentMemory = async (id: string) => {
    return apiFetch(`/agents/${encodeURIComponent(id)}/memory/consolidate`, { method: 'POST', body: {} });
  };

  const handleLoadAgentEvaluations = async (id: string) => {
    const res = await apiFetch(`/agents/${encodeURIComponent(id)}/evaluations`);
    return res?.data || [];
  };

  const handleRunAgentEvaluation = async (id: string, cases: any[]) => {
    return apiFetch(`/agents/${encodeURIComponent(id)}/evaluations/run`, {
      method: 'POST',
      body: { cases },
    });
  };

  const handleRunAgentTeam = async (id: string, goal: string, assignments: any[]) => {
    return apiFetch(`/agents/${encodeURIComponent(id)}/team-run`, {
      method: 'POST',
      body: { goal, assignments },
    });
  };

  const handlePublishAgent = async (id: string) => {
    await apiFetch(`/agents/${encodeURIComponent(id)}/publish`, { method: 'POST' });
    await fetchAllPlatformData();
  };

  const handleRollbackAgent = async (id: string, version: string) => {
    await apiFetch(`/agents/${encodeURIComponent(id)}/rollback`, {
      method: 'POST',
      body: { version, restore_draft: true },
    });
    await fetchAllPlatformData();
  };

  const handleRunAgent = async (id: string, inputQuery: string) => {
    setLoadingRun(true);
    try {
      const res = await apiFetch<{ data: Run }>(`/agents/${encodeURIComponent(id)}/run`, {
        method: 'POST',
        body: { input_query: inputQuery },
      });
      setLatestRun(res.data);
      await fetchAllPlatformData();
      return res.data;
    } catch (err: any) {
      setGlobalError({
        code: err?.code || 'AGENT_RUN_FAILED',
        message: err?.message || (language === 'zh' ? 'Agent 运行失败' : 'Agent run failed'),
        request_id: err?.request_id,
      });
      return null;
    } finally {
      setLoadingRun(false);
    }
  };

  const handleCreateAgent = async (name: string, description: string) => {
    const res = await apiFetch<{ data: AgentDefinition }>('/agents', { method: 'POST', body: { name, description } });
    await fetchAllPlatformData();
    return res.data || null;
  };

  const handleDeleteAgent = async (id: string) => {
    await apiFetch(`/agents/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await fetchAllPlatformData();
  };

  const handleCreateWorkflow = async (payload: {
    name: string;
    description?: string;
    nodes: any[];
    edges: any[];
  }) => {
    const res = await apiFetch<{ data: WorkflowDefinition; validation: any }>('/workflows', {
      method: 'POST',
      body: payload,
    });
    await fetchAllPlatformData();
    return res;
  };

  const handleUpdateWorkflow = async (
    id: string,
    payload: { name?: string; description?: string; nodes: any[]; edges: any[] },
  ) => {
    const res = await apiFetch<{ data: WorkflowDefinition; validation: any }>(`/workflows/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: payload,
    });
    await fetchAllPlatformData();
    return res;
  };

  const handleDeleteWorkflow = async (id: string) => {
    await apiFetch(`/workflows/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await fetchAllPlatformData();
  };

  const handleValidateDAG = async (wfId: string) => {
    const res = await apiFetch<{ data: any }>(`/workflows/${encodeURIComponent(wfId)}/validate`, {
      method: 'POST',
      body: {},
    });
    return res.data;
  };

  const handlePublishWorkflow = async (wfId: string) => {
    await apiFetch(`/workflows/${encodeURIComponent(wfId)}/publish`, { method: 'POST' });
    await fetchAllPlatformData();
  };

  const handleRollbackWorkflow = async (wfId: string, version: string) => {
    await apiFetch(`/workflows/${encodeURIComponent(wfId)}/rollback`, {
      method: 'POST',
      body: { version, restore_draft: true },
    });
    await fetchAllPlatformData();
  };

  const handleRunWorkflow = async (wfId: string, inputParams?: Record<string, any>) => {
    const res = await apiFetch<{ data: Run }>(`/workflows/${encodeURIComponent(wfId)}/run`, {
      method: 'POST',
      body: { input_params: inputParams || { target_cluster: 'prod-us-east', mode: 'kahn-dag' } },
    });
    if (res.data) setLatestRun(res.data);
    await fetchAllPlatformData();
    return res.data;
  };

  const handleDecideApproval = async (id: string, decision: 'APPROVE' | 'REJECT', reason?: string) => {
    try {
      await apiFetch(`/approvals/${encodeURIComponent(id)}/decide`, {
        method: 'POST',
        body: { decision, reason },
      });
      await fetchAllPlatformData();
    } catch (err: any) {
      setGlobalError({
        code: err?.code || 'APPROVAL_BLOCKED',
        message: err?.message || (language === 'zh' ? '审批决策被拒绝' : 'Approval decision rejected'),
        request_id: err?.request_id,
      });
    }
  };

  const handleToggleTool = async (id: string) => {
    try {
      await apiFetch(`/tools/${encodeURIComponent(id)}/toggle`, { method: 'POST' });
      await fetchAllPlatformData();
    } catch (err: any) {
      setGlobalError({
        code: err?.code || 'TOOL_TOGGLE_FORBIDDEN',
        message: err?.message || (language === 'zh' ? '无权限切换工具状态' : 'Insufficient permissions to toggle tool state'),
        request_id: err?.request_id,
      });
    }
  };

  const handleTestTool = async (id: string, args: Record<string, any>, confirmedPlanHash?: string) => {
    return apiFetch(`/tools/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: confirmedPlanHash ? { args, confirmed_plan_hash: confirmedPlanHash } : { args },
    });
  };

  const handleTriggerQuickRun = (inputQuery?: string) => {
    if (agents.length > 0) {
      void handleRunAgent(agents[0].id, inputQuery || 'Check cluster health');
    }
  };

  const convDraftKey = activeConversationId || '__new__';
  const currentDraft = draftsByConv[convDraftKey] || '';
  const activeRunObj =
    messages.find((m) => m.run_id && m.run_id === activeChatRunId)?.run_details ||
    [...messages].reverse().find((m) => m.run_details)?.run_details ||
    null;

  const activeProjectName = projects.find((p) => p.id === activeProjectId)?.name;
  const activePersonalAgent = personalState?.active_agent || null;
  const sectionLabel =
    activeSection === 'personal'
      ? language === 'zh'
        ? '个人代理与记忆中心'
        : 'Personal Agent & Memory Hub'
      : activeSection === 'quantum'
        ? language === 'zh'
          ? '量子计算 AI Agent 工作台'
          : 'Quantum Computing AI Agent Console'
        : activeSection === 'schedules'
        ? language === 'zh'
          ? '自主定时巡检'
          : 'Autonomous Schedules'
        : activeSection === 'capabilities'
          ? language === 'zh'
            ? '技能、工具与连接器'
            : 'Skills & Connectors'
          : activeSection === 'knowledge'
            ? language === 'zh'
              ? '个人与团队知识库'
              : 'Knowledge Library'
            : activeSection === 'workspace'
              ? language === 'zh'
                ? '控制面与裸金属工程'
                : 'Control Plane & Fleet Engineering'
              : undefined;

  if (loadingBootstrap) {
    return (
      <div className="h-screen w-full bg-[#F8FAFC] text-slate-600 flex items-center justify-center text-sm font-mono">
        {language === 'zh'
          ? '正在初始化 Nova Atlas…'
          : 'Initializing Nova Atlas…'}
      </div>
    );
  }

  return (
    <div className="h-screen w-full flex overflow-hidden bg-[#F8FAFC] text-slate-900 font-sans">
      {/* Left Navigation + Conversations Sidebar */}
      <NavigationSidebar
        activeSection={activeSection}
        activeWorkspaceSubtab={activeWorkspaceSubtab}
        onSelectSection={(sec, subtab) => {
          setActiveSection(sec);
          if (subtab) setActiveWorkspaceSubtab(subtab);
          navigateBrowser(sec, { conversationId: activeConversationId, subtab });
        }}
        activePersonalAgent={activePersonalAgent}
        onNewAgentSession={() => void handleCreateAgentSession()}
        onOpenModelGateway={() => setModelGatewayOpen(true)}
        conversations={conversations}
        activeConversationId={activeConversationId}
        loadingConversations={loadingConversations}
        conversationSearch={conversationSearch}
        onConversationSearchChange={setConversationSearch}
        onSelectConversation={(id) => void handleSelectConversation(id)}
        onRenameConversation={handleRenameConversation}
        onDeleteConversation={handleDeleteConversation}
        projects={projects}
        activeProjectId={activeProjectId}
        onSelectProject={(pid) => setActiveProjectId(pid)}
        currentPrincipal={currentPrincipal}
        authUser={authUser}
        principals={principals}
        onSwitchPrincipal={(aid) => void handleSwitchPrincipal(aid)}
        onOpenAuthModal={() => setShowAuthModal(true)}
        onLogout={() => void handleLogout()}
        language={language}
        onSetLanguage={setLanguage}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      {/* Right Main Workspace Viewport (No Permanent 3rd Column) */}
      <main className="flex-1 min-w-0 h-full flex flex-col bg-[#F8FAFC]">
        <ChatHeader
          conversation={activeSection === 'chat' ? activeConversation : null}
          activePersonalAgent={activePersonalAgent}
          sectionLabel={sectionLabel}
          activeRun={activeSection === 'chat' && shouldShowExecutionCard(activeRunObj) ? activeRunObj : null}
          projectName={activeProjectName}
          onToggleMobileNav={() => setMobileNavOpen(true)}
          onRenameConversation={handleRenameConversation}
          onOpenTaskDetails={(run) => setDrawerRun(run)}
          globalError={globalError}
          onRetrySync={() => void fetchAllPlatformData()}
        />

        <ErrorBoundary
          scopeLabel={activeSection}
          language={language}
          onResetView={() => {
            setActiveSection('chat');
            navigateBrowser('chat', { conversationId: activeConversationId });
          }}
        >
          {activeSection === 'personal' && (
            <PersonalAgentHubView
              personalState={personalState}
              executionTargets={executionTargets}
              projects={projects}
              models={models}
              skills={skills}
              tools={tools}
              onRefreshPersonalState={() => refreshPersonalState(true)}
              onStartAgentSession={(profile) => handleCreateAgentSession(profile)}
            />
          )}

          {activeSection === 'quantum' && <QuantumAgentView />}

          {activeSection === 'chat' && (
            <div className="flex-1 min-h-0 flex flex-col">
              <MessageTimeline
                conversation={activeConversation}
                messages={messages}
                loading={loadingMessages}
                disconnectedRunId={disconnectedRunId}
                activePersonalAgent={activePersonalAgent}
                pinnedMemories={personalState?.memories || []}
                showInfrastructureStarters={canAccessControlPlane}
                onOpenPersonalHub={() => {
                  setActiveSection('personal');
                  navigateBrowser('personal');
                }}
                onQuickPrompt={(prompt, targetOverride) =>
                  void submitMessage({ contentOverride: prompt, targetOverride })
                }
                onOpenTaskDetails={(run) => setDrawerRun(run)}
                onRegenerate={handleRegenerate}
                onEditResend={(userMsg) =>
                  setDraftsByConv((prev) => ({ ...prev, [convDraftKey]: userMsg.content }))
                }
                onFeedback={(mid, fb) => void handleFeedback(mid, fb)}
                onConfirmPlanHash={handleConfirmPlanHash}
                onCancelRun={(rid) => void handleStopRun(rid)}
                onReconnectStream={(rid) => attachRunStream(rid, activeConversationId || '', lastSeqRef.current)}
              />

              <Composer
                draft={currentDraft}
                onChangeDraft={(text) =>
                  setDraftsByConv((prev) => ({ ...prev, [convDraftKey]: text }))
                }
                attachments={attachments}
                onChangeAttachments={setAttachments}
                knowledgeRefs={knowledgeRefs}
                showInfrastructureControls={canAccessControlPlane}
                onToggleKnowledgeRef={(kref) =>
                  setKnowledgeRefs((prev) =>
                    prev.some((x) => x.document_id === kref.document_id)
                      ? prev.filter((x) => x.document_id !== kref.document_id)
                      : [...prev, kref],
                  )
                }
                collections={knowledgeCollections}
                executionTargets={executionTargets}
                activeTargetId={activeTargetId}
                onSelectTarget={setActiveTargetId}
                projects={projects}
                activeProjectId={activeProjectId}
                onSelectProject={setActiveProjectId}
                skills={skills}
                selectedSkillIds={selectedSkillIds}
                onToggleSkill={(sid) =>
                  setSelectedSkillIds((prev) =>
                    prev.includes(sid) ? prev.filter((id) => id !== sid) : [...prev, sid],
                  )
                }
                tools={tools}
                selectedToolIds={selectedToolIds}
                oauthProviders={oauthProviders}
                onToggleTool={(tid) =>
                  setSelectedToolIds((prev) =>
                    prev.includes(tid) ? prev.filter((id) => id !== tid) : [...prev, tid],
                  )
                }
                onEnableTool={(tid) => void handleToggleTool(tid)}
                onStartPluginOAuth={(pid) => void handleStartPluginOAuth(pid)}
                models={models}
                selectedModelId={selectedModelId}
                onSelectModel={setSelectedModelId}
                executionMode={executionMode}
                onSelectExecutionMode={setExecutionMode}
                isSubmitting={isSubmitting}
                activeRunId={activeChatRunId}
                onSend={() => void submitMessage()}
                onStopRun={(rid) => void handleStopRun(rid)}
                onOpenCapabilitiesManager={() => {
                  setRequestedCapSubTab('oauth');
                  setActiveSection('capabilities');
                  navigateBrowser('capabilities');
                }}
                onKnowledgeDocCreated={() => void refreshKnowledgeCollections()}
              />
            </div>
          )}

          {activeSection === 'workspace' && canAccessControlPlane && (
            <WorkspaceControlPlaneView
              activeSubtab={activeWorkspaceSubtab}
              onSelectSubtab={(tab) => {
                setActiveWorkspaceSubtab(tab);
                navigateBrowser('workspace', { subtab: tab });
              }}
              metrics={metrics}
              runs={runs}
              health={health}
              currentPrincipal={currentPrincipal}
              tenants={tenants}
              projects={projects}
              members={members}
              models={models}
              tools={tools}
              agents={agents}
              workflows={workflows}
              approvals={approvals}
              audits={audits}
              latestRun={latestRun}
              loadingRun={loadingRun}
              onRefresh={fetchAllPlatformData}
              onTriggerQuickRun={handleTriggerQuickRun}
              onUpdateAgent={handleUpdateAgent}
              onPublishAgent={handlePublishAgent}
              onRollbackAgent={handleRollbackAgent}
              onRunAgent={handleRunAgent}
              onCreateAgent={handleCreateAgent}
              onDeleteAgent={handleDeleteAgent}
              onListAgentMemory={handleListAgentMemory}
              onCreateAgentMemory={handleCreateAgentMemory}
              onDeleteAgentMemory={handleDeleteAgentMemory}
              onConsolidateAgentMemory={handleConsolidateAgentMemory}
              onRunAgentEvaluation={handleRunAgentEvaluation}
              onLoadAgentEvaluations={handleLoadAgentEvaluations}
              onRunAgentTeam={handleRunAgentTeam}
              onCreateWorkflow={handleCreateWorkflow}
              onUpdateWorkflow={handleUpdateWorkflow}
              onDeleteWorkflow={handleDeleteWorkflow}
              onValidateDAG={handleValidateDAG}
              onPublishWorkflow={handlePublishWorkflow}
              onRollbackWorkflow={handleRollbackWorkflow}
              onRunWorkflow={handleRunWorkflow}
              onDecideApproval={handleDecideApproval}
              onInviteMember={handleInviteMember}
              onRevokeMember={handleRevokeMember}
            />
          )}

          {activeSection === 'schedules' && (
            <SchedulesView
              activeProjectId={activeProjectId}
              projects={projects}
              executionTargets={executionTargets}
              onOpenConversation={(convId) => {
                void fetchConversations('');
                setActiveConversationId(convId);
                setActiveSection('chat');
                navigateBrowser('chat', { conversationId: convId });
              }}
            />
          )}

          {activeSection === 'capabilities' && (
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-8 py-6">
              <div className="max-w-7xl mx-auto">
                <IntegrationHubView
                  tools={tools}
                  currentPrincipal={currentPrincipal}
                  projects={projects}
                  requestedSubTab={requestedCapSubTab}
                  oauthProviders={oauthProviders}
                  oauthNotice={oauthNotice}
                  onDismissOAuthNotice={() => setOauthNotice(null)}
                  onStartPluginOAuth={handleStartPluginOAuth}
                  onRefreshOAuthProviders={refreshOAuthProviders}
                  onToggleTool={handleToggleTool}
                  onTestTool={handleTestTool}
                  onRefresh={fetchAllPlatformData}
                />
              </div>
            </div>
          )}

          {activeSection === 'knowledge' && (
            <KnowledgeLibraryView
              activeProjectId={activeProjectId}
              onCollectionsChanged={() => void refreshKnowledgeCollections()}
            />
          )}
        </ErrorBoundary>
      </main>

      {/* On-Demand Slide-Over Task Details Drawer */}
      <TaskDetailsDrawer
        run={drawerRun}
        onClose={() => setDrawerRun(null)}
        onCancelRun={(rid) => void handleStopRun(rid)}
      />

      <ModelGatewayDialog
        open={modelGatewayOpen}
        onOpenChange={setModelGatewayOpen}
        hideTrigger
        onSaved={() => void fetchAllPlatformData()}
      />

      {/* Self-Registration & Login Modal (Mobile Phone / Email) */}
      <AuthModal
        open={showAuthModal}
        onClose={() => setShowAuthModal(false)}
        onAuthSuccess={(payload) => void handleAuthSuccess(payload)}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary scopeLabel="RootShell">
      <LanguageProvider>
        <AppContent />
      </LanguageProvider>
    </ErrorBoundary>
  );
}
