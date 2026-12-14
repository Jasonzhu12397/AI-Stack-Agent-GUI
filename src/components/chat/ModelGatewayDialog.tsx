import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  KeyRound,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { apiFetch } from '../../utils/apiClient';
import { useLanguage } from '../../context/LanguageContext';

interface GatewayProvider {
  id: string;
  name: string;
  configured: boolean;
  source: string;
  model: string;
  base_url?: string;
  api_key_env: string;
  api_style: string;
  custom?: boolean;
}

interface GatewayStatus {
  ready: boolean;
  providers: GatewayProvider[];
  active_provider: string | null;
}

interface ModelGatewayDialogProps {
  onSaved?: () => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
}

const PROVIDER_HINTS: Record<string, { label: string; model: string; hint: string }> = {
  gemini: {
    label: 'Google Gemini',
    model: 'gemini-2.5-flash',
    hint: 'Gemini 模型名以 Google AI Studio 当前可用模型为准；国内服务器需可访问 Google。',
  },
  doubao: {
    label: '字节豆包 Doubao',
    model: 'doubao-seed-2-1-pro-260915',
    hint: '豆包推荐填火山方舟推理接入点 ID（ep- 开头）。若填模型 ID 提示 ModelNotOpen，请先在方舟控制台开通该模型。',
  },
  openai: {
    label: 'OpenAI',
    model: 'gpt-4o-mini',
    hint: '填 OpenAI 账号当前可用的模型 ID。',
  },
  deepseek: {
    label: 'DeepSeek',
    model: 'deepseek-flash',
    hint: '日常对话用 deepseek-flash（V4.1 Flash）；复杂推理用 deepseek-v4-pro（V4 Pro）。',
  },
  qwen: {
    label: '通义千问 Qwen',
    model: 'qwen-plus',
    hint: '使用阿里云百炼 DashScope Key，模型名以控制台为准。',
  },
  anthropic: {
    label: 'Anthropic Claude',
    model: 'claude-sonnet-4-5',
    hint: '填 Anthropic 控制台当前可用的 Claude 模型 ID。',
  },
};

export const ModelGatewayDialog: React.FC<ModelGatewayDialogProps> = ({
  onSaved,
  open: controlledOpen,
  onOpenChange,
  hideTrigger = false,
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [providerId, setProviderId] = useState('gemini');
  const [apiKey, setApiKey] = useState('');
  const [modelName, setModelName] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const providers = status?.providers || [];
  const selected = useMemo(
    () => providers.find((p) => p.id === providerId) || null,
    [providers, providerId],
  );

  const fetchStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ data: GatewayStatus }>('/ai-gateway');
      setStatus(res.data);
      setProviderId((prev) => {
        if (res.data.providers.some((p) => p.id === prev)) return prev;
        const firstUnconfigured = res.data.providers.find((p) => !p.configured);
        return firstUnconfigured?.id || res.data.providers[0]?.id || 'gemini';
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || (isZh ? '加载模型网关失败' : 'Failed to load AI Gateway') });
    } finally {
      setLoading(false);
    }
  }, [isZh]);

  useEffect(() => {
    if (!open) return;
    void fetchStatus();
  }, [open, fetchStatus]);

  useEffect(() => {
    if (!selected) return;
    const hint = PROVIDER_HINTS[selected.id];
    setModelName(selected.model || hint?.model || '');
  }, [selected]);

  const save = async () => {
    if (!selected) return;
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(`/ai-gateway/providers/${encodeURIComponent(selected.id)}`, {
        method: 'POST',
        body: {
          api_key: apiKey.trim() || undefined,
          model: modelName.trim() || undefined,
        },
      });
      setApiKey('');
      setNotice({ type: 'success', text: isZh ? '已保存到服务端 Vault，回到对话即可选择该模型。' : 'Saved to the server-side Vault.' });
      await fetchStatus();
      onSaved?.();
    } catch (err: any) {
      setNotice({ type: 'error', text: `${err?.code || 'AI_CONFIG_FAILED'}: ${err?.message || (isZh ? '保存失败' : 'Save failed')}` });
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    if (!selected) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ data: { content: string; provider: string; model: string; latency_ms: number } }>('/ai-gateway/test', {
        method: 'POST',
        body: { provider: selected.id },
      });
      setNotice({
        type: 'success',
        text: `${res.data.provider}/${res.data.model}: ${res.data.content.slice(0, 48)} (${res.data.latency_ms}ms)`,
      });
    } catch (err: any) {
      setNotice({ type: 'error', text: `${err?.code || 'AI_TEST_FAILED'}: ${err?.message || (isZh ? '连通测试失败' : 'Connectivity test failed')}` });
    } finally {
      setBusy(false);
    }
  };

  const selectedHint = selected ? PROVIDER_HINTS[selected.id] : null;

  return (
    <>
      {!hideTrigger && (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-700 transition-colors"
        title={isZh ? '配置模型 API Key' : 'Configure model API key'}
      >
        <KeyRound className="w-3.5 h-3.5 text-indigo-600" />
        <span>{isZh ? '模型配置' : 'Model setup'}</span>
      </button>
      )}

      {open && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xl rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 bg-slate-50">
              <div className="flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <Settings2 className="w-4 h-4" />
                </span>
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">{isZh ? '模型网关配置' : 'Model Gateway'}</h2>
                  <p className="text-[11px] text-slate-500">
                    {isZh ? 'Key 只写入服务端 Vault，界面不回显。' : 'Keys are write-only and stored in the server-side Vault.'}
                  </p>
                </div>
              </div>
              <button type="button" onClick={() => setOpen(false)} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-200/60">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[78vh] overflow-y-auto">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs">
                  <span className={`px-2 py-0.5 rounded-md border text-[10px] font-medium ${status?.ready ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
                    {status?.ready ? (isZh ? '已就绪' : 'READY') : (isZh ? '未配置' : 'NOT CONFIGURED')}
                  </span>
                  {status?.active_provider && <span className="text-slate-500 font-mono">{status.active_provider}</span>}
                </div>
                <button type="button" onClick={() => void fetchStatus()} disabled={loading} className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900 disabled:opacity-50">
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                  {isZh ? '刷新状态' : 'Refresh'}
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {providers.filter((p) => !p.custom).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setProviderId(p.id)}
                    className={`text-left rounded-xl border px-3 py-2.5 transition-colors ${providerId === p.id ? 'border-indigo-400 bg-indigo-50/60' : 'border-slate-200 bg-white hover:border-slate-300'}`}
                  >
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-800">
                      {p.configured ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> : <KeyRound className="w-3.5 h-3.5 text-amber-500" />}
                      {p.name}
                    </div>
                    <div className="mt-1 text-[10px] text-slate-500 font-mono truncate">{p.configured ? p.model : (isZh ? '未配置 Key' : 'No key')}</div>
                  </button>
                ))}
              </div>

              {selected && (
                <div className="rounded-xl border border-slate-200 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                      {selected.name}
                    </h3>
                    <span className="text-[10px] font-mono text-slate-500">{selected.api_style}</span>
                  </div>

                  {selectedHint && <p className="text-[11px] text-slate-500 leading-relaxed">{selectedHint.hint}</p>}

                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-700">{isZh ? 'API Key' : 'API Key'}</span>
                    <input
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={selected.configured ? (isZh ? '已保存；留空表示不修改' : 'Saved; leave blank to keep') : 'sk-... / ep-...'}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono focus:outline-none focus:border-indigo-500"
                      autoComplete="off"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-700">{isZh ? '模型 / 接入点 ID' : 'Model / Endpoint ID'}</span>
                    <input
                      value={modelName}
                      onChange={(e) => setModelName(e.target.value)}
                      placeholder={selectedHint?.model || 'model-id'}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono focus:outline-none focus:border-indigo-500"
                    />
                  </label>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void save()}
                      disabled={busy}
                      className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold disabled:opacity-50"
                    >
                      {busy ? (isZh ? '处理中…' : 'Working…') : (isZh ? '保存配置' : 'Save')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void test()}
                      disabled={busy}
                      className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-medium disabled:opacity-50"
                    >
                      {isZh ? '测试连接' : 'Test'}
                    </button>
                    <span className="ml-auto inline-flex items-center gap-1 text-[10px] text-slate-400">
                      <ShieldCheck className="w-3 h-3" />
                      {selected.source || 'VAULT'}
                    </span>
                  </div>
                </div>
              )}

              {notice && (
                <div className={`rounded-lg border px-3 py-2 text-[11px] break-words ${notice.type === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'}`}>
                  {notice.text}
                </div>
              )}

              <p className="text-[10px] text-slate-400 leading-relaxed">
                {isZh
                  ? '保存后回到 Chat 工作区，在模型下拉中选择对应模型即可。若仍显示本地演示，说明 Key 未被读取或上游不可达。'
                  : 'After saving, pick the model in the chat model dropdown. A local sandbox fallback means the key was not read or upstream is unreachable.'}
              </p>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
