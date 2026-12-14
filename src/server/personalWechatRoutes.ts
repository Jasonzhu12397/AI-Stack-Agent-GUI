import { Router, Request, Response } from 'express';
import { Principal } from '../contracts/types';
import { globalPersonalWechat } from '../domain/personalWechat';
import { globalAiGateway } from '../domain/aiGateway';

export const personalWechatRouter = Router();

function principalOf(req: Request): Principal {
  return (req as any).principal;
}

function error(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

personalWechatRouter.get('/personal-wechat', (req, res) => {
  res.json({ success: true, data: globalPersonalWechat.getState(principalOf(req)) });
});

personalWechatRouter.post('/personal-wechat/config', (req, res) => {
  const result = globalPersonalWechat.configure(principalOf(req), req.body || {});
  if (!result.ok) return error(res, result.status, result.code, result.message);
  res.json({ success: true, data: result.data });
});

personalWechatRouter.post('/personal-wechat/login/qr', async (req, res) => {
  const result = await globalPersonalWechat.startQrLogin();
  if (!result.ok) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message } });
  res.json({ success: true, message: result.message, data: result.data });
});

personalWechatRouter.get('/personal-wechat/login/status', async (req, res) => {
  const result = await globalPersonalWechat.pollQrLogin();
  if (!result.ok) return res.status(result.status).json({ success: false, error: { code: result.code, message: result.message }, data: result.data });
  res.json({ success: true, message: result.message, data: result.data });
});

personalWechatRouter.post('/personal-wechat/bridge/test', async (req, res) => {
  const result = await globalPersonalWechat.testBridge();
  res.status(result.ok ? 200 : 502).json({ success: result.ok, data: result });
});

personalWechatRouter.post('/personal-wechat/inbound', (req, res) => {
  const bridgeToken = String(req.header('X-Wechat-Bridge-Token') || req.header('Authorization')?.replace(/^Bearer\s+/i, '') || '');
  if (!globalPersonalWechat.verifyBridgeToken(bridgeToken)) {
    return error(res, 401, 'INVALID_BRIDGE_TOKEN', 'Personal WeChat bridge token is invalid.');
  }
  const result = globalPersonalWechat.ingest(req.body || {});
  if (!result.ok) return error(res, result.status, result.code || 'INBOUND_REJECTED', result.message || 'Inbound message rejected.');
  res.status(result.status).json({ success: true, data: result.data });
});

personalWechatRouter.post('/personal-wechat/run', async (req, res) => {
  const result = await globalPersonalWechat.processDue();
  res.json({ success: true, data: result });
});

personalWechatRouter.post('/personal-wechat/test', async (req, res) => {
  const result = globalPersonalWechat.createTestInbound(String(req.body?.text || ''), String(req.body?.contact_name || '内部测试联系人'));
  if (!result.ok) return error(res, result.status, result.code || 'TEST_INBOUND_REJECTED', result.message || 'Test inbound rejected.');
  const processed = await globalPersonalWechat.processDue();
  const state = globalPersonalWechat.getState(principalOf(req));
  res.json({ success: true, data: { inbound: result.data, processed, state } });
});

personalWechatRouter.post('/personal-wechat/messages/:id/send', async (req, res) => {
  const result = await globalPersonalWechat.sendReady(req.params.id);
  if (!result.ok) return res.status(502).json({ success: false, error: { code: result.code, message: result.message }, data: result.data });
  res.json({ success: true, message: result.message, data: result.data });
});

personalWechatRouter.get('/ai-gateway', (req, res) => {
  res.json({ success: true, data: globalAiGateway.getStatus(principalOf(req).tenant_id) });
});

personalWechatRouter.post('/ai-gateway/providers/:id', (req, res) => {
  const result = globalAiGateway.configure(principalOf(req), req.params.id, req.body || {});
  if (!result.ok) return error(res, result.status, result.code, result.message);
  res.json({ success: true, data: result.data });
});

personalWechatRouter.delete('/ai-gateway/providers/:id', (req, res) => {
  const result = globalAiGateway.remove(principalOf(req), req.params.id);
  if (!result.ok) return error(res, result.status, result.code, result.message);
  res.json({ success: true, data: result.data });
});

personalWechatRouter.post('/ai-gateway/test', async (req, res) => {
  const provider = String(req.body?.provider || '').trim();
  const result = await globalAiGateway.generate({
    tenantId: principalOf(req).tenant_id,
    provider: provider || undefined,
    messages: [
      { role: 'system', content: 'You are a connectivity probe. Reply with exactly: OK' },
      { role: 'user', content: 'Reply OK.' },
    ],
    max_tokens: 32,
    temperature: 0,
  });
  if (!result.ok) return res.status(502).json({ success: false, error: { code: result.code, message: result.message } });
  res.json({ success: true, data: result });
});

// Background auto-reply scheduler. It only runs when hosting and auto-reply are enabled.
const schedulerTimer = setInterval(() => {
  void globalPersonalWechat.processDue();
}, 15_000);
schedulerTimer.unref?.();
