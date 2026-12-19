import test from 'node:test';
import assert from 'node:assert/strict';
import { PaymentGatewayService, parseMonetaryAmountToCents } from './paymentGateway';
import { Principal } from '../contracts/types';

const TEST_AUTH_CTX = {
  authenticated_at: '2026-12-01T00:00:00.000Z',
  auth_method: 'LOCAL_DEV_IDENTITY' as const,
  ip_address: '127.0.0.1',
  session_id: 'sess_pay_test',
};

const ADMIN: Principal = {
  actor_id: 'usr_platform_admin',
  actor_name: 'Elena Rostova',
  actor_type: 'USER',
  role: 'PLATFORM_ADMIN',
  tenant_id: 'tenant_acme_corp',
  tenant_name: 'Acme',
  project_ids: ['proj_infra_ops', 'proj_ai_analytics'],
  active_project_id: 'proj_ai_analytics',
  grants: ['*'],
  auth_context: TEST_AUTH_CTX,
};

const APP_DEV: Principal = {
  actor_id: 'usr_app_dev',
  actor_name: 'Alex Chen',
  actor_type: 'USER',
  role: 'APP_DEVELOPER',
  tenant_id: 'tenant_acme_corp',
  tenant_name: 'Acme',
  project_ids: ['proj_infra_ops', 'proj_ai_analytics'],
  active_project_id: 'proj_ai_analytics',
  grants: ['PAYMENT_READ', 'PAYMENT_EXECUTE', 'EXECUTE_PLUGIN_TOOL'],
  auth_context: TEST_AUTH_CTX,
};

const AUDITOR: Principal = {
  actor_id: 'usr_auditor',
  actor_name: 'Clara Vance',
  actor_type: 'USER',
  role: 'AUDITOR',
  tenant_id: 'tenant_acme_corp',
  tenant_name: 'Acme',
  project_ids: ['proj_ai_analytics'],
  active_project_id: 'proj_ai_analytics',
  grants: ['AUDIT_READ', 'PAYMENT_READ'],
  auth_context: TEST_AUTH_CTX,
};

const APPROVER: Principal = {
  actor_id: 'usr_security_approver',
  actor_name: 'Marcus Vance',
  actor_type: 'USER',
  role: 'APPROVER',
  tenant_id: 'tenant_acme_corp',
  tenant_name: 'Acme',
  project_ids: ['proj_ai_analytics'],
  active_project_id: 'proj_ai_analytics',
  grants: ['APPROVE_HIGH_RISK', 'PAYMENT_EXECUTE'],
  auth_context: TEST_AUTH_CTX,
};

const REVOKED: Principal = {
  actor_id: 'usr_devon_revoked',
  actor_name: 'Devon Lee',
  actor_type: 'USER',
  role: 'OPERATOR',
  tenant_id: 'tenant_acme_corp',
  tenant_name: 'Acme',
  project_ids: ['proj_ai_analytics'],
  active_project_id: 'proj_ai_analytics',
  grants: [],
  auth_context: TEST_AUTH_CTX,
};

test('parseMonetaryAmountToCents validates precision, zero/negative, and upper bounds', () => {
  const ok1 = parseMonetaryAmountToCents('128.50');
  assert.equal(ok1.ok, true);
  if (ok1.ok) {
    assert.equal(ok1.cents, 12850);
    assert.equal(ok1.formatted, '128.50');
  }

  assert.equal(parseMonetaryAmountToCents('0').ok, false);
  assert.equal(parseMonetaryAmountToCents('0.00').ok, false);
  assert.equal(parseMonetaryAmountToCents('-10.00').ok, false);
  assert.equal(parseMonetaryAmountToCents('1.234').ok, false);
  assert.equal(parseMonetaryAmountToCents('1000001').ok, false);
});

test('PaymentGatewayService masks Vault secrets and blocks SSRF/HTTP endpoints', () => {
  const svc = new PaymentGatewayService();

  // App developer cannot configure merchant secrets
  const devCfg = svc.configureGateway(APP_DEV, 'alipay', { app_id: 'evil_app' });
  assert.equal(devCfg.ok, false);
  if (!devCfg.ok) assert.equal(devCfg.status, 403);

  // SSRF / non-HTTPS blocked
  for (const badUrl of [
    'http://openapi.alipay.com/gateway.do',
    'https://127.0.0.1/gateway',
    'https://169.254.169.254/latest',
    'https://192.168.1.10/pay',
  ]) {
    const res = svc.configureGateway(ADMIN, 'alipay', { endpoint_url: badUrl });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'INVALID_GATEWAY_URL');
  }

  const secretVal = 'rsa_private_vault_super_secret_9911';
  const notifyVal = 'whsec_notify_super_secret_8822';
  const okCfg = svc.configureGateway(ADMIN, 'alipay', {
    endpoint_url: 'https://openapi.alipay.com/gateway.do',
    api_secret: secretVal,
    notify_secret: notifyVal,
  });
  assert.equal(okCfg.ok, true);
  if (okCfg.ok) {
    assert.equal(okCfg.gateway.has_secret, true);
    assert.equal(okCfg.gateway.has_notify_secret, true);
    assert.ok(okCfg.gateway.secret_masked?.includes('***'));
  }

  const serialized = JSON.stringify(svc.listGateways());
  assert.equal(serialized.includes(secretVal), false);
  assert.equal(serialized.includes(notifyVal), false);
});

test('PaymentGatewayService enforces RBAC, idempotency, and LIVE mode credentials + plan_hash', () => {
  const svc = new PaymentGatewayService();

  // RBAC blocks AUDITOR, APPROVER, REVOKED
  for (const denied of [AUDITOR, APPROVER, REVOKED]) {
    const res = svc.createOrder(denied, {
      provider_id: 'alipay',
      total_amount: '10.00',
      subject: 'Unauthorized order',
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 403);
  }

  // Idempotent replay vs 409 conflict
  const first = svc.createOrder(APP_DEV, {
    provider_id: 'stripe',
    out_trade_no: 'ORD_IDEM_001',
    idempotency_key: 'idem_key_001',
    total_amount: '49.90',
    currency: 'USD',
    subject: 'Compute credits',
  });
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error('expected first order ok');
  assert.equal(first.idempotent_replay, false);

  const replayByTradeNo = svc.createOrder(APP_DEV, {
    provider_id: 'stripe',
    out_trade_no: 'ORD_IDEM_001',
    total_amount: '49.90',
    currency: 'USD',
    subject: 'Compute credits',
  });
  assert.equal(replayByTradeNo.ok, true);
  if (replayByTradeNo.ok) assert.equal(replayByTradeNo.idempotent_replay, true);

  const conflictByIdemKey = svc.createOrder(APP_DEV, {
    provider_id: 'stripe',
    out_trade_no: 'ORD_IDEM_002',
    idempotency_key: 'idem_key_001',
    total_amount: '99.90',
    currency: 'USD',
    subject: 'Compute credits changed amount',
  });
  assert.equal(conflictByIdemKey.ok, false);
  if (!conflictByIdemKey.ok) {
    assert.equal(conflictByIdemKey.status, 409);
    assert.equal(conflictByIdemKey.code, 'IDEMPOTENCY_CONFLICT');
  }

  // LIVE mode requires merchant credentials & plan_hash
  svc.configureGateway(ADMIN, 'wechat_pay', { mode: 'LIVE' });
  const noCreds = svc.createOrder(APP_DEV, {
    provider_id: 'wechat_pay',
    out_trade_no: 'WXP_LIVE_001',
    total_amount: '88.00',
    subject: 'Live check without secret',
  });
  assert.equal(noCreds.ok, false);
  if (!noCreds.ok) assert.equal(noCreds.code, 'PAYMENT_CREDENTIALS_NOT_CONFIGURED');

  svc.configureGateway(ADMIN, 'wechat_pay', { api_secret: 'wxv3_live_merchant_secret_xyz' });
  const liveNoHash = svc.createOrder(APP_DEV, {
    provider_id: 'wechat_pay',
    out_trade_no: 'WXP_LIVE_001',
    total_amount: '88.00',
    subject: 'Live check',
  });
  assert.equal(liveNoHash.ok, false);
  if (!liveNoHash.ok) {
    assert.equal(liveNoHash.status, 428);
    assert.equal(liveNoHash.code, 'CONFIRMATION_REQUIRED');
    assert.ok(liveNoHash.required_plan_hash);

    const liveConfirmed = svc.createOrder(APP_DEV, {
      provider_id: 'wechat_pay',
      out_trade_no: 'WXP_LIVE_001',
      total_amount: '88.00',
      subject: 'Live check',
      confirmed_plan_hash: liveNoHash.required_plan_hash,
    });
    assert.equal(liveConfirmed.ok, true);
    if (liveConfirmed.ok) assert.equal(liveConfirmed.order.status, 'WAIT_BUYER_PAY');
  }
});

test('PaymentGatewayService enforces plan_hash bounded multi-partial refunds, webhook anti-replay, and reconciliation', () => {
  const svc = new PaymentGatewayService();

  // Create unsettled order
  const created = svc.createOrder(APP_DEV, {
    provider_id: 'alipay',
    out_trade_no: 'ORD_WH_001',
    total_amount: '100.00',
    currency: 'CNY',
    subject: 'Cluster GPU quota',
    auto_settle: false,
  });
  assert.equal(created.ok, true);
  if (!created.ok) throw new Error('expected created');
  assert.equal(created.order.status, 'WAIT_BUYER_PAY');

  // Cannot refund unpaid order
  const unpaidRefund = svc.refundOrder(APP_DEV, {
    out_trade_no: 'ORD_WH_001',
    refund_amount: '10.00',
  });
  assert.equal(unpaidRefund.ok, false);
  if (!unpaidRefund.ok) assert.equal(unpaidRefund.code, 'ORDER_NOT_PAID');

  // Sign & verify sandbox webhook
  const signed = svc.createSandboxSignedWebhook(APP_DEV, 'alipay', {
    out_trade_no: 'ORD_WH_001',
    trade_status: 'TRADE_SUCCESS',
  });
  assert.equal(signed.ok, true);
  if (!signed.ok) throw new Error('expected signed');

  // Tampered signature rejected
  const tamperedRes = svc.verifyAndProcessWebhook('alipay', signed.payload, '0'.repeat(64));
  assert.equal(tamperedRes.ok, false);
  if (!tamperedRes.ok) {
    assert.equal(tamperedRes.status, 401);
    assert.equal(tamperedRes.code, 'INVALID_WEBHOOK_SIGNATURE');
  }

  // Expired timestamp rejected
  const expiredSigned = svc.createSandboxSignedWebhook(APP_DEV, 'alipay', {
    out_trade_no: 'ORD_WH_001',
    timestamp: Math.floor(Date.now() / 1000) - 600,
  });
  assert.equal(expiredSigned.ok, true);
  if (expiredSigned.ok) {
    const expiredVerify = svc.verifyAndProcessWebhook('alipay', expiredSigned.payload, expiredSigned.signature);
    assert.equal(expiredVerify.ok, false);
    if (!expiredVerify.ok) assert.equal(expiredVerify.code, 'WEBHOOK_TIMESTAMP_EXPIRED');
  }

  // Valid signature settles order
  const verified = svc.verifyAndProcessWebhook('alipay', signed.payload, signed.signature);
  assert.equal(verified.ok, true);
  if (verified.ok) assert.equal(verified.status, 'TRADE_SUCCESS');

  // Replaying same nonce rejected with 409
  const replayWh = svc.verifyAndProcessWebhook('alipay', signed.payload, signed.signature);
  assert.equal(replayWh.ok, false);
  if (!replayWh.ok) {
    assert.equal(replayWh.status, 409);
    assert.equal(replayWh.code, 'WEBHOOK_REPLAY_DETECTED');
  }

  // Partial refund 1: requires plan_hash
  const r1Unconfirmed = svc.refundOrder(APP_DEV, {
    out_trade_no: 'ORD_WH_001',
    refund_amount: '40.00',
    out_refund_no: 'REF_PART_1',
  });
  assert.equal(r1Unconfirmed.ok, false);
  if (r1Unconfirmed.ok) throw new Error('expected 428');
  assert.equal(r1Unconfirmed.status, 428);

  // Mismatched hash rejected
  const r1WrongHash = svc.refundOrder(APP_DEV, {
    out_trade_no: 'ORD_WH_001',
    refund_amount: '40.00',
    out_refund_no: 'REF_PART_1',
    confirmed_plan_hash: 'deadbeef00001111',
  });
  assert.equal(r1WrongHash.ok, false);
  if (!r1WrongHash.ok) assert.equal(r1WrongHash.status, 428);

  // Confirm Partial refund 1 (40.00)
  const r1Confirmed = svc.refundOrder(APP_DEV, {
    out_trade_no: 'ORD_WH_001',
    refund_amount: '40.00',
    out_refund_no: 'REF_PART_1',
    confirmed_plan_hash: r1Unconfirmed.required_plan_hash,
  });
  assert.equal(r1Confirmed.ok, true);
  if (!r1Confirmed.ok) throw new Error('expected r1 ok');
  assert.equal(r1Confirmed.order.status, 'PARTIALLY_REFUNDED');
  assert.equal(r1Confirmed.order.refunded_amount, '40.00');

  // Idempotent refund replay vs conflict
  const r1Replay = svc.refundOrder(APP_DEV, {
    out_trade_no: 'ORD_WH_001',
    refund_amount: '40.00',
    out_refund_no: 'REF_PART_1',
  });
  assert.equal(r1Replay.ok, true);
  if (r1Replay.ok) assert.equal(r1Replay.idempotent_replay, true);

  const r1Conflict = svc.refundOrder(APP_DEV, {
    out_trade_no: 'ORD_WH_001',
    refund_amount: '30.00',
    out_refund_no: 'REF_PART_1',
  });
  assert.equal(r1Conflict.ok, false);
  if (!r1Conflict.ok) assert.equal(r1Conflict.status, 409);

  // Exceeding remaining refundable balance rejected
  const overHash = svc.computeRefundPlanHash({
    out_trade_no: 'ORD_WH_001',
    refund_amount: '60.01',
    out_refund_no: 'REF_OVER',
  });
  const overRefund = svc.refundOrder(APP_DEV, {
    out_trade_no: 'ORD_WH_001',
    refund_amount: '60.01',
    out_refund_no: 'REF_OVER',
    confirmed_plan_hash: overHash,
  });
  assert.equal(overRefund.ok, false);
  if (!overRefund.ok) assert.equal(overRefund.code, 'REFUND_EXCEEDS_PAID_AMOUNT');

  // Partial refund 2 settles full refund (60.00 -> total 100.00)
  const r2Hash = svc.computeRefundPlanHash({
    out_trade_no: 'ORD_WH_001',
    refund_amount: '60.00',
    out_refund_no: 'REF_PART_2',
  });
  const r2 = svc.refundOrder(APP_DEV, {
    out_trade_no: 'ORD_WH_001',
    refund_amount: '60.00',
    out_refund_no: 'REF_PART_2',
    confirmed_plan_hash: r2Hash,
  });
  assert.equal(r2.ok, true);
  if (r2.ok) {
    assert.equal(r2.order.status, 'REFUNDED');
    assert.equal(r2.order.refunded_amount, '100.00');
  }

  // Reconciliation ledger accuracy (includes seeded 128.50 paid + 100.00 refunded + 50.00 pending)
  const rec = svc.reconcile(APP_DEV);
  assert.equal(rec.gross_volume_cents, 12850 + 10000);
  assert.equal(rec.refunded_volume_cents, 10000);
  assert.equal(rec.net_settlement_cents, 12850);
  assert.equal(rec.pending_orders, 1);
  assert.equal(rec.status, 'MATCHED');
});

test('payment webhook validates provider, amount, order existence and settlement idempotency', () => {
  const svc = new PaymentGatewayService();
  const order = svc.createOrder(APP_DEV, {
    provider_id: 'alipay',
    out_trade_no: 'ORD_WH_STRICT_001',
    total_amount: '88.00',
    currency: 'CNY',
    subject: 'Strict webhook test',
    auto_settle: false,
  });
  assert.equal(order.ok, true);

  const unknown = svc.createSandboxSignedWebhook(APP_DEV, 'alipay', {
    out_trade_no: 'ORD_DOES_NOT_EXIST',
    trade_status: 'TRADE_SUCCESS',
  });
  assert.equal(unknown.ok, true);
  if (unknown.ok) {
    const res = svc.verifyAndProcessWebhook('alipay', unknown.payload, unknown.signature);
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'WEBHOOK_ORDER_NOT_FOUND');
  }

  const wrongAmount = svc.createSandboxSignedWebhook(APP_DEV, 'alipay', {
    out_trade_no: 'ORD_WH_STRICT_001',
    trade_status: 'TRADE_SUCCESS',
    total_amount: '87.99',
  });
  assert.equal(wrongAmount.ok, true);
  if (wrongAmount.ok) {
    const res = svc.verifyAndProcessWebhook('alipay', wrongAmount.payload, wrongAmount.signature);
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'WEBHOOK_AMOUNT_MISMATCH');
  }

  const wrongProvider = svc.createSandboxSignedWebhook(APP_DEV, 'wechat_pay', {
    out_trade_no: 'ORD_WH_STRICT_001',
    trade_status: 'TRADE_SUCCESS',
  });
  assert.equal(wrongProvider.ok, true);
  if (wrongProvider.ok) {
    const res = svc.verifyAndProcessWebhook('wechat_pay', wrongProvider.payload, wrongProvider.signature);
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'WEBHOOK_PROVIDER_MISMATCH');
  }

  const first = svc.createSandboxSignedWebhook(APP_DEV, 'alipay', {
    out_trade_no: 'ORD_WH_STRICT_001',
    trade_status: 'TRADE_SUCCESS',
    total_amount: '88.00',
    currency: 'CNY',
  });
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error('expected signed');
  const settled = svc.verifyAndProcessWebhook('alipay', first.payload, first.signature);
  assert.equal(settled.ok, true);
  if (settled.ok) {
    assert.equal(settled.status, 'TRADE_SUCCESS');
    assert.equal(settled.idempotent, false);
  }
  const paidAt = settled.ok ? settled.order?.paid_at : undefined;

  const second = svc.createSandboxSignedWebhook(APP_DEV, 'alipay', {
    out_trade_no: 'ORD_WH_STRICT_001',
    trade_status: 'TRADE_SUCCESS',
    total_amount: '88.00',
  });
  assert.equal(second.ok, true);
  if (second.ok) {
    const res = svc.verifyAndProcessWebhook('alipay', second.payload, second.signature);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.idempotent, true);
      assert.equal(res.order?.paid_at, paidAt);
    }
  }
});
