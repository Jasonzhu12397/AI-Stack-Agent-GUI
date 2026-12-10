import React, { useEffect, useState } from 'react';
import {
  CreditCard,
  ShieldCheck,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  FileSpreadsheet,
  KeyRound,
  RotateCcw,
  Plus,
  Lock,
  Settings2,
  X,
} from 'lucide-react';
import { Principal } from '../contracts/types';
import { getActiveActorHeader, getAuthSessionToken } from '../utils/apiClient';
import { useLanguage } from '../context/LanguageContext';

function buildPaymentAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getAuthSessionToken();
  const actorId = getActiveActorHeader();
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(!token && actorId ? { 'X-Actor-ID': actorId } : {}),
    ...(extra || {}),
  };
}

type PaymentProviderId = 'alipay' | 'wechat_pay' | 'stripe';

interface PaymentGatewayConfigPublic {
  provider_id: PaymentProviderId;
  name: string;
  name_zh: string;
  app_id: string;
  mch_id?: string;
  endpoint_url: string;
  mode: 'SANDBOX' | 'LIVE';
  currency_default: 'CNY' | 'USD' | 'EUR' | 'HKD';
  enabled: boolean;
  sign_type: string;
  env_secret_var: string;
  env_notify_var: string;
  has_secret: boolean;
  secret_masked?: string;
  has_notify_secret: boolean;
  notify_secret_masked?: string;
  env_configured: boolean;
}

interface PaymentOrderRecord {
  out_trade_no: string;
  trade_no: string;
  provider_id: PaymentProviderId;
  subject: string;
  total_amount: string;
  refunded_amount: string;
  currency: string;
  status: 'WAIT_BUYER_PAY' | 'TRADE_SUCCESS' | 'PARTIALLY_REFUNDED' | 'REFUNDED' | 'TRADE_CLOSED';
  mode: 'SANDBOX' | 'LIVE';
  sign_type: string;
  signature_preview: string;
  notify_verified: boolean;
  created_at: string;
  refunds: Array<{
    out_refund_no: string;
    refund_id: string;
    refund_amount: string;
    reason: string;
    created_at: string;
  }>;
}

interface ReconciliationReport {
  report_id: string;
  generated_at: string;
  total_orders: number;
  paid_orders: number;
  pending_orders: number;
  refunded_orders: number;
  gross_volume: string;
  refunded_volume: string;
  net_settlement: string;
  status: 'MATCHED' | 'DISCREPANCY_FOUND';
  discrepancies: Array<{ out_trade_no: string; issue: string; severity: 'WARN' | 'HIGH' }>;
}

interface PaymentGatewayViewProps {
  currentPrincipal: Principal | null;
}

export const PaymentGatewayView: React.FC<PaymentGatewayViewProps> = ({ currentPrincipal }) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const [gateways, setGateways] = useState<PaymentGatewayConfigPublic[]>([]);
  const [orders, setOrders] = useState<PaymentOrderRecord[]>([]);
  const [reconcileReport, setReconcileReport] = useState<ReconciliationReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);

  // Order creation form
  const [providerId, setProviderId] = useState<PaymentProviderId>('alipay');
  const [subject, setSubject] = useState(
    isZh ? 'AI Agent Studio 算力配额续费' : 'AI Agent Studio Compute Quota Renewal',
  );
  const [totalAmount, setTotalAmount] = useState('128.50');
  const [currency, setCurrency] = useState<'CNY' | 'USD' | 'EUR' | 'HKD'>('CNY');
  const [outTradeNo, setOutTradeNo] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [autoSettle, setAutoSettle] = useState(true);
  const [creatingOrder, setCreatingOrder] = useState(false);

  // Live confirmation modal / inline state for LIVE order creation
  const [pendingLivePlanHash, setPendingLivePlanHash] = useState<string | null>(null);

  // Refund flow state
  const [refundTargetOrder, setRefundTargetOrder] = useState<PaymentOrderRecord | null>(null);
  const [refundAmount, setRefundAmount] = useState('20.00');
  const [refundReason, setRefundReason] = useState(
    isZh ? '客户按比例申请算力差额退款' : 'Pro-rated compute quota refund request',
  );
  const [refundOutNo, setRefundOutNo] = useState('');
  const [refundPlanHash, setRefundPlanHash] = useState<string | null>(null);
  const [submittingRefund, setSubmittingRefund] = useState(false);

  // Gateway configuration modal state
  const [configGateway, setConfigGateway] = useState<PaymentGatewayConfigPublic | null>(null);
  const [cfgAppId, setCfgAppId] = useState('');
  const [cfgMchId, setCfgMchId] = useState('');
  const [cfgEndpoint, setCfgEndpoint] = useState('');
  const [cfgMode, setCfgMode] = useState<'SANDBOX' | 'LIVE'>('SANDBOX');
  const [cfgEnabled, setCfgEnabled] = useState(true);
  const [cfgApiSecret, setCfgApiSecret] = useState('');
  const [cfgNotifySecret, setCfgNotifySecret] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  useEffect(() => {
    setSubject((prev) => {
      const zhDef = 'AI Agent Studio 算力配额续费';
      const enDef = 'AI Agent Studio Compute Quota Renewal';
      if (isZh && prev === enDef) return zhDef;
      if (!isZh && prev === zhDef) return enDef;
      return prev;
    });
    setRefundReason((prev) => {
      const zhDef = '客户按比例申请算力差额退款';
      const enDef = 'Pro-rated compute quota refund request';
      if (isZh && prev === enDef) return zhDef;
      if (!isZh && prev === zhDef) return enDef;
      return prev;
    });
  }, [isZh]);

  const canConfigure =
    currentPrincipal?.role === 'PLATFORM_ADMIN' ||
    currentPrincipal?.role === 'CONNECTOR_ADMIN' ||
    Boolean(currentPrincipal?.grants?.includes('*') || currentPrincipal?.grants?.includes('CONNECTOR_ADMIN'));

  const loadData = async () => {
    setLoading(true);
    try {
      const [gwRes, ordRes, recRes] = await Promise.all([
        fetch('/api/v1/payments/gateways', { headers: buildPaymentAuthHeaders() }),
        fetch('/api/v1/payments/orders', { headers: buildPaymentAuthHeaders() }),
        fetch('/api/v1/payments/reconcile', {
          method: 'POST',
          headers: buildPaymentAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({}),
        }),
      ]);
      const gwJson = await gwRes.json();
      const ordJson = await ordRes.json();
      const recJson = await recRes.json();
      if (gwJson?.data) setGateways(gwJson.data);
      if (ordJson?.data) setOrders(ordJson.data);
      if (recJson?.data) setReconcileReport(recJson.data);
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? '无法加载支付网关数据' : 'Failed to load payment gateway data') });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [currentPrincipal?.actor_id]);

  const handleCreateOrder = async (e: React.FormEvent, confirmedPlanHash?: string) => {
    e.preventDefault();
    setCreatingOrder(true);
    setNotice(null);
    try {
      const payload: Record<string, any> = {
        provider_id: providerId,
        subject: subject.trim(),
        total_amount: totalAmount.trim(),
        currency,
        auto_settle: autoSettle,
      };
      if (outTradeNo.trim()) payload.out_trade_no = outTradeNo.trim();
      if (idempotencyKey.trim()) payload.idempotency_key = idempotencyKey.trim();
      if (confirmedPlanHash) payload.confirmed_plan_hash = confirmedPlanHash;

      const res = await fetch('/api/v1/payments/orders', {
        method: 'POST',
        headers: buildPaymentAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        if (res.status === 428 && json?.error?.required_plan_hash) {
          setPendingLivePlanHash(json.error.required_plan_hash);
          setNotice({
            type: 'info',
            message: isZh
              ? `LIVE 模式支付需确认 SHA-256 Plan Hash: ${json.error.required_plan_hash}`
              : `LIVE mode payment requires SHA-256 Plan Hash confirmation: ${json.error.required_plan_hash}`,
          });
          return;
        }
        throw new Error(json?.error?.message || (isZh ? '创建支付订单失败' : 'Failed to create payment order'));
      }

      setPendingLivePlanHash(null);
      setNotice({
        type: 'success',
        message: json.idempotent_replay
          ? (isZh
            ? `幂等命中已存在订单 ${json.data.out_trade_no} (${json.data.total_amount} ${json.data.currency})`
            : `Idempotency hit existing order ${json.data.out_trade_no} (${json.data.total_amount} ${json.data.currency})`)
          : (isZh
            ? `已创建支付订单 ${json.data.out_trade_no} (${json.data.status})`
            : `Created payment order ${json.data.out_trade_no} (${json.data.status})`),
      });
      setOutTradeNo('');
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? '下单请求异常' : 'Order request error') });
    } finally {
      setCreatingOrder(false);
    }
  };

  const handleOpenRefund = (order: PaymentOrderRecord) => {
    setRefundTargetOrder(order);
    setRefundAmount(order.total_amount);
    setRefundOutNo(`REF_${order.out_trade_no}_${order.refunds.length + 1}`);
    setRefundPlanHash(null);
    setNotice(null);
  };

  const handleExecuteRefund = async (confirmedHash?: string) => {
    if (!refundTargetOrder) return;
    setSubmittingRefund(true);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/payments/refunds', {
        method: 'POST',
        headers: buildPaymentAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          out_trade_no: refundTargetOrder.out_trade_no,
          refund_amount: refundAmount.trim(),
          out_refund_no: refundOutNo.trim() || undefined,
          reason: refundReason.trim(),
          confirmed_plan_hash: confirmedHash || refundPlanHash || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        if (res.status === 428 && json?.error?.required_plan_hash) {
          setRefundPlanHash(json.error.required_plan_hash);
          setNotice({
            type: 'info',
            message: isZh
              ? `退款受高风险策略保护，请核对计划摘要 ${json.error.required_plan_hash} 后确认退款。`
              : `Refund guarded by high-risk policy; verify Plan Hash ${json.error.required_plan_hash} to confirm.`,
          });
          return;
        }
        throw new Error(json?.error?.message || (isZh ? '退款执行失败' : 'Refund execution failed'));
      }
      setNotice({
        type: 'success',
        message: isZh
          ? `订单 ${refundTargetOrder.out_trade_no} 退款成功 (${json.data.refund.refund_amount} ${refundTargetOrder.currency})`
          : `Order ${refundTargetOrder.out_trade_no} refunded (${json.data.refund.refund_amount} ${refundTargetOrder.currency})`,
      });
      setRefundTargetOrder(null);
      setRefundPlanHash(null);
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? '退款失败' : 'Refund failed') });
    } finally {
      setSubmittingRefund(false);
    }
  };

  const handleVerifyWebhook = async (order: PaymentOrderRecord) => {
    setNotice(null);
    try {
      const signRes = await fetch(`/api/v1/payments/webhooks/${order.provider_id}/sign-sandbox`, {
        method: 'POST',
        headers: buildPaymentAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          out_trade_no: order.out_trade_no,
          trade_status: 'TRADE_SUCCESS',
        }),
      });
      const signJson = await signRes.json();
      if (!signRes.ok) {
        throw new Error(signJson?.error?.message || (isZh ? '无法生成沙箱回调签名' : 'Unable to generate sandbox callback signature'));
      }

      const notifyRes = await fetch(`/api/v1/payments/webhooks/${order.provider_id}/notify`, {
        method: 'POST',
        headers: buildPaymentAuthHeaders({
          'Content-Type': 'application/json',
          'x-payment-signature': signJson.data.signature,
        }),
        body: JSON.stringify(signJson.data.payload),
      });
      const notifyJson = await notifyRes.json();
      if (!notifyRes.ok) {
        throw new Error(notifyJson?.error?.message || (isZh ? '回调验签失败' : 'Webhook signature verification failed'));
      }

      setNotice({
        type: 'success',
        message: isZh
          ? `订单 ${order.out_trade_no} HMAC-SHA256 异步回调验签通过，状态已更新为 ${notifyJson.data.status}`
          : `Order ${order.out_trade_no} HMAC-SHA256 webhook verified; status updated to ${notifyJson.data.status}`,
      });
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? 'Webhook 回调核验失败' : 'Webhook verification failed') });
    }
  };

  const handleRunReconcile = async () => {
    setNotice(null);
    try {
      const res = await fetch('/api/v1/payments/reconcile', {
        method: 'POST',
        headers: buildPaymentAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (json?.data) {
        setReconcileReport(json.data);
        setNotice({
          type: 'success',
          message: isZh
            ? `对账完成 (${json.data.report_id})：共 ${json.data.total_orders} 笔，净结算额 ${json.data.net_settlement}`
            : `Reconciliation complete (${json.data.report_id}): ${json.data.total_orders} orders, net settlement ${json.data.net_settlement}`,
        });
      }
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? '对账失败' : 'Reconciliation failed') });
    }
  };

  const openConfigModal = (gw: PaymentGatewayConfigPublic) => {
    setConfigGateway(gw);
    setCfgAppId(gw.app_id);
    setCfgMchId(gw.mch_id || '');
    setCfgEndpoint(gw.endpoint_url);
    setCfgMode(gw.mode);
    setCfgEnabled(gw.enabled);
    setCfgApiSecret('');
    setCfgNotifySecret('');
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configGateway) return;
    setSavingConfig(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/payments/gateways/${configGateway.provider_id}/configure`, {
        method: 'POST',
        headers: buildPaymentAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          app_id: cfgAppId.trim(),
          mch_id: cfgMchId.trim() || undefined,
          endpoint_url: cfgEndpoint.trim(),
          mode: cfgMode,
          enabled: cfgEnabled,
          api_secret: cfgApiSecret.trim() || undefined,
          notify_secret: cfgNotifySecret.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error?.message || (isZh ? '保存网关配置失败' : 'Failed to save gateway config'));
      }
      const displayName = isZh ? (configGateway.name_zh || configGateway.name) : configGateway.name;
      setNotice({
        type: 'success',
        message: isZh
          ? `已更新 ${displayName} 商户配置（密钥已安全存入服务端 Vault）`
          : `Updated ${displayName} merchant config (secrets stored securely in server-side Vault)`,
      });
      setConfigGateway(null);
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || (isZh ? '保存网关配置失败' : 'Failed to save gateway config') });
    } finally {
      setSavingConfig(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="p-6 rounded-2xl bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] text-white flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-sm">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <span className="text-xs font-mono text-emerald-100 bg-white/10 border border-white/25 px-2.5 py-0.5 rounded flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-300" />
              Payment Gateway · Vault & Anti-Replay Guard
            </span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">
            {isZh ? '支付网关与商户对账中心' : 'Payment Gateway & Merchant Reconciliation'}
          </h1>
          <p className="text-xs text-slate-100/90 mt-1 max-w-3xl">
            {isZh
              ? '统一管理支付宝、微信支付 v3 与 Stripe 商户配置；支持分精度金额校验、幂等下单、SHA-256 计划摘要退款确认及加密异步通知验签。'
              : 'Manage Alipay, WeChat Pay v3, and Stripe merchant gateways with integer-cents validation, idempotent orders, SHA-256 plan-hash refund guards, and signed async webhooks.'}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleRunReconcile}
            className="px-3.5 py-2 rounded-xl bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm transition cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>{isZh ? '运行资金对账' : 'Run Reconciliation'}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/25 text-white text-xs font-medium flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{isZh ? '刷新' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : notice.type === 'info'
                ? 'bg-amber-50 border-amber-200 text-amber-800'
                : 'bg-rose-50 border-rose-200 text-rose-700'
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-[#00A971] shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            )}
            <span>{notice.message}</span>
          </div>
          <button type="button" onClick={() => setNotice(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Gateway Provider Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {gateways.map((gw) => (
          <div key={gw.provider_id} className="p-5 rounded-2xl bg-white border border-slate-200 space-y-3 shadow-sm">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-slate-50 border border-slate-200 text-[#3B5F82]">
                  <CreditCard className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-sm font-bold text-slate-900">{isZh ? gw.name_zh || gw.name : gw.name}</div>
                  <div className="text-[10px] font-mono text-slate-500">
                    {gw.sign_type} · {gw.currency_default}
                  </div>
                </div>
              </div>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                  gw.mode === 'LIVE'
                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                    : 'bg-sky-50 text-[#3B5F82] border-sky-200'
                }`}
              >
                {gw.mode}
              </span>
            </div>

            <div className="space-y-1.5 text-[11px] font-mono bg-slate-50 p-3 rounded-xl border border-slate-200">
              <div className="flex justify-between">
                <span className="text-slate-500">AppID</span>
                <span className="text-slate-900">{gw.app_id}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">{isZh ? '商户密钥 (Vault)' : 'Merchant Secret (Vault)'}</span>
                <span className={gw.has_secret ? 'text-[#00875A] font-semibold' : 'text-slate-600'}>
                  {gw.has_secret ? gw.secret_masked : (isZh ? `沙箱默认 (${gw.env_secret_var})` : `Sandbox Default (${gw.env_secret_var})`)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">{isZh ? '通知验签密钥' : 'Notify Verify Secret'}</span>
                <span className={gw.has_notify_secret ? 'text-[#00875A] font-semibold' : 'text-slate-600'}>
                  {gw.has_notify_secret ? gw.notify_secret_masked : (isZh ? '沙箱动态密钥' : 'Sandbox Ephemeral Key')}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span
                className={`text-[11px] font-mono font-medium ${gw.enabled ? 'text-[#00875A]' : 'text-rose-600'}`}
              >
                {gw.enabled ? (isZh ? '● 网关已启用' : '● Gateway Enabled') : (isZh ? '● 已停用' : '● Disabled')}
              </span>
              <button
                type="button"
                disabled={!canConfigure}
                onClick={() => openConfigModal(gw)}
                title={canConfigure ? (isZh ? '配置商户与密钥' : 'Configure Merchant & Secrets') : (isZh ? '仅管理员可修改商户密钥' : 'Admin permissions required')}
                className="px-2.5 py-1 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs text-slate-700 flex items-center gap-1 transition disabled:opacity-50 cursor-pointer"
              >
                <Settings2 className="w-3.5 h-3.5 text-[#3B5F82]" />
                <span>{isZh ? '配置凭证' : 'Configure'}</span>
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Main Split Grid: Order Creation + Ledger / Reconciliation */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Create Order */}
        <div className="lg:col-span-5 p-5 rounded-2xl bg-white border border-slate-200 space-y-4 shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Plus className="w-4 h-4 text-[#00A971]" />
              <span>{isZh ? '创建收单订单 (幂等保护)' : 'Create Payment Order (Idempotent)'}</span>
            </h2>
            <span className="text-[10px] font-mono text-slate-500">Integer-Cents Validation</span>
          </div>

          <form onSubmit={(e) => void handleCreateOrder(e)} className="space-y-3.5">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-slate-700 font-medium mb-1">
                  {isZh ? '支付渠道' : 'Payment Provider'}
                </label>
                <select
                  value={providerId}
                  onChange={(e) => {
                    const next = e.target.value as PaymentProviderId;
                    setProviderId(next);
                    setCurrency(next === 'stripe' ? 'USD' : 'CNY');
                  }}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                >
                  <option value="alipay">{isZh ? '支付宝 (Alipay)' : 'Alipay'}</option>
                  <option value="wechat_pay">{isZh ? '微信支付 v3' : 'WeChat Pay v3'}</option>
                  <option value="stripe">Stripe PaymentIntents</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-700 font-medium mb-1">
                  {isZh ? '交易币种' : 'Currency'}
                </label>
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value as any)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                >
                  <option value="CNY">CNY (Chinese Yuan)</option>
                  <option value="USD">USD (US Dollar)</option>
                  <option value="EUR">EUR (Euro)</option>
                  <option value="HKD">HKD (Hong Kong Dollar)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] text-slate-700 font-medium mb-1">
                {isZh ? '商品 / 服务摘要 (Subject)' : 'Item / Service Subject'}
              </label>
              <input
                type="text"
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-slate-700 font-medium mb-1">
                  {isZh ? '金额 (两位小数)' : 'Amount (2 Decimals)'}
                </label>
                <input
                  type="text"
                  required
                  value={totalAmount}
                  onChange={(e) => setTotalAmount(e.target.value)}
                  placeholder="128.50"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-700 font-medium mb-1">
                  {isZh ? '商户订单号 (可选)' : 'Merchant Order No. (Optional)'}
                </label>
                <input
                  type="text"
                  value={outTradeNo}
                  onChange={(e) => setOutTradeNo(e.target.value)}
                  placeholder={isZh ? '自动生成' : 'Auto-generated'}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] text-slate-700 font-medium mb-1">
                {isZh ? '幂等键 Idempotency-Key (可选)' : 'Idempotency Key (Optional)'}
              </label>
              <input
                type="text"
                value={idempotencyKey}
                onChange={(e) => setIdempotencyKey(e.target.value)}
                placeholder={isZh ? '相同 Key 重复提交返回同一笔订单' : 'Repeated requests with the same key return the same order'}
                className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={autoSettle}
                onChange={(e) => setAutoSettle(e.target.checked)}
                className="rounded border-slate-300 text-[#00A971]"
              />
              <span>
                {isZh
                  ? '沙箱创建后立即完成模拟扣款 (取消勾选可测试待支付与 Webhook 回调核验)'
                  : 'Auto-settle in sandbox on creation (uncheck to test pending state & webhook verification)'}
              </span>
            </label>

            {pendingLivePlanHash && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs space-y-2">
                <div className="text-amber-800 font-semibold flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5" />
                  <span>{isZh ? 'LIVE 交易需二次确认 Plan Hash' : 'LIVE Transaction Requires Plan Hash Confirmation'}</span>
                </div>
                <div className="font-mono text-[11px] text-amber-700 break-all">{pendingLivePlanHash}</div>
                <button
                  type="button"
                  onClick={(e) => void handleCreateOrder(e, pendingLivePlanHash)}
                  className="w-full py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold transition cursor-pointer"
                >
                  {isZh ? '确认 Plan Hash 并执行 LIVE 下单' : 'Confirm Plan Hash & Execute LIVE Order'}
                </button>
              </div>
            )}

            <button
              type="submit"
              disabled={creatingOrder}
              className="w-full py-2.5 rounded-xl bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold shadow-sm transition disabled:opacity-50 cursor-pointer"
            >
              {creatingOrder ? (isZh ? '处理中...' : 'Processing...') : (isZh ? '发起支付下单' : 'Create Payment Order')}
            </button>
          </form>
        </div>

        {/* Right: Reconciliation + Orders Ledger */}
        <div className="lg:col-span-7 space-y-4">
          {reconcileReport && (
            <div className="p-5 rounded-2xl bg-white border border-slate-200 space-y-3 shadow-sm">
              <div className="flex items-center justify-between">
                <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-[#00A971]" />
                  <span>{isZh ? '实时账单对账汇总' : 'Live Reconciliation Summary'} ({reconcileReport.report_id})</span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                    reconcileReport.status === 'MATCHED'
                      ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                      : 'bg-rose-50 text-rose-700 border-rose-200'
                  }`}
                >
                  {reconcileReport.status}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[#14171C] border border-[#232830]">
                  <div className="text-slate-400 text-[10px]">{isZh ? '已支付订单' : 'Paid Orders'}</div>
                  <div className="text-base font-bold text-white mt-0.5 tabular-nums">
                    {reconcileReport.paid_orders} / {reconcileReport.total_orders}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-[#14171C] border border-[#232830]">
                  <div className="text-slate-400 text-[10px]">{isZh ? '总成交额' : 'Gross Volume'}</div>
                  <div className="text-base font-bold text-emerald-400 font-mono mt-0.5 tabular-nums">
                    {reconcileReport.gross_volume}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-[#14171C] border border-[#232830]">
                  <div className="text-slate-400 text-[10px]">{isZh ? '累计已退款' : 'Refunded Volume'}</div>
                  <div className="text-base font-bold text-amber-300 font-mono mt-0.5 tabular-nums">
                    {reconcileReport.refunded_volume}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-[#14171C] border border-[#232830]">
                  <div className="text-slate-400 text-[10px]">{isZh ? '净结算金额' : 'Net Settlement'}</div>
                  <div className="text-base font-bold text-sky-300 font-mono mt-0.5 tabular-nums">
                    {reconcileReport.net_settlement}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Orders List */}
          <div className="p-5 rounded-2xl bg-white border border-slate-200 space-y-3 shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h2 className="text-sm font-bold text-slate-900">
                {isZh ? '交易流水与退款台账' : 'Transactions & Refund Ledger'} ({orders.length})
              </h2>
              <span className="text-[10px] font-mono text-slate-500">Tenant Isolated</span>
            </div>

            <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
              {orders.map((order) => {
                const canRefund =
                  order.status === 'TRADE_SUCCESS' || order.status === 'PARTIALLY_REFUNDED';
                return (
                  <div
                    key={order.out_trade_no}
                    className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="font-bold text-slate-900 flex items-center gap-2">
                          <span>{order.subject}</span>
                          <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-mono text-slate-600">
                            {order.provider_id}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                          {isZh ? '订单号' : 'Order'}: {order.out_trade_no} · {isZh ? '渠道流水' : 'Trade'}: {order.trade_no}
                        </div>
                      </div>

                      <div className="text-right">
                        <div className="font-mono font-bold text-sm text-slate-900 tabular-nums">
                          {order.total_amount} {order.currency}
                        </div>
                        <div className="flex items-center justify-end gap-1.5 mt-1">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-mono border ${
                              order.status === 'TRADE_SUCCESS'
                                ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                                : order.status === 'WAIT_BUYER_PAY'
                                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                                  : 'bg-sky-50 text-[#3B5F82] border-sky-200'
                            }`}
                          >
                            {order.status}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-mono border ${
                              order.notify_verified
                                ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                                : 'bg-white text-slate-500 border-slate-200'
                            }`}
                          >
                            {order.notify_verified ? (isZh ? '回调已验签' : 'Webhook Verified') : (isZh ? '待回调验签' : 'Pending Webhook')}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                      <div className="text-[11px] font-mono text-slate-500">
                        {isZh ? '已退' : 'Refunded'}: {order.refunded_amount} {order.currency} · {isZh ? '签名' : 'Sig'}: {order.signature_preview}
                      </div>

                      <div className="flex items-center gap-2">
                        {(!order.notify_verified || order.status === 'WAIT_BUYER_PAY') && (
                          <button
                            type="button"
                            onClick={() => void handleVerifyWebhook(order)}
                            className="px-2.5 py-1 rounded-lg bg-[#3B5F82] hover:bg-[#31506E] text-white text-[11px] font-medium flex items-center gap-1 transition cursor-pointer"
                          >
                            <KeyRound className="w-3 h-3" />
                            <span>{isZh ? '回调签名核验并结算' : 'Verify Webhook & Settle'}</span>
                          </button>
                        )}
                        {canRefund && (
                          <button
                            type="button"
                            onClick={() => handleOpenRefund(order)}
                            className="px-2.5 py-1 rounded-lg bg-white hover:bg-rose-50 border border-slate-200 hover:border-rose-300 text-slate-700 hover:text-rose-700 text-[11px] font-medium flex items-center gap-1 transition cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>{isZh ? '退款' : 'Refund'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Refund Confirmation Modal */}
      {refundTargetOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <RotateCcw className="w-4 h-4 text-rose-600" />
                <span>{isZh ? '受控支付退款' : 'Governed Payment Refund'} · {refundTargetOrder.out_trade_no}</span>
              </div>
              <button
                type="button"
                onClick={() => setRefundTargetOrder(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  {isZh ? '退款金额 (可退上限' : 'Refund Amount (Max Refundable'}: {(Number(refundTargetOrder.total_amount) - Number(refundTargetOrder.refunded_amount)).toFixed(2)}{' '}
                  {refundTargetOrder.currency})
                </label>
                <input
                  type="text"
                  value={refundAmount}
                  onChange={(e) => {
                    setRefundAmount(e.target.value);
                    setRefundPlanHash(null);
                  }}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>
              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  {isZh ? '退款单号 (幂等校验)' : 'Refund Reference No. (Idempotent)'}
                </label>
                <input
                  type="text"
                  value={refundOutNo}
                  onChange={(e) => {
                    setRefundOutNo(e.target.value);
                    setRefundPlanHash(null);
                  }}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>
              <div>
                <label className="block text-slate-700 font-medium mb-1">{isZh ? '退款原因' : 'Refund Reason'}</label>
                <input
                  type="text"
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>

              {refundPlanHash && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-1">
                  <div className="text-amber-800 font-semibold">
                    {isZh ? '需要确认 SHA-256 Plan Hash' : 'SHA-256 Plan Hash Verification Required'}
                  </div>
                  <div className="font-mono text-[11px] text-amber-700 break-all">{refundPlanHash}</div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setRefundTargetOrder(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs cursor-pointer"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={submittingRefund}
                onClick={() => void handleExecuteRefund(refundPlanHash || undefined)}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {submittingRefund
                  ? (isZh ? '处理中...' : 'Processing...')
                  : refundPlanHash
                    ? (isZh ? '确认 Plan Hash 并退款' : 'Confirm Plan Hash & Refund')
                    : (isZh ? '申请退款确认摘要' : 'Request Refund Plan Hash')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Configure Gateway Modal */}
      {configGateway && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="text-sm font-bold text-slate-900">
                {isZh ? `配置 ${configGateway.name_zh || configGateway.name}` : `Configure ${configGateway.name}`}
              </div>
              <button
                type="button"
                onClick={() => setConfigGateway(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveConfig(e)} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">AppID</label>
                  <input
                    type="text"
                    value={cfgAppId}
                    onChange={(e) => setCfgAppId(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? '运行模式' : 'Runtime Mode'}</label>
                  <select
                    value={cfgMode}
                    onChange={(e) => setCfgMode(e.target.value as any)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  >
                    <option value="SANDBOX">{isZh ? 'SANDBOX (沙箱)' : 'SANDBOX'}</option>
                    <option value="LIVE">{isZh ? 'LIVE (生产)' : 'LIVE (Production)'}</option>
                  </select>
                </div>
              </div>

              {configGateway.provider_id === 'wechat_pay' && (
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? '微信商户号 (MchID)' : 'WeChat Merchant ID (MchID)'}</label>
                  <input
                    type="text"
                    value={cfgMchId}
                    onChange={(e) => setCfgMchId(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
              )}

              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  {isZh ? '网关 HTTPS Endpoint' : 'Gateway HTTPS Endpoint'}
                </label>
                <input
                  type="text"
                  value={cfgEndpoint}
                  onChange={(e) => setCfgEndpoint(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  {isZh
                    ? '更新商户私钥 / API Secret (留空则保留现状，写入服务端 Vault)'
                    : 'Update Merchant Private Key / API Secret (Leave blank to keep existing)'}
                </label>
                <input
                  type="password"
                  value={cfgApiSecret}
                  onChange={(e) => setCfgApiSecret(e.target.value)}
                  placeholder={
                    configGateway.has_secret
                      ? `${isZh ? '当前' : 'Current'}: ${configGateway.secret_masked}`
                      : `${isZh ? '或通过环境变量注入' : 'Or inject via env var'}: ${configGateway.env_secret_var}`
                  }
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>

              <div>
                <label className="block text-slate-700 font-medium mb-1">
                  {isZh
                    ? '更新回调验签密钥 (Webhook / Notify Secret，留空保持不变)'
                    : 'Update Webhook / Notify Secret (Leave blank to keep unchanged)'}
                </label>
                <input
                  type="password"
                  value={cfgNotifySecret}
                  onChange={(e) => setCfgNotifySecret(e.target.value)}
                  placeholder={
                    configGateway.has_notify_secret
                      ? `${isZh ? '当前' : 'Current'}: ${configGateway.notify_secret_masked}`
                      : `${isZh ? '环境变量' : 'Env Var'}: ${configGateway.env_notify_var}`
                  }
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-2 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>

              <label className="flex items-center gap-2 text-slate-700">
                <input
                  type="checkbox"
                  checked={cfgEnabled}
                  onChange={(e) => setCfgEnabled(e.target.checked)}
                />
                <span>{isZh ? '启用该支付网关通道' : 'Enable this payment gateway channel'}</span>
              </label>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setConfigGateway(null)}
                  className="px-3.5 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 cursor-pointer"
                >
                  {isZh ? '取消' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={savingConfig}
                  className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  {savingConfig ? (isZh ? '保存中...' : 'Saving...') : (isZh ? '保存至服务端 Vault' : 'Save to Server Vault')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
