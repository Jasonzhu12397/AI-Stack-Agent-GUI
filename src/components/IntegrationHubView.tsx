import React, { useState, useEffect } from 'react';
import { ToolDefinition, Principal, ProjectInfo } from '../contracts/types';
import type { PluginItem } from '../domain/plugins';
import { AmapMapsView } from './AmapMapsView';
import { WeatherPluginView } from './WeatherPluginView';
import { DomesticConnectorsView } from './DomesticConnectorsView';
import { MCPRagGovernancePanel } from './MCPRagGovernancePanel';
import { PluginOAuthPanel, OAuthProviderDetail } from './PluginOAuthPanel';
import { ExternalAiView } from './ExternalAiView';
import { PaymentGatewayView } from './PaymentGatewayView';
import {
  Terminal,
  Play,
  Shield,
  CheckCircle2,
  AlertTriangle,
  Server,
  Layers,
  Power,
  RotateCw,
  MapPin,
  CloudSun,
  Send,
  Boxes,
  ExternalLink,
  Zap,
  Plus,
  Trash2,
  Sparkles,
  MessageCircle,
  Bot,
  ShoppingBag,
  Bus,
  Train,
  Plane,
  CreditCard,
  X,
  Check,
  KeyRound,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { apiFetch } from '../utils/apiClient';

interface IntegrationHubViewProps {
  tools: ToolDefinition[];
  currentPrincipal: Principal | null;
  projects?: ProjectInfo[];
  requestedSubTab?: 'catalog' | 'external_ai' | 'oauth' | 'maps' | 'weather' | 'domestic' | 'payments' | 'mcp' | null;
  oauthProviders?: OAuthProviderDetail[];
  oauthNotice?: {
    type: 'info' | 'error' | 'success';
    message: string;
    redirectUri?: string;
    requiredEnv?: string[];
    dashboardUrl?: string;
  } | null;
  onDismissOAuthNotice?: () => void;
  onStartPluginOAuth?: (pluginId: string) => Promise<void>;
  onRefreshOAuthProviders?: () => Promise<void>;
  onToggleTool: (id: string) => Promise<void>;
  onTestTool: (id: string, args: Record<string, any>, confirmedPlanHash?: string) => Promise<any>;
  onRefresh?: () => Promise<void>;
}

export const IntegrationHubView: React.FC<IntegrationHubViewProps> = ({
  tools,
  currentPrincipal,
  projects = [],
  requestedSubTab,
  oauthProviders = [],
  oauthNotice,
  onDismissOAuthNotice,
  onStartPluginOAuth,
  onRefreshOAuthProviders,
  onToggleTool,
  onTestTool,
  onRefresh,
}) => {
  const { t, language } = useLanguage();
  const [subTab, setSubTab] = useState<'catalog' | 'external_ai' | 'oauth' | 'maps' | 'weather' | 'domestic' | 'payments' | 'mcp'>(requestedSubTab || 'catalog');

  useEffect(() => {
    if (requestedSubTab) {
      setSubTab(requestedSubTab);
    }
  }, [requestedSubTab]);
  const [plugins, setPlugins] = useState<PluginItem[]>([]);
  const [selectedToolId, setSelectedToolId] = useState<string>(tools[0]?.id || 'fake_calculator');
  const tool = tools.find((tItem) => tItem.id === selectedToolId) || tools[0];

  const [testArgsJson, setTestArgsJson] = useState('{\n  "a": 128,\n  "b": 32,\n  "operation": "add"\n}');
  const [testOutput, setTestOutput] = useState<any>(null);
  const [oauthRequiredPluginId, setOauthRequiredPluginId] = useState<string | null>(null);
  const [pendingPlanHash, setPendingPlanHash] = useState<string | null>(null);
  const [isExecuting, setIsExecuting] = useState(false);

  // Custom Plugin Creation Modal & Presets State
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [presets, setPresets] = useState<any[]>([]);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createSuccessMsg, setCreateSuccessMsg] = useState<string | null>(null);
  const [createErrorMsg, setCreateErrorMsg] = useState<string | null>(null);
  const [hubError, setHubError] = useState<string | null>(null);
  const [confirmDeletePluginId, setConfirmDeletePluginId] = useState<string | null>(null);

  // Form Fields
  const [formName, setFormName] = useState('');
  const [formNameZh, setFormNameZh] = useState('');
  const [formCategory, setFormCategory] = useState<'DOMESTIC_APPS' | 'SYSTEM_TOOLS' | 'CLOUD' | 'CUSTOM'>('DOMESTIC_APPS');
  const [formProvider, setFormProvider] = useState('CUSTOM');
  const [formAuthType, setFormAuthType] = useState<'API_KEY' | 'WEBHOOK_SECRET' | 'HMAC_SHA256' | 'BEARER_TOKEN' | 'NONE'>('API_KEY');
  const [formEndpoint, setFormEndpoint] = useState('');
  const [formApiKey, setFormApiKey] = useState('');
  const [formToolId, setFormToolId] = useState('');
  const [formToolName, setFormToolName] = useState('');
  const [formToolDesc, setFormToolDesc] = useState('');
  const [formRisk, setFormRisk] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'>('LOW');
  const [formSampleArgs, setFormSampleArgs] = useState('{}');

  const isAdmin = currentPrincipal?.role === 'PLATFORM_ADMIN';

  const fetchPlugins = async () => {
    try {
      const json = await apiFetch('/plugins');
      if (json.data) {
        setPlugins(json.data);
      }
    } catch (err: any) {
      setHubError(err?.message || 'Failed loading plugins');
    }
  };

  const fetchPresets = async () => {
    try {
      const json = await apiFetch('/plugins/presets');
      if (json.data) {
        setPresets(json.data);
      }
    } catch (err: any) {
      setHubError(err?.message || 'Failed loading presets');
    }
  };

  useEffect(() => {
    fetchPlugins();
    fetchPresets();
  }, []);

  const handleApplyPreset = (preset: any) => {
    setActivePresetId(preset.id);
    setCreateErrorMsg(null);
    setFormName(preset.name);
    setFormNameZh(preset.name_zh || preset.name);
    setFormCategory(preset.category || 'DOMESTIC_APPS');
    setFormProvider(preset.provider || 'CUSTOM');
    setFormAuthType(preset.auth_type || 'API_KEY');
    setFormEndpoint(preset.endpoint || '');
    setFormApiKey('');
    setFormToolId(preset.tool_id);
    setFormToolName(preset.tool_name || preset.name);
    setFormToolDesc(language === 'zh' ? (preset.description_zh || preset.description) : preset.description);
    setFormRisk(preset.risk || 'LOW');
    setFormSampleArgs(JSON.stringify(preset.sample_args || {}, null, 2));
  };

  const handleOpenBlankModal = () => {
    setActivePresetId('blank');
    setCreateErrorMsg(null);
    setFormName('Custom OpenAPI Connector');
    setFormNameZh(language === 'zh' ? '自定义 OpenAPI 连接器' : 'Custom OpenAPI Connector');
    setFormCategory('CUSTOM');
    setFormProvider('CUSTOM');
    setFormAuthType('API_KEY');
    setFormEndpoint('https://api.my-enterprise-gateway.com/v1');
    setFormApiKey('');
    setFormToolId('custom_service_dispatch');
    setFormToolName('Custom Service Dispatcher');
    setFormToolDesc('Direct REST API invocation proxy with zero-trust payload redaction');
    setFormRisk('LOW');
    setFormSampleArgs('{\n  "target": "order_service",\n  "payload": { "id": 1001 }\n}');
    setShowCreateModal(true);
  };

  const handleCreatePlugin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim() || !formToolId.trim()) return;

    setIsSubmitting(true);
    setCreateErrorMsg(null);
    try {
      let parsedArgs = {};
      try {
        parsedArgs = JSON.parse(formSampleArgs);
      } catch (_) {}

      const data = await apiFetch('/plugins/create', {
        method: 'POST',
        body: {
          name: formName,
          name_zh: formNameZh,
          category: formCategory,
          provider: formProvider,
          description: formToolDesc,
          description_zh: formNameZh,
          auth_type: formAuthType,
          endpoint: formEndpoint,
          api_key: formApiKey,
          tool_id: formToolId,
          tool_name: formToolName,
          tool_description: formToolDesc,
          risk: formRisk,
          sample_args: parsedArgs,
        },
      });
      if (!data.success) {
        setCreateErrorMsg(
          data?.error?.message ||
            (language === 'zh'
              ? '连接器注册失败，请检查表单参数与 HTTPS 地址。'
              : 'Failed to register connector; verify form inputs and HTTPS URL.'),
        );
        return;
      }
      setCreateSuccessMsg(t.pluginCreatedSuccess);
      await fetchPlugins();
      if (onRefresh) await onRefresh();
      setTimeout(() => {
        setShowCreateModal(false);
        setCreateSuccessMsg(null);
      }, 1200);
    } catch (err: any) {
      setCreateErrorMsg(err?.message || (language === 'zh' ? '连接器注册请求异常' : 'Connector registration request failed'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeletePlugin = async (pluginId: string) => {
    setHubError(null);
    try {
      await apiFetch(`/plugins/${pluginId}`, { method: 'DELETE' });
      setConfirmDeletePluginId(null);
      await fetchPlugins();
      if (onRefresh) await onRefresh();
    } catch (err: any) {
      setHubError(err?.message || (language === 'zh' ? '移除连接器失败' : 'Delete connector failed'));
    }
  };

  const handleTogglePlugin = async (pluginId: string) => {
    setHubError(null);
    try {
      await apiFetch(`/plugins/${pluginId}/toggle`, { method: 'POST' });
      await fetchPlugins();
      if (onRefresh) await onRefresh();
    } catch (err: any) {
      setHubError(err?.message || (language === 'zh' ? '切换插件状态失败' : 'Toggle plugin failed'));
    }
  };

  const handleSelectTool = (tItem: ToolDefinition) => {
    setSelectedToolId(tItem.id);
    setTestOutput(null);
    if (tItem.id === 'fake_calculator') {
      setTestArgsJson('{\n  "a": 128,\n  "b": 32,\n  "operation": "add"\n}');
    } else if (tItem.id === 'fake_db_query') {
      setTestArgsJson('{\n  "query_type": "list_users"\n}');
    } else if (tItem.id === 'fake_cloud_deploy') {
      setTestArgsJson('{\n  "cluster": "k8s-prod-us-east",\n  "manifest_name": "worker-pool-v2",\n  "replicas": 3\n}');
    } else if (tItem.id === 'fake_send_notification') {
      setTestArgsJson('{\n  "channel": "#alerts",\n  "message": "Cluster memory nominal"\n}');
    } else if (tItem.id === 'maps_geocode') {
      setTestArgsJson('{\n  "address": "San Francisco, CA"\n}');
    } else if (tItem.id === 'maps_places_search') {
      setTestArgsJson('{\n  "query": "Tech Data Center"\n}');
    } else if (tItem.id === 'weather_current') {
      setTestArgsJson('{\n  "city": "Shanghai",\n  "units": "metric"\n}');
    } else if (tItem.id === 'feishu_bot_notify') {
      setTestArgsJson('{\n  "title": "Agent Notification",\n  "content": "Workload scale success",\n  "message_type": "card"\n}');
    } else if (tItem.id === 'dingtalk_bot_notify') {
      setTestArgsJson('{\n  "title": "DingTalk Alert",\n  "content": "Pipeline built cleanly",\n  "is_at_all": false\n}');
    } else if (tItem.id === 'wecom_bot_notify') {
      setTestArgsJson('{\n  "content": "WeCom incident resolved"\n}');
    } else if (tItem.id === 'wechat_send_template_msg') {
      setTestArgsJson('{\n  "touser": "oUpF8uMuAJO_M2pxb1Q9zNjWeChat",\n  "template_id": "tpl_notice_8899",\n  "data": { "first": "Seat Reserved", "keyword1": "G1024", "keyword2": "First Class" }\n}');
    } else if (tItem.id === 'qq_bot_send_msg') {
      setTestArgsJson('{\n  "channel_id": "1099238821",\n  "content": "QQ Bot: BareMetal Node Ready",\n  "msg_type": "text"\n}');
    } else if (tItem.id === 'meituan_order_query') {
      setTestArgsJson('{\n  "order_id": "MT_20261103_889921",\n  "poi_id": "poi_shanghai_central_01",\n  "include_rider_tracking": true\n}');
    } else if (tItem.id === 'rail12306_search_tickets') {
      setTestArgsJson('{\n  "from_station": "BJP (Beijing)",\n  "to_station": "SHH (Shanghai)",\n  "travel_date": "2026-11-05",\n  "train_type": "G_HIGH_SPEED"\n}');
    } else if (tItem.id === 'flight_query_status') {
      setTestArgsJson('{\n  "departure_code": "PEK",\n  "arrival_code": "SHA",\n  "flight_date": "2026-11-06",\n  "airline": "CA"\n}');
    } else if (tItem.id === 'alipay_create_trade') {
      setTestArgsJson('{\n  "out_trade_no": "ALI_TR_20261202_0019",\n  "total_amount": "128.50",\n  "subject": "Cloud Quota License"\n}');
    } else if (tItem.id === 'alipay_query_trade') {
      setTestArgsJson('{\n  "out_trade_no": "ALI_TR_20261201_0001"\n}');
    } else if (tItem.id === 'alipay_refund_trade' || tItem.id === 'wechat_pay_refund' || tItem.id === 'stripe_refund_payment') {
      setTestArgsJson('{\n  "out_trade_no": "ALI_TR_20261201_0001",\n  "refund_amount": "20.00",\n  "reason": "Quota adjustment refund"\n}');
    } else if (tItem.id === 'wechat_pay_create_order') {
      setTestArgsJson('{\n  "out_trade_no": "WXP_TR_20261202_0088",\n  "total_amount": "68.00",\n  "subject": "Enterprise Token Bundle"\n}');
    } else if (tItem.id === 'stripe_create_payment_intent') {
      setTestArgsJson('{\n  "out_trade_no": "STR_PI_20261202_0011",\n  "total_amount": "49.00",\n  "currency": "USD",\n  "subject": "AI Studio Pro Seat"\n}');
    } else if (tItem.id === 'mcp_filesystem_read') {
      setTestArgsJson('{\n  "filepath": "config.json"\n}');
    } else if (tItem.id === 'github_list_prs') {
      setTestArgsJson('{\n  "repo": "octocat/Hello-World"\n}');
    } else if (tItem.id === 'slack_post_message') {
      setTestArgsJson('{\n  "channel": "#ops-alerts",\n  "text": "Metal3 cluster health nominal"\n}');
    } else {
      setTestArgsJson('{}');
    }
    setOauthRequiredPluginId(null);
    setPendingPlanHash(null);
  };

  const handleRunTest = async (confirmedPlanHash?: string) => {
    if (!tool) return;
    setIsExecuting(true);
    setOauthRequiredPluginId(null);
    if (!confirmedPlanHash) setPendingPlanHash(null);
    try {
      const parsedArgs = JSON.parse(testArgsJson);
      const res = await onTestTool(tool.id, parsedArgs, confirmedPlanHash);
      setPendingPlanHash(null);
      setTestOutput(res);
    } catch (err: any) {
      if (err?.code === 'OAUTH_AUTHORIZATION_REQUIRED' && err?.details?.plugin_id) {
        setOauthRequiredPluginId(err.details.plugin_id);
      }
      if (err?.code === 'CONFIRMATION_REQUIRED' && err?.details?.required_plan_hash) {
        setPendingPlanHash(err.details.required_plan_hash);
      }
      setTestOutput({
        error: err?.message || 'Tool invocation failed',
        code: err?.code,
        details: err?.details,
      });
    } finally {
      setIsExecuting(false);
    }
  };

  // Helper for preset icons
  const renderPresetIcon = (provider: string) => {
    switch (provider) {
      case 'WECHAT_PERSONAL':
        return <MessageCircle className="w-3.5 h-3.5 text-emerald-400" />;
      case 'WECHAT':
        return <MessageCircle className="w-3.5 h-3.5 text-emerald-400" />;
      case 'QQ':
        return <Bot className="w-3.5 h-3.5 text-blue-400" />;
      case 'MEITUAN':
      case 'TAOBAO':
      case 'JD':
      case 'PDD':
      case 'DOUYIN':
        return <ShoppingBag className="w-3.5 h-3.5 text-amber-400" />;
      case 'RAIL12306':
        return <Train className="w-3.5 h-3.5 text-cyan-400" />;
      case 'CITY_TRANSIT':
        return <Bus className="w-3.5 h-3.5 text-emerald-400" />;
      case 'AIRLINE_FLIGHTS':
        return <Plane className="w-3.5 h-3.5 text-sky-400" />;
      case 'ALIPAY':
      case 'WECHAT_PAY':
      case 'STRIPE':
        return <CreditCard className="w-3.5 h-3.5 text-emerald-400" />;
      default:
        return <Zap className="w-3.5 h-3.5 text-indigo-400" />;
    }
  };

  const defaultPluginIds = [
    'amap_integration',
    'personal_wechat_connector',
    'meituan_consumer',
    'taobao_consumer',
    'jd_consumer',
    'pdd_consumer',
    'douyin_consumer',
    'rail12306_ticketing',
    'city_transit_connector',
    'global_weather_service',
    'feishu_lark_integration',
    'dingtalk_integration',
    'wecom_integration',
    'amap_integration',
    'alipay_connector',
    'wechat_pay_connector',
    'stripe_payment_connector',
    'github_repo_connector',
    'slack_workspace',
  ];

  return (
    <div className="space-y-6">
      {hubError && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center justify-between gap-2">
          <span>{hubError}</span>
          <button
            type="button"
            onClick={() => setHubError(null)}
            className="text-rose-500 hover:text-rose-700 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {/* Top Plugin Hub Navigation Tabs */}
      <div className="border-b border-slate-200 pb-3 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setSubTab('catalog')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'catalog'
                ? 'bg-[#00A971] text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:border-slate-300'
            }`}
          >
            <Boxes className="w-3.5 h-3.5 shrink-0" />
            <span>{t.tabPluginsCatalog}</span>
            <span className={`px-1.5 py-0.2 rounded text-[10px] font-mono ${subTab === 'catalog' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'}`}>
              {plugins.length || 6}
            </span>
          </button>

          <button
            onClick={() => setSubTab('maps')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'maps'
                ? 'bg-[#00A971] text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:border-slate-300'
            }`}
          >
            <MapPin className={`w-3.5 h-3.5 shrink-0 ${subTab === 'maps' ? 'text-white' : 'text-[#3B5F82]'}`} />
            <span>{t.tabGoogleMaps}</span>
          </button>

          <button
            onClick={() => setSubTab('weather')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'weather'
                ? 'bg-[#00A971] text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:border-slate-300'
            }`}
          >
            <CloudSun className={`w-3.5 h-3.5 shrink-0 ${subTab === 'weather' ? 'text-white' : 'text-amber-500'}`} />
            <span>{t.tabWeather}</span>
          </button>

          <button
            onClick={() => setSubTab('domestic')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'domestic'
                ? 'bg-[#00A971] text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:border-slate-300'
            }`}
          >
            <Send className={`w-3.5 h-3.5 shrink-0 ${subTab === 'domestic' ? 'text-white' : 'text-blue-600'}`} />
            <span>{t.tabDomesticApps}</span>
          </button>

          <button
            onClick={() => setSubTab('payments')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'payments'
                ? 'bg-[#00A971] text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:border-slate-300'
            }`}
          >
            <CreditCard className={`w-3.5 h-3.5 shrink-0 ${subTab === 'payments' ? 'text-white' : 'text-[#00A971]'}`} />
            <span>{language === 'zh' ? '支付网关 · 交易对账' : 'Payments & Ledger'}</span>
          </button>

          <button
            onClick={() => setSubTab('mcp')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'mcp'
                ? 'bg-[#00A971] text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:border-slate-300'
            }`}
          >
            <Terminal className={`w-3.5 h-3.5 shrink-0 ${subTab === 'mcp' ? 'text-white' : 'text-[#00A971]'}`} />
            <span>{t.tabMCPSandbox}</span>
          </button>

          <button
            onClick={() => setSubTab('external_ai')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'external_ai'
                ? 'bg-[#00A971] text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:border-slate-300'
            }`}
          >
            <ExternalLink className={`w-3.5 h-3.5 shrink-0 ${subTab === 'external_ai' ? 'text-white' : 'text-[#3B5F82]'}`} />
            <span>{language === 'zh' ? 'External AI 外部 Agent' : 'External AI Agents'}</span>
          </button>

          <button
            onClick={() => setSubTab('oauth')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'oauth'
                ? 'bg-[#00A971] text-white shadow-sm'
                : 'bg-white border border-slate-200 text-slate-700 hover:border-slate-300'
            }`}
          >
            <KeyRound className={`w-3.5 h-3.5 shrink-0 ${subTab === 'oauth' ? 'text-white' : 'text-[#3B5F82]'}`} />
            <span>{language === 'zh' ? 'OAuth 2.0 授权中心' : 'OAuth 2.0 Center'}</span>
            <span className={`px-1.5 py-0.2 rounded text-[10px] font-mono ${subTab === 'oauth' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'}`}>
              {oauthProviders.filter((p) => p.status === 'CONNECTED').length}/{oauthProviders.length || 5}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            onClick={handleOpenBlankModal}
            className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t.btnCreatePlugin}</span>
          </button>

          <div className="flex items-center gap-2 text-xs font-mono text-slate-600">
            <span className="w-2 h-2 rounded-full bg-[#00A971]"></span>
            <span>Zero-Trust Gateway Active</span>
          </div>
        </div>
      </div>

      {/* 1. Amap Geospatial View */}
      {subTab === 'maps' && <AmapMapsView />}

      {/* 2. Weather View */}
      {subTab === 'weather' && <WeatherPluginView />}

      {/* 3. Domestic Apps View */}
      {subTab === 'domestic' && <DomesticConnectorsView />}

      {/* 3.2 Payment Gateways & Reconciliation */}
      {subTab === 'payments' && <PaymentGatewayView currentPrincipal={currentPrincipal} />}

      {/* 3.5 OAuth 2.0 Authorization Center */}
      {subTab === 'oauth' && (
        <PluginOAuthPanel
          providers={oauthProviders}
          currentPrincipal={currentPrincipal}
          onStartOAuthPopup={async (pid) => {
            if (onStartPluginOAuth) await onStartPluginOAuth(pid);
          }}
          onRefreshList={async () => {
            if (onRefreshOAuthProviders) await onRefreshOAuthProviders();
          }}
          oauthNotice={oauthNotice}
          onDismissNotice={onDismissOAuthNotice}
        />
      )}

      {/* 3.8 External AI Gateway & Registry */}
      {subTab === 'external_ai' && (
        <ExternalAiView currentPrincipal={currentPrincipal} projects={projects} />
      )}

      {/* 4. Plugin Catalog Overview */}
      {subTab === 'catalog' && (
        <div className="space-y-6">
          <div className="p-6 rounded-2xl bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] text-white flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm">
            <div>
              <div className="flex items-center gap-2 mb-1.5">
                <span className="text-xs font-mono text-emerald-100 bg-white/10 border border-white/25 px-2.5 py-0.5 rounded flex items-center gap-1.5">
                  <Boxes className="w-3.5 h-3.5 text-emerald-300" />
                  Connector & Plugin Governance Registry
                </span>
                <span className="text-xs text-white/40">|</span>
                <span className="text-xs text-slate-100/90 font-mono">Process-Isolated Plugin Router</span>
              </div>
              <h1 className="text-xl font-bold text-white tracking-tight">{t.hubTitle}</h1>
              <p className="text-xs text-slate-100/90 mt-1 max-w-2xl">{t.hubSubtitle}</p>
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={handleOpenBlankModal}
                className="px-4 py-2 rounded-xl bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-2 shadow-sm transition cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>{t.btnCreatePlugin}</span>
              </button>

              <span className="text-xs text-white font-mono px-3 py-1.5 rounded-lg bg-[#14171C] border border-[#232830] whitespace-nowrap">
                {plugins.filter((p) => p.is_active).length} / {plugins.length} Active
              </span>
            </div>
          </div>

          {/* Preset Quick Actions Bar */}
          <div className="p-4 rounded-xl bg-white border border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3 shadow-sm">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
              <Sparkles className="w-4 h-4 text-amber-500" />
              <span>{t.presetTemplatesTitle}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {presets.map((preset) => (
                <button
                  key={preset.id}
                  onClick={() => {
                    handleApplyPreset(preset);
                    setShowCreateModal(true);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-mono flex items-center gap-1.5 transition hover:border-[#00A971] cursor-pointer"
                >
                  {renderPresetIcon(preset.provider)}
                  <span>{language === 'zh' ? (preset.name_zh || preset.name) : preset.name.split(' ')[0]}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Plugin Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {plugins.map((plugin) => {
              const isMaps = plugin.id === 'amap_integration';
              const isWeather = plugin.id === 'global_weather_service';
              const isDomestic = plugin.category === 'DOMESTIC_APPS';
              const isCustom = !defaultPluginIds.includes(plugin.id);
              const oauthMeta = oauthProviders.find((p) => p.plugin_id === plugin.id);

              return (
                <div
                  key={plugin.id}
                  className={`p-5 rounded-2xl bg-white border transition flex flex-col justify-between space-y-4 shadow-sm ${
                    isCustom ? 'border-emerald-200 hover:border-[#00A971]' : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[#3B5F82]">
                          {isMaps ? (
                            <MapPin className="w-5 h-5 text-[#3B5F82]" />
                          ) : isWeather ? (
                            <CloudSun className="w-5 h-5 text-amber-500" />
                          ) : isDomestic ? (
                            <Send className="w-5 h-5 text-blue-600" />
                          ) : plugin.auth_type === 'OAUTH2' ? (
                            <KeyRound className="w-5 h-5 text-[#3B5F82]" />
                          ) : (
                            renderPresetIcon(plugin.provider)
                          )}
                        </div>
                        <div>
                          <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                            <span>{language === 'zh' ? plugin.name_zh : plugin.name}</span>
                            {isCustom && (
                              <span className="px-1.5 py-0.2 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[9px] font-mono">
                                CUSTOM
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] font-mono text-slate-500">v{plugin.version} • {plugin.provider}</div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span
                          className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${
                            plugin.is_active
                              ? 'bg-emerald-50 text-[#00875A] border border-emerald-200'
                              : 'bg-rose-50 text-rose-700 border border-rose-200'
                          }`}
                        >
                          {plugin.is_active ? t.pluginActive : t.pluginDisabled}
                        </span>

                        {isCustom && (
                          confirmDeletePluginId === plugin.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleDeletePlugin(plugin.id)}
                                className="px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-semibold cursor-pointer"
                              >
                                {language === 'zh' ? '确认删除' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeletePluginId(null)}
                                className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 text-[10px] cursor-pointer"
                              >
                                {language === 'zh' ? '取消' : 'Cancel'}
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePluginId(plugin.id)}
                              className="p-1 rounded bg-slate-50 hover:bg-rose-50 text-slate-500 hover:text-rose-600 border border-slate-200 hover:border-rose-200 transition cursor-pointer"
                              title={t.btnDeletePlugin}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    <p className="text-xs text-slate-600 leading-relaxed">
                      {language === 'zh' ? plugin.description_zh : plugin.description}
                    </p>

                    <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
                      <span className="px-2 py-0.5 rounded bg-slate-50 text-slate-700 border border-slate-200">
                        Auth: {plugin.auth_type}
                      </span>
                      {oauthMeta && (
                        <span
                          className={`px-2 py-0.5 rounded border ${
                            oauthMeta.status === 'CONNECTED'
                              ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                              : oauthMeta.status === 'NEEDS_AUTH'
                                ? 'bg-sky-50 text-[#3B5F82] border-sky-200'
                                : 'bg-amber-50 text-amber-700 border-amber-200'
                          }`}
                        >
                          {oauthMeta.status === 'CONNECTED'
                            ? language === 'zh'
                              ? 'OAuth 已授权'
                              : 'OAuth Connected'
                            : oauthMeta.status === 'NEEDS_AUTH'
                              ? language === 'zh'
                                ? '待授权'
                                : 'Needs Auth'
                              : oauthMeta.status === 'EXPIRED'
                                ? language === 'zh'
                                  ? '授权过期'
                                  : 'Expired'
                                : language === 'zh'
                                  ? '未配置 Client ID'
                                  : 'Client ID Unset'}
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded bg-slate-50 text-slate-700 border border-slate-200 tabular-nums">
                        Calls: {plugin.metrics.total_calls}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200 tabular-nums">
                        P95: {plugin.metrics.p95_latency_ms}ms
                      </span>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => {
                          const isPaymentPlugin =
                            plugin.category === 'PAYMENTS' ||
                            plugin.provider === 'ALIPAY' ||
                            plugin.provider === 'WECHAT_PAY' ||
                            plugin.provider === 'STRIPE' ||
                            plugin.id.includes('alipay') ||
                            plugin.id.includes('wechat_pay') ||
                            plugin.id.includes('stripe');
                          if (isMaps) setSubTab('maps');
                          else if (isWeather) setSubTab('weather');
                          else if (isPaymentPlugin) setSubTab('payments');
                          else if (isDomestic) setSubTab('domestic');
                          else {
                            if (plugin.tools[0]) {
                              handleSelectTool(plugin.tools[0]);
                            }
                            setSubTab('mcp');
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-medium flex items-center gap-1.5 transition cursor-pointer"
                      >
                        <Zap className="w-3.5 h-3.5 text-[#00A971]" />
                        <span>{language === 'zh' ? '进入调试控制台' : 'Open Console'}</span>
                      </button>

                      {plugin.auth_type === 'OAUTH2' && onStartPluginOAuth && (
                        <button
                          type="button"
                          onClick={() => void onStartPluginOAuth(plugin.id)}
                          className="px-2.5 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium flex items-center gap-1 transition cursor-pointer"
                        >
                          <KeyRound className="w-3 h-3" />
                          <span>
                            {oauthMeta?.status === 'CONNECTED'
                              ? language === 'zh'
                                ? '重新授权'
                                : 'Re-auth'
                              : language === 'zh'
                                ? 'OAuth 授权'
                                : 'Authorize OAuth'}
                          </span>
                        </button>
                      )}
                    </div>

                    <button
                      onClick={() => handleTogglePlugin(plugin.id)}
                      disabled={!isAdmin}
                      title={isAdmin ? 'Toggle status' : 'PLATFORM_ADMIN only'}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-mono flex items-center gap-1 transition cursor-pointer ${
                        plugin.is_active
                          ? 'bg-emerald-50 border border-emerald-200 text-[#00875A] hover:bg-rose-50 hover:border-rose-200 hover:text-rose-700'
                          : 'bg-rose-50 border border-rose-200 text-rose-700'
                      } ${!isAdmin ? 'opacity-50 cursor-not-allowed' : ''}`}
                    >
                      <Power className="w-3 h-3" />
                      <span>{plugin.is_active ? 'ON' : 'OFF'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 5. Native MCP & Tools Sandbox */}
      {subTab === 'mcp' && (
        <div className="space-y-6">
          <MCPRagGovernancePanel />
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column: Registered Tools List */}
          <div className="lg:col-span-7 p-5 rounded-xl bg-white border border-slate-200 space-y-4 shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[#00A971]" />
                <h2 className="text-sm font-semibold text-slate-900">
                  {t.registeredToolsTitle} ({tools.length})
                </h2>
              </div>
              {!isAdmin && (
                <span className="text-[10px] text-slate-500">
                  (Switch to Elena Rostova to toggle emergency kill-switch)
                </span>
              )}
            </div>

            <div className="space-y-2.5 overflow-y-auto max-h-[520px] pr-1">
              {tools.map((tItem) => {
                const isSelected = tItem.id === selectedToolId;
                const isHigh = tItem.risk === 'HIGH' || tItem.risk === 'CRITICAL';

                return (
                  <div
                    key={tItem.id}
                    onClick={() => handleSelectTool(tItem)}
                    className={`p-3.5 rounded-xl border text-xs cursor-pointer transition ${
                      isSelected
                        ? 'bg-emerald-50/70 border-[#00A971] shadow-sm'
                        : 'bg-slate-50 border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-900 text-xs">{tItem.name}</span>
                          <span className="font-mono text-[10px] text-slate-500">({tItem.id})</span>
                        </div>
                        <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                          {tItem.description}
                        </p>

                        <div className="flex flex-wrap gap-2 mt-2 font-mono text-[10px]">
                          <span className="px-1.5 py-0.5 rounded bg-white text-slate-700 border border-slate-200">
                            Cat: {tItem.category}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-white text-slate-700 border border-slate-200">
                            Timeout: {tItem.timeout_ms}ms
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-white text-slate-700 border border-slate-200">
                            Mode: {tItem.idempotency_mode}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-col items-end gap-2">
                        <span
                          className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${
                            isHigh
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : 'bg-emerald-50 text-[#00875A] border border-emerald-200'
                          }`}
                        >
                          {tItem.risk}
                        </span>

                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isAdmin) onToggleTool(tItem.id);
                          }}
                          disabled={!isAdmin}
                          title={isAdmin ? 'Toggle Tool Killswitch' : 'PLATFORM_ADMIN only'}
                          className={`px-2 py-1 rounded text-[10px] font-mono flex items-center gap-1 transition cursor-pointer ${
                            tItem.is_active
                              ? 'bg-emerald-50 border border-emerald-200 text-[#00875A] hover:bg-rose-50 hover:border-rose-200 hover:text-rose-700'
                              : 'bg-rose-50 border border-rose-200 text-rose-700'
                          } ${!isAdmin ? 'opacity-60 cursor-not-allowed' : ''}`}
                        >
                          <Power className="w-3 h-3" />
                          {tItem.is_active ? 'ACTIVE' : 'DISABLED'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Column: Interactive Test Bench */}
          <div className="lg:col-span-5 p-5 rounded-xl bg-white border border-slate-200 space-y-4 shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h2 className="text-sm font-semibold text-slate-900">{t.toolTestBenchTitle}</h2>
              <span className="text-[10px] font-mono text-[#3B5F82]">Strict Schema Verification</span>
            </div>

            <div>
              <div className="text-xs font-semibold text-slate-900">{tool?.name}</div>
              <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                {t.targetPerms}: [{tool?.permissions.join(', ') || 'NONE'}]
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t.jsonArgsLabel}
              </label>
              <textarea
                rows={6}
                value={testArgsJson}
                onChange={(e) => setTestArgsJson(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
              />
            </div>

            <button
              onClick={() => void handleRunTest()}
              disabled={isExecuting || !tool?.is_active}
              className="w-full py-2 px-3 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium shadow-sm flex items-center justify-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              {isExecuting ? '...' : t.btnRunToolTest}
            </button>

            {pendingPlanHash && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs space-y-2">
                <div className="text-amber-800 font-semibold">
                  {language === 'zh' ? '高风险操作需确认 Plan Hash' : 'High-Risk Action Requires Plan Hash Confirmation'}
                </div>
                <div className="font-mono text-[11px] text-amber-700 break-all">{pendingPlanHash}</div>
                <button
                  type="button"
                  onClick={() => void handleRunTest(pendingPlanHash)}
                  disabled={isExecuting}
                  className="w-full py-1.5 rounded bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer"
                >
                  {language === 'zh' ? '确认 Plan Hash 并执行工具' : 'Confirm Plan Hash & Execute Tool'}
                </button>
              </div>
            )}

            {!tool?.is_active && (
              <div className="p-2.5 rounded bg-rose-50 border border-rose-200 text-[11px] text-rose-700">
                {t.disabledNotice}
              </div>
            )}

            {testOutput && (
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-2 font-mono">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-slate-700 font-sans font-semibold">{t.toolOutputTitle}</div>
                  {oauthRequiredPluginId && onStartPluginOAuth && (
                    <button
                      type="button"
                      onClick={() => void onStartPluginOAuth(oauthRequiredPluginId)}
                      className="px-2.5 py-1 rounded bg-[#00A971] hover:bg-[#009463] text-white font-sans text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3" />
                      <span>{language === 'zh' ? '立即发起 OAuth 2.0 授权' : 'Start OAuth 2.0 Auth'}</span>
                    </button>
                  )}
                </div>
                <div className="text-[11px] font-mono text-slate-800 overflow-auto max-h-48 whitespace-pre-wrap break-words">
                  {JSON.stringify(testOutput, null, 2)}
                </div>
              </div>
            )}
          </div>
          </div>
        </div>
      )}

      {/* Custom Plugin Creation Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl p-6 space-y-5 animate-in fade-in duration-200">
            <div className="flex items-center justify-between border-b border-slate-200 pb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[#00A971] flex items-center justify-center text-white">
                  <Plus className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">{t.modalCreatePluginTitle}</h3>
                  <p className="text-xs text-slate-500">{t.btnCreatePluginDesc}</p>
                </div>
              </div>
              <button
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Quick Preset Selector */}
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                <span>{t.presetTemplatesTitle}</span>
              </label>
              <div className="flex flex-wrap gap-2">
                {presets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border transition cursor-pointer ${
                      activePresetId === preset.id
                        ? 'bg-[#00A971] border-[#00A971] text-white shadow-sm'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300'
                    }`}
                  >
                    {renderPresetIcon(preset.provider)}
                    <span>{language === 'zh' ? (preset.name_zh || preset.name) : preset.name.split(' ')[0]}</span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={handleOpenBlankModal}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 border transition cursor-pointer ${
                    activePresetId === 'blank'
                      ? 'bg-[#00A971] border-[#00A971] text-white'
                      : 'bg-slate-50 border-slate-200 text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>{language === 'zh' ? '空白通用 REST' : 'Blank REST'}</span>
                </button>
              </div>
            </div>

            {/* Form */}
            <form onSubmit={handleCreatePlugin} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">{t.fieldPluginName}</label>
                  <input
                    type="text"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="e.g. WeChat Service Account"
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">{t.fieldPluginNameZh}</label>
                  <input
                    type="text"
                    value={formNameZh}
                    onChange={(e) => setFormNameZh(e.target.value)}
                    placeholder={language === 'zh' ? '例如: 微信服务号与小程序消息管理' : 'e.g. WeChat Service Messaging'}
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">{t.fieldCategory}</label>
                  <select
                    value={formCategory}
                    onChange={(e) => setFormCategory(e.target.value as any)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  >
                    <option value="DOMESTIC_APPS">DOMESTIC_APPS</option>
                    <option value="SYSTEM_TOOLS">SYSTEM_TOOLS</option>
                    <option value="CLOUD">CLOUD</option>
                    <option value="CUSTOM">CUSTOM</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">{t.fieldProvider}</label>
                  <input
                    type="text"
                    value={formProvider}
                    onChange={(e) => setFormProvider(e.target.value)}
                    placeholder="WECHAT / QQ / MEITUAN / ALIPAY"
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">{t.fieldAuthType}</label>
                  <select
                    value={formAuthType}
                    onChange={(e) => setFormAuthType(e.target.value as any)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  >
                    <option value="API_KEY">API_KEY</option>
                    <option value="BEARER_TOKEN">BEARER_TOKEN</option>
                    <option value="HMAC_SHA256">HMAC_SHA256</option>
                    <option value="WEBHOOK_SECRET">WEBHOOK_SECRET</option>
                    <option value="NONE">NONE (Public)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.fieldEndpoint}</label>
                <input
                  type="text"
                  value={formEndpoint}
                  onChange={(e) => setFormEndpoint(e.target.value)}
                  placeholder="https://api.example.com/v1/..."
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.fieldApiKey}</label>
                <input
                  type="password"
                  value={formApiKey}
                  onChange={(e) => setFormApiKey(e.target.value)}
                  placeholder="sk_live_... (encrypted and stored in vault)"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">{t.fieldToolId}</label>
                  <input
                    type="text"
                    required
                    value={formToolId}
                    onChange={(e) => setFormToolId(e.target.value)}
                    placeholder="e.g. wechat_send_template_msg"
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">{t.fieldRiskLevel}</label>
                  <select
                    value={formRisk}
                    onChange={(e) => setFormRisk(e.target.value as any)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  >
                    <option value="LOW">LOW (Read-only / Safe)</option>
                    <option value="MEDIUM">MEDIUM (Notification / Batch)</option>
                    <option value="HIGH">HIGH (Payment / Destructive)</option>
                    <option value="CRITICAL">CRITICAL (System Kernel)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{t.fieldToolDesc}</label>
                <textarea
                  rows={2}
                  value={formToolDesc}
                  onChange={(e) => setFormToolDesc(e.target.value)}
                  placeholder="Explains what this tool does so the AI Agent can reason and invoke it accurately"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {language === 'zh' ? '预设测试入参 (JSON 样例)' : 'Sample Arguments (JSON)'}
                </label>
                <textarea
                  rows={3}
                  value={formSampleArgs}
                  onChange={(e) => setFormSampleArgs(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>

              {createErrorMsg && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{createErrorMsg}</span>
                </div>
              )}

              {createSuccessMsg && (
                <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2">
                  <Check className="w-4 h-4 text-[#00A971]" />
                  <span>{createSuccessMsg}</span>
                </div>
              )}

              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-medium transition cursor-pointer"
                >
                  {t.btnCancel}
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold shadow-sm flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{isSubmitting ? '...' : t.btnSaveAndRegister}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
