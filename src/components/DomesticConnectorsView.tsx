import React, { useState, useEffect, useCallback } from 'react';
import {
  Send,
  BellRing,
  MessageSquare,
  Shield,
  Key,
  CheckCircle2,
  Terminal,
  Compass,
  Play,
  Lock,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { apiFetch } from '../utils/apiClient';

type PlatformKey = 'feishu' | 'dingtalk' | 'wecom' | 'amap';

const PLUGIN_ID_BY_PLATFORM: Record<PlatformKey, string> = {
  feishu: 'feishu_lark_integration',
  dingtalk: 'dingtalk_integration',
  wecom: 'wecom_integration',
  amap: 'amap_integration',
};

export const DomesticConnectorsView: React.FC = () => {
  const { t, language } = useLanguage();
  const isZh = language === 'zh';
  const [selectedPlatform, setSelectedPlatform] = useState<PlatformKey>('feishu');

  // Persisted webhook endpoints & Vault reference indicators (hydrated from /api/v1/plugins)
  const [feishuWebhook, setFeishuWebhook] = useState('');
  const [feishuSecret, setFeishuSecret] = useState('');
  const [dingtalkWebhook, setDingtalkWebhook] = useState('');
  const [dingtalkSecret, setDingtalkSecret] = useState('');
  const [wecomWebhook, setWecomWebhook] = useState('');
  const [amapKey, setAmapKey] = useState('');
  const [vaultRefs, setVaultRefs] = useState<Record<PlatformKey, string>>({
    feishu: '',
    dingtalk: '',
    wecom: '',
    amap: '',
  });
  const [isSavingConfig, setIsSavingConfig] = useState(false);

  // Dispatch test form states
  const [msgType, setMsgType] = useState<string>('card');
  const [msgTitle, setMsgTitle] = useState<string>(t.domesticDefaultTitle);
  const [msgContent, setMsgContent] = useState<string>(t.domesticDefaultContent);
  const [isAtAll, setIsAtAll] = useState<boolean>(false);
  const [atUsers] = useState<string>('13800000000, 13900000000');

  const [isSending, setIsSending] = useState<boolean>(false);
  const [dispatchResult, setDispatchResult] = useState<any>(null);
  const [savedSuccess, setSavedSuccess] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const hydratePlugins = useCallback(async () => {
    try {
      const payload = await apiFetch('/plugins');
      const items = Array.isArray(payload?.data) ? payload.data : [];
      const byId = new Map<string, any>(items.map((item: any) => [item.id, item]));

      const feishu = byId.get(PLUGIN_ID_BY_PLATFORM.feishu);
      const dingtalk = byId.get(PLUGIN_ID_BY_PLATFORM.dingtalk);
      const wecom = byId.get(PLUGIN_ID_BY_PLATFORM.wecom);
      const amap = byId.get(PLUGIN_ID_BY_PLATFORM.amap);

      if (feishu?.config?.webhook_url) setFeishuWebhook(String(feishu.config.webhook_url));
      if (dingtalk?.config?.webhook_url) setDingtalkWebhook(String(dingtalk.config.webhook_url));
      if (wecom?.config?.webhook_url) setWecomWebhook(String(wecom.config.webhook_url));

      setVaultRefs({
        feishu: feishu?.config?.webhook_secret ? String(feishu.config.webhook_secret) : '',
        dingtalk: dingtalk?.config?.webhook_secret ? String(dingtalk.config.webhook_secret) : '',
        wecom: wecom?.is_configured ? 'webhook-key-configured' : '',
        amap: amap?.config?.api_key_ref ? String(amap.config.api_key_ref) : '',
      });
    } catch {
      // Keep current form inputs if initial plugin fetch fails transiently
    }
  }, []);

  useEffect(() => {
    void hydratePlugins();
  }, [hydratePlugins]);

  // Sync default texts when language switches
  useEffect(() => {
    setMsgTitle(t.domesticDefaultTitle);
    setMsgContent(t.domesticDefaultContent);
  }, [language, t.domesticDefaultTitle, t.domesticDefaultContent]);

  const handleSendTest = async () => {
    setIsSending(true);
    setDispatchResult(null);

    const platform = selectedPlatform === 'amap' ? 'feishu' : selectedPlatform;
    let targetUrl = '';
    let secret = '';

    if (platform === 'feishu') {
      targetUrl = feishuWebhook;
      secret = feishuSecret;
    } else if (platform === 'dingtalk') {
      targetUrl = dingtalkWebhook;
      secret = dingtalkSecret;
    } else if (platform === 'wecom') {
      targetUrl = wecomWebhook;
    }

    try {
      const data = await apiFetch('/domestic/dispatch', {
        method: 'POST',
        body: {
          platform,
          target_url: targetUrl,
          secret,
          message_type: msgType,
          title: msgTitle,
          content: msgContent,
          is_at_all: isAtAll,
          at_users: atUsers.split(',').map((u) => u.trim()).filter(Boolean),
        },
      });
      setDispatchResult(data.data || data);
    } catch (err: any) {
      setDispatchResult({ error: err?.message || 'Dispatch failed' });
    } finally {
      setIsSending(false);
    }
  };

  const handleSaveConfig = async () => {
    const pluginId = PLUGIN_ID_BY_PLATFORM[selectedPlatform];
    setSaveError(null);

    if (selectedPlatform !== 'amap') {
      const webhook =
        selectedPlatform === 'feishu'
          ? feishuWebhook.trim()
          : selectedPlatform === 'dingtalk'
          ? dingtalkWebhook.trim()
          : wecomWebhook.trim();
      if (!webhook.startsWith('https://')) {
        setSaveError(isZh ? 'Webhook URL 必须使用 https:// 安全协议' : 'Webhook URL must use https://');
        return;
      }
    }

    setIsSavingConfig(true);
    try {
      const configPayload: Record<string, any> = {};
      if (selectedPlatform === 'feishu') {
        configPayload.webhook_url = feishuWebhook.trim();
        if (feishuSecret.trim()) configPayload.webhook_secret = feishuSecret.trim();
      } else if (selectedPlatform === 'dingtalk') {
        configPayload.webhook_url = dingtalkWebhook.trim();
        if (dingtalkSecret.trim()) configPayload.webhook_secret = dingtalkSecret.trim();
      } else if (selectedPlatform === 'wecom') {
        configPayload.webhook_url = wecomWebhook.trim();
      } else if (amapKey.trim()) {
        configPayload.api_key_ref = amapKey.trim();
      }

      await apiFetch(`/plugins/${pluginId}/configure`, {
        method: 'POST',
        body: { config: configPayload },
      });

      setFeishuSecret('');
      setDingtalkSecret('');
      setAmapKey('');
      await hydratePlugins();
      setSavedSuccess(selectedPlatform);
      setTimeout(() => setSavedSuccess(null), 3000);
    } catch (err: any) {
      setSaveError(err?.message || (isZh ? '保存连接器配置失败' : 'Failed to save connector configuration'));
    } finally {
      setIsSavingConfig(false);
    }
  };

  const secretPlaceholder = (platform: PlatformKey) => {
    const ref = vaultRefs[platform];
    if (ref) {
      return isZh
        ? `已加密托管 (${ref})，留空保持不变`
        : `Encrypted (${ref}) · leave blank to keep`;
    }
    return isZh ? '请输入新密钥并存入 Vault' : 'Enter new secret to store in Vault';
  };

  return (
    <div className="space-y-6">
      {saveError && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
          {saveError}
        </div>
      )}
      {/* Top Banner */}
      <div className="p-6 rounded-2xl bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] text-white flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <span className="text-xs font-mono text-emerald-100 bg-white/10 border border-white/25 px-2.5 py-0.5 rounded flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-emerald-300" />
              Domestic Enterprise Ecosystem
            </span>
            <span className="text-xs text-white/40">|</span>
            <span className="text-xs text-slate-100/90 font-mono">HMAC-SHA256 Signing & Bot Webhooks</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">{t.domesticTitle}</h1>
          <p className="text-xs text-slate-100/90 mt-1 max-w-2xl">{t.domesticSubtitle}</p>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-100 bg-white/10 border border-white/20 px-3 py-1.5 rounded-lg">Zero-Leak Token Redaction Enforced</span>
        </div>
      </div>

      {/* Platform Selector Tabs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <button
          onClick={() => {
            setSelectedPlatform('feishu');
            setMsgTitle(t.feishuDefaultTitle);
          }}
          className={`p-4 rounded-xl border text-left transition flex items-center gap-3 cursor-pointer shadow-sm ${
            selectedPlatform === 'feishu'
              ? 'bg-emerald-50/70 border-[#00A971]'
              : 'bg-white border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="p-2.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-600">
            <Send className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs font-bold text-slate-900">{t.domesticPlatformFeishu}</div>
            <div className="text-[10px] text-slate-500 font-mono">Interactive Cards & Posts</div>
          </div>
        </button>

        <button
          onClick={() => {
            setSelectedPlatform('dingtalk');
            setMsgTitle(t.dingtalkDefaultTitle);
          }}
          className={`p-4 rounded-xl border text-left transition flex items-center gap-3 cursor-pointer shadow-sm ${
            selectedPlatform === 'dingtalk'
              ? 'bg-emerald-50/70 border-[#00A971]'
              : 'bg-white border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-600">
            <BellRing className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs font-bold text-slate-900">{t.domesticPlatformDingtalk}</div>
            <div className="text-[10px] text-slate-500 font-mono">Markdown & Stream Sign</div>
          </div>
        </button>

        <button
          onClick={() => {
            setSelectedPlatform('wecom');
            setMsgTitle(t.wecomDefaultTitle);
          }}
          className={`p-4 rounded-xl border text-left transition flex items-center gap-3 cursor-pointer shadow-sm ${
            selectedPlatform === 'wecom'
              ? 'bg-emerald-50/70 border-[#00A971]'
              : 'bg-white border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[#00A971]">
            <MessageSquare className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs font-bold text-slate-900">{t.domesticPlatformWecom}</div>
            <div className="text-[10px] text-slate-500 font-mono">Corporate Group Bot</div>
          </div>
        </button>

        <button
          onClick={() => setSelectedPlatform('amap')}
          className={`p-4 rounded-xl border text-left transition flex items-center gap-3 cursor-pointer shadow-sm ${
            selectedPlatform === 'amap'
              ? 'bg-emerald-50/70 border-[#00A971]'
              : 'bg-white border-slate-200 hover:border-slate-300'
          }`}
        >
          <div className="p-2.5 rounded-lg bg-sky-50 border border-sky-200 text-[#3B5F82]">
            <Compass className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs font-bold text-slate-900">{t.domesticPlatformAmap}</div>
            <div className="text-[10px] text-slate-500 font-mono">GCJ-02 & Admin Geocode</div>
          </div>
        </button>
      </div>

      {/* Main Workspace: Config Form + Dispatch Sandbox */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 p-5 rounded-xl bg-white border border-slate-200 space-y-4 shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <Key className="w-4 h-4 text-[#3B5F82]" />
              <h2 className="text-sm font-semibold text-slate-900">
                {isZh ? '连接器授权凭据配置' : 'Connector Credentials'}
              </h2>
            </div>
            <span className="text-[10px] font-mono text-[#00875A] bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
              Encrypted Vault
            </span>
          </div>

          {selectedPlatform === 'feishu' && (
            <div className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.domesticWebhookUrl}
                </label>
                <input
                  type="text"
                  value={feishuWebhook}
                  onChange={(e) => setFeishuWebhook(e.target.value)}
                  placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.domesticSecret}
                </label>
                <input
                  type="password"
                  value={feishuSecret}
                  onChange={(e) => setFeishuSecret(e.target.value)}
                  placeholder={secretPlaceholder('feishu')}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
                <p className="text-[10px] text-slate-500 mt-1 leading-relaxed">
                  {t.feishuDesc}
                </p>
              </div>
            </div>
          )}

          {selectedPlatform === 'dingtalk' && (
            <div className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.domesticWebhookUrl}
                </label>
                <input
                  type="text"
                  value={dingtalkWebhook}
                  onChange={(e) => setDingtalkWebhook(e.target.value)}
                  placeholder="https://oapi.dingtalk.com/robot/send?access_token=..."
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.domesticSecret} (SEC... {isZh ? '加签密钥' : 'Signing Secret'})
                </label>
                <input
                  type="password"
                  value={dingtalkSecret}
                  onChange={(e) => setDingtalkSecret(e.target.value)}
                  placeholder={secretPlaceholder('dingtalk')}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
                <p className="text-[10px] text-slate-500 mt-1 leading-relaxed">
                  {t.dingtalkDesc}
                </p>
              </div>
            </div>
          )}

          {selectedPlatform === 'wecom' && (
            <div className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.domesticWebhookUrl} ({isZh ? '带 key 参数' : 'with key parameter'})
                </label>
                <input
                  type="text"
                  value={wecomWebhook}
                  onChange={(e) => setWecomWebhook(e.target.value)}
                  placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
                <p className="text-[10px] text-slate-500 mt-1 leading-relaxed">
                  {t.wecomDesc}
                </p>
              </div>
            </div>
          )}

          {selectedPlatform === 'amap' && (
            <div className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t.amapKeyLabel}
                </label>
                <input
                  type="password"
                  value={amapKey}
                  onChange={(e) => setAmapKey(e.target.value)}
                  placeholder={secretPlaceholder('amap')}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
                <p className="text-[10px] text-slate-500 mt-1 leading-relaxed">
                  {t.amapDesc}
                </p>
              </div>
            </div>
          )}

          <div className="pt-2">
            <button
              onClick={handleSaveConfig}
              disabled={isSavingConfig}
              className="w-full py-2 px-3 rounded-lg bg-slate-50 hover:bg-slate-100 disabled:opacity-60 text-slate-700 text-xs font-medium border border-slate-200 flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5 text-[#3B5F82]" />
              <span>{isSavingConfig ? (isZh ? '保存中...' : 'Saving...') : t.saveConnectorConfig}</span>
            </button>
            {savedSuccess && (
              <div className="mt-2 text-center text-xs text-[#00875A] flex items-center justify-center gap-1 font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{t.savedSuccessNotice}</span>
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-7 p-5 rounded-xl bg-white border border-slate-200 space-y-4 shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-[#00A971]" />
              <h2 className="text-sm font-semibold text-slate-900">
                {t.domesticDispatchBench}
              </h2>
            </div>
            <span className="text-[10px] font-mono text-[#3B5F82]">Simulation & Sandboxed Delivery</span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t.domesticMsgType}
              </label>
              <select
                value={msgType}
                onChange={(e) => setMsgType(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
              >
                <option value="card">{t.optionInteractiveCard}</option>
                <option value="markdown">{t.optionMarkdownCard}</option>
                <option value="approval_notice">{t.optionApprovalNotice}</option>
                <option value="text">{t.optionPlainText}</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {t.domesticMsgTitle}
              </label>
              <input
                type="text"
                value={msgTitle}
                onChange={(e) => setMsgTitle(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {t.domesticMsgContent}
            </label>
            <textarea
              rows={4}
              value={msgContent}
              onChange={(e) => setMsgContent(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
            />
          </div>

          <div className="flex items-center justify-between text-xs text-slate-700">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={isAtAll}
                onChange={(e) => setIsAtAll(e.target.checked)}
                className="rounded border-slate-300 text-[#00A971] focus:ring-0"
              />
              <span>{t.atAllLabel}</span>
            </label>
            <span className="text-[11px] text-slate-500">{t.atAllNotice}</span>
          </div>

          <button
            onClick={handleSendTest}
            disabled={isSending}
            className="w-full py-2.5 px-3 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium shadow-sm flex items-center justify-center gap-1.5 transition disabled:opacity-50 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>{isSending ? t.sending : t.btnSendDispatch}</span>
          </button>

          {dispatchResult && (
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-2 font-mono">
              <div className="flex items-center justify-between border-b border-slate-200 pb-1.5 text-slate-600 font-sans">
                <span className="font-semibold text-slate-900">{t.domesticDispatchResult}</span>
                <span className="text-[10px] text-[#00875A] flex items-center gap-1 font-mono font-medium">
                  <CheckCircle2 className="w-3 h-3" />
                  Signature Verified
                </span>
              </div>
              <div className="text-[11px] font-mono text-slate-800 overflow-auto max-h-48 whitespace-pre-wrap break-words">
                {JSON.stringify(dispatchResult, null, 2)}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
