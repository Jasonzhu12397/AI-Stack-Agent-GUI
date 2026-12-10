import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plug, Search, Check, ExternalLink, KeyRound } from 'lucide-react';
import { ToolDefinition } from '../../contracts/types';
import { useLanguage } from '../../context/LanguageContext';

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
  const { language } = useLanguage();
  const isZh = language === 'zh';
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
            ? 'border-[#00A971] bg-emerald-50 text-[#00875A]'
            : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700'
        }`}
      >
        <Plug className="w-3.5 h-3.5 text-[#00A971]" />
        <span>{(isZh ? '插件' : 'Plugins') + (selectedToolIds.length > 0 ? ` (${selectedToolIds.length})` : '')}</span>
      </button>

      {open && (
        <div className="absolute bottom-10 left-0 z-40 w-88 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white shadow-xl p-2.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-900">{isZh ? '插件与工具目录' : 'Plugins & Tools Catalog'}</span>
            <button
              type="button"
              onClick={() => {
                onOpenChange(false);
                onOpenCapabilitiesManager();
              }}
              className="inline-flex items-center gap-1 text-[11px] text-[#00875A] hover:text-[#00A971] whitespace-nowrap"
            >
              <span>{isZh ? '连接器 & OAuth2' : 'Connectors & OAuth2'}</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={isZh ? '搜索插件、GitHub、Slack、飞书、天气...' : 'Search plugins, GitHub, Slack, Feishu, Weather...'}
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-800 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#00A971]"
            />
          </div>

          <div className="max-h-60 overflow-y-auto space-y-1">
            {filtered.length === 0 ? (
              <div className="py-4 text-center text-slate-400">{isZh ? '没有匹配的插件或工具' : 'No matching plugins or tools'}</div>
            ) : (
              filtered.map((t) => {
                const selected = selectedToolIds.includes(t.id);
                const disabled = !t.is_active;
                const oauthPluginId = TOOL_TO_OAUTH_PLUGIN[t.id];
                const oauthInfo = oauthPluginId
                  ? oauthProviders.find((p) => p.plugin_id === oauthPluginId)
                  : undefined;

                const statusText = disabled
                  ? isZh ? '已禁用 / 未启用' : 'Disabled'
                  : oauthInfo
                    ? oauthInfo.status === 'CONNECTED'
                      ? isZh ? 'OAuth 2.0 已授权' : 'OAuth 2.0 Connected'
                      : oauthInfo.status === 'EXPIRED'
                        ? isZh ? 'OAuth 2.0 已过期' : 'OAuth 2.0 Expired'
                        : oauthInfo.status === 'NEEDS_AUTH'
                          ? isZh ? '需 OAuth 2.0 授权' : 'OAuth 2.0 Required'
                          : isZh ? '未配置 OAuth 凭据' : 'OAuth Unconfigured'
                    : isZh ? '已连接' : 'Connected';

                return (
                  <div
                    key={t.id}
                    className={`p-2 rounded-lg border transition-colors ${
                      selected
                        ? 'border-[#00A971] bg-emerald-50 text-[#00875A]'
                        : 'border-slate-200 bg-white text-slate-700'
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
                        <div className="text-[10px] font-mono text-slate-400 mt-0.5 truncate">
                          {statusText} · {t.risk} · {t.category}
                        </div>
                      </button>

                      {disabled && onAuthorizeOrEnableTool ? (
                        <button
                          type="button"
                          onClick={() => onAuthorizeOrEnableTool(t.id)}
                          className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-100 text-[11px] text-[#00875A] whitespace-nowrap shrink-0"
                        >
                          {isZh ? '授权启用' : 'Authorize'}
                        </button>
                      ) : oauthInfo && oauthInfo.status !== 'CONNECTED' && onStartPluginOAuth ? (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenChange(false);
                            onStartPluginOAuth(oauthInfo.plugin_id);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-[11px] text-[#00875A] whitespace-nowrap shrink-0"
                        >
                          <KeyRound className="w-3 h-3" />
                          <span>OAuth</span>
                        </button>
                      ) : selected ? (
                        <Check className="w-3.5 h-3.5 text-[#00A971] shrink-0" />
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
