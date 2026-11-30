import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plug, Search, Check, ExternalLink, KeyRound } from 'lucide-react';
import { ToolDefinition } from '../../contracts/types';

export interface PublicOAuthProviderSummary {
  plugin_id: string;
  provider: string;
  name: string;
  name_zh: string;
  status: 'CONNECTED' | 'NEEDS_AUTH' | 'EXPIRED' | 'UNCONFIGURED';
  scopes: string[];
  client_configured: boolean;
  secret_configured: boolean;
  redirect_uri: string;
  account_label?: string;
}

interface PluginPickerProps {
  tools: ToolDefinition[];
  selectedToolIds: string[];
  oauthProviders?: PublicOAuthProviderSummary[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onToggleTool: (toolId: string) => void;
  onAuthorizeOrEnableTool?: (toolId: string) => void;
  onStartPluginOAuth?: (pluginId: string) => void;
  onOpenCapabilitiesManager: () => void;
}

const TOOL_TO_OAUTH_PLUGIN: Record<string, string> = {
  github_list_prs: 'github_repo_connector',
  slack_post_message: 'slack_workspace',
  feishu_bot_notify: 'feishu_enterprise',
  dingtalk_bot_notify: 'dingtalk_enterprise',
};

export const PluginPicker: React.FC<PluginPickerProps> = ({
  tools,
  selectedToolIds,
  oauthProviders = [],
  open,
  onOpenChange,
  onToggleTool,
  onAuthorizeOrEnableTool,
  onStartPluginOAuth,
  onOpenCapabilitiesManager,
}) => {
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onOpenChange(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onOpenChange(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onOpenChange]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q),
    );
  }, [tools, query]);

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        className={`h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg border text-xs transition-colors whitespace-nowrap shrink-0 ${
          selectedToolIds.length > 0
            ? 'border-emerald-500/60 bg-emerald-950/40 text-emerald-200'
            : 'border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300'
        }`}
      >
        <Plug className="w-3.5 h-3.5 text-emerald-400" />
        <span>插件{selectedToolIds.length > 0 ? ` (${selectedToolIds.length})` : ''}</span>
      </button>

      {open && (
        <div className="absolute bottom-10 left-0 z-40 w-88 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-700 bg-slate-900 shadow-2xl p-2.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-white">插件与工具目录</span>
            <button
              type="button"
              onClick={() => {
                onOpenChange(false);
                onOpenCapabilitiesManager();
              }}
              className="inline-flex items-center gap-1 text-[11px] text-indigo-400 hover:text-indigo-300 whitespace-nowrap"
            >
              <span>连接器 & OAuth2</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索插件、GitHub、Slack、飞书、天气..."
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="max-h-60 overflow-y-auto space-y-1">
            {filtered.length === 0 ? (
              <div className="py-4 text-center text-slate-500">没有匹配的插件或工具</div>
            ) : (
              filtered.map((t) => {
                const selected = selectedToolIds.includes(t.id);
                const disabled = !t.is_active;
                const oauthPluginId = TOOL_TO_OAUTH_PLUGIN[t.id];
                const oauthInfo = oauthPluginId
                  ? oauthProviders.find((p) => p.plugin_id === oauthPluginId)
                  : undefined;

                const statusText = disabled
                  ? '已禁用 / 未启用'
                  : oauthInfo
                    ? oauthInfo.status === 'CONNECTED'
                      ? 'OAuth 2.0 已授权'
                      : oauthInfo.status === 'EXPIRED'
                        ? 'OAuth 2.0 已过期'
                        : oauthInfo.status === 'NEEDS_AUTH'
                          ? '需 OAuth 2.0 授权'
                          : '未配置 OAuth 凭据'
                    : '已连接';

                return (
                  <div
                    key={t.id}
                    className={`p-2 rounded-lg border transition-colors ${
                      selected
                        ? 'border-emerald-500/50 bg-emerald-950/30 text-white'
                        : 'border-slate-800/80 bg-slate-950/60 text-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => onToggleTool(t.id)}
                        className={`flex-1 text-left min-w-0 ${disabled ? 'opacity-60 cursor-not-allowed' : ''}`}
                      >
                        <div className="font-medium truncate">{t.name}</div>
                        <div className="text-[10px] font-mono text-slate-500 mt-0.5 truncate">
                          {statusText} · {t.risk} · {t.category}
                        </div>
                      </button>

                      {disabled && onAuthorizeOrEnableTool ? (
                        <button
                          type="button"
                          onClick={() => onAuthorizeOrEnableTool(t.id)}
                          className="px-2 py-1 rounded border border-slate-700 hover:bg-slate-800 text-[11px] text-indigo-300 whitespace-nowrap shrink-0"
                        >
                          授权启用
                        </button>
                      ) : oauthInfo && oauthInfo.status !== 'CONNECTED' && onStartPluginOAuth ? (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenChange(false);
                            onStartPluginOAuth(oauthInfo.plugin_id);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-indigo-700/70 bg-indigo-950/40 hover:bg-indigo-900/50 text-[11px] text-indigo-300 whitespace-nowrap shrink-0"
                        >
                          <KeyRound className="w-3 h-3" />
                          <span>OAuth</span>
                        </button>
                      ) : selected ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : null}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
