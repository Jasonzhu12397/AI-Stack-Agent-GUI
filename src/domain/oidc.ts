import crypto from 'crypto';

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret?: string;
  redirectUri?: string;
  scopes?: string[];
}

export interface OidcClaims {
  sub: string;
  iss: string;
  aud: string | string[];
  exp: number;
  iat?: number;
  nonce?: string;
  email?: string;
  name?: string;
  preferred_username?: string;
  tenant?: string;
  roles?: string[];
  [key: string]: any;
}

interface DiscoveryDocument {
  issuer: string;
  authorization_endpoint?: string;
  token_endpoint: string;
  jwks_uri: string;
}

interface Jwk {
  kty: string;
  kid?: string;
  n?: string;
  e?: string;
  alg?: string;
  use?: string;
}

function base64UrlDecode(value: string): Buffer {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized + '='.repeat((4 - (normalized.length % 4)) % 4), 'base64');
}

function parseJwt(token: string): { header: any; payload: any; signingInput: string; signature: Buffer } {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('OIDC_ID_TOKEN_MALFORMED');
  const header = JSON.parse(base64UrlDecode(parts[0]).toString('utf8'));
  const payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
  return {
    header,
    payload,
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: base64UrlDecode(parts[2]),
  };
}

export class OidcError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 401) {
    super(message);
    this.name = 'OidcError';
  }
}

export class OidcClient {
  private discovery: DiscoveryDocument | null = null;
  private jwks: { keys: Jwk[]; fetched_at: number } | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly config: OidcConfig, options: { fetchImpl?: typeof fetch; now?: () => number } = {}) {
    this.fetchImpl = options.fetchImpl || fetch;
    this.now = options.now || (() => Date.now());
  }

  public static fromEnv(options: { fetchImpl?: typeof fetch; now?: () => number } = {}): OidcClient | null {
    const issuer = String(process.env.OIDC_ISSUER || '').trim().replace(/\/+$/, '');
    const clientId = String(process.env.OIDC_CLIENT_ID || '').trim();
    if (!issuer || !clientId) return null;
    return new OidcClient({
      issuer,
      clientId,
      clientSecret: String(process.env.OIDC_CLIENT_SECRET || '').trim() || undefined,
      redirectUri: String(process.env.OIDC_REDIRECT_URI || '').trim() || undefined,
      scopes: String(process.env.OIDC_SCOPES || 'openid profile email').split(/\s+/).filter(Boolean),
    }, options);
  }

  public async discover(): Promise<DiscoveryDocument> {
    if (this.discovery) return this.discovery;
    const url = `${this.config.issuer}/.well-known/openid-configuration`;
    const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new OidcError('OIDC_DISCOVERY_FAILED', `Discovery endpoint returned ${response.status}.`, 502);
    const doc = await response.json() as DiscoveryDocument;
    if (!doc?.issuer || !doc?.token_endpoint || !doc?.jwks_uri) {
      throw new OidcError('OIDC_DISCOVERY_INVALID', 'Discovery document is missing issuer/token_endpoint/jwks_uri.', 502);
    }
    if (doc.issuer.replace(/\/+$/, '') !== this.config.issuer) {
      throw new OidcError('OIDC_ISSUER_MISMATCH', 'Discovery issuer does not match OIDC_ISSUER.', 502);
    }
    this.discovery = doc;
    return doc;
  }

  public async exchangeCode(code: string, nonce?: string, redirectUri?: string): Promise<{ claims: OidcClaims; tokens: any }> {
    if (!code) throw new OidcError('OIDC_CODE_REQUIRED', 'Authorization code is required.', 400);
    if (!this.config.clientSecret) {
      throw new OidcError('OIDC_NOT_CONFIGURED', 'OIDC_CLIENT_SECRET is required for code exchange.', 503);
    }
    const discovery = await this.discover();
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      redirect_uri: redirectUri || this.config.redirectUri || '',
    });
    const response = await this.fetchImpl(discovery.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    const tokens = await response.json().catch(() => ({}));
    if (!response.ok || !tokens?.id_token) {
      throw new OidcError(
        'OIDC_CODE_EXCHANGE_FAILED',
        String((tokens as any)?.error_description || (tokens as any)?.error || `Token endpoint returned ${response.status}.`),
        401,
      );
    }
    const claims = await this.verifyIdToken(String(tokens.id_token), nonce);
    return { claims, tokens };
  }

  public async verifyIdToken(idToken: string, expectedNonce?: string): Promise<OidcClaims> {
    const parsed = parseJwt(idToken);
    if (parsed.header.alg !== 'RS256') {
      throw new OidcError('OIDC_ALG_UNSUPPORTED', 'Only RS256 ID tokens are accepted.');
    }
    const discovery = await this.discover();
    const keys = await this.getJwks(discovery.jwks_uri);
    const candidates = keys.filter(key => !parsed.header.kid || key.kid === parsed.header.kid);
    let verified = false;
    for (const jwk of candidates) {
      try {
        const publicKey = crypto.createPublicKey({ key: jwk as any, format: 'jwk' });
        verified = crypto.verify('RSA-SHA256', Buffer.from(parsed.signingInput), publicKey, parsed.signature);
        if (verified) break;
      } catch {
        // Try the next key; a malformed key must not abort the whole JWKS set.
      }
    }
    if (!verified) throw new OidcError('OIDC_SIGNATURE_INVALID', 'ID token signature verification failed.');

    const claims = parsed.payload as OidcClaims;
    if (String(claims.iss || '').replace(/\/+$/, '') !== this.config.issuer) {
      throw new OidcError('OIDC_ISSUER_MISMATCH', 'ID token issuer mismatch.');
    }
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(this.config.clientId)) {
      throw new OidcError('OIDC_AUDIENCE_MISMATCH', 'ID token audience mismatch.');
    }
    const nowSeconds = Math.floor(this.now() / 1000);
    if (!Number.isFinite(claims.exp) || claims.exp <= nowSeconds) {
      throw new OidcError('OIDC_TOKEN_EXPIRED', 'ID token is expired.');
    }
    if (claims.iat !== undefined && claims.iat > nowSeconds + 300) {
      throw new OidcError('OIDC_TOKEN_FROM_FUTURE', 'ID token issued-at is in the future.');
    }
    if (expectedNonce && claims.nonce !== expectedNonce) {
      throw new OidcError('OIDC_NONCE_MISMATCH', 'ID token nonce mismatch.');
    }
    if (!claims.sub) throw new OidcError('OIDC_SUB_MISSING', 'ID token has no subject.');
    return claims;
  }

  private async getJwks(jwksUri: string): Promise<Jwk[]> {
    if (this.jwks && this.now() - this.jwks.fetched_at < 5 * 60_000) return this.jwks.keys;
    const response = await this.fetchImpl(jwksUri, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new OidcError('OIDC_JWKS_FETCH_FAILED', `JWKS endpoint returned ${response.status}.`, 502);
    const doc = await response.json() as { keys?: Jwk[] };
    if (!Array.isArray(doc?.keys) || doc.keys.length === 0) {
      throw new OidcError('OIDC_JWKS_INVALID', 'JWKS document contains no keys.', 502);
    }
    this.jwks = { keys: doc.keys, fetched_at: this.now() };
    return doc.keys;
  }
}
