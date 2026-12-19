process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import { WechatMiniClient } from './wechatMini';

test('wechat mini access token is cached and subscribe messages send once per call', async () => {
  let tokenCalls = 0;
  let sendCalls = 0;
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const text = String(url);
    if (text.includes('/cgi-bin/token')) {
      tokenCalls++;
      return new Response(JSON.stringify({ access_token: 'token_1', expires_in: 7200 }), { status: 200 });
    }
    sendCalls++;
    assert.equal(String(init?.method), 'POST');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.touser, 'openid_12345');
    assert.equal(body.template_id, 'tmpl_1');
    return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', msgid: '42' }), { status: 200 });
  }) as typeof fetch;
  const client = new WechatMiniClient(
    { appId: 'app_1', appSecret: 'secret_1' },
    'https://api.weixin.qq.com',
    { fetchImpl },
  );
  const first = await client.sendSubscribeMessage({ openid: 'openid_12345', templateId: 'tmpl_1', page: 'pages/chat/index' });
  const second = await client.sendSubscribeMessage({ openid: 'openid_12345', templateId: 'tmpl_1' });
  assert.equal(first.msgid, '42');
  assert.equal(second.ok, true);
  assert.equal(tokenCalls, 1);
  assert.equal(sendCalls, 2);
});

test('wechat client rejects invalid openid before calling upstream', async () => {
  const fetchImpl = (async () => { throw new Error('should not be called'); }) as typeof fetch;
  const client = new WechatMiniClient({ appId: 'a', appSecret: 's' }, 'https://api.weixin.qq.com', { fetchImpl });
  await assert.rejects(client.sendSubscribeMessage({ openid: 'bad openid!', templateId: 'tmpl_1' }), /openid/i);
});
