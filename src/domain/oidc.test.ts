process.env.NODE_ENV = 'test';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { OidcClient } from './oidc';

function b64url(value: Buffer | string): string {
  return Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

test('OIDC verifies real RS256 signatures against discovery + JWKS', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const app = express();
  app.use(express.json());
  let issuer = '';
  app.get('/.well-known/openid-configuration', (_req, res) => {
    res.json({ issuer, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
  });
  app.get('/jwks', (_req, res) => res.json({ keys: [jwk] }));
  app.post('/token', (_req, res) => {
    res.json({
      id_token: sign({ sub: 'usr_oidc', iss: issuer, aud: 'client_1', exp: Math.floor(Date.now() / 1000) + 300, nonce: 'n-1', name: 'OIDC User' }),
      access_token: 'opaque',
    });
  });
  const server = app.listen(0);
  const port = (server.address() as any).port;
  issuer = `http://127.0.0.1:${port}`;

  function sign(payload: Record<string, any>): string {
    const header = b64url(JSON.stringify({ alg: 'RS256', kid: 'test-key', typ: 'JWT' }));
    const body = b64url(JSON.stringify(payload));
    const input = `${header}.${body}`;
    const signature = crypto.sign('RSA-SHA256', Buffer.from(input), privateKey);
    return `${input}.${b64url(signature)}`;
  }

  try {
    const verifier = new OidcClient({ issuer, clientId: 'client_1', clientSecret: 'secret_1' });
    const valid = sign({ sub: 'usr_oidc', iss: issuer, aud: 'client_1', exp: Math.floor(Date.now() / 1000) + 300, nonce: 'n-1' });
    const claims = await verifier.verifyIdToken(valid, 'n-1');
    assert.equal(claims.sub, 'usr_oidc');

    await assert.rejects(
      verifier.verifyIdToken(sign({ sub: 'usr_oidc', iss: issuer, aud: 'client_2', exp: Math.floor(Date.now() / 1000) + 300 })),
      /audience/i,
    );
    await assert.rejects(
      verifier.verifyIdToken(sign({ sub: 'usr_oidc', iss: issuer, aud: 'client_1', exp: Math.floor(Date.now() / 1000) - 10 })),
      /expired/i,
    );
    await assert.rejects(verifier.verifyIdToken(`${valid.slice(0, -4)}AAAA`), /signature/i);

    const exchanged = await verifier.exchangeCode('code_1', 'n-1');
    assert.equal(exchanged.claims.sub, 'usr_oidc');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
