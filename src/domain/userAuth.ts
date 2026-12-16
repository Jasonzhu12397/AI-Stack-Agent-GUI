import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Principal, UserMember, UserRole } from '../contracts/types';
import { DEFAULT_ROLE_GRANTS } from './identity';
import { safeExternalFetch, validateExternalHttpsUrl } from './pluginOAuth';

export interface RegisteredUserAccount {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  oauth_provider?: string;
  oauth_subject?: string;
  password_hash?: string;
  role: UserRole;
  tenant_id: string;
  project_ids: string[];
  status: 'ACTIVE' | 'REVOKED';
  email_verified: boolean;
  phone_verified: boolean;
  created_at: string;
  last_login_at?: string;
}

export interface PublicUserAccount {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  oauth_provider?: string;
  role: UserRole;
  tenant_id: string;
  project_ids: string[];
  status: 'ACTIVE' | 'REVOKED';
  email_verified: boolean;
  phone_verified: boolean;
  created_at: string;
  last_login_at?: string;
}

interface PendingOtpRecord {
  identifier: string;
  channel: 'email' | 'phone';
  salt: string;
  code_digest: string;
  created_at: number;
  expires_at: number;
  attempts: number;
}

interface ActiveSessionRecord {
  token: string;
  actor_id: string;
  tenant_id: string;
  created_at: number;
  expires_at: number;
}

interface LoginAttemptRecord {
  failures: number;
  locked_until: number;
}

interface PendingOAuthExchangeRecord {
  code: string;
  token: string;
  expires_at_session: string;
  user: PublicUserAccount;
  principal: Principal;
  expires_at: number;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw: string): string | null {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean || clean.length > 254 || !EMAIL_REGEX.test(clean)) return null;
  return clean;
}

export function normalizePhone(raw: string): string | null {
  const stripped = String(raw || '').trim().replace(/[\s\-()]/g, '');
  if (!stripped) return null;
  // Mainland China 11-digit mobile number -> normalize to +86XXXXXXXXXXX
  if (/^1[3-9]\d{9}$/.test(stripped)) {
    return `+86${stripped}`;
  }
  if (/^86(1[3-9]\d{9})$/.test(stripped)) {
    return `+${stripped}`;
  }
  // Standard international E.164
  if (/^\+[1-9]\d{6,14}$/.test(stripped)) {
    return stripped;
  }
  return null;
}

export function parseAuthIdentifier(raw: string): { type: 'email' | 'phone'; value: string } | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  if (trimmed.includes('@')) {
    const em = normalizeEmail(trimmed);
    return em ? { type: 'email', value: em } : null;
  }
  const ph = normalizePhone(trimmed);
  return ph ? { type: 'phone', value: ph } : null;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function validatePasswordStrength(password: string): { ok: true } | { ok: false; message: string } {
  const pw = String(password || '');
  if (pw.length < 8) {
    return { ok: false, message: '密码长度至少需要 8 位字符。' };
  }
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    return { ok: false, message: '密码必须同时包含字母和数字。' };
  }
  return { ok: true };
}

function hashOtp(salt: string, code: string): string {
  return crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex');
}

export function toPublicUser(acc: RegisteredUserAccount): PublicUserAccount {
  return {
    id: acc.id,
    name: acc.name,
    email: acc.email,
    phone: acc.phone,
    oauth_provider: acc.oauth_provider,
    role: acc.role,
    tenant_id: acc.tenant_id,
    project_ids: acc.project_ids,
    status: acc.status,
    email_verified: acc.email_verified,
    phone_verified: acc.phone_verified,
    created_at: acc.created_at,
    last_login_at: acc.last_login_at,
  };
}

export class UserAuthService {
  private accounts: Map<string, RegisteredUserAccount> = new Map();
  private emailIndex: Map<string, string> = new Map();
  private phoneIndex: Map<string, string> = new Map();
  private oauthIndex: Map<string, string> = new Map();
  private otps: Map<string, PendingOtpRecord> = new Map();
  private sessions: Map<string, ActiveSessionRecord> = new Map();
  private attempts: Map<string, LoginAttemptRecord> = new Map();
  private oauthExchangeCodes: Map<string, PendingOAuthExchangeRecord> = new Map();
  private persistFilePath: string | null;
  public lastSavedAt: string | null = null;

  constructor(persistFilePath?: string | null) {
    const isTestProcess =
      process.env.NODE_ENV === 'test' ||
      process.argv.some((arg) => arg.includes('.test.ts') || arg === '--test');
    if (persistFilePath === null || (persistFilePath === undefined && isTestProcess)) {
      this.persistFilePath = null;
    } else {
      this.persistFilePath = persistFilePath || path.resolve(process.cwd(), '.data', 'user-auth-wal.json');
      this.loadFromDisk();
    }
  }

  public getStorageStatus() {
    return {
      status: 'UP',
      type: this.persistFilePath ? 'PERSISTENT_DISK_WAL' : 'IN_MEMORY_TEST_ISOLATED',
      file_path: this.persistFilePath ? path.relative(process.cwd(), this.persistFilePath) : null,
      accounts_count: this.accounts.size,
      active_sessions_count: this.sessions.size,
      last_checkpoint_at: this.lastSavedAt,
    };
  }

  public loadFromDisk(): void {
    if (!this.persistFilePath || !fs.existsSync(this.persistFilePath)) return;
    try {
      const raw = fs.readFileSync(this.persistFilePath, 'utf-8');
      const data = JSON.parse(raw) as Record<string, any>;
      if (!data || typeof data !== 'object') return;
      if (Array.isArray(data.accounts)) {
        for (const acc of data.accounts as RegisteredUserAccount[]) {
          if (!acc?.id) continue;
          this.accounts.set(acc.id, acc);
          if (acc.email) this.emailIndex.set(acc.email.toLowerCase(), acc.id);
          if (acc.phone) this.phoneIndex.set(acc.phone, acc.id);
          if (acc.oauth_provider && acc.oauth_subject) {
            this.oauthIndex.set(`${acc.oauth_provider}::${acc.oauth_subject}`, acc.id);
          }
        }
      }
      const now = Date.now();
      if (Array.isArray(data.sessions)) {
        for (const s of data.sessions as ActiveSessionRecord[]) {
          if (s?.token && s.expires_at > now) {
            this.sessions.set(s.token, s);
          }
        }
      }
      if (Array.isArray(data.otps)) {
        for (const otp of data.otps as PendingOtpRecord[]) {
          if (otp?.identifier && otp.expires_at > now && otp.attempts < 5) this.otps.set(otp.identifier, otp);
        }
      }
      if (Array.isArray(data.login_attempts)) {
        for (const entry of data.login_attempts as Array<[string, LoginAttemptRecord]>) {
          if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
          const record = entry[1];
          if (record && Number.isFinite(record.failures) && Number.isFinite(record.locked_until) && (record.failures > 0 || record.locked_until > now)) {
            this.attempts.set(entry[0], record);
          }
        }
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
      const nowMs = Date.now();
      const payload = {
        saved_at: nowIso,
        accounts: Array.from(this.accounts.values()),
        sessions: Array.from(this.sessions.values()).filter((s) => s.expires_at > nowMs),
        otps: Array.from(this.otps.values()).filter((otp) => otp.expires_at > nowMs && otp.attempts < 5),
        login_attempts: Array.from(this.attempts.entries()).filter(([, attempt]) => attempt.failures > 0 || attempt.locked_until > nowMs),
      };
      fs.writeFileSync(this.persistFilePath, JSON.stringify(payload, null, 2), 'utf-8');
      this.lastSavedAt = nowIso;
    } catch {
      // Non-fatal WAL write failure
    }
  }

  public toPrincipal(acc: RegisteredUserAccount, sessionId: string, authMethod: 'OIDC_MOCK' | 'LOCAL_DEV_IDENTITY' = 'OIDC_MOCK'): Principal {
    return {
      actor_id: acc.id,
      actor_name: acc.name,
      actor_type: 'USER',
      tenant_id: acc.tenant_id,
      tenant_name: 'Acme Enterprise Global',
      project_ids: acc.project_ids,
      active_project_id: acc.project_ids[0] || 'proj_infra_ops',
      role: acc.role,
      grants: acc.status === 'ACTIVE' ? [...DEFAULT_ROLE_GRANTS[acc.role]] : [],
      auth_context: {
        authenticated_at: new Date().toISOString(),
        auth_method: authMethod,
        ip_address: '127.0.0.1',
        session_id: sessionId,
      },
    };
  }

  public toMember(acc: RegisteredUserAccount): UserMember {
    return {
      id: acc.id,
      email: acc.email || `${acc.phone?.replace(/\+/g, '')}@phone.local`,
      name: acc.name,
      tenant_id: acc.tenant_id,
      project_ids: acc.project_ids,
      role: acc.role,
      grants: acc.status === 'ACTIVE' ? [...DEFAULT_ROLE_GRANTS[acc.role]] : [],
      status: acc.status,
      created_at: acc.created_at,
    };
  }

  public createSession(accountId: string, tenantId: string): { token: string; expires_at: string } {
    const token = `ast_tok_${crypto.randomBytes(32).toString('hex')}`;
    const now = Date.now();
    const expiresAt = now + 24 * 60 * 60 * 1000;
    this.sessions.set(token, {
      token,
      actor_id: accountId,
      tenant_id: tenantId,
      created_at: now,
      expires_at: expiresAt,
    });
    this.saveToDisk();
    return { token, expires_at: new Date(expiresAt).toISOString() };
  }

  public verifyBearerToken(token: string): { account: RegisteredUserAccount; principal: Principal } | null {
    const clean = String(token || '').trim();
    if (!clean) return null;
    const sess = this.sessions.get(clean);
    if (!sess) return null;
    if (sess.expires_at <= Date.now()) {
      this.sessions.delete(clean);
      this.saveToDisk();
      return null;
    }
    const acc = this.accounts.get(sess.actor_id);
    if (!acc || acc.status === 'REVOKED') return null;
    return {
      account: acc,
      principal: this.toPrincipal(acc, `sess_${clean.slice(8, 16)}`),
    };
  }

  public revokeSession(token: string): boolean {
    const deleted = this.sessions.delete(String(token || '').trim());
    if (deleted) this.saveToDisk();
    return deleted;
  }

  public getAccountById(actorId: string): RegisteredUserAccount | undefined {
    return this.accounts.get(actorId);
  }

  public revokeAccount(actorId: string): void {
    const acc = this.accounts.get(actorId);
    if (acc) {
      acc.status = 'REVOKED';
    }
    for (const [tok, sess] of this.sessions.entries()) {
      if (sess.actor_id === actorId) {
        this.sessions.delete(tok);
      }
    }
    this.saveToDisk();
  }

  public async sendOtp(
    rawIdentifier: string,
    opts: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch } = {},
  ): Promise<
    | {
        ok: true;
        channel: 'email' | 'phone';
        masked_target: string;
        expires_in_seconds: number;
        delivery_mode: 'WEBHOOK' | 'PREVIEW_SANDBOX';
        preview_code?: string;
        message: string;
      }
    | { ok: false; status: number; code: string; message: string }
  > {
    const parsed = parseAuthIdentifier(rawIdentifier);
    if (!parsed) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_IDENTIFIER',
        message: '请输入有效的邮箱地址或手机号码（例如 name@example.com 或 13800138000 / +8613800138000）。',
      };
    }

    const now = Date.now();
    const existing = this.otps.get(parsed.value);
    if (existing && now - existing.created_at < 30_000) {
      return {
        ok: false,
        status: 429,
        code: 'OTP_RATE_LIMITED',
        message: '验证码发送过于频繁，请 30 秒后再试。',
      };
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const salt = crypto.randomBytes(12).toString('hex');
    this.otps.set(parsed.value, {
      identifier: parsed.value,
      channel: parsed.type,
      salt,
      code_digest: hashOtp(salt, code),
      created_at: now,
      expires_at: now + 5 * 60_000,
      attempts: 0,
    });
    this.saveToDisk();

    const env = opts.env || process.env;
    const webhookRaw = parsed.type === 'phone' ? env.AUTH_SMS_WEBHOOK_URL?.trim() : env.AUTH_EMAIL_WEBHOOK_URL?.trim();
    const masked =
      parsed.type === 'phone'
        ? parsed.value.replace(/^(\+\d{2,3}\d{3})\d+(\d{4})$/, '$1****$2')
        : parsed.value.replace(/^(.)[^@]*(@.+)$/, '$1***$2');

    if (webhookRaw) {
      const valid = validateExternalHttpsUrl(webhookRaw);
      if (valid.valid) {
        const doFetch = (url: string | URL | Request, init?: RequestInit) => safeExternalFetch(url, init, opts.fetchImpl);
        try {
          const resp = await doFetch(webhookRaw, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              channel: parsed.type,
              recipient: parsed.value,
              code,
              expires_in_seconds: 300,
            }),
          });
          if (resp.ok) {
            return {
              ok: true,
              channel: parsed.type,
              masked_target: masked,
              expires_in_seconds: 300,
              delivery_mode: 'WEBHOOK',
              message: `验证码已通过外部网关发送至 ${masked}，5 分钟内有效。`,
            };
          }
        } catch {
          // Fall through to sandbox warning if non-prod
        }
      }
    }

    const isProd = env.NODE_ENV === 'production';
    return {
      ok: true,
      channel: parsed.type,
      masked_target: masked,
      expires_in_seconds: 300,
      delivery_mode: 'PREVIEW_SANDBOX',
      ...(isProd ? {} : { preview_code: code }),
      message: isProd
        ? `验证码已生成并尝试投递至 ${masked}，5 分钟内有效。`
        : `未配置外部短信/邮件网关（AUTH_SMS_WEBHOOK_URL / AUTH_EMAIL_WEBHOOK_URL），当前为开发预览模式，已生成一次性验证码。`,
    };
  }

  private verifyOtpCode(identifier: string, code: string): { ok: true } | { ok: false; status: number; code: string; message: string } {
    const rec = this.otps.get(identifier);
    if (!rec) {
      return { ok: false, status: 400, code: 'OTP_NOT_FOUND', message: '请先获取验证码。' };
    }
    if (rec.expires_at <= Date.now()) {
      this.otps.delete(identifier);
      this.saveToDisk();
      return { ok: false, status: 400, code: 'OTP_EXPIRED', message: '验证码已过期，请重新发送。' };
    }
    if (rec.attempts >= 5) {
      this.otps.delete(identifier);
      this.saveToDisk();
      return { ok: false, status: 429, code: 'OTP_LOCKED', message: '验证码错误次数过多，请重新获取。' };
    }
    const candidateDigest = hashOtp(rec.salt, String(code || '').trim());
    const ok = crypto.timingSafeEqual(Buffer.from(candidateDigest, 'hex'), Buffer.from(rec.code_digest, 'hex'));
    if (!ok) {
      rec.attempts += 1;
      this.saveToDisk();
      return { ok: false, status: 401, code: 'OTP_INVALID', message: '验证码不正确。' };
    }
    this.otps.delete(identifier);
    this.saveToDisk();
    return { ok: true };
  }

  public registerWithPassword(input: {
    email?: string;
    phone?: string;
    name?: string;
    password: string;
    otp_code?: string;
  }):
    | { ok: true; user: PublicUserAccount; account: RegisteredUserAccount; token: string; expires_at: string; principal: Principal }
    | { ok: false; status: number; code: string; message: string } {
    const email = input.email ? normalizeEmail(input.email) : null;
    const phone = input.phone ? normalizePhone(input.phone) : null;

    if (input.email && !email) {
      return { ok: false, status: 400, code: 'INVALID_EMAIL', message: '邮箱格式不正确。' };
    }
    if (input.phone && !phone) {
      return { ok: false, status: 400, code: 'INVALID_PHONE', message: '手机号码格式不正确（支持 11 位中国大陆手机号或 +国际区号）。' };
    }
    if (!email && !phone) {
      return { ok: false, status: 400, code: 'MISSING_IDENTIFIER', message: '请至少填写邮箱或手机号码中的一项进行注册。' };
    }

    const pwCheck = validatePasswordStrength(input.password);
    if (pwCheck.ok === false) {
      return { ok: false, status: 400, code: 'WEAK_PASSWORD', message: pwCheck.message };
    }

    if (email && this.emailIndex.has(email)) {
      return { ok: false, status: 409, code: 'EMAIL_EXISTS', message: '该邮箱已注册，请直接登录。' };
    }
    if (phone && this.phoneIndex.has(phone)) {
      return { ok: false, status: 409, code: 'PHONE_EXISTS', message: '该手机号码已注册，请直接登录。' };
    }

    let emailVerified = false;
    let phoneVerified = false;
    if (input.otp_code) {
      const targetId = phone || email!;
      const otpCheck = this.verifyOtpCode(targetId, input.otp_code);
      if (otpCheck.ok === false) return otpCheck;
      if (phone && targetId === phone) phoneVerified = true;
      if (email && targetId === email) emailVerified = true;
    }

    const nowIso = new Date().toISOString();
    const id = `usr_reg_${crypto.randomBytes(6).toString('hex')}`;
    const displayName =
      String(input.name || '').trim() ||
      (email ? email.split('@')[0] : `用户_${phone!.slice(-4)}`);

    const account: RegisteredUserAccount = {
      id,
      name: displayName,
      email: email || undefined,
      phone: phone || undefined,
      password_hash: hashPassword(input.password),
      role: 'APP_DEVELOPER',
      tenant_id: 'tenant_acme_corp',
      project_ids: ['proj_infra_ops', 'proj_ai_analytics'],
      status: 'ACTIVE',
      email_verified: emailVerified,
      phone_verified: phoneVerified,
      created_at: nowIso,
      last_login_at: nowIso,
    };

    this.accounts.set(id, account);
    if (email) this.emailIndex.set(email, id);
    if (phone) this.phoneIndex.set(phone, id);

    const sess = this.createSession(account.id, account.tenant_id);
    const principal = this.toPrincipal(account, `sess_${sess.token.slice(8, 16)}`);

    return {
      ok: true,
      user: toPublicUser(account),
      account,
      token: sess.token,
      expires_at: sess.expires_at,
      principal,
    };
  }

  private ensureDemoAccount(): RegisteredUserAccount {
    const id = 'usr_demo_admin';
    let account = this.accounts.get(id);
    if (account) return account;
    account = {
      id,
      name: 'demo',
      email: 'demo@aiagent.local',
      password_hash: hashPassword('demo1234'),
      role: 'PLATFORM_ADMIN',
      tenant_id: 'tenant_acme_corp',
      project_ids: ['proj_infra_ops', 'proj_ai_analytics'],
      status: 'ACTIVE',
      email_verified: true,
      phone_verified: false,
      created_at: new Date().toISOString(),
    };
    this.accounts.set(id, account);
    this.emailIndex.set('demo@aiagent.local', id);
    this.saveToDisk();
    return account;
  }

  public loginWithPassword(input: {
    identifier: string;
    password: string;
  }):
    | { ok: true; user: PublicUserAccount; account: RegisteredUserAccount; token: string; expires_at: string; principal: Principal }
    | { ok: false; status: number; code: string; message: string } {
    if (String(input.identifier || '').trim().toLowerCase() === 'demo') {
      this.ensureDemoAccount();
      return this.loginWithPassword({
        identifier: 'demo@aiagent.local',
        password: String(input.password || ''),
      });
    }
    const parsed = parseAuthIdentifier(input.identifier);
    if (!parsed) {
      return { ok: false, status: 400, code: 'INVALID_IDENTIFIER', message: '请输入有效的邮箱或手机号码。' };
    }

    const now = Date.now();
    const att = this.attempts.get(parsed.value);
    if (att && att.locked_until > now) {
      return { ok: false, status: 429, code: 'LOGIN_LOCKED', message: '连续失败次数过多，请 5 分钟后再试或改用验证码登录。' };
    }

    const userId = parsed.type === 'email' ? this.emailIndex.get(parsed.value) : this.phoneIndex.get(parsed.value);
    const account = userId ? this.accounts.get(userId) : undefined;
    if (!account || !account.password_hash || !verifyPassword(String(input.password || ''), account.password_hash)) {
      const nextFailures = (att?.failures || 0) + 1;
      this.attempts.set(parsed.value, {
        failures: nextFailures,
        locked_until: nextFailures >= 5 ? now + 5 * 60_000 : 0,
      });
      this.saveToDisk();
      return { ok: false, status: 401, code: 'INVALID_CREDENTIALS', message: '账号或密码错误。' };
    }

    if (account.status === 'REVOKED') {
      return { ok: false, status: 403, code: 'ROLE_REVOKED', message: '该账号权限已被撤销。' };
    }

    this.attempts.delete(parsed.value);
    account.last_login_at = new Date().toISOString();
    const sess = this.createSession(account.id, account.tenant_id);
    const principal = this.toPrincipal(account, `sess_${sess.token.slice(8, 16)}`);

    return {
      ok: true,
      user: toPublicUser(account),
      account,
      token: sess.token,
      expires_at: sess.expires_at,
      principal,
    };
  }

  public loginOrRegisterWithOtp(input: {
    identifier: string;
    code: string;
    name?: string;
  }):
    | { ok: true; is_new_user: boolean; user: PublicUserAccount; account: RegisteredUserAccount; token: string; expires_at: string; principal: Principal }
    | { ok: false; status: number; code: string; message: string } {
    const parsed = parseAuthIdentifier(input.identifier);
    if (!parsed) {
      return { ok: false, status: 400, code: 'INVALID_IDENTIFIER', message: '请输入有效的邮箱或手机号码。' };
    }

    const otpCheck = this.verifyOtpCode(parsed.value, input.code);
    if (otpCheck.ok === false) return otpCheck;

    const existingId = parsed.type === 'email' ? this.emailIndex.get(parsed.value) : this.phoneIndex.get(parsed.value);
    const nowIso = new Date().toISOString();

    if (existingId && this.accounts.has(existingId)) {
      const account = this.accounts.get(existingId)!;
      if (account.status === 'REVOKED') {
        return { ok: false, status: 403, code: 'ROLE_REVOKED', message: '该账号权限已被撤销。' };
      }
      if (parsed.type === 'email') account.email_verified = true;
      if (parsed.type === 'phone') account.phone_verified = true;
      account.last_login_at = nowIso;
      const sess = this.createSession(account.id, account.tenant_id);
      return {
        ok: true,
        is_new_user: false,
        user: toPublicUser(account),
        account,
        token: sess.token,
        expires_at: sess.expires_at,
        principal: this.toPrincipal(account, `sess_${sess.token.slice(8, 16)}`),
      };
    }

    const id = `usr_reg_${crypto.randomBytes(6).toString('hex')}`;
    const displayName =
      String(input.name || '').trim() ||
      (parsed.type === 'email' ? parsed.value.split('@')[0] : `用户_${parsed.value.slice(-4)}`);

    const account: RegisteredUserAccount = {
      id,
      name: displayName,
      email: parsed.type === 'email' ? parsed.value : undefined,
      phone: parsed.type === 'phone' ? parsed.value : undefined,
      role: 'APP_DEVELOPER',
      tenant_id: 'tenant_acme_corp',
      project_ids: ['proj_infra_ops', 'proj_ai_analytics'],
      status: 'ACTIVE',
      email_verified: parsed.type === 'email',
      phone_verified: parsed.type === 'phone',
      created_at: nowIso,
      last_login_at: nowIso,
    };

    this.accounts.set(id, account);
    if (account.email) this.emailIndex.set(account.email, id);
    if (account.phone) this.phoneIndex.set(account.phone, id);

    const sess = this.createSession(account.id, account.tenant_id);
    return {
      ok: true,
      is_new_user: true,
      user: toPublicUser(account),
      account,
      token: sess.token,
      expires_at: sess.expires_at,
      principal: this.toPrincipal(account, `sess_${sess.token.slice(8, 16)}`),
    };
  }

  public loginOrRegisterWithOAuth(input: {
    provider: string;
    subject: string;
    name?: string;
    email?: string;
  }):
    | {
        ok: true;
        is_new_user: boolean;
        exchange_code: string;
        user: PublicUserAccount;
        account: RegisteredUserAccount;
        token: string;
        expires_at: string;
        principal: Principal;
      }
    | { ok: false; status: number; code: string; message: string } {
    const cleanProvider = String(input.provider || '').trim().toUpperCase();
    const cleanSubject = String(input.subject || '').trim();
    if (!cleanProvider || !cleanSubject) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_OAUTH_SUBJECT',
        message: 'OAuth provider identity subject is required.',
      };
    }

    const oauthKey = `${cleanProvider}::${cleanSubject}`;
    const normalizedEmail = input.email ? normalizeEmail(input.email) : null;
    const nowIso = new Date().toISOString();

    let accountId = this.oauthIndex.get(oauthKey);
    if (!accountId && normalizedEmail) {
      accountId = this.emailIndex.get(normalizedEmail);
    }

    let isNewUser = false;
    let account = accountId ? this.accounts.get(accountId) : undefined;

    if (account) {
      if (account.status === 'REVOKED') {
        return { ok: false, status: 403, code: 'ROLE_REVOKED', message: '该账号权限已被撤销。' };
      }
      account.oauth_provider = account.oauth_provider || cleanProvider;
      account.oauth_subject = account.oauth_subject || cleanSubject;
      if (normalizedEmail && !account.email) {
        account.email = normalizedEmail;
        account.email_verified = true;
        this.emailIndex.set(normalizedEmail, account.id);
      }
      account.last_login_at = nowIso;
      this.oauthIndex.set(oauthKey, account.id);
    } else {
      isNewUser = true;
      const id = `usr_oauth_${crypto.randomBytes(6).toString('hex')}`;
      const displayName =
        String(input.name || '').trim() ||
        (normalizedEmail ? normalizedEmail.split('@')[0] : `${cleanProvider}_${cleanSubject.slice(0, 6)}`);

      account = {
        id,
        name: displayName,
        email: normalizedEmail || undefined,
        oauth_provider: cleanProvider,
        oauth_subject: cleanSubject,
        role: 'APP_DEVELOPER',
        tenant_id: 'tenant_acme_corp',
        project_ids: ['proj_infra_ops', 'proj_ai_analytics'],
        status: 'ACTIVE',
        email_verified: Boolean(normalizedEmail),
        phone_verified: false,
        created_at: nowIso,
        last_login_at: nowIso,
      };
      this.accounts.set(id, account);
      this.oauthIndex.set(oauthKey, id);
      if (normalizedEmail) this.emailIndex.set(normalizedEmail, id);
    }

    const sess = this.createSession(account.id, account.tenant_id);
    const principal = this.toPrincipal(account, `sess_${sess.token.slice(8, 16)}`);
    const publicUser = toPublicUser(account);

    // Purge expired exchange codes
    const now = Date.now();
    for (const [k, v] of this.oauthExchangeCodes.entries()) {
      if (v.expires_at <= now) this.oauthExchangeCodes.delete(k);
    }

    const exchangeCode = `oauth_ex_${crypto.randomBytes(24).toString('hex')}`;
    this.oauthExchangeCodes.set(exchangeCode, {
      code: exchangeCode,
      token: sess.token,
      expires_at_session: sess.expires_at,
      user: publicUser,
      principal,
      expires_at: now + 60_000,
    });

    return {
      ok: true,
      is_new_user: isNewUser,
      exchange_code: exchangeCode,
      user: publicUser,
      account,
      token: sess.token,
      expires_at: sess.expires_at,
      principal,
    };
  }

  public redeemOAuthExchangeCode(
    code: string,
  ):
    | { ok: true; token: string; expires_at: string; user: PublicUserAccount; principal: Principal }
    | { ok: false; status: number; code: string; message: string } {
    const clean = String(code || '').trim();
    const rec = clean ? this.oauthExchangeCodes.get(clean) : undefined;
    if (clean && rec) {
      this.oauthExchangeCodes.delete(clean);
    }
    if (!rec || rec.expires_at <= Date.now()) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_OR_EXPIRED_EXCHANGE_CODE',
        message: 'OAuth 2.0 登录交换码无效或已过期，请重新发起授权。',
      };
    }
    return {
      ok: true,
      token: rec.token,
      expires_at: rec.expires_at_session,
      user: rec.user,
      principal: rec.principal,
    };
  }
}

export const globalUserAuthService = new UserAuthService();
