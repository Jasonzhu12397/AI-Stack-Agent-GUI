import React, { useState } from 'react';
import {
  KeyRound,
  ExternalLink,
  RefreshCw,
  Trash2,
  Copy,
  Check,
  ShieldCheck,
  AlertCircle,
  Settings2,
} from 'lucide-react';
import { Principal } from '../contracts/types';
import { apiFetch } from '../utils/apiClient';
import { useLanguage } from '../context/LanguageContext';

export interface OAuthProviderDetail {
  plugin_id: string;
  provider: string;
  name: string;
  name_zh: string;
  auth_url: string;
  token_url: string;
  dashboard_url: string;
  scopes: string[];
  client_id_env: string;
  client_secret_env: string;
  client_configured: boolean;
  secret_configured: boolean;
  oauth_ready?: boolean;
  supports_pat?: boolean;
  status: 'CONNECTED' | 'NEEDS_AUTH' | 'EXPIRED' | 'UNCONFIGURED';
  account_label?: string;
  granted_scopes?: string[];
  obtained_at?: string;
  expires_at?: string;
  has_refresh_token: boolean;
  callback_path: string;
  redirect_uri: string;
  dev_callback_uri?: string;
  shared_callback_uri?: string;
}

interface PluginOAuthPanelProps {
  providers: OAuthProviderDetail[];
  currentPrincipal: Principal | null;
  onStartOAuthPopup: (pluginId: string) => Promise<void>;
  onRefreshList: () => Promise<void>;
  oauthNotice?: {
    type: 'info' | 'error' | 'success';
    message: string;
    redirectUri?: string;
    requiredEnv?: string[];
    dashboardUrl?: string;
  } | null;
  onDismissNotice?: () => void;
}

export const PluginOAuthPanel: React.FC<PluginOAuthPanelProps> = ({
  providers,
  currentPrincipal,
  onStartOAuthPopup,
  onRefreshList,
  oauthNotice,
  onDismissNotice,
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [editingPluginId, setEditingPluginId] = useState<string | null>(null);
  const [clientIdInput, setClientIdInput] = useState('');
  const [clientSecretInput, setClientSecretInput] = useState('');
  const [scopesInput, setScopesInput] = useState('');
  const [authUrlInput, setAuthUrlInput] = useState('');
  const [tokenUrlInput, setTokenUrlInput] = useState('');
  const [userinfoUrlInput, setUserinfoUrlInput] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [patPluginId, setPatPluginId] = useState<string | null>(null);
  const [patTokenInput, setPatTokenInput] = useState('');
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);

  const isAdmin =
    currentPrincipal?.role === 'PLATFORM_ADMIN' || currentPrincipal?.role === 'CONNECTOR_ADMIN';

  const runtimeOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const currentCallbackUrl = providers[0]?.redirect_uri || `${runtimeOrigin}/auth/callback`;
  const sharedCallbackUrl = providers[0]?.shared_callback_uri || currentCallbackUrl;

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // ignore clipboard restriction in headless browser
    }
  };

  const handleSaveClientConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPluginId || !clientIdInput.trim()) return;
    setBusyPluginId(editingPluginId);
    setActionError(null);
    try {
      await apiFetch(`/plugins/${encodeURIComponent(editingPluginId)}/oauth/client`, {
        method: 'POST',
        body: {
          client_id: clientIdInput.trim(),
          client_secret: clientSecretInput.trim() || undefined,
          scopes: scopesInput
            .split(/[\s,]+/)
            .map((s) => s.trim())
            .filter(Boolean),
          auth_url: authUrlInput.trim() || undefined,
          token_url: tokenUrlInput.trim() || undefined,
          userinfo_url: userinfoUrlInput.trim() || undefined,
        },
      });
      setEditingPluginId(null);
      await onRefreshList();
    } catch (err: any) {
      setActionError(err?.message || (isZh ? '保存 OAuth Client 配置失败' : 'Failed to save OAuth Client configuration'));
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleRefreshToken = async (pluginId: string) => {
    setBusyPluginId(pluginId);
    setActionError(null);
    try {
      await apiFetch(`/plugins/${encodeURIComponent(pluginId)}/oauth/refresh`, { method: 'POST' });
      await onRefreshList();
    } catch (err: any) {
      setActionError(err?.message || (isZh ? '刷新 OAuth 令牌失败' : 'Failed to refresh OAuth token'));
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleRevokeToken = async (pluginId: string) => {
    setBusyPluginId(pluginId);
    setActionError(null);
    setActionSuccess(null);
    try {
      await apiFetch(`/plugins/${encodeURIComponent(pluginId)}/oauth/revoke`, { method: 'POST' });
      await onRefreshList();
    } catch (err: any) {
      setActionError(err?.message || (isZh ? '撤销 OAuth 授权失败' : 'Failed to revoke OAuth authorization'));
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleConnectPat = async (e: React.FormEvent, pluginId: string) => {
    e.preventDefault();
    const trimmed = patTokenInput.trim();
    if (!trimmed) return;
    setBusyPluginId(pluginId);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await apiFetch<{
        data: { account_label: string; scopes: string[] };
      }>(`/plugins/${encodeURIComponent(pluginId)}/oauth/pat`, {
        method: 'POST',
        body: { token: trimmed },
      });
      setPatTokenInput('');
      setPatPluginId(null);
      setActionSuccess(
        isZh
          ? `已通过服务端 Token Vault 完成 GitHub PAT 验证并绑定账号 ${res.data.account_label}（无需配置 GITHUB_OAUTH_CLIENT_ID / SECRET）。`
          : `Verified and vaulted GitHub PAT for ${res.data.account_label} without needing GITHUB_OAUTH_CLIENT_ID / SECRET.`,
      );
      await onRefreshList();
    } catch (err: any) {
      setActionError(err?.message || (isZh ? 'GitHub PAT 验证失败' : 'GitHub PAT verification failed'));
    } finally {
      setBusyPluginId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Callback URL Card */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#00A971]" />
              <span>
                {isZh
                  ? '插件 OAuth 2.0 授权网关（PKCE + State + 服务端令牌保管库）'
                  : 'Plugin OAuth 2.0 Authorization Gateway (PKCE + State + Server Token Vault)'}
              </span>
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              {isZh
                ? '所有第三方连接器通过外部弹窗直连服务商授权页；Authorization Code 与 Client Secret 仅在服务端交换并加密留存，浏览器绝不接触访问令牌。'
                : 'Third-party connectors authorize via external popups; Authorization Codes and Client Secrets are exchanged and encrypted server-side without exposing tokens to the browser.'}
            </p>
            <div className="mt-2 inline-flex flex-wrap items-center gap-2 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-[#00875A]">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>
                {isZh
                  ? '离线隔离说明：Metal3 裸金属、Cluster API 及 K8s/Pod/VM 镜像中心完全独立离线运行，无需配置 GitHub OAuth；GitHub 仅在连接外部代码仓时按需使用，或改用下方 PAT 托管连接。'
                  : 'Air-gap note: Metal3 bare-metal, CAPI, and the K8s/Pod/VM Image Center run 100% offline with zero GitHub OAuth dependency. GitHub OAuth or PAT Vault below is strictly optional.'}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void onRefreshList()}
            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{isZh ? '刷新状态' : 'Refresh'}</span>
          </button>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] text-slate-500">
                {isZh ? '开发环境 OAuth 2.0 Callback URI（Development）' : 'Development OAuth 2.0 Callback URI'}
              </div>
              <div className="font-mono text-[#3B5F82] truncate mt-0.5">{currentCallbackUrl}</div>
            </div>
            <button
              type="button"
              onClick={() => void copyText('cb', currentCallbackUrl)}
              className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              {copiedKey === 'cb' ? <Check className="w-3.5 h-3.5 text-[#00A971]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedKey === 'cb' ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制开发回调地址' : 'Copy Dev Callback')}</span>
            </button>
          </div>
          {currentCallbackUrl !== sharedCallbackUrl && (
            <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] text-slate-500">
                  {isZh ? '分享预览环境 OAuth 2.0 Callback URI（Shared Preview）' : 'Shared Preview OAuth 2.0 Callback URI'}
                </div>
                <div className="font-mono text-[#3B5F82] truncate mt-0.5">{sharedCallbackUrl}</div>
              </div>
              <button
                type="button"
                onClick={() => void copyText('cb_shared', sharedCallbackUrl)}
                className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                {copiedKey === 'cb_shared' ? <Check className="w-3.5 h-3.5 text-[#00A971]" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedKey === 'cb_shared' ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制共享回调地址' : 'Copy Shared Callback')}</span>
              </button>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-slate-800">
              {isZh
                ? 'AI Studio Secrets 变量名参考（点击复制键名，Secret 仅填写在服务端环境变量，勿在浏览器提交）'
                : 'AI Studio Secrets Variable Reference (click to copy; set Secrets server-side only)'}
            </span>
            {!isAdmin && (
              <span className="text-[10px] font-mono text-amber-700">
                {isZh
                  ? `当前角色 ${currentPrincipal?.role || 'GUEST'}（仅 PLATFORM_ADMIN / CONNECTOR_ADMIN 可登记公开 Client ID）`
                  : `Role ${currentPrincipal?.role || 'GUEST'} (PLATFORM_ADMIN / CONNECTOR_ADMIN required to register public Client IDs)`}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
            {[
              'GITHUB_OAUTH_CLIENT_ID',
              'GITHUB_OAUTH_CLIENT_SECRET',
              'FEISHU_OAUTH_CLIENT_ID',
              'FEISHU_OAUTH_CLIENT_SECRET',
              'DINGTALK_OAUTH_CLIENT_ID',
              'DINGTALK_OAUTH_CLIENT_SECRET',
              'SLACK_OAUTH_CLIENT_ID',
              'SLACK_OAUTH_CLIENT_SECRET',
              'OAUTH_CLIENT_ID',
              'OAUTH_CLIENT_SECRET',
            ].map((envName) => (
              <button
                key={envName}
                type="button"
                onClick={() => void copyText(envName, envName)}
                className="px-2 py-0.5 rounded bg-white border border-slate-200 hover:border-[#00A971] text-slate-700 inline-flex items-center gap-1 cursor-pointer"
              >
                <span>{envName}</span>
                {copiedKey === envName && <Check className="w-2.5 h-2.5 text-[#00A971]" />}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Inline Setup / Error / Success Notice */}
      {(oauthNotice || actionError || actionSuccess) && (
        <div
          className={`rounded-xl border p-3.5 text-xs space-y-1.5 ${
            (actionSuccess && !actionError) || oauthNotice?.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-amber-200 bg-amber-50 text-amber-800'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-medium">{actionError || actionSuccess || oauthNotice?.message}</div>
                {oauthNotice?.redirectUri && (
                  <div className="font-mono text-[11px] text-[#3B5F82]">
                    Callback URL: {oauthNotice.redirectUri}
                  </div>
                )}
                {oauthNotice?.requiredEnv && oauthNotice.requiredEnv.length > 0 && (
                  <div className="font-mono text-[11px] text-slate-700">
                    {isZh ? '需要配置服务端环境变量: ' : 'Required server env vars: '}{oauthNotice.requiredEnv.join(', ')}
                  </div>
                )}
              </div>
            </div>
            {(onDismissNotice || actionError || actionSuccess) && (
              <button
                type="button"
                onClick={() => {
                  setActionError(null);
                  setActionSuccess(null);
                  onDismissNotice?.();
                }}
                className="text-slate-500 hover:text-slate-900 text-[11px] whitespace-nowrap cursor-pointer"
              >
                {isZh ? '关闭' : 'Dismiss'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* OAuth 2.0 Providers Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {providers.map((prov) => {
          const statusLabel =
            prov.status === 'CONNECTED'
              ? isZh ? '已授权连接' : 'Connected'
              : prov.status === 'EXPIRED'
                ? isZh ? '令牌已过期' : 'Expired'
                : prov.status === 'NEEDS_AUTH'
                  ? isZh ? '待用户授权' : 'Authorization Required'
                  : isZh ? '未配置 OAuth 凭据' : 'OAuth Credentials Unconfigured';

          const statusClass =
            prov.status === 'CONNECTED'
              ? 'text-[#00875A]'
              : prov.status === 'EXPIRED'
                ? 'text-amber-600'
                : prov.status === 'NEEDS_AUTH'
                  ? 'text-[#3B5F82]'
                  : 'text-slate-500';

          return (
            <div
              key={prov.plugin_id}
              className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3 shadow-sm"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{isZh ? prov.name_zh : prov.name}</div>
                    <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                      {prov.plugin_id} · <span className={statusClass}>{statusLabel}</span>
                    </div>
                  </div>
                  <a
                    href={prov.dashboard_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] text-[#3B5F82] hover:text-[#2c4a69] inline-flex items-center gap-1 whitespace-nowrap font-medium"
                  >
                    <span>{isZh ? '控制台' : 'Console'}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>

                <div className="text-[11px] font-mono text-slate-600 space-y-0.5">
                  <div>Scopes: {prov.scopes.join(', ')}</div>
                  <div>
                    {isZh ? '服务端 Env: ' : 'Server Env: '}
                    {prov.client_id_env} ({prov.client_configured ? (isZh ? '已配置' : 'configured') : (isZh ? '未配置' : 'missing')}) /{' '}
                    {prov.client_secret_env} ({prov.secret_configured ? (isZh ? '已配置' : 'configured') : (isZh ? '未配置' : 'missing')})
                  </div>
                  {prov.status === 'CONNECTED' && prov.expires_at && (
                    <div className="text-[#00875A]">
                      {isZh ? '过期时间: ' : 'Expires: '}{new Date(prov.expires_at).toLocaleString()}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  disabled={busyPluginId === prov.plugin_id}
                  onClick={() => void onStartOAuthPopup(prov.plugin_id)}
                  className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{prov.status === 'CONNECTED' ? (isZh ? '重新授权' : 'Re-authorize') : (isZh ? '发起 OAuth 2.0 授权' : 'Connect OAuth 2.0')}</span>
                </button>

                {(prov.supports_pat || prov.plugin_id === 'github_repo_connector') && isAdmin && (
                  <button
                    type="button"
                    disabled={busyPluginId === prov.plugin_id}
                    onClick={() => {
                      setPatPluginId(patPluginId === prov.plugin_id ? null : prov.plugin_id);
                      setPatTokenInput('');
                    }}
                    className="px-2.5 py-1.5 rounded-lg border border-sky-200 bg-sky-50 hover:bg-sky-100 text-xs text-[#3B5F82] font-medium inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <KeyRound className="w-3 h-3" />
                    <span>{isZh ? 'PAT 免 Secrets 连接' : 'Connect via PAT'}</span>
                  </button>
                )}

                {prov.has_refresh_token && (
                  <button
                    type="button"
                    disabled={busyPluginId === prov.plugin_id}
                    onClick={() => void handleRefreshToken(prov.plugin_id)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>{isZh ? '刷新令牌' : 'Refresh Token'}</span>
                  </button>
                )}

                {prov.status === 'CONNECTED' && (
                  <button
                    type="button"
                    disabled={busyPluginId === prov.plugin_id}
                    onClick={() => void handleRevokeToken(prov.plugin_id)}
                    className="px-2.5 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs text-rose-700 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>{isZh ? '撤销授权' : 'Revoke'}</span>
                  </button>
                )}

                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPluginId(editingPluginId === prov.plugin_id ? null : prov.plugin_id);
                      setClientIdInput('');
                      setClientSecretInput('');
                      setScopesInput(prov.scopes.join(' '));
                      setAuthUrlInput(prov.auth_url);
                      setTokenUrlInput(prov.token_url);
                      setUserinfoUrlInput('');
                    }}
                    className="ml-auto px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <Settings2 className="w-3 h-3" />
                    <span>{isZh ? '登记 OAuth 凭据' : 'Register OAuth Credentials'}</span>
                  </button>
                )}
              </div>

              {patPluginId === prov.plugin_id && isAdmin && (
                <form
                  onSubmit={(e) => void handleConnectPat(e, prov.plugin_id)}
                  className="pt-3 border-t border-slate-200 space-y-2 text-xs"
                >
                  <div>
                    <label className="block text-[11px] text-slate-700 font-medium mb-1">
                      {isZh
                        ? 'GitHub Personal Access Token（提交后由服务端联网校验并直存 Vault，不留存在浏览器）'
                        : 'GitHub Personal Access Token (verified server-side against api.github.com and stored only in Server Token Vault)'}
                    </label>
                    <input
                      type="password"
                      required
                      value={patTokenInput}
                      onChange={(e) => setPatTokenInput(e.target.value)}
                      placeholder="ghp_... / github_pat_..."
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setPatPluginId(null);
                        setPatTokenInput('');
                      }}
                      className="px-2.5 py-1 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer"
                    >
                      {isZh ? '取消' : 'Cancel'}
                    </button>
                    <button
                      type="submit"
                      disabled={busyPluginId === prov.plugin_id}
                      className="px-3 py-1 rounded bg-[#3B5F82] hover:bg-[#31506E] text-white font-medium cursor-pointer"
                    >
                      {busyPluginId === prov.plugin_id
                        ? (isZh ? '验证并存入 Vault...' : 'Verifying...')
                        : (isZh ? '验证并绑定 PAT' : 'Verify & Vault PAT')}
                    </button>
                  </div>
                </form>
              )}

              {editingPluginId === prov.plugin_id && isAdmin && (
                <form
                  onSubmit={(e) => void handleSaveClientConfig(e)}
                  className="pt-3 border-t border-slate-200 space-y-2 text-xs"
                >
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">
                      {isZh
                        ? 'Client ID（公开标识，可安全保存在服务端）'
                        : 'Client ID (public identifier, safe to store server-side)'}
                    </label>
                    <input
                      type="text"
                      required
                      value={clientIdInput}
                      onChange={(e) => setClientIdInput(e.target.value)}
                      placeholder={isZh ? '例如: Ov23liXXXXXXXXXXXXXX' : 'e.g. Ov23liXXXXXXXXXXXXXX'}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">
                      {isZh ? 'Client Secret（仅保存在服务端，不回显、不下发浏览器）' : 'Client Secret (server-side only, never returned to the browser)'}
                    </label>
                    <input
                      type="password"
                      value={clientSecretInput}
                      onChange={(e) => setClientSecretInput(e.target.value)}
                      placeholder={prov.secret_configured ? (isZh ? '已配置，留空则不修改' : 'Configured; leave blank to keep') : '••••••••••••••••'}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">{isZh ? '授权 Scopes（空格分隔）' : 'Scopes (space-separated)'}</label>
                    <input
                      type="text"
                      value={scopesInput}
                      onChange={(e) => setScopesInput(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                    />
                  </div>
                  {prov.plugin_id === 'custom_oauth_connector' && (
                    <div className="grid grid-cols-1 gap-2">
                      <input
                        type="url"
                        value={authUrlInput}
                        onChange={(e) => setAuthUrlInput(e.target.value)}
                        placeholder="https://provider.example.com/oauth/authorize"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 font-mono"
                      />
                      <input
                        type="url"
                        value={tokenUrlInput}
                        onChange={(e) => setTokenUrlInput(e.target.value)}
                        placeholder="https://provider.example.com/oauth/token"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 font-mono"
                      />
                      <input
                        type="url"
                        value={userinfoUrlInput}
                        onChange={(e) => setUserinfoUrlInput(e.target.value)}
                        placeholder={isZh ? 'https://provider.example.com/oauth/userinfo (可选)' : 'https://provider.example.com/oauth/userinfo (optional)'}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 font-mono"
                      />
                    </div>
                  )}
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingPluginId(null)}
                      className="px-2.5 py-1 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer"
                    >
                      {isZh ? '取消' : 'Cancel'}
                    </button>
                    <button
                      type="submit"
                      disabled={busyPluginId === prov.plugin_id}
                      className="px-3 py-1 rounded bg-[#00A971] hover:bg-[#009463] text-white font-medium cursor-pointer"
                    >
                      {isZh ? '保存 Client ID' : 'Save Client ID'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
