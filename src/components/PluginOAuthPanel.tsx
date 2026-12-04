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
  status: 'CONNECTED' | 'NEEDS_AUTH' | 'EXPIRED' | 'UNCONFIGURED';
  account_label?: string;
  granted_scopes?: string[];
  obtained_at?: string;
  expires_at?: string;
  has_refresh_token: boolean;
  callback_path: string;
  redirect_uri: string;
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
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [editingPluginId, setEditingPluginId] = useState<string | null>(null);
  const [clientIdInput, setClientIdInput] = useState('');
  const [scopesInput, setScopesInput] = useState('');
  const [authUrlInput, setAuthUrlInput] = useState('');
  const [tokenUrlInput, setTokenUrlInput] = useState('');
  const [userinfoUrlInput, setUserinfoUrlInput] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);

  const isAdmin =
    currentPrincipal?.role === 'PLATFORM_ADMIN' || currentPrincipal?.role === 'CONNECTOR_ADMIN';

  const runtimeOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const currentCallbackUrl = providers[0]?.redirect_uri || `${runtimeOrigin}/auth/callback`;
  const sharedCallbackUrl =
    'https://ais-pre-qgxhjgjsaufjyenadvaadw-505567680088.us-east1.run.app/auth/callback';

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
      setActionError(err?.message || '保存 OAuth Client 配置失败');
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
      setActionError(err?.message || '刷新 OAuth 令牌失败');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleRevokeToken = async (pluginId: string) => {
    setBusyPluginId(pluginId);
    setActionError(null);
    try {
      await apiFetch(`/plugins/${encodeURIComponent(pluginId)}/oauth/revoke`, { method: 'POST' });
      await onRefreshList();
    } catch (err: any) {
      setActionError(err?.message || '撤销 OAuth 授权失败');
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
              <span>插件 OAuth 2.0 授权网关（PKCE + State + 服务端令牌保管库）</span>
            </h2>
            <p className="text-xs text-slate-600 mt-1">
              所有第三方连接器通过外部弹窗直连服务商授权页；Authorization Code 与 Client Secret 仅在服务端交换并加密留存，浏览器绝不接触访问令牌。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onRefreshList()}
            className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>刷新状态</span>
          </button>
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] text-slate-500">开发环境 OAuth 2.0 Callback URI（Development）</div>
              <div className="font-mono text-[#3B5F82] truncate mt-0.5">{currentCallbackUrl}</div>
            </div>
            <button
              type="button"
              onClick={() => void copyText('cb', currentCallbackUrl)}
              className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              {copiedKey === 'cb' ? <Check className="w-3.5 h-3.5 text-[#00A971]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedKey === 'cb' ? '已复制' : '复制开发回调地址'}</span>
            </button>
          </div>
          {currentCallbackUrl !== sharedCallbackUrl && (
            <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] text-slate-500">分享预览环境 OAuth 2.0 Callback URI（Shared Preview）</div>
                <div className="font-mono text-[#3B5F82] truncate mt-0.5">{sharedCallbackUrl}</div>
              </div>
              <button
                type="button"
                onClick={() => void copyText('cb_shared', sharedCallbackUrl)}
                className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                {copiedKey === 'cb_shared' ? <Check className="w-3.5 h-3.5 text-[#00A971]" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedKey === 'cb_shared' ? '已复制' : '复制共享回调地址'}</span>
              </button>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-slate-800">
              AI Studio Secrets 变量名参考（点击复制键名，Secret 仅填写在服务端环境变量，勿在浏览器提交）
            </span>
            {!isAdmin && (
              <span className="text-[10px] font-mono text-amber-700">
                当前角色 {currentPrincipal?.role || 'GUEST'}（仅 PLATFORM_ADMIN / CONNECTOR_ADMIN 可登记公开 Client ID）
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

      {/* Inline Setup / Error Notice */}
      {(oauthNotice || actionError) && (
        <div
          className={`rounded-xl border p-3.5 text-xs space-y-1.5 ${
            oauthNotice?.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-amber-200 bg-amber-50 text-amber-800'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-medium">{actionError || oauthNotice?.message}</div>
                {oauthNotice?.redirectUri && (
                  <div className="font-mono text-[11px] text-[#3B5F82]">
                    Callback URL: {oauthNotice.redirectUri}
                  </div>
                )}
                {oauthNotice?.requiredEnv && oauthNotice.requiredEnv.length > 0 && (
                  <div className="font-mono text-[11px] text-slate-700">
                    需要配置服务端环境变量: {oauthNotice.requiredEnv.join(', ')}
                  </div>
                )}
              </div>
            </div>
            {onDismissNotice && (
              <button
                type="button"
                onClick={() => {
                  setActionError(null);
                  onDismissNotice();
                }}
                className="text-slate-500 hover:text-slate-900 text-[11px] whitespace-nowrap cursor-pointer"
              >
                关闭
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
              ? '已授权连接'
              : prov.status === 'EXPIRED'
                ? '令牌已过期'
                : prov.status === 'NEEDS_AUTH'
                  ? '待用户授权'
                  : '未配置 Client ID';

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
                    <div className="text-sm font-semibold text-slate-900">{prov.name_zh}</div>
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
                    <span>控制台</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>

                <div className="text-[11px] font-mono text-slate-600 space-y-0.5">
                  <div>Scopes: {prov.scopes.join(', ')}</div>
                  <div>
                    服务端 Env: {prov.client_id_env} ({prov.client_configured ? '已配置' : '未配置'}) /{' '}
                    {prov.client_secret_env} ({prov.secret_configured ? '已配置' : '未配置'})
                  </div>
                  {prov.status === 'CONNECTED' && prov.expires_at && (
                    <div className="text-[#00875A]">
                      过期时间: {new Date(prov.expires_at).toLocaleString()}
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
                  <span>{prov.status === 'CONNECTED' ? '重新授权' : '发起 OAuth 2.0 授权'}</span>
                </button>

                {prov.has_refresh_token && (
                  <button
                    type="button"
                    disabled={busyPluginId === prov.plugin_id}
                    onClick={() => void handleRefreshToken(prov.plugin_id)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>刷新令牌</span>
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
                    <span>撤销授权</span>
                  </button>
                )}

                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPluginId(editingPluginId === prov.plugin_id ? null : prov.plugin_id);
                      setClientIdInput('');
                      setScopesInput(prov.scopes.join(' '));
                      setAuthUrlInput(prov.auth_url);
                      setTokenUrlInput(prov.token_url);
                      setUserinfoUrlInput('');
                    }}
                    className="ml-auto px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                  >
                    <Settings2 className="w-3 h-3" />
                    <span>登记 Client ID</span>
                  </button>
                )}
              </div>

              {editingPluginId === prov.plugin_id && isAdmin && (
                <form
                  onSubmit={(e) => void handleSaveClientConfig(e)}
                  className="pt-3 border-t border-slate-200 space-y-2 text-xs"
                >
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">
                      公开 Client ID（Client Secret 请在服务端 AI Studio Secrets 设置）
                    </label>
                    <input
                      type="text"
                      required
                      value={clientIdInput}
                      onChange={(e) => setClientIdInput(e.target.value)}
                      placeholder="例如: Ov23liXXXXXXXXXXXXXX"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-600 mb-1">授权 Scopes（空格分隔）</label>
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
                        placeholder="https://provider.example.com/oauth/userinfo (可选)"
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
                      取消
                    </button>
                    <button
                      type="submit"
                      disabled={busyPluginId === prov.plugin_id}
                      className="px-3 py-1 rounded bg-[#00A971] hover:bg-[#009463] text-white font-medium cursor-pointer"
                    >
                      保存 Client ID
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
