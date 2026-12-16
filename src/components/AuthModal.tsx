import React, { useState, useEffect } from 'react';
import {
  X,
  Mail,
  Smartphone,
  Lock,
  KeyRound,
  UserCheck,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  Send,
  ExternalLink,
} from 'lucide-react';
import { apiFetch } from '../utils/apiClient';
import { Principal } from '../contracts/types';
import { useLanguage } from '../context/LanguageContext';

export interface AuthenticatedUserProfile {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  role: string;
  email_verified: boolean;
  phone_verified: boolean;
}

interface LoginOAuthProvider {
  plugin_id: string;
  provider: string;
  name: string;
  name_zh: string;
  client_configured: boolean;
  secret_configured: boolean;
  oauth_ready?: boolean;
  supports_pat?: boolean;
  client_id_env: string;
  client_secret_env: string;
  dashboard_url: string;
  redirect_uri: string;
  dev_callback_uri?: string;
  shared_callback_uri?: string;
}

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthSuccess: (payload: {
    token: string;
    user: AuthenticatedUserProfile;
    principal: Principal;
  }) => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({ open, onClose, onAuthSuccess }) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [loginMethod, setLoginMethod] = useState<'password' | 'otp'>('password');
  const [regChannel, setRegChannel] = useState<'phone' | 'email' | 'both'>('phone');

  const [identifier, setIdentifier] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');

  const [busy, setBusy] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [oauthProviders, setOauthProviders] = useState<LoginOAuthProvider[]>([]);
  const [oauthBusyId, setOauthBusyId] = useState<string | null>(null);
  const [oauthSetupNotice, setOauthSetupNotice] = useState<{
    message: string;
    redirectUri?: string;
    requiredEnv?: string[];
    dashboardUrl?: string;
    manualAuthUrl?: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [otpHint, setOtpHint] = useState<{ message: string; previewCode?: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void apiFetch<{ data: LoginOAuthProvider[] }>('/auth/oauth/providers')
      .then((res) => {
        if (active && Array.isArray(res?.data)) {
          setOauthProviders(res.data);
        }
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleOAuthMessage = async (event: MessageEvent) => {
      const origin = event.origin || '';
      const validOrigin =
        origin === window.location.origin ||
        origin.endsWith('.run.app') ||
        origin.includes('localhost') ||
        origin.includes('127.0.0.1');
      if (!validOrigin) return;

      const payload = event.data;
      if (!payload || typeof payload !== 'object') return;
      if (payload.type === 'OAUTH_USER_LOGIN_CALLBACK' && payload.exchange_code) {
        setBusy(true);
        setErrorMsg(null);
        try {
          const res = await apiFetch<{
            data: { token: string; user: AuthenticatedUserProfile; principal: Principal };
          }>('/auth/oauth/exchange', {
            method: 'POST',
            body: { exchange_code: payload.exchange_code },
          });
          onAuthSuccess(res.data);
          onClose();
        } catch (err: any) {
          setErrorMsg(err?.message || (isZh ? 'OAuth 2.0 会话交换失败' : 'OAuth 2.0 session exchange failed'));
        } finally {
          setBusy(false);
          setOauthBusyId(null);
        }
      } else if (payload.type === 'OAUTH_AUTH_ERROR' && payload.purpose === 'user_login') {
        setOauthBusyId(null);
        setErrorMsg(payload.message || (isZh ? 'OAuth 2.0 第三方登录未完成' : 'OAuth 2.0 login did not complete'));
      }
    };

    window.addEventListener('message', handleOAuthMessage);
    return () => window.removeEventListener('message', handleOAuthMessage);
  }, [open, onAuthSuccess, onClose, isZh]);

  if (!open) return null;

  const runtimeCallback =
    typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : 'http://localhost:3000/auth/callback';

  const handleStartOAuthLogin = async (prov: Pick<LoginOAuthProvider, 'plugin_id' | 'name' | 'name_zh' | 'oauth_ready' | 'client_configured' | 'secret_configured' | 'client_id_env' | 'client_secret_env' | 'dashboard_url' | 'redirect_uri' | 'dev_callback_uri'>) => {
    setErrorMsg(null);
    setOauthSetupNotice(null);

    const ready = prov.oauth_ready ?? (prov.client_configured && prov.secret_configured);
    if (!ready) {
      const devCb =
        prov.dev_callback_uri ||
        prov.redirect_uri ||
        `${typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000'}/auth/callback`;
      setOauthSetupNotice({
        message: isZh
          ? `${prov.name_zh || prov.plugin_id} 尚未配置服务端 OAuth 应用凭据；如需启用第三方一键登录，请登记下方回调地址并设置环境变量，或直接使用上方手机/邮箱免配登录。`
          : `${prov.name || prov.plugin_id} OAuth credentials are not configured yet. Register the Callback URL below in your OAuth app and set server Secrets, or use instant Phone/Email OTP above.`,
        redirectUri: devCb,
        requiredEnv: [prov.client_id_env || 'GITHUB_OAUTH_CLIENT_ID', prov.client_secret_env || 'GITHUB_OAUTH_CLIENT_SECRET'],
        dashboardUrl: prov.dashboard_url || 'https://github.com/settings/developers',
      });
      return;
    }

    setOauthBusyId(prov.plugin_id);
    try {
      const res = await apiFetch<{
        data: { url: string; state: string; redirect_uri: string; provider: string };
      }>(`/auth/oauth/${encodeURIComponent(prov.plugin_id)}/url`);
      const popup = window.open(res.data.url, 'oauth_login_popup', 'width=600,height=700,noopener=no');
      if (!popup) {
        setOauthSetupNotice({
          message: isZh
            ? '浏览器拦截了弹窗，请允许弹窗或手动打开下方授权链接完成 OAuth 2.0 登录。'
            : 'Browser blocked the popup. Allow popups or open the authorization URL below manually.',
          redirectUri: res.data.redirect_uri,
          manualAuthUrl: res.data.url,
        });
      }
    } catch (err: any) {
      setOauthSetupNotice({
        message: err?.message || (isZh ? '无法发起 OAuth 2.0 第三方登录' : 'Unable to start OAuth 2.0 sign-in'),
        redirectUri: err?.details?.redirect_uri,
        requiredEnv: err?.details?.required_env,
        dashboardUrl: err?.details?.dashboard_url,
      });
    } finally {
      setOauthBusyId(null);
    }
  };

  const handleSendOtp = async (target: string) => {
    const clean = target.trim();
    if (!clean) {
      setErrorMsg(isZh ? '请先输入手机号码或邮箱地址。' : 'Please enter a phone number or email address first.');
      return;
    }
    setSendingOtp(true);
    setErrorMsg(null);
    setOtpHint(null);
    try {
      const res = await apiFetch<{
        data: { message: string; preview_code?: string };
      }>('/auth/otp/send', {
        method: 'POST',
        body: { identifier: clean },
      });
      setOtpHint({
        message: res.data.message,
        previewCode: res.data.preview_code,
      });
      if (res.data.preview_code) {
        setOtpCode(res.data.preview_code);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '发送验证码失败' : 'Failed to send verification code'));
    } finally {
      setSendingOtp(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);

    try {
      if (mode === 'register') {
        const res = await apiFetch<{
          data: { token: string; user: AuthenticatedUserProfile; principal: Principal };
        }>('/auth/register', {
          method: 'POST',
          body: {
            email: regChannel === 'phone' ? undefined : email.trim() || undefined,
            phone: regChannel === 'email' ? undefined : phone.trim() || undefined,
            name: name.trim() || undefined,
            password,
            otp_code: otpCode.trim() || undefined,
          },
        });
        onAuthSuccess(res.data);
        onClose();
      } else if (loginMethod === 'password') {
        const res = await apiFetch<{
          data: { token: string; user: AuthenticatedUserProfile; principal: Principal };
        }>('/auth/login', {
          method: 'POST',
          body: { identifier: identifier.trim(), password },
        });
        onAuthSuccess(res.data);
        onClose();
      } else {
        const res = await apiFetch<{
          data: { token: string; user: AuthenticatedUserProfile; principal: Principal };
        }>('/auth/otp/login', {
          method: 'POST',
          body: { identifier: identifier.trim(), code: otpCode.trim(), name: name.trim() || undefined },
        });
        onAuthSuccess(res.data);
        onClose();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '认证请求失败' : 'Authentication request failed'));
    } finally {
      setBusy(false);
    }
  };

  const quickOAuthLabels: Record<string, string> = {
    github_repo_connector: 'GitHub',
    feishu_enterprise: isZh ? '飞书 SSO' : 'Feishu SSO',
    dingtalk_enterprise: isZh ? '钉钉 SSO' : 'DingTalk SSO',
    slack_workspace: 'Slack',
    custom_oauth_connector: isZh ? '自定义 OAuth' : 'Custom OAuth',
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={isZh ? '用户注册与登录' : 'Sign In & Register'}
    >
      <div className="w-full max-w-md max-h-[92vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between sticky top-0 bg-white z-10">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center text-[#00A971]">
              <UserCheck className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">{isZh ? '账号注册与登录' : 'Account Sign In & Register'}</h2>
              <p className="text-[11px] text-slate-500">
                {isZh ? '支持手机号码、电子邮箱及 OAuth 2.0 第三方登录' : 'Phone, email, OTP, and OAuth 2.0 SSO supported'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isZh ? '关闭登录弹窗' : 'Close sign-in modal'}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Primary Mode Tabs */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 border border-slate-200">
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setErrorMsg(null);
              }}
              className={`py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                mode === 'register' ? 'bg-[#00A971] text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {isZh ? '免费注册账号' : 'Create Account'}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setErrorMsg(null);
              }}
              className={`py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                mode === 'login' ? 'bg-[#00A971] text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {isZh ? '已有账号登录' : 'Sign In'}
            </button>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-700 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
              <span>{errorMsg}</span>
            </div>
          )}

          {oauthSetupNotice && (
            <div className="p-3 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-800 space-y-1.5">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                <span>{oauthSetupNotice.message}</span>
              </div>
              {oauthSetupNotice.redirectUri && (
                <div className="font-mono text-[11px] text-[#3B5F82] break-all">
                  Callback URL: {oauthSetupNotice.redirectUri}
                </div>
              )}
              {oauthSetupNotice.requiredEnv && oauthSetupNotice.requiredEnv.length > 0 && (
                <div className="font-mono text-[11px] text-slate-700">
                  {isZh ? '服务端 Env: ' : 'Server Env: '}{oauthSetupNotice.requiredEnv.join(', ')}
                </div>
              )}
              {oauthSetupNotice.manualAuthUrl && (
                <a
                  href={oauthSetupNotice.manualAuthUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-[#00875A] hover:underline font-medium"
                >
                  <span>{isZh ? '在新窗口打开 OAuth 2.0 授权页' : 'Open OAuth 2.0 Authorization Page'}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {oauthSetupNotice.dashboardUrl && (
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <a
                    href={oauthSetupNotice.dashboardUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-[#00875A] hover:underline font-medium"
                  >
                    <span>{isZh ? '前往开发者控制台配置' : 'Open Developer Console'}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setLoginMethod('otp');
                      setOauthSetupNotice(null);
                    }}
                    className="px-2.5 py-1 rounded bg-[#00A971] hover:bg-[#009463] text-white text-[11px] font-medium cursor-pointer"
                  >
                    {isZh ? '改用验证码免配一键登录' : 'Use Instant OTP Login'}
                  </button>
                </div>
              )}
            </div>
          )}

          {otpHint && (
            <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-800 space-y-1">
              <div className="flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="w-4 h-4 text-[#00A971] shrink-0" />
                <span>{otpHint.message}</span>
              </div>
              {otpHint.previewCode && (
                <div className="font-mono text-[#00875A]">
                  {isZh ? '预览验证码: ' : 'Preview OTP: '}<span className="font-bold">{otpHint.previewCode}</span>
                </div>
              )}
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
            {mode === 'register' ? (
              <>
                <div className="flex items-center gap-1.5 text-[11px]">
                  {[
                    { id: 'phone', label: isZh ? '手机号注册' : 'Phone', icon: Smartphone },
                    { id: 'email', label: isZh ? '邮箱注册' : 'Email', icon: Mail },
                    { id: 'both', label: isZh ? '手机 + 邮箱' : 'Both', icon: ShieldCheck },
                  ].map((ch) => {
                    const Icon = ch.icon;
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => setRegChannel(ch.id as any)}
                        className={`flex-1 py-1.5 px-2 rounded-lg border inline-flex items-center justify-center gap-1 transition cursor-pointer ${
                          regChannel === ch.id
                            ? 'border-emerald-300 bg-emerald-50 text-[#00875A] font-medium'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{ch.label}</span>
                      </button>
                    );
                  })}
                </div>

                {(regChannel === 'phone' || regChannel === 'both') && (
                  <div>
                    <label className="block text-xs text-slate-700 font-medium mb-1">{isZh ? '手机号码' : 'Phone Number'}</label>
                    <input
                      type="tel"
                      required={regChannel === 'phone'}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder={isZh ? '13800138000 或 +8613800138000' : '+14155550100 or +8613800138000'}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                    />
                  </div>
                )}

                {(regChannel === 'email' || regChannel === 'both') && (
                  <div>
                    <label className="block text-xs text-slate-700 font-medium mb-1">{isZh ? '电子邮箱' : 'Email Address'}</label>
                    <input
                      type="email"
                      required={regChannel === 'email'}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@company.com"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs text-slate-700 font-medium mb-1">{isZh ? '昵称 / 显示名称（可选）' : 'Display Name (optional)'}</label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={isZh ? '例如：张工 / Jason' : 'e.g. Jason'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>

                <div>
                  <label className="block text-xs text-slate-700 font-medium mb-1">
                    {isZh ? '设置登录密码（至少 8 位，含字母与数字）' : 'Password (min 8 chars, letters & numbers)'}
                  </label>
                  <div className="relative">
                    <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-slate-700 font-medium mb-1">
                    {isZh ? '短信 / 邮箱验证码（点击右侧获取，支持核验绑定）' : 'SMS / Email Verification Code (optional)'}
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder={isZh ? '6 位验证码（可选或点击获取）' : '6-digit code'}
                      className="flex-1 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                    />
                    <button
                      type="button"
                      disabled={sendingOtp}
                      onClick={() =>
                        void handleSendOtp(
                          regChannel === 'email' ? email : phone || email,
                        )
                      }
                      className="px-3 py-2 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-xs text-[#00875A] font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                    >
                      <Send className="w-3 h-3" />
                      <span>{sendingOtp ? (isZh ? '发送中...' : 'Sending...') : (isZh ? '获取验证码' : 'Send Code')}</span>
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLoginMethod('password')}
                    className={`flex-1 py-1.5 px-2 rounded-lg border transition cursor-pointer ${
                      loginMethod === 'password'
                        ? 'border-emerald-300 bg-emerald-50 text-[#00875A] font-medium'
                        : 'border-slate-200 bg-slate-50 text-slate-600'
                    }`}
                  >
                    {isZh ? '密码登录' : 'Password'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLoginMethod('otp')}
                    className={`flex-1 py-1.5 px-2 rounded-lg border transition cursor-pointer ${
                      loginMethod === 'otp'
                        ? 'border-emerald-300 bg-emerald-50 text-[#00875A] font-medium'
                        : 'border-slate-200 bg-slate-50 text-slate-600'
                    }`}
                  >
                    {isZh ? '手机/邮箱验证码登录（未注册自动开户）' : 'OTP Sign In (Auto-provision)'}
                  </button>
                </div>

                <div>
                  <label htmlFor="auth-identifier" className="block text-xs text-slate-700 font-medium mb-1">
                    {loginMethod === 'password'
                      ? (isZh ? '账号 / 手机号码 / 电子邮箱' : 'Username, Phone, or Email')
                      : (isZh ? '手机号码或电子邮箱' : 'Phone or Email')}
                  </label>
                  <input
                    id="auth-identifier"
                    type="text"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder={
                      loginMethod === 'password'
                        ? 'demo / 13800138000 / name@example.com'
                        : '13800138000 / +86... / name@example.com'
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                  {loginMethod === 'password' && (
                    <p className="mt-1 text-[11px] text-slate-500 font-mono">
                      {isZh ? '默认管理员账号：demo / 密码：demo1234' : 'Default demo account: demo / demo1234'}
                    </p>
                  )}
                </div>

                {loginMethod === 'password' ? (
                  <div>
                    <label htmlFor="auth-password" className="block text-xs text-slate-700 font-medium mb-1">{isZh ? '登录密码' : 'Password'}</label>
                    <input
                      id="auth-password"
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={isZh ? '请输入密码' : 'Enter password'}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-xs text-slate-700 font-medium mb-1">{isZh ? '一次性验证码' : 'One-Time Code'}</label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value)}
                        placeholder={isZh ? '输入 6 位验证码' : 'Enter 6-digit code'}
                        className="flex-1 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                      />
                      <button
                        type="button"
                        disabled={sendingOtp}
                        onClick={() => void handleSendOtp(identifier)}
                        className="px-3 py-2 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-xs text-[#00875A] font-medium whitespace-nowrap cursor-pointer"
                      >
                        {sendingOtp ? (isZh ? '发送中...' : 'Sending...') : (isZh ? '发送验证码' : 'Send Code')}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 rounded-xl bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition disabled:opacity-50 cursor-pointer shadow-sm"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>
                {busy
                  ? isZh ? '提交认证中...' : 'Authenticating...'
                  : mode === 'register'
                    ? isZh ? '立即注册并登录工作台' : 'Register & Sign In'
                    : loginMethod === 'password'
                      ? isZh ? '密码登录' : 'Sign In with Password'
                      : isZh ? '验证码一键登录' : 'Sign In with OTP'}
              </span>
            </button>
          </form>

          {/* Third-Party OAuth 2.0 SSO Section */}
          <div className="pt-3 border-t border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>{isZh ? '第三方 OAuth 2.0 一键登录（PKCE + 一次性交换码）' : 'Third-Party OAuth 2.0 SSO (PKCE + One-Time Code)'}</span>
              <span className="font-mono text-[#3B5F82]">/auth/callback</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {(oauthProviders.length > 0
                ? oauthProviders
                : [
                    {
                      plugin_id: 'github_repo_connector',
                      provider: 'GITHUB',
                      name: 'GitHub OAuth 2.0',
                      name_zh: 'GitHub 仓库与 Actions (OAuth 2.0)',
                      client_configured: false,
                      secret_configured: false,
                      oauth_ready: false,
                      client_id_env: 'GITHUB_OAUTH_CLIENT_ID',
                      client_secret_env: 'GITHUB_OAUTH_CLIENT_SECRET',
                      dashboard_url: 'https://github.com/settings/developers',
                      redirect_uri: runtimeCallback,
                    },
                    {
                      plugin_id: 'feishu_enterprise',
                      provider: 'FEISHU',
                      name: 'Feishu Open Platform',
                      name_zh: '飞书开放平台',
                      client_configured: false,
                      secret_configured: false,
                      oauth_ready: false,
                      client_id_env: 'FEISHU_OAUTH_CLIENT_ID',
                      client_secret_env: 'FEISHU_OAUTH_CLIENT_SECRET',
                      dashboard_url: 'https://open.feishu.cn/app',
                      redirect_uri: runtimeCallback,
                    },
                    {
                      plugin_id: 'dingtalk_enterprise',
                      provider: 'DINGTALK',
                      name: 'DingTalk OAuth 2.0',
                      name_zh: '钉钉企业应用',
                      client_configured: false,
                      secret_configured: false,
                      oauth_ready: false,
                      client_id_env: 'DINGTALK_OAUTH_CLIENT_ID',
                      client_secret_env: 'DINGTALK_OAUTH_CLIENT_SECRET',
                      dashboard_url: 'https://open-dev.dingtalk.com/',
                      redirect_uri: runtimeCallback,
                    },
                    {
                      plugin_id: 'slack_workspace',
                      provider: 'SLACK',
                      name: 'Slack Workspace',
                      name_zh: 'Slack 工作区',
                      client_configured: false,
                      secret_configured: false,
                      oauth_ready: false,
                      client_id_env: 'SLACK_OAUTH_CLIENT_ID',
                      client_secret_env: 'SLACK_OAUTH_CLIENT_SECRET',
                      dashboard_url: 'https://api.slack.com/apps',
                      redirect_uri: runtimeCallback,
                    },
                    {
                      plugin_id: 'custom_oauth_connector',
                      provider: 'CUSTOM_OAUTH',
                      name: 'Custom OAuth',
                      name_zh: '自定义 OAuth',
                      client_configured: false,
                      secret_configured: false,
                      oauth_ready: false,
                      client_id_env: 'OAUTH_CLIENT_ID',
                      client_secret_env: 'OAUTH_CLIENT_SECRET',
                      dashboard_url: 'https://oauth.net/2/',
                      redirect_uri: runtimeCallback,
                    },
                  ]
              ).map((prov) => {
                const isReady = prov.oauth_ready ?? (prov.client_configured && prov.secret_configured);
                return (
                  <button
                    key={prov.plugin_id}
                    type="button"
                    disabled={oauthBusyId === prov.plugin_id}
                    onClick={() => void handleStartOAuthLogin(prov)}
                    className="px-2.5 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 hover:border-[#00A971] text-xs text-slate-700 flex items-center justify-between gap-1.5 transition cursor-pointer"
                  >
                    <span className="truncate font-medium">
                      {quickOAuthLabels[prov.plugin_id] || prov.plugin_id}
                    </span>
                    <span
                      className={`text-[9px] font-mono px-1 py-0.5 rounded shrink-0 ${
                        isReady ? 'bg-emerald-100 text-[#00875A]' : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {isReady ? (isZh ? '就绪' : 'Ready') : (isZh ? '需配' : 'Setup')}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <p className="text-[11px] text-slate-500 leading-relaxed">
            {isZh
              ? '密码采用服务端加盐 scrypt 哈希校验，OAuth 2.0 授权令牌仅保留在服务端保管库并通过一次性交换码换取内存 Bearer 会话（不写入浏览器本地存储）。'
              : 'Passwords use server-side salted scrypt verification; OAuth 2.0 tokens remain in the server vault and exchange via one-time codes for in-memory Bearer sessions.'}
          </p>
        </div>
      </div>
    </div>
  );
};

