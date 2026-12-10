import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { apiRouter } from './api';

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRouter);
  return app;
}

test('API /plugins returns registered connectors and status', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/plugins`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.data));
    assert.ok(body.data.length >= 6);

    const maps = body.data.find((p: any) => p.id === 'google_maps_platform');
    assert.ok(maps);
    assert.equal(maps.category, 'MAPS');

    const feishu = body.data.find((p: any) => p.id === 'feishu_lark_integration');
    assert.ok(feishu);
    assert.equal(feishu.provider, 'FEISHU');
  } finally {
    server.close();
  }
});

test('API /weather/query returns live weather data for cities', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/weather/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ city: 'Shanghai', units: 'metric' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.ok(body.data.city.includes('Shanghai'));
    assert.equal(body.data.country, 'CN');
    assert.ok(body.data.temperature > 0);
    assert.ok(body.data.forecast.length === 5);
  } finally {
    server.close();
  }
});

test('API /domestic/dispatch dispatches test notification with audit log', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const address = server.address() as any;
  const port = address.port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/domestic/dispatch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: 'feishu',
        message_type: 'card',
        title: 'CI/CD Pipeline Success',
        content: 'Worker image v2.4.0 passed zero-trust vulnerability check.',
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.data.platform, 'feishu');
    assert.ok(body.data.message_id.startsWith('msg_feishu'));
    assert.equal(body.data.signature_verified, true);
  } finally {
    server.close();
  }
});

test('API /plugins payment connectors, SSRF custom plugin blocking, and Vault secret masking', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    const pluginsRes = await fetch(`http://127.0.0.1:${port}/api/v1/plugins`);
    assert.equal(pluginsRes.status, 200);
    const pluginsBody = await pluginsRes.json();
    const ids = new Set(pluginsBody.data.map((p: any) => p.id));
    assert.ok(ids.has('alipay_connector'));
    assert.ok(ids.has('wechat_pay_connector'));
    assert.ok(ids.has('stripe_payment_connector'));

    // Private/SSRF URL blocked on /plugins/create
    const ssrfRes = await fetch(`http://127.0.0.1:${port}/api/v1/plugins/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Bad Local Hook',
        tool_id: 'bad_local_hook',
        endpoint: 'http://127.0.0.1:9000/hook',
      }),
    });
    assert.equal(ssrfRes.status, 400);

    // Valid custom plugin stores secret in Vault without returning plaintext secret
    const secret = 'sk_custom_vault_secret_778899';
    const createRes = await fetch(`http://127.0.0.1:${port}/api/v1/plugins/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_platform_admin' },
      body: JSON.stringify({
        name: 'Trusted HTTPS Webhook',
        endpoint: 'https://api.example.com/v1/hooks',
        api_key: secret,
        tool_id: 'trusted_hook_call',
      }),
    });
    assert.equal(createRes.status, 200);
    const createBody = await createRes.json();
    assert.equal(JSON.stringify(createBody).includes(secret), false);

    // Clean up custom test plugin
    await fetch(`http://127.0.0.1:${port}/api/v1/plugins/${createBody.data.id}`, {
      method: 'DELETE',
      headers: { 'X-Actor-ID': 'usr_platform_admin' },
    });
  } finally {
    server.close();
  }
});

test('API /payments/* lifecycle & /tools/alipay_refund_trade/test plan_hash enforcement', async () => {
  const app = createTestApp();
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    // 1. Gateways masked
    const gwRes = await fetch(`http://127.0.0.1:${port}/api/v1/payments/gateways`, {
      headers: { 'X-Actor-ID': 'usr_app_dev' },
    });
    assert.equal(gwRes.status, 200);
    const gwBody = await gwRes.json();
    assert.equal(gwBody.data.length, 3);

    // 2. RBAC: Approver & Revoked cannot create payment orders
    for (const actor of ['usr_security_approver', 'usr_devon_revoked']) {
      const deniedRes = await fetch(`http://127.0.0.1:${port}/api/v1/payments/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Actor-ID': actor },
        body: JSON.stringify({ provider_id: 'alipay', total_amount: '15.00', subject: 'Denied test' }),
      });
      assert.equal(deniedRes.status, 403);
    }

    // 3. Create unsettled order, verify sandbox HMAC webhook -> TRADE_SUCCESS
    const tradeNo = `API_PAY_${Date.now()}`;
    const createOrdRes = await fetch(`http://127.0.0.1:${port}/api/v1/payments/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_app_dev' },
      body: JSON.stringify({
        provider_id: 'alipay',
        out_trade_no: tradeNo,
        total_amount: '66.00',
        currency: 'CNY',
        subject: 'API integration order',
        auto_settle: false,
      }),
    });
    assert.equal(createOrdRes.status, 200);
    const createOrdBody = await createOrdRes.json();
    assert.equal(createOrdBody.data.status, 'WAIT_BUYER_PAY');

    const signRes = await fetch(`http://127.0.0.1:${port}/api/v1/payments/webhooks/alipay/sign-sandbox`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_app_dev' },
      body: JSON.stringify({ out_trade_no: tradeNo, trade_status: 'TRADE_SUCCESS' }),
    });
    assert.equal(signRes.status, 200);
    const signBody = await signRes.json();

    const notifyRes = await fetch(`http://127.0.0.1:${port}/api/v1/payments/webhooks/alipay/notify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Actor-ID': 'usr_app_dev',
        'x-payment-signature': signBody.data.signature,
      },
      body: JSON.stringify(signBody.data.payload),
    });
    assert.equal(notifyRes.status, 200);
    const notifyBody = await notifyRes.json();
    assert.equal(notifyBody.data.status, 'TRADE_SUCCESS');

    // 4. High-risk payment refund tool via /tools/:id/test enforces 428 -> confirmed_plan_hash
    const toolReqBody = {
      args: { out_trade_no: tradeNo, refund_amount: '16.00', out_refund_no: `REF_${tradeNo}_1`, reason: 'API test' },
    };
    const tool428Res = await fetch(`http://127.0.0.1:${port}/api/v1/tools/alipay_refund_trade/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_app_dev' },
      body: JSON.stringify(toolReqBody),
    });
    assert.equal(tool428Res.status, 428);
    const tool428Body = await tool428Res.json();
    assert.equal(tool428Body.error.code, 'CONFIRMATION_REQUIRED');
    assert.ok(tool428Body.error.details?.required_plan_hash);

    const toolOkRes = await fetch(`http://127.0.0.1:${port}/api/v1/tools/alipay_refund_trade/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_app_dev' },
      body: JSON.stringify({
        ...toolReqBody,
        confirmed_plan_hash: tool428Body.error.details.required_plan_hash,
      }),
    });
    assert.equal(toolOkRes.status, 200);
    const toolOkBody = await toolOkRes.json();
    assert.equal(toolOkBody.result.status, 'SUCCESS');

    // 5. Reconcile reflects settlement & refund
    const recRes = await fetch(`http://127.0.0.1:${port}/api/v1/payments/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Actor-ID': 'usr_app_dev' },
      body: JSON.stringify({}),
    });
    assert.equal(recRes.status, 200);
    const recBody = await recRes.json();
    assert.ok(recBody.data.refunded_volume_cents >= 1600);
  } finally {
    server.close();
  }
});
