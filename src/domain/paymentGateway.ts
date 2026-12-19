import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Principal } from '../contracts/types';
import { PolicyEngine } from './policyEngine';
import { validateExternalHttpsUrl } from './pluginOAuth';
import { DataSanitizer } from './sanitizer';

export type PaymentProviderId = 'alipay' | 'wechat_pay' | 'stripe';
export type PaymentGatewayMode = 'SANDBOX' | 'LIVE';
export type PaymentOrderStatus =
  | 'WAIT_BUYER_PAY'
  | 'TRADE_SUCCESS'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED'
  | 'TRADE_CLOSED';

export interface PaymentGatewayConfigRecord {
  provider_id: PaymentProviderId;
  name: string;
  name_zh: string;
  app_id: string;
  mch_id?: string;
  endpoint_url: string;
  mode: PaymentGatewayMode;
  currency_default: 'CNY' | 'USD' | 'EUR' | 'HKD';
  enabled: boolean;
  sign_type: 'RSA2-SHA256' | 'AEAD-AES-256-GCM' | 'HMAC-SHA256';
  env_secret_var: string;
  env_notify_var: string;
  updated_by: string;
  updated_at: string;
}

export interface PaymentGatewayConfigPublic extends PaymentGatewayConfigRecord {
  has_secret: boolean;
  secret_masked?: string;
  has_notify_secret: boolean;
  notify_secret_masked?: string;
  env_configured: boolean;
}

interface PaymentVaultEntry {
  api_secret?: string;
  notify_secret?: string;
  updated_at: string;
}

export interface PaymentRefundRecord {
  out_refund_no: string;
  refund_id: string;
  amount_cents: number;
  refund_amount: string;
  reason: string;
  status: 'SUCCEEDED';
  actor_id: string;
  plan_hash?: string;
  created_at: string;
}

export interface PaymentOrderRecord {
  out_trade_no: string;
  trade_no: string;
  provider_id: PaymentProviderId;
  tenant_id: string;
  project_id: string;
  actor_id: string;
  subject: string;
  amount_cents: number;
  total_amount: string;
  refunded_cents: number;
  refunded_amount: string;
  currency: 'CNY' | 'USD' | 'EUR' | 'HKD';
  status: PaymentOrderStatus;
  mode: PaymentGatewayMode;
  idempotency_key?: string;
  sign_type: string;
  signature_preview: string;
  notify_verified: boolean;
  pay_url: string;
  created_at: string;
  paid_at?: string;
  closed_at?: string;
  updated_at: string;
  refunds: PaymentRefundRecord[];
}

export interface PaymentReconciliationReport {
  report_id: string;
  generated_at: string;
  provider_id: PaymentProviderId | 'ALL';
  tenant_id: string;
  total_orders: number;
  paid_orders: number;
  pending_orders: number;
  refunded_orders: number;
  gross_volume_cents: number;
  gross_volume: string;
  refunded_volume_cents: number;
  refunded_volume: string;
  net_settlement_cents: number;
  net_settlement: string;
  discrepancies: Array<{ out_trade_no: string; issue: string; severity: 'WARN' | 'HIGH' }>;
  status: 'MATCHED' | 'DISCREPANCY_FOUND';
}

const ALLOWED_CURRENCIES = new Set(['CNY', 'USD', 'EUR', 'HKD']);

function maskSecret(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length <= 6) return '***';
  return `${trimmed.slice(0, 3)}***${trimmed.slice(-3)}`;
}

export function formatCents(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function parseMonetaryAmountToCents(raw: string | number): { ok: true; cents: number; formatted: string } | { ok: false; message: string } {
  const str = String(raw ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(str)) {
    return {
      ok: false,
      message: `Invalid monetary amount '${str}': must be a positive decimal with at most 2 decimal places.`,
    };
  }
  const num = Number(str);
  if (!Number.isFinite(num) || num <= 0) {
    return { ok: false, message: 'Payment or refund amount must be strictly greater than 0.00.' };
  }
  if (num > 1_000_000) {
    return { ok: false, message: 'Single transaction amount cannot exceed 1,000,000.00.' };
  }
  const [wholePart, fracPart = ''] = str.split('.');
  const cents = Number(wholePart) * 100 + Number(fracPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    return { ok: false, message: 'Monetary amount failed integer-cents precision check.' };
  }
  return { ok: true, cents, formatted: formatCents(cents) };
}

function canMutatePaymentConfig(principal: Principal): boolean {
  return (
    principal.role === 'PLATFORM_ADMIN' ||
    principal.role === 'CONNECTOR_ADMIN' ||
    principal.grants.includes('*') ||
    principal.grants.includes('CONNECTOR_ADMIN') ||
    principal.grants.includes('CONNECTOR_MANAGE')
  );
}

function canExecutePayments(principal: Principal): boolean {
  if (principal.role === 'AUDITOR' || principal.role === 'APPROVER') return false;
  if (!principal.grants || principal.grants.length === 0) return false;
  return (
    principal.grants.includes('*') ||
    principal.grants.includes('PAYMENT_EXECUTE') ||
    principal.grants.includes('EXECUTE_PLUGIN_TOOL')
  );
}

function canonicalWebhookString(payload: Record<string, any>): string {
  const sorted: Record<string, any> = {};
  for (const key of Object.keys(payload || {}).sort()) {
    if (key === 'signature' || key === 'sign') continue;
    sorted[key] = payload[key];
  }
  return JSON.stringify(sorted);
}

export class PaymentGatewayService {
  private configs = new Map<PaymentProviderId, PaymentGatewayConfigRecord>();
  private vault = new Map<PaymentProviderId, PaymentVaultEntry>();
  private orders = new Map<string, PaymentOrderRecord>(); // key = `${tenant_id}:${out_trade_no}`
  private idempotencyIndex = new Map<string, string>(); // key = `${tenant_id}:${idempotency_key}` -> orderKey
  private processedWebhookNonces = new Set<string>();
  private persistFilePath: string | null;
  public lastSavedAt: string | null = null;

  constructor(persistFilePath?: string | null) {
    const isTestProcess =
      process.env.NODE_ENV === 'test' ||
      process.argv.some((arg) => arg.includes('.test.ts') || arg === '--test');
    this.persistFilePath = null;
    this.seedDefaults();
    if (!(persistFilePath === null || (persistFilePath === undefined && isTestProcess))) {
      this.persistFilePath = persistFilePath || path.resolve(process.cwd(), '.data', 'payment-gateway-wal.json');
      this.loadFromDisk();
    }
  }

  public getStorageStatus() {
    return {
      status: 'UP',
      type: this.persistFilePath ? 'PERSISTENT_DISK_WAL' : 'IN_MEMORY_TEST_ISOLATED',
      file_path: this.persistFilePath ? path.relative(process.cwd(), this.persistFilePath) : null,
      orders_count: this.orders.size,
      last_checkpoint_at: this.lastSavedAt,
    };
  }

  public loadFromDisk(): void {
    if (!this.persistFilePath || !fs.existsSync(this.persistFilePath)) return;
    try {
      const raw = fs.readFileSync(this.persistFilePath, 'utf-8');
      const data = JSON.parse(raw) as Record<string, any>;
      if (!data || typeof data !== 'object') return;
      if (Array.isArray(data.configs)) {
        for (const c of data.configs as PaymentGatewayConfigRecord[]) {
          if (c?.provider_id) this.configs.set(c.provider_id, c);
        }
      }
      if (data.vault && typeof data.vault === 'object') {
        for (const [k, v] of Object.entries(data.vault)) {
          if (v && typeof v === 'object') this.vault.set(k as PaymentProviderId, v as PaymentVaultEntry);
        }
      }
      if (Array.isArray(data.orders)) {
        for (const o of data.orders as PaymentOrderRecord[]) {
          if (o?.tenant_id && o?.out_trade_no) {
            const key = `${o.tenant_id}:${o.out_trade_no}`;
            this.orders.set(key, o);
            if (o.idempotency_key) {
              this.idempotencyIndex.set(`${o.tenant_id}:${o.idempotency_key}`, key);
            }
          }
        }
      }
      if (Array.isArray(data.nonces)) {
        for (const n of data.nonces) if (typeof n === 'string') this.processedWebhookNonces.add(n);
      }
      this.lastSavedAt = typeof data.saved_at === 'string' ? data.saved_at : new Date().toISOString();
    } catch {
      // Ignore corrupt WAL
    }
  }

  public saveToDisk(): void {
    if (!this.persistFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistFilePath), { recursive: true });
      const nowIso = new Date().toISOString();
      const vaultObj: Record<string, PaymentVaultEntry> = {};
      for (const [k, v] of this.vault.entries()) vaultObj[k] = v;
      const payload = {
        saved_at: nowIso,
        configs: Array.from(this.configs.values()),
        vault: vaultObj,
        orders: Array.from(this.orders.values()),
        nonces: Array.from(this.processedWebhookNonces.values()).slice(-1000),
      };
      fs.writeFileSync(this.persistFilePath, JSON.stringify(payload, null, 2), 'utf-8');
      this.lastSavedAt = nowIso;
    } catch {
      // Non-fatal WAL write failure
    }
  }

  private seedDefaults(): void {
    const now = new Date().toISOString();

    this.configs.set('alipay', {
      provider_id: 'alipay',
      name: 'Alipay Open Platform',
      name_zh: '支付宝开放平台 (Alipay RSA2)',
      app_id: '2026000199001024',
      endpoint_url: 'https://openapi.alipay.com/gateway.do',
      mode: 'SANDBOX',
      currency_default: 'CNY',
      enabled: true,
      sign_type: 'RSA2-SHA256',
      env_secret_var: 'ALIPAY_PRIVATE_KEY',
      env_notify_var: 'ALIPAY_NOTIFY_SECRET',
      updated_by: 'usr_platform_admin',
      updated_at: now,
    });

    this.configs.set('wechat_pay', {
      provider_id: 'wechat_pay',
      name: 'WeChat Pay v3',
      name_zh: '微信支付商户平台 v3',
      app_id: 'wx8800221199334455',
      mch_id: '1690012345',
      endpoint_url: 'https://api.mch.weixin.qq.com/v3/pay/transactions/native',
      mode: 'SANDBOX',
      currency_default: 'CNY',
      enabled: true,
      sign_type: 'AEAD-AES-256-GCM',
      env_secret_var: 'WECHAT_PAY_API_V3_KEY',
      env_notify_var: 'WECHAT_PAY_NOTIFY_SECRET',
      updated_by: 'usr_platform_admin',
      updated_at: now,
    });

    this.configs.set('stripe', {
      provider_id: 'stripe',
      name: 'Stripe PaymentIntents',
      name_zh: 'Stripe 国际卡与账单网关',
      app_id: 'acct_acme_studio_01',
      endpoint_url: 'https://api.stripe.com/v1/payment_intents',
      mode: 'SANDBOX',
      currency_default: 'USD',
      enabled: true,
      sign_type: 'HMAC-SHA256',
      env_secret_var: 'STRIPE_SECRET_KEY',
      env_notify_var: 'STRIPE_WEBHOOK_SECRET',
      updated_by: 'usr_platform_admin',
      updated_at: now,
    });

    // Seed baseline orders (clean sandbox demonstration records without hardcoded keys)
    const seededOrders: PaymentOrderRecord[] = [
      {
        out_trade_no: 'ALI_TR_20261201_0001',
        trade_no: '20261201220014889101',
        provider_id: 'alipay',
        tenant_id: 'tenant_acme_corp',
        project_id: 'proj_ai_analytics',
        actor_id: 'usr_app_dev',
        subject: 'Nova Atlas 企业算力包月订阅',
        amount_cents: 12850,
        total_amount: '128.50',
        refunded_cents: 0,
        refunded_amount: '0.00',
        currency: 'CNY',
        status: 'TRADE_SUCCESS',
        mode: 'SANDBOX',
        sign_type: 'RSA2-SHA256',
        signature_preview: 'rsa2_sha256:9f82a1...c41b',
        notify_verified: true,
        pay_url: 'https://openapi.alipaydev.com/gateway.do?out_trade_no=ALI_TR_20261201_0001',
        created_at: new Date(Date.now() - 3600_000 * 6).toISOString(),
        paid_at: new Date(Date.now() - 3600_000 * 6 + 4000).toISOString(),
        updated_at: new Date(Date.now() - 3600_000 * 6 + 4000).toISOString(),
        refunds: [],
      },
      {
        out_trade_no: 'WXP_TR_20261201_0002',
        trade_no: '420000241120261201992011',
        provider_id: 'wechat_pay',
        tenant_id: 'tenant_acme_corp',
        project_id: 'proj_ai_analytics',
        actor_id: 'usr_app_dev',
        subject: 'GPU 推理 Token 预充值额 (1M)',
        amount_cents: 5000,
        total_amount: '50.00',
        refunded_cents: 0,
        refunded_amount: '0.00',
        currency: 'CNY',
        status: 'WAIT_BUYER_PAY',
        mode: 'SANDBOX',
        sign_type: 'AEAD-AES-256-GCM',
        signature_preview: 'wxv3_aead:31b0d8...a702',
        notify_verified: false,
        pay_url: 'weixin://wxpay/bizpayurl?pr=SANDBOX_WXP_0002',
        created_at: new Date(Date.now() - 1800_000).toISOString(),
        updated_at: new Date(Date.now() - 1800_000).toISOString(),
        refunds: [],
      },
    ];

    for (const o of seededOrders) {
      this.orders.set(`${o.tenant_id}:${o.out_trade_no}`, o);
    }
  }

  private getEffectiveSecret(providerId: PaymentProviderId): string | undefined {
    const cfg = this.configs.get(providerId);
    const vaultEntry = this.vault.get(providerId);
    const fromVault = vaultEntry?.api_secret?.trim();
    if (fromVault) return fromVault;
    if (cfg?.env_secret_var && process.env[cfg.env_secret_var]) {
      return process.env[cfg.env_secret_var]?.trim();
    }
    return undefined;
  }

  private getEffectiveNotifySecret(providerId: PaymentProviderId): string | undefined {
    const cfg = this.configs.get(providerId);
    const vaultEntry = this.vault.get(providerId);
    const fromVault = vaultEntry?.notify_secret?.trim();
    if (fromVault) return fromVault;
    if (cfg?.env_notify_var && process.env[cfg.env_notify_var]) {
      return process.env[cfg.env_notify_var]?.trim();
    }
    return undefined;
  }

  private toPublicConfig(cfg: PaymentGatewayConfigRecord): PaymentGatewayConfigPublic {
    const secret = this.getEffectiveSecret(cfg.provider_id);
    const notifySecret = this.getEffectiveNotifySecret(cfg.provider_id);
    const envConfigured = Boolean(
      (cfg.env_secret_var && process.env[cfg.env_secret_var]) ||
        (cfg.env_notify_var && process.env[cfg.env_notify_var]),
    );
    return {
      ...cfg,
      has_secret: Boolean(secret),
      secret_masked: maskSecret(secret),
      has_notify_secret: Boolean(notifySecret),
      notify_secret_masked: maskSecret(notifySecret),
      env_configured: envConfigured,
    };
  }

  public listGateways(): PaymentGatewayConfigPublic[] {
    return Array.from(this.configs.values()).map((c) => this.toPublicConfig(c));
  }

  public getGateway(providerId: PaymentProviderId): PaymentGatewayConfigPublic | null {
    const cfg = this.configs.get(providerId);
    return cfg ? this.toPublicConfig(cfg) : null;
  }

  public configureGateway(
    principal: Principal,
    providerId: PaymentProviderId,
    patch: {
      app_id?: string;
      mch_id?: string;
      endpoint_url?: string;
      mode?: PaymentGatewayMode;
      enabled?: boolean;
      api_secret?: string;
      notify_secret?: string;
    },
  ): { ok: true; gateway: PaymentGatewayConfigPublic } | { ok: false; status: number; code: string; message: string } {
    if (!canMutatePaymentConfig(principal)) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Only PLATFORM_ADMIN or CONNECTOR_ADMIN can update payment gateway settings.',
      };
    }

    const cfg = this.configs.get(providerId);
    if (!cfg) {
      return {
        ok: false,
        status: 404,
        code: 'PAYMENT_PROVIDER_NOT_FOUND',
        message: `Unknown payment provider '${providerId}'.`,
      };
    }

    if (typeof patch.endpoint_url === 'string' && patch.endpoint_url.trim()) {
      const check = validateExternalHttpsUrl(patch.endpoint_url.trim());
      if (check.valid === false) {
        return {
          ok: false,
          status: 400,
          code: 'INVALID_GATEWAY_URL',
          message: `Payment gateway endpoint blocked by URL policy: ${check.reason}`,
        };
      }
      cfg.endpoint_url = check.url.toString();
    }

    if (typeof patch.app_id === 'string' && patch.app_id.trim()) {
      cfg.app_id = DataSanitizer.sanitizeString(patch.app_id.trim()).slice(0, 64);
    }
    if (typeof patch.mch_id === 'string') {
      cfg.mch_id = DataSanitizer.sanitizeString(patch.mch_id.trim()).slice(0, 64);
    }
    if (patch.mode === 'SANDBOX' || patch.mode === 'LIVE') {
      cfg.mode = patch.mode;
    }
    if (typeof patch.enabled === 'boolean') {
      cfg.enabled = patch.enabled;
    }

    const existingVault = this.vault.get(providerId) || { updated_at: new Date().toISOString() };
    if (typeof patch.api_secret === 'string' && patch.api_secret.trim()) {
      existingVault.api_secret = patch.api_secret.trim();
      existingVault.updated_at = new Date().toISOString();
    }
    if (typeof patch.notify_secret === 'string' && patch.notify_secret.trim()) {
      existingVault.notify_secret = patch.notify_secret.trim();
      existingVault.updated_at = new Date().toISOString();
    }
    this.vault.set(providerId, existingVault);

    cfg.updated_by = principal.actor_id;
    cfg.updated_at = new Date().toISOString();
    this.saveToDisk();

    return { ok: true, gateway: this.toPublicConfig(cfg) };
  }

  public listOrders(principal: Principal, providerId?: PaymentProviderId): PaymentOrderRecord[] {
    return Array.from(this.orders.values())
      .filter((o) => o.tenant_id === principal.tenant_id && (!providerId || o.provider_id === providerId))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  public getOrder(principal: Principal, outTradeNo: string): PaymentOrderRecord | null {
    const order = this.orders.get(`${principal.tenant_id}:${outTradeNo}`);
    if (!order || order.tenant_id !== principal.tenant_id) return null;
    return order;
  }

  public createOrder(
    principal: Principal,
    input: {
      provider_id?: PaymentProviderId;
      out_trade_no?: string;
      total_amount: string | number;
      currency?: string;
      subject: string;
      idempotency_key?: string;
      auto_settle?: boolean;
      confirmed_plan_hash?: string;
    },
  ):
    | { ok: true; order: PaymentOrderRecord; idempotent_replay: boolean }
    | { ok: false; status: number; code: string; message: string; required_plan_hash?: string } {
    if (!canExecutePayments(principal)) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: `Actor '${principal.actor_name}' lacks PAYMENT_EXECUTE permission.`,
      };
    }

    const providerId: PaymentProviderId = (input.provider_id || 'alipay') as PaymentProviderId;
    const cfg = this.configs.get(providerId);
    if (!cfg) {
      return { ok: false, status: 404, code: 'PAYMENT_PROVIDER_NOT_FOUND', message: `Unsupported provider '${providerId}'.` };
    }
    if (!cfg.enabled) {
      return {
        ok: false,
        status: 403,
        code: 'PAYMENT_GATEWAY_DISABLED',
        message: `Payment gateway '${cfg.name_zh}' is currently disabled by administrator.`,
      };
    }

    const amt = parseMonetaryAmountToCents(input.total_amount);
    if (amt.ok === false) {
      return { ok: false, status: 400, code: 'INVALID_AMOUNT', message: amt.message };
    }

    const currencyRaw = String(input.currency || cfg.currency_default).trim().toUpperCase();
    if (!ALLOWED_CURRENCIES.has(currencyRaw)) {
      return {
        ok: false,
        status: 400,
        code: 'UNSUPPORTED_CURRENCY',
        message: `Unsupported currency '${currencyRaw}'. Allowed: CNY, USD, EUR, HKD.`,
      };
    }
    const currency = currencyRaw as PaymentOrderRecord['currency'];

    const subject = DataSanitizer.sanitizeString(String(input.subject || '').trim()).slice(0, 128);
    if (!subject) {
      return { ok: false, status: 400, code: 'MISSING_SUBJECT', message: 'Order subject is required.' };
    }

    const outTradeNo = String(input.out_trade_no || `ORD_${providerId.toUpperCase()}_${Date.now()}`).trim();
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(outTradeNo)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_OUT_TRADE_NO',
        message: 'out_trade_no must be 4-64 characters using only letters, digits, underscores, or hyphens.',
      };
    }

    const orderKey = `${principal.tenant_id}:${outTradeNo}`;
    const existingByTradeNo = this.orders.get(orderKey);
    if (existingByTradeNo) {
      if (
        existingByTradeNo.amount_cents === amt.cents &&
        existingByTradeNo.currency === currency &&
        existingByTradeNo.provider_id === providerId
      ) {
        return { ok: true, order: existingByTradeNo, idempotent_replay: true };
      }
      return {
        ok: false,
        status: 409,
        code: 'IDEMPOTENCY_CONFLICT',
        message: `Order '${outTradeNo}' already exists with different amount/currency/provider.`,
      };
    }

    const idempotencyKey = input.idempotency_key?.trim();
    if (idempotencyKey) {
      const idemKey = `${principal.tenant_id}:${idempotencyKey}`;
      const mappedOrderKey = this.idempotencyIndex.get(idemKey);
      if (mappedOrderKey && this.orders.has(mappedOrderKey)) {
        const mappedOrder = this.orders.get(mappedOrderKey)!;
        if (
          mappedOrder.amount_cents === amt.cents &&
          mappedOrder.currency === currency &&
          mappedOrder.provider_id === providerId
        ) {
          return { ok: true, order: mappedOrder, idempotent_replay: true };
        }
        return {
          ok: false,
          status: 409,
          code: 'IDEMPOTENCY_CONFLICT',
          message: `Idempotency key '${idempotencyKey}' was already bound to different payment parameters.`,
        };
      }
    }

    if (cfg.mode === 'LIVE') {
      if (!this.getEffectiveSecret(providerId)) {
        return {
          ok: false,
          status: 400,
          code: 'PAYMENT_CREDENTIALS_NOT_CONFIGURED',
          message: `LIVE mode requires '${cfg.env_secret_var}' or Vault merchant secret configured before creating orders.`,
        };
      }
      const requiredPlanHash = PolicyEngine.computePlanHash('payment_live_create', {
        provider_id: providerId,
        out_trade_no: outTradeNo,
        total_amount: amt.formatted,
        currency,
      });
      if (input.confirmed_plan_hash !== requiredPlanHash) {
        return {
          ok: false,
          status: 428,
          code: 'CONFIRMATION_REQUIRED',
          message: 'LIVE payment creation requires SHA-256 plan_hash confirmation.',
          required_plan_hash: requiredPlanHash,
        };
      }
    }

    const now = new Date().toISOString();
    const shouldSettleImmediately = cfg.mode === 'SANDBOX' && input.auto_settle !== false;
    const digest = crypto
      .createHash('sha256')
      .update(`${providerId}:${outTradeNo}:${amt.formatted}:${currency}:${now}`)
      .digest('hex');

    const tradeNoPrefix = providerId === 'alipay' ? '20261202220014' : providerId === 'wechat_pay' ? '42000024992026' : 'pi_';
    const tradeNo = `${tradeNoPrefix}${digest.slice(0, 10)}`;
    const payUrl =
      providerId === 'alipay'
        ? `https://openapi.alipaydev.com/gateway.do?out_trade_no=${encodeURIComponent(outTradeNo)}`
        : providerId === 'wechat_pay'
          ? `weixin://wxpay/bizpayurl?pr=${digest.slice(0, 12)}`
          : `https://checkout.stripe.com/c/pay/${tradeNo}`;

    const record: PaymentOrderRecord = {
      out_trade_no: outTradeNo,
      trade_no: tradeNo,
      provider_id: providerId,
      tenant_id: principal.tenant_id,
      project_id: principal.active_project_id,
      actor_id: principal.actor_id,
      subject,
      amount_cents: amt.cents,
      total_amount: amt.formatted,
      refunded_cents: 0,
      refunded_amount: '0.00',
      currency,
      status: shouldSettleImmediately ? 'TRADE_SUCCESS' : 'WAIT_BUYER_PAY',
      mode: cfg.mode,
      idempotency_key: idempotencyKey,
      sign_type: cfg.sign_type,
      signature_preview: `${cfg.sign_type.toLowerCase().slice(0, 8)}:${digest.slice(0, 6)}...${digest.slice(-4)}`,
      notify_verified: shouldSettleImmediately,
      pay_url: payUrl,
      created_at: now,
      paid_at: shouldSettleImmediately ? now : undefined,
      updated_at: now,
      refunds: [],
    };

    this.orders.set(orderKey, record);
    if (idempotencyKey) {
      this.idempotencyIndex.set(`${principal.tenant_id}:${idempotencyKey}`, orderKey);
    }
    this.saveToDisk();

    return { ok: true, order: record, idempotent_replay: false };
  }

  public computeRefundPlanHash(input: { out_trade_no: string; refund_amount: string; out_refund_no: string }): string {
    return PolicyEngine.computePlanHash('payment_refund', {
      out_trade_no: input.out_trade_no,
      refund_amount: input.refund_amount,
      out_refund_no: input.out_refund_no,
    });
  }

  public refundOrder(
    principal: Principal,
    input: {
      out_trade_no: string;
      refund_amount: string | number;
      out_refund_no?: string;
      reason?: string;
      confirmed_plan_hash?: string;
    },
  ):
    | { ok: true; order: PaymentOrderRecord; refund: PaymentRefundRecord; idempotent_replay: boolean }
    | { ok: false; status: number; code: string; message: string; required_plan_hash?: string } {
    if (!canExecutePayments(principal)) {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        message: `Actor '${principal.actor_name}' lacks permission to initiate refunds.`,
      };
    }

    const outTradeNo = String(input.out_trade_no || '').trim();
    const order = this.orders.get(`${principal.tenant_id}:${outTradeNo}`);
    if (!order || order.tenant_id !== principal.tenant_id) {
      return { ok: false, status: 404, code: 'ORDER_NOT_FOUND', message: `Payment order '${outTradeNo}' not found.` };
    }

    if (order.status === 'WAIT_BUYER_PAY' || order.status === 'TRADE_CLOSED') {
      return {
        ok: false,
        status: 400,
        code: 'ORDER_NOT_PAID',
        message: `Cannot refund order in status '${order.status}'.`,
      };
    }

    const parsedRefund = parseMonetaryAmountToCents(input.refund_amount);
    if (parsedRefund.ok === false) {
      return { ok: false, status: 400, code: 'INVALID_REFUND_AMOUNT', message: parsedRefund.message };
    }

    const outRefundNo = String(input.out_refund_no || `REF_${outTradeNo}_${order.refunds.length + 1}`).trim();
    const existingRefund = order.refunds.find((r) => r.out_refund_no === outRefundNo);
    if (existingRefund) {
      if (existingRefund.amount_cents === parsedRefund.cents) {
        return { ok: true, order, refund: existingRefund, idempotent_replay: true };
      }
      return {
        ok: false,
        status: 409,
        code: 'REFUND_IDEMPOTENCY_CONFLICT',
        message: `Refund '${outRefundNo}' already exists with amount ${existingRefund.refund_amount}.`,
      };
    }

    const requiredPlanHash = this.computeRefundPlanHash({
      out_trade_no: outTradeNo,
      refund_amount: parsedRefund.formatted,
      out_refund_no: outRefundNo,
    });
    if (input.confirmed_plan_hash !== requiredPlanHash) {
      return {
        ok: false,
        status: 428,
        code: 'CONFIRMATION_REQUIRED',
        message: 'Payment refund requires matching SHA-256 plan_hash confirmation.',
        required_plan_hash: requiredPlanHash,
      };
    }

    if (order.refunded_cents + parsedRefund.cents > order.amount_cents) {
      const remaining = formatCents(order.amount_cents - order.refunded_cents);
      return {
        ok: false,
        status: 400,
        code: 'REFUND_EXCEEDS_PAID_AMOUNT',
        message: `Requested refund ${parsedRefund.formatted} exceeds remaining refundable balance ${remaining}.`,
      };
    }

    const now = new Date().toISOString();
    const refundRecord: PaymentRefundRecord = {
      out_refund_no: outRefundNo,
      refund_id: `rf_${crypto.randomBytes(5).toString('hex')}`,
      amount_cents: parsedRefund.cents,
      refund_amount: parsedRefund.formatted,
      reason: DataSanitizer.sanitizeString(String(input.reason || 'Operator requested refund').trim()).slice(0, 120),
      status: 'SUCCEEDED',
      actor_id: principal.actor_id,
      plan_hash: requiredPlanHash,
      created_at: now,
    };

    order.refunds.push(refundRecord);
    order.refunded_cents += parsedRefund.cents;
    order.refunded_amount = formatCents(order.refunded_cents);
    order.status = order.refunded_cents >= order.amount_cents ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
    order.updated_at = now;
    this.saveToDisk();

    return { ok: true, order, refund: refundRecord, idempotent_replay: false };
  }

  private resolveWebhookHmacKey(providerId: PaymentProviderId): { key: string; isEphemeralSandbox: boolean } | null {
    const configured = this.getEffectiveNotifySecret(providerId);
    if (configured) return { key: configured, isEphemeralSandbox: false };
    const cfg = this.configs.get(providerId);
    if (cfg?.mode === 'SANDBOX') {
      // Ephemeral process-local sandbox key derived from provider + process pid/random so no static secret exists in source
      return { key: this.sandboxSigningKey(providerId), isEphemeralSandbox: true };
    }
    return null;
  }

  private sandboxSigningCache = new Map<PaymentProviderId, string>();
  private sandboxSigningKey(providerId: PaymentProviderId): string {
    if (!this.sandboxSigningCache.has(providerId)) {
      this.sandboxSigningCache.set(providerId, crypto.randomBytes(32).toString('hex'));
    }
    return this.sandboxSigningCache.get(providerId)!;
  }

  public createSandboxSignedWebhook(
    principal: Principal,
    providerId: PaymentProviderId,
    payload: { out_trade_no: string; trade_status?: string; nonce?: string; timestamp?: number; total_amount?: string; amount_cents?: number; currency?: string },
  ):
    | { ok: true; payload: Record<string, any>; signature: string }
    | { ok: false; status: number; code: string; message: string } {
    const cfg = this.configs.get(providerId);
    if (!cfg) {
      return { ok: false, status: 404, code: 'PAYMENT_PROVIDER_NOT_FOUND', message: `Unknown provider '${providerId}'.` };
    }
    if (cfg.mode !== 'SANDBOX') {
      return {
        ok: false,
        status: 403,
        code: 'SANDBOX_ONLY',
        message: 'Test webhook signature generation is disabled in LIVE mode.',
      };
    }
    if (!canExecutePayments(principal) && !canMutatePaymentConfig(principal)) {
      return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Unauthorized to sign sandbox webhooks.' };
    }

    const fullPayload = {
      out_trade_no: String(payload.out_trade_no || '').trim(),
      trade_status: String(payload.trade_status || 'TRADE_SUCCESS').trim(),
      nonce: payload.nonce || crypto.randomBytes(8).toString('hex'),
      timestamp: payload.timestamp || Math.floor(Date.now() / 1000),
      tenant_id: principal.tenant_id,
      ...(payload.total_amount !== undefined ? { total_amount: payload.total_amount } : {}),
      ...(payload.amount_cents !== undefined ? { amount_cents: payload.amount_cents } : {}),
      ...(payload.currency !== undefined ? { currency: payload.currency } : {}),
    };
    const keyInfo = this.resolveWebhookHmacKey(providerId)!;
    const signature = crypto
      .createHmac('sha256', keyInfo.key)
      .update(canonicalWebhookString(fullPayload))
      .digest('hex');

    return { ok: true, payload: fullPayload, signature };
  }

  public verifyAndProcessWebhook(
    providerId: PaymentProviderId,
    payload: Record<string, any>,
    signatureHeader?: string,
  ):
    | { ok: true; verified: true; order?: PaymentOrderRecord; status: string; idempotent?: boolean }
    | { ok: false; status: number; code: string; message: string } {
    const cfg = this.configs.get(providerId);
    if (!cfg) {
      return { ok: false, status: 404, code: 'PAYMENT_PROVIDER_NOT_FOUND', message: `Unknown provider '${providerId}'.` };
    }

    const keyInfo = this.resolveWebhookHmacKey(providerId);
    if (!keyInfo) {
      return {
        ok: false,
        status: 503,
        code: 'WEBHOOK_SECRET_NOT_CONFIGURED',
        message: `Notify secret '${cfg.env_notify_var}' is not configured for LIVE webhook verification.`,
      };
    }

    const providedSig = String(signatureHeader || payload?.signature || '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(providedSig)) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_WEBHOOK_SIGNATURE',
        message: 'Missing or malformed HMAC-SHA256 webhook signature.',
      };
    }

    const expectedHex = crypto
      .createHmac('sha256', keyInfo.key)
      .update(canonicalWebhookString(payload || {}))
      .digest('hex');

    const providedBuf = Buffer.from(providedSig, 'hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_WEBHOOK_SIGNATURE',
        message: 'Payment webhook HMAC-SHA256 signature verification failed.',
      };
    }

    if (payload?.timestamp !== undefined) {
      const tsSec = Number(payload.timestamp);
      const nowSec = Math.floor(Date.now() / 1000);
      if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > 300) {
        return {
          ok: false,
          status: 401,
          code: 'WEBHOOK_TIMESTAMP_EXPIRED',
          message: 'Webhook timestamp outside allowed 300s anti-replay window.',
        };
      }
    }

    const nonceKey = payload?.nonce ? `${providerId}:${String(payload.nonce)}` : null;
    if (nonceKey && this.processedWebhookNonces.has(nonceKey)) {
      return {
        ok: false,
        status: 409,
        code: 'WEBHOOK_REPLAY_DETECTED',
        message: 'Duplicate webhook nonce rejected by replay guard.',
      };
    }

    const outTradeNo = String(payload?.out_trade_no || '').trim();
    const tenantId = String(payload?.tenant_id || 'tenant_acme_corp').trim();
    if (!outTradeNo) {
      return { ok: false, status: 400, code: 'WEBHOOK_OUT_TRADE_NO_REQUIRED', message: 'out_trade_no is required.' };
    }
    const order = this.orders.get(`${tenantId}:${outTradeNo}`);
    if (!order) {
      return { ok: false, status: 404, code: 'WEBHOOK_ORDER_NOT_FOUND', message: `No order '${outTradeNo}' exists in tenant '${tenantId}'.` };
    }
    if (order.provider_id !== providerId) {
      return {
        ok: false,
        status: 409,
        code: 'WEBHOOK_PROVIDER_MISMATCH',
        message: `Order '${outTradeNo}' belongs to '${order.provider_id}', not '${providerId}'.`,
      };
    }

    const declaredCurrency = payload?.currency ? String(payload.currency).toUpperCase() : null;
    if (declaredCurrency && declaredCurrency !== order.currency.toUpperCase()) {
      return {
        ok: false,
        status: 409,
        code: 'WEBHOOK_CURRENCY_MISMATCH',
        message: `Webhook currency '${declaredCurrency}' does not match order currency '${order.currency}'.`,
      };
    }
    let declaredCents: number | null = null;
    if (payload?.amount_cents !== undefined) {
      declaredCents = Math.round(Number(payload.amount_cents));
    } else if (payload?.total_amount !== undefined) {
      declaredCents = Math.round(Number(payload.total_amount) * 100);
    }
    if (declaredCents !== null && (!Number.isFinite(declaredCents) || declaredCents !== order.amount_cents)) {
      return {
        ok: false,
        status: 409,
        code: 'WEBHOOK_AMOUNT_MISMATCH',
        message: `Webhook amount does not match order amount (${order.total_amount} ${order.currency}).`,
      };
    }

    const nextStatus = String(payload?.trade_status || 'TRADE_SUCCESS').toUpperCase();
    if (order.status === 'TRADE_CLOSED' && nextStatus === 'TRADE_SUCCESS') {
      return {
        ok: false,
        status: 409,
        code: 'WEBHOOK_ORDER_STATE_CONFLICT',
        message: 'A closed order cannot transition back to TRADE_SUCCESS.',
      };
    }
    const now = new Date().toISOString();
    let idempotent = false;
    order.notify_verified = true;
    if (nextStatus === 'TRADE_SUCCESS') {
      if (order.status === 'TRADE_SUCCESS') {
        idempotent = true;
      } else if (order.status === 'WAIT_BUYER_PAY') {
        order.status = 'TRADE_SUCCESS';
        order.paid_at = now;
      } else {
        return {
          ok: false,
          status: 409,
          code: 'WEBHOOK_ORDER_STATE_CONFLICT',
          message: `Cannot settle order in state '${order.status}'.`,
        };
      }
    } else if (nextStatus === 'TRADE_CLOSED') {
      if (order.status === 'WAIT_BUYER_PAY') {
        order.status = 'TRADE_CLOSED';
        order.closed_at = now;
      } else {
        idempotent = order.status === 'TRADE_CLOSED';
      }
    }
    order.updated_at = now;
    if (nonceKey) {
      this.processedWebhookNonces.add(nonceKey);
      if (this.processedWebhookNonces.size > 2000) {
        this.processedWebhookNonces.clear();
      }
    }
    this.saveToDisk();
    return { ok: true, verified: true, order, status: order.status, idempotent };
  }

  public reconcile(principal: Principal, providerId?: PaymentProviderId): PaymentReconciliationReport {
    const orders = this.listOrders(principal, providerId);
    let paidOrders = 0;
    let pendingOrders = 0;
    let refundedOrders = 0;
    let grossCents = 0;
    let refundedCents = 0;
    const discrepancies: PaymentReconciliationReport['discrepancies'] = [];

    for (const o of orders) {
      if (o.status === 'WAIT_BUYER_PAY') {
        pendingOrders++;
        discrepancies.push({
          out_trade_no: o.out_trade_no,
          issue: 'Order awaiting buyer payment / webhook settlement confirmation',
          severity: 'WARN',
        });
      } else if (o.status !== 'TRADE_CLOSED') {
        paidOrders++;
        grossCents += o.amount_cents;
        refundedCents += o.refunded_cents;
        if (o.refunded_cents > 0) refundedOrders++;
        if (!o.notify_verified) {
          discrepancies.push({
            out_trade_no: o.out_trade_no,
            issue: 'Paid order lacks verified gateway notify callback signature',
            severity: 'HIGH',
          });
        }
      }
    }

    const netCents = Math.max(0, grossCents - refundedCents);
    return {
      report_id: `rec_${crypto.randomBytes(5).toString('hex')}`,
      generated_at: new Date().toISOString(),
      provider_id: providerId || 'ALL',
      tenant_id: principal.tenant_id,
      total_orders: orders.length,
      paid_orders: paidOrders,
      pending_orders: pendingOrders,
      refunded_orders: refundedOrders,
      gross_volume_cents: grossCents,
      gross_volume: formatCents(grossCents),
      refunded_volume_cents: refundedCents,
      refunded_volume: formatCents(refundedCents),
      net_settlement_cents: netCents,
      net_settlement: formatCents(netCents),
      discrepancies,
      status: discrepancies.some((d) => d.severity === 'HIGH') ? 'DISCREPANCY_FOUND' : 'MATCHED',
    };
  }
}

export const globalPaymentGateway = new PaymentGatewayService();
