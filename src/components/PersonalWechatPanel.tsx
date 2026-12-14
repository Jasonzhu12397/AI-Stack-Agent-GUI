import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock3,
  KeyRound,
  MessageCircle,
  Power,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  QrCode,
  Smartphone,
} from 'lucide-react';
import { apiFetch } from '../utils/apiClient';
import { useLanguage } from '../context/LanguageContext';

interface WechatPolicy {
  enabled: boolean;
  auto_reply_enabled: boolean;
  min_delay_seconds: number;
  max_replies_per_hour: number;
  quiet_hours_start: number;
  quiet_hours_end: number;
  allowed_contacts: string[];
  blocked_contacts: string[];
  escalation_keywords: string[];
  signature: string;
  tone: string;
  model_id: string;
}

interface WechatMessage {
  id: string;
  contact_name: string;
  direction: 'INBOUND' | 'OUTBOUND';
  text: string;
  status: string;
  created_at: string;
  generated_text?: string;
  ai_provider?: string;
  ai_model?: string;
  error_code?: string;
  error_message?: string;
}

interface AiProvider {
  id: string;
  name: string;
  configured: boolean;
  source: string;
  model: string;
  api_key_env: string;
  api_style: string;
  custom: boolean;
}

interface WechatState {
  policy: WechatPolicy;
  account: {
    id: string;
    display_name: string;
    status: string;
    bridge_message?: string;
    last_heartbeat_at?: string;
    login_status?: string;
    login_qr_url?: string;
    login_qr_expires_at?: string;
    login_error?: string;
  };
  bridge: { configured: boolean; url_host: string; token_configured: boolean };
  ai_gateway: { ready: boolean; providers: AiProvider[]; active_provider: string | null };
  messages: WechatMessage[];
  stats: { inbound_today: number; replies_sent_today: number; ready_to_send: number; needs_human: number; failed: number };
  scheduler: { interval_seconds: number; last_run_at: string | null };
}

export const PersonalWechatPanel: React.FC = () => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const [state, setState] = useState<WechatState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [policy, setPolicy] = useState<WechatPolicy | null>(null);
  const [bridgeUrl, setBridgeUrl] = useState('');
  const [bridgeToken, setBridgeToken] = useState('');
  const [testContact, setTestContact] = useState('内部测试联系人');
  const [testText, setTestText] = useState('在吗？明天下午有空一起喝咖啡吗？');
  const [providerId, setProviderId] = useState('qwen');
  const [providerKey, setProviderKey] = useState('');
  const [providerModel, setProviderModel] = useState('');
  const [customId, setCustomId] = useState('');
  const [customName, setCustomName] = useState('');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [customStyle, setCustomStyle] = useState('OPENAI');
  const [customKey, setCustomKey] = useState('');
  const [customNoAuth, setCustomNoAuth] = useState(false);
  const [qrImage, setQrImage] = useState('');
  const [qrBusy, setQrBusy] = useState(false);

  const fetchState = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ data: WechatState }>('/personal-wechat');
      setState(res.data);
      setPolicy(res.data.policy);
      if (res.data.account?.login_qr_url && ['WAITING', 'SCANNED'].includes(String(res.data.account.login_status || ''))) {
        setQrImage(res.data.account.login_qr_url);
      } else if (res.data.account?.login_status === 'CONFIRMED') {
        setQrImage('');
      }
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || (isZh ? '加载个人微信托管状态失败' : 'Failed to load personal WeChat state') });
    } finally {
      setLoading(false);
    }
  }, [isZh]);

  useEffect(() => {
    void fetchState();
  }, [fetchState]);

  const savePolicy = async () => {
    if (!policy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ data: WechatState }>('/personal-wechat/config', {
        method: 'POST',
        body: {
          bridge_url: bridgeUrl.trim() || undefined,
          bridge_token: bridgeToken.trim() || undefined,
          policy,
        },
      });
      setState(res.data);
      setPolicy(res.data.policy);
      setBridgeToken('');
      setNotice({ type: 'success', text: isZh ? '托管策略已保存。' : 'Hosting policy saved.' });
    } catch (err: any) {
      setNotice({ type: 'error', text: `${err?.code || 'CONFIG_FAILED'}: ${err?.message || (isZh ? '保存失败' : 'Save failed')}` });
    } finally {
      setBusy(false);
    }
  };

  const startQrLogin = async () => {
    setQrBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ data: { qrcode_url: string; login_status: string } }>('/personal-wechat/login/qr', { method: 'POST' });
      setQrImage(res.data.qrcode_url);
      setNotice({ type: 'success', text: isZh ? '二维码已生成，请用微信扫码并在手机上确认。' : 'QR code generated. Scan it in WeChat and confirm on your phone.' });
      await fetchState();
    } catch (err: any) {
      setNotice({
        type: 'error',
        text: err?.code === 'BRIDGE_NOT_CONFIGURED'
          ? (isZh ? '请先填写本机微信桥接地址，再获取扫码登录二维码。' : 'Configure the local WeChat bridge URL before requesting a QR code.')
          : `${err?.code || 'QR_LOGIN_FAILED'}: ${err?.message || 'QR login failed'}`,
      });
    } finally {
      setQrBusy(false);
    }
  };

  const pollQrLogin = useCallback(async () => {
    try {
      const res = await apiFetch<{ success: boolean; message?: string; data?: { login_status?: string } }>('/personal-wechat/login/status');
      if (res.data?.login_status === 'CONFIRMED') {
        setQrImage('');
        setNotice({ type: 'success', text: isZh ? '微信扫码登录成功，托管已自动开启。' : 'WeChat QR login confirmed. Hosting enabled.' });
        await fetchState();
      } else if (res.data?.login_status === 'SCANNED') {
        setNotice({ type: 'success', text: isZh ? '已扫码，请在手机上确认登录。' : 'QR scanned. Confirm the login on your phone.' });
      }
    } catch (err: any) {
      if (err?.code === 'QR_EXPIRED') {
        setQrImage('');
        setNotice({ type: 'error', text: isZh ? '二维码已过期，请重新获取。' : 'QR code expired. Request a new one.' });
      }
    }
  }, [isZh, fetchState]);

  useEffect(() => {
    if (!qrImage) return;
    const timer = setInterval(() => void pollQrLogin(), 3000);
    return () => clearInterval(timer);
  }, [qrImage, pollQrLogin]);

  const testBridge = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ success: boolean; data: { message: string } }>('/personal-wechat/bridge/test', { method: 'POST' });
      setNotice({ type: res.success ? 'success' : 'error', text: res.data.message });
      await fetchState();
    } catch (err: any) {
      setNotice({ type: 'error', text: `${err?.code || 'BRIDGE_TEST_FAILED'}: ${err?.message || (isZh ? '桥接不可达' : 'Bridge unreachable')}` });
      await fetchState();
    } finally {
      setBusy(false);
    }
  };

  const configureProvider = async () => {
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(`/ai-gateway/providers/${encodeURIComponent(providerId)}`, {
        method: 'POST',
        body: { api_key: providerKey.trim() || undefined, model: providerModel.trim() || undefined },
      });
      setProviderKey('');
      setNotice({ type: 'success', text: isZh ? 'AI Gateway 密钥已保存到服务端 Vault。' : 'AI Gateway key saved to the server-side Vault.' });
      await fetchState();
    } catch (err: any) {
      setNotice({ type: 'error', text: `${err?.code || 'AI_CONFIG_FAILED'}: ${err?.message || (isZh ? 'AI 网关配置失败' : 'AI gateway configuration failed')}` });
    } finally {
      setBusy(false);
    }
  };

  const saveCustomProvider = async () => {
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(`/ai-gateway/providers/${encodeURIComponent(customId.trim().toLowerCase())}`, {
        method: 'POST',
        body: {
          name: customName.trim() || customId.trim(),
          base_url: customBaseUrl.trim(),
          model: customModel.trim(),
          api_style: customStyle,
          custom: true,
          api_key: customKey.trim() || undefined,
          allow_no_auth: customNoAuth,
        },
      });
      setNotice({ type: 'success', text: isZh ? '自定义模型网关已接入 AI Gateway。' : 'Custom model gateway added to the AI Gateway.' });
      setCustomKey('');
      await fetchState();
    } catch (err: any) {
      setNotice({ type: 'error', text: `${err?.code || 'AI_CONFIG_FAILED'}: ${err?.message || (isZh ? '接入失败' : 'Failed to add gateway')}` });
    } finally {
      setBusy(false);
    }
  };

  const testProvider = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ data: { content: string; provider: string; model: string; latency_ms: number } }>('/ai-gateway/test', {
        method: 'POST',
        body: { provider: providerId },
      });
      setNotice({ type: 'success', text: `${res.data.provider}/${res.data.model}: ${res.data.content.slice(0, 40)} (${res.data.latency_ms}ms)` });
    } catch (err: any) {
      setNotice({ type: 'error', text: `${err?.code || 'AI_TEST_FAILED'}: ${err?.message || (isZh ? 'AI 连通测试失败' : 'AI connectivity test failed')}` });
    } finally {
      setBusy(false);
    }
  };

  const runScheduler = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ data: { processed: number; sent: number; failed: number; needs_human: number } }>('/personal-wechat/run', { method: 'POST' });
      setNotice({
        type: res.data.failed > 0 ? 'error' : 'success',
        text: isZh
          ? `调度完成：处理 ${res.data.processed}，已发送 ${res.data.sent}，失败 ${res.data.failed}，待人工 ${res.data.needs_human}`
          : `Scheduler run: processed ${res.data.processed}, sent ${res.data.sent}, failed ${res.data.failed}, human ${res.data.needs_human}`,
      });
      await fetchState();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Scheduler run failed' });
    } finally {
      setBusy(false);
    }
  };

  const createTest = async () => {
    setBusy(true);
    try {
      await apiFetch('/personal-wechat/test', {
        method: 'POST',
        body: { text: testText, contact_name: testContact },
      });
      setNotice({ type: 'success', text: isZh ? '测试消息已进入队列，并已立即调度。' : 'Test message queued and dispatched once.' });
      await fetchState();
    } catch (err: any) {
      setNotice({ type: 'error', text: `${err?.code || 'TEST_FAILED'}: ${err?.message || 'Test failed'}` });
    } finally {
      setBusy(false);
    }
  };

  const sendQueued = async (messageId: string) => {
    setBusy(true);
    try {
      await apiFetch(`/personal-wechat/messages/${encodeURIComponent(messageId)}/send`, { method: 'POST' });
      setNotice({ type: 'success', text: isZh ? '已通过桥接发送。' : 'Sent through the bridge.' });
      await fetchState();
    } catch (err: any) {
      setNotice({ type: 'error', text: `${err?.code || 'SEND_FAILED'}: ${err?.message || 'Send failed'}` });
    } finally {
      setBusy(false);
    }
  };

  if (loading && !state) {
    return <div className="rounded-2xl border border-slate-200 bg-white p-6 text-xs text-slate-500">{isZh ? '正在加载个人微信托管…' : 'Loading personal WeChat hosting…'}</div>;
  }

  const gatewayReady = Boolean(state?.ai_gateway.ready);
  const hostingActive = Boolean(policy?.enabled && policy?.auto_reply_enabled);

  return (
    <section className="rounded-2xl border border-emerald-200/70 bg-white shadow-sm overflow-hidden">
      <div className="p-5 bg-gradient-to-r from-[#064E3B] via-[#065F46] to-[#0F172A] text-white">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <MessageCircle className="w-5 h-5 text-emerald-300" />
              <h2 className="text-sm font-bold">{isZh ? '个人微信托管与自动回复' : 'Personal WeChat Hosting & Auto Reply'}</h2>
              <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${hostingActive ? 'border-emerald-300/50 bg-emerald-400/15 text-emerald-200' : 'border-white/20 bg-white/10 text-slate-200'}`}>
                {state?.account.status || 'DISABLED'}
              </span>
            </div>
            <p className="text-[11px] text-emerald-50/80 max-w-2xl leading-relaxed">
              {isZh
                ? '通过本机微信桥接托管个人账号：新消息进入队列，自动调度器按人设、延迟、静默时段和风控规则生成与本人一致的回复。没有配置桥接时只生成待发送草稿，不会假装已发送。'
                : 'Hosts a personal WeChat account through a bridge: inbound messages are queued and the scheduler generates owner-style replies with delay, quiet-hours and escalation guardrails. Without a bridge, replies stay as drafts and are never marked sent.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void fetchState()} className="px-3 py-1.5 rounded-lg border border-white/20 bg-white/10 hover:bg-white/20 text-[11px] inline-flex items-center gap-1.5 cursor-pointer">
              <RefreshCw className="w-3.5 h-3.5" />
              {isZh ? '刷新' : 'Refresh'}
            </button>
            <button type="button" onClick={() => void runScheduler()} disabled={busy} className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] disabled:opacity-50 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              <Power className="w-3.5 h-3.5" />
              {isZh ? '立即调度' : 'Run Scheduler'}
            </button>
          </div>
        </div>
      </div>

      {notice && (
        <div className={`px-5 py-3 text-xs flex items-center justify-between gap-2 border-b ${notice.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-700'}`}>
          <span className="flex items-center gap-2">
            {notice.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
            {notice.text}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="text-slate-400 cursor-pointer">×</button>
        </div>
      )}

      <div className="p-5 space-y-5">
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          {[
            { label: isZh ? '今日收到' : 'Inbound today', value: state?.stats.inbound_today ?? 0 },
            { label: isZh ? '今日已回复' : 'Replies sent', value: state?.stats.replies_sent_today ?? 0 },
            { label: isZh ? '待发送草稿' : 'Ready drafts', value: state?.stats.ready_to_send ?? 0 },
            { label: isZh ? '待人工确认' : 'Needs human', value: state?.stats.needs_human ?? 0 },
            { label: isZh ? '失败' : 'Failed', value: state?.stats.failed ?? 0 },
          ].map((item) => (
            <div key={item.label} className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
              <div className="text-[10px] text-slate-500">{item.label}</div>
              <div className="text-lg font-bold font-mono text-slate-900 mt-0.5">{item.value}</div>
            </div>
          ))}
        </div>

        <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <QrCode className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-xs font-semibold text-slate-900">{isZh ? '微信扫码登录授权' : 'WeChat QR Login'}</h3>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  {isZh
                    ? '点击获取二维码，用微信扫码并在手机上确认。登录成功后托管自动开启；自动回复需再单独打开。'
                    : 'Request a QR code, scan it in WeChat and confirm on your phone. Hosting turns on automatically; auto-reply stays a separate switch.'}
                </p>
                <div className="text-[10px] font-mono text-slate-500">
                  {isZh ? '状态' : 'Status'}: {state?.account.login_status || 'IDLE'}
                  {state?.account.display_name ? ` · ${state.account.display_name}` : ''}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {qrImage && (
                <div className="rounded-lg border border-emerald-300 bg-white p-1.5">
                  <img src={qrImage} alt="WeChat login QR" className="w-24 h-24 object-contain" />
                </div>
              )}
              <button
                type="button"
                onClick={() => void startQrLogin()}
                disabled={qrBusy || busy}
                className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Smartphone className="w-3.5 h-3.5" />
                {qrBusy ? (isZh ? '获取中…' : 'Requesting…') : qrImage ? (isZh ? '重新获取二维码' : 'New QR code') : (isZh ? '获取登录二维码' : 'Get login QR')}
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-900 flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-emerald-600" />{isZh ? '托管与自动回复策略' : 'Hosting & Auto-reply Policy'}</h3>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => policy && setPolicy({ ...policy, enabled: !policy.enabled })} className={`px-2.5 py-1 rounded-lg border text-[11px] cursor-pointer ${policy?.enabled ? 'bg-emerald-50 border-emerald-300 text-emerald-700' : 'bg-slate-50 border-slate-200 text-slate-600'}`}>
                  {isZh ? '托管' : 'Hosting'} {policy?.enabled ? 'ON' : 'OFF'}
                </button>
                <button type="button" onClick={() => policy && setPolicy({ ...policy, auto_reply_enabled: !policy.auto_reply_enabled })} className={`px-2.5 py-1 rounded-lg border text-[11px] cursor-pointer ${policy?.auto_reply_enabled ? 'bg-emerald-50 border-emerald-300 text-emerald-700' : 'bg-slate-50 border-slate-200 text-slate-600'}`}>
                  {isZh ? '自动回复' : 'Auto-reply'} {policy?.auto_reply_enabled ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>
            <label className="block space-y-1 text-[11px]">
              <span className="text-slate-500">{isZh ? '回复模型' : 'Reply model'}</span>
              <select value={policy?.model_id || 'auto'} onChange={(e) => policy && setPolicy({ ...policy, model_id: e.target.value })} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 focus:outline-none focus:border-emerald-500">
                <option value="auto">{isZh ? '自动选择已配置模型' : 'Auto (first configured provider)'}</option>
                {(state?.ai_gateway.providers || []).map((p) => (
                  <option key={p.id} value={p.id}>{p.name}{p.configured ? '' : (isZh ? ' (未配置密钥)' : ' (no key)')}</option>
                ))}
              </select>
            </label>
            <details className="rounded-lg border border-slate-200 bg-slate-50/60">
              <summary className="px-3 py-2 text-[11px] font-medium text-slate-700 cursor-pointer select-none">
                {isZh ? '高级策略：延迟 / 静默时段 / 黑白名单 / 语气' : 'Advanced: delay / quiet hours / allowlist / tone'}
              </summary>
              <div className="p-3 pt-0 space-y-3">
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <label className="space-y-1">
                <span className="text-slate-500">{isZh ? '最小回复延迟（秒）' : 'Min delay (s)'}</span>
                <input type="number" min={0} max={600} value={policy?.min_delay_seconds ?? 8} onChange={(e) => policy && setPolicy({ ...policy, min_delay_seconds: Number(e.target.value) })} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono focus:outline-none focus:border-emerald-500" />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">{isZh ? '每小时最多回复' : 'Max replies/hour'}</span>
                <input type="number" min={1} max={200} value={policy?.max_replies_per_hour ?? 20} onChange={(e) => policy && setPolicy({ ...policy, max_replies_per_hour: Number(e.target.value) })} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono focus:outline-none focus:border-emerald-500" />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">{isZh ? '静默开始（小时）' : 'Quiet start'}</span>
                <input type="number" min={0} max={23} value={policy?.quiet_hours_start ?? 22} onChange={(e) => policy && setPolicy({ ...policy, quiet_hours_start: Number(e.target.value) })} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono focus:outline-none focus:border-emerald-500" />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">{isZh ? '静默结束（小时）' : 'Quiet end'}</span>
                <input type="number" min={0} max={23} value={policy?.quiet_hours_end ?? 8} onChange={(e) => policy && setPolicy({ ...policy, quiet_hours_end: Number(e.target.value) })} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono focus:outline-none focus:border-emerald-500" />
              </label>
            </div>
            <label className="block space-y-1 text-[11px]">
              <span className="text-slate-500">{isZh ? '回复语气' : 'Tone'}</span>
              <textarea rows={3} value={policy?.tone || ''} onChange={(e) => policy && setPolicy({ ...policy, tone: e.target.value })} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 focus:outline-none focus:border-emerald-500" />
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
              <label className="space-y-1">
                <span className="text-slate-500">{isZh ? '允许联系人（逗号，空=全部）' : 'Allowlist (comma, empty=all)'}</span>
                <input value={(policy?.allowed_contacts || []).join(', ')} onChange={(e) => policy && setPolicy({ ...policy, allowed_contacts: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5" />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">{isZh ? '禁止联系人' : 'Blocked contacts'}</span>
                <input value={(policy?.blocked_contacts || []).join(', ')} onChange={(e) => policy && setPolicy({ ...policy, blocked_contacts: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5" />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
              <label className="space-y-1">
                <span className="text-slate-500">{isZh ? '转人工关键词' : 'Escalate keywords'}</span>
                <input value={(policy?.escalation_keywords || []).join(', ')} onChange={(e) => policy && setPolicy({ ...policy, escalation_keywords: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5" />
              </label>
              <label className="space-y-1">
                <span className="text-slate-500">{isZh ? '签名（可选）' : 'Signature (optional)'}</span>
                <input value={policy?.signature || ''} onChange={(e) => policy && setPolicy({ ...policy, signature: e.target.value })} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5" />
              </label>
            </div>

              </div>
            </details>

            <div className="border-t border-slate-200 pt-3 space-y-2">
              <div className="text-[11px] font-medium text-slate-700 flex items-center gap-1.5"><KeyRound className="w-3.5 h-3.5 text-slate-500" />{isZh ? '本机微信桥接' : 'Local WeChat bridge'}</div>
              <input value={bridgeUrl} onChange={(e) => setBridgeUrl(e.target.value)} placeholder="http://127.0.0.1:8088" className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-mono" />
              <input type="password" value={bridgeToken} onChange={(e) => setBridgeToken(e.target.value)} placeholder={isZh ? '桥接 Token（留空则保持现值）' : 'Bridge token (blank keeps current)'} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-mono" />
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => void testBridge()} disabled={busy} className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-[11px] cursor-pointer disabled:opacity-50">{isZh ? '测试桥接' : 'Test bridge'}</button>
                <button type="button" onClick={() => void savePolicy()} disabled={busy} className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"><Save className="w-3.5 h-3.5" />{isZh ? '保存策略' : 'Save policy'}</button>
                <span className="text-[10px] font-mono text-slate-500">{state?.bridge.configured ? state.bridge.url_host : (isZh ? '未配置' : 'not configured')} · token {state?.bridge.token_configured ? 'OK' : 'N/A'}</span>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-900 flex items-center gap-2"><Bot className="w-4 h-4 text-indigo-600" />AI Gateway</h3>
              <span className={`px-2 py-0.5 rounded text-[10px] font-mono border ${gatewayReady ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                {gatewayReady ? (isZh ? '已就绪' : 'READY') : (isZh ? '未配置模型' : 'NO PROVIDER')}
              </span>
            </div>
            <details className="rounded-lg border border-slate-200 bg-slate-50/60">
              <summary className="px-3 py-2 text-[11px] text-slate-600 cursor-pointer select-none">
                {isZh ? '查看已接入模型与密钥来源' : 'View providers and credential source'}
              </summary>
              <div className="p-3 pt-0 space-y-2 text-[11px]">
                {state?.ai_gateway.providers.map((p) => (
                  <div key={p.id} className="flex items-center justify-between rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                    <span className="font-mono">{p.name}</span>
                    <span className={p.configured ? 'text-emerald-700' : 'text-slate-400'}>{p.configured ? `${p.source} · ${p.model}` : p.api_key_env}</span>
                  </div>
                ))}
              </div>
            </details>
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <select value={providerId} onChange={(e) => setProviderId(e.target.value)} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
                {(state?.ai_gateway.providers || []).map((p) => (
                  <option key={p.id} value={p.id}>{p.name} · {p.api_style}</option>
                ))}
              </select>
              <input value={providerModel} onChange={(e) => setProviderModel(e.target.value)} placeholder={isZh ? '模型名（可选）' : 'Model (optional)'} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono" />
            </div>
            <input type="password" value={providerKey} onChange={(e) => setProviderKey(e.target.value)} placeholder={isZh ? 'API Key（仅写服务端 Vault）' : 'API Key (write-only server Vault)'} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-mono" />
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => void configureProvider()} disabled={busy} className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] cursor-pointer disabled:opacity-50">{isZh ? '保存密钥' : 'Save key'}</button>
              <button type="button" onClick={() => void testProvider()} disabled={busy} className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] cursor-pointer disabled:opacity-50">{isZh ? '测试模型' : 'Test model'}</button>
            </div>

            <details className="rounded-lg border border-slate-200 bg-slate-50/60">
              <summary className="px-3 py-2 text-[11px] text-slate-600 cursor-pointer select-none">
                {isZh ? '接入其他模型网关（OpenRouter / vLLM / Ollama 等）' : 'Add another model gateway (OpenRouter / vLLM / Ollama)'}
              </summary>
              <div className="p-3 pt-0 space-y-2">
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <input value={customId} onChange={(e) => setCustomId(e.target.value)} placeholder={isZh ? 'Provider ID（如 openrouter）' : 'Provider ID (e.g. openrouter)'} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono" />
                <input value={customName} onChange={(e) => setCustomName(e.target.value)} placeholder={isZh ? '显示名称' : 'Display name'} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5" />
              </div>
              <input value={customBaseUrl} onChange={(e) => setCustomBaseUrl(e.target.value)} placeholder="https://openrouter.ai/api/v1" className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-mono" />
              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <input value={customModel} onChange={(e) => setCustomModel(e.target.value)} placeholder={isZh ? '模型名，如 anthropic/claude-sonnet-4' : 'Model id'} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono" />
                <select value={customStyle} onChange={(e) => setCustomStyle(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                  <option value="OPENAI">OpenAI-compatible</option>
                  <option value="ANTHROPIC">Anthropic Messages</option>
                  <option value="GEMINI">Gemini generateContent</option>
                </select>
              </div>
              <input type="password" value={customKey} onChange={(e) => setCustomKey(e.target.value)} placeholder={isZh ? 'API Key（可留空）' : 'API key (optional)'} className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-mono" />
              <label className="flex items-center gap-1.5 text-[11px] text-slate-600">
                <input type="checkbox" checked={customNoAuth} onChange={(e) => setCustomNoAuth(e.target.checked)} className="accent-slate-800" />
                {isZh ? '该网关无需鉴权（如本机 vLLM / Ollama）' : 'Gateway requires no auth (e.g. local vLLM / Ollama)'}
              </label>
              <button type="button" onClick={() => void saveCustomProvider()} disabled={busy || !customId.trim() || !customBaseUrl.trim() || !customModel.trim()} className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white text-[11px] cursor-pointer">{isZh ? '接入自定义网关' : 'Add custom gateway'}</button>
              </div>
            </details>

            <div className="border-t border-slate-200 pt-3 space-y-2">
              <div className="text-[11px] font-medium text-slate-700 flex items-center gap-1.5"><Clock3 className="w-3.5 h-3.5 text-slate-500" />{isZh ? '自动调度器' : 'Auto scheduler'} · {state?.scheduler.interval_seconds || 15}s</div>
              <div className="text-[10px] text-slate-500 font-mono">{isZh ? '上次运行' : 'Last run'}: {state?.scheduler.last_run_at || '—'}</div>
              <button type="button" onClick={() => void runScheduler()} disabled={busy} className="w-full px-3 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-medium cursor-pointer disabled:opacity-50">{isZh ? '立即执行一轮调度' : 'Run one scheduler pass'}</button>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 p-4 space-y-3">
          <h3 className="text-xs font-semibold text-slate-900 flex items-center gap-2"><Send className="w-4 h-4 text-sky-600" />{isZh ? '入站测试与回复预览' : 'Inbound Test & Reply Preview'}</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
            <input value={testContact} onChange={(e) => setTestContact(e.target.value)} placeholder={isZh ? '联系人' : 'Contact'} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5" />
            <input value={testText} onChange={(e) => setTestText(e.target.value)} placeholder={isZh ? '模拟收到的消息' : 'Simulated inbound text'} className="sm:col-span-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5" />
          </div>
          <button type="button" onClick={() => void createTest()} disabled={busy || !policy?.enabled} className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer">{isZh ? '模拟收到消息并生成回复' : 'Simulate inbound and generate reply'}</button>
        </div>

        <div className="rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-700 flex items-center justify-between">
            <span>{isZh ? '消息与回复队列' : 'Message & Reply Queue'}</span>
            <span className="font-mono text-slate-400">{state?.messages.length || 0}</span>
          </div>
          {state?.messages.length ? (
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-200">
              {state.messages.map((m) => (
                <div key={m.id} className="p-3 text-[11px] space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] border ${m.direction === 'INBOUND' ? 'bg-sky-50 border-sky-200 text-sky-700' : 'bg-emerald-50 border-emerald-200 text-emerald-700'}`}>{m.direction}</span>
                    <span className="font-medium text-slate-900">{m.contact_name}</span>
                    <span className="font-mono text-[10px] text-slate-500">{m.status}</span>
                    {m.ai_model && <span className="font-mono text-[10px] text-indigo-600">{m.ai_provider}/{m.ai_model}</span>}
                    <span className="ml-auto font-mono text-[10px] text-slate-400">{m.created_at.slice(0, 19).replace('T', ' ')}</span>
                  </div>
                  <div className="text-slate-700 whitespace-pre-wrap">{m.generated_text || m.text}</div>
                  {m.error_message && <div className="text-rose-600 text-[10px]">{m.error_code}: {m.error_message}</div>}
                  {m.direction === 'OUTBOUND' && m.status === 'READY' && (
                    <button type="button" onClick={() => void sendQueued(m.id)} disabled={busy} className="px-2 py-1 rounded border border-emerald-300 bg-emerald-50 text-emerald-700 text-[10px] cursor-pointer disabled:opacity-50">{isZh ? '通过桥接发送' : 'Send via bridge'}</button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="p-4 text-xs text-slate-500">{isZh ? '暂无消息。启用托管后，用上方测试或真实桥接入站。' : 'No messages yet. Enable hosting and use the test box or a real bridge.'}</div>
          )}
        </div>

        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
          {isZh
            ? '个人微信没有官方机器人 API。实际收发必须通过你本地运行的个人微信桥接（例如 Windows 微信协议桥），并把桥接地址暴露给本服务。桥接不可达时，系统只生成草稿，不会标记为已发送。'
            : 'Personal WeChat has no official bot API. Live send/receive requires a local personal WeChat bridge (for example a Windows WeChat protocol bridge) reachable by this server. If the bridge is unreachable, replies stay drafts and are never marked sent.'}
        </div>
      </div>
    </section>
  );
};
