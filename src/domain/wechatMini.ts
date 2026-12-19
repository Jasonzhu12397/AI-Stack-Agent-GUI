export interface WechatMiniConfig {
  appId: string;
  appSecret: string;
}

export class WechatMiniError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 502) {
    super(message);
    this.name = 'WechatMiniError';
  }
}

/**
 * WeChat mini program server API client. Access tokens are cached for their
 * documented lifetime minus a safety window; concurrent sends share one token
 * request instead of stampeding the WeChat token endpoint.
 */
export class WechatMiniClient {
  private token: { value: string; expires_at: number } | null = null;
  private tokenPromise: Promise<string> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(
    private readonly config: WechatMiniConfig,
    private readonly endpoint = 'https://api.weixin.qq.com',
    options: { fetchImpl?: typeof fetch; now?: () => number } = {},
  ) {
    this.fetchImpl = options.fetchImpl || fetch;
    this.now = options.now || (() => Date.now());
  }

  public static fromEnv(options: { fetchImpl?: typeof fetch; now?: () => number } = {}): WechatMiniClient | null {
    const appId = String(process.env.WECHAT_MINI_APP_ID || '').trim();
    const appSecret = String(process.env.WECHAT_MINI_APP_SECRET || '').trim();
    if (!appId || !appSecret) return null;
    return new WechatMiniClient({ appId, appSecret }, undefined, options);
  }

  public async getAccessToken(): Promise<string> {
    if (this.token && this.token.expires_at > this.now()) return this.token.value;
    if (this.tokenPromise) return this.tokenPromise;
    this.tokenPromise = (async () => {
      const url = `${this.endpoint}/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(this.config.appId)}&secret=${encodeURIComponent(this.config.appSecret)}`;
      const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
      const payload: any = await response.json().catch(() => ({}));
      if (!response.ok || payload?.errcode || !payload?.access_token) {
        throw new WechatMiniError(
          'WECHAT_ACCESS_TOKEN_FAILED',
          String(payload?.errmsg || `WeChat token endpoint returned ${response.status}.`),
          502,
        );
      }
      const expiresIn = Math.max(60, Number(payload.expires_in || 7200));
      this.token = { value: String(payload.access_token), expires_at: this.now() + (expiresIn - 120) * 1000 };
      return this.token.value;
    })().finally(() => { this.tokenPromise = null; });
    return this.tokenPromise;
  }

  public async sendSubscribeMessage(input: {
    openid: string;
    templateId: string;
    page?: string;
    data?: Record<string, { value: string }>;
    miniprogramState?: 'developer' | 'trial' | 'formal';
    lang?: 'zh_CN' | 'en_US';
  }): Promise<{ ok: true; msgid?: string }> {
    const openid = String(input.openid || '').trim();
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(openid)) {
      throw new WechatMiniError('WECHAT_OPENID_INVALID', 'openid format is invalid.', 400);
    }
    const templateId = String(input.templateId || '').trim();
    if (!templateId || templateId.length > 128) {
      throw new WechatMiniError('WECHAT_TEMPLATE_ID_INVALID', 'template_id is required and must be <=128 chars.', 400);
    }
    const accessToken = await this.getAccessToken();
    const response = await this.fetchImpl(`${this.endpoint}/cgi-bin/message/subscribe/send?access_token=${encodeURIComponent(accessToken)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        touser: openid,
        template_id: templateId,
        page: input.page || undefined,
        data: input.data || {},
        miniprogram_state: input.miniprogramState || 'formal',
        lang: input.lang || 'zh_CN',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const payload: any = await response.json().catch(() => ({}));
    if (!response.ok || (payload?.errcode && payload.errcode !== 0)) {
      const code = payload?.errcode === 43101
        ? 'WECHAT_SUBSCRIBE_NOT_AUTHORIZED'
        : 'WECHAT_SUBSCRIBE_SEND_FAILED';
      throw new WechatMiniError(code, String(payload?.errmsg || `WeChat send endpoint returned ${response.status}.`), 502);
    }
    return { ok: true, msgid: payload?.msgid ? String(payload.msgid) : undefined };
  }
}
