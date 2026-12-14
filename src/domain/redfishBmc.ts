import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

export type RedfishPowerAction = 'on' | 'off' | 'reboot' | 'pxe-boot';

export interface RedfishCredentials {
  username: string;
  password: string;
  insecureTls: boolean;
  timeoutMs: number;
}

export interface RedfishSystemSummary {
  powerState?: string;
  manufacturer?: string;
  model?: string;
  serialNumber?: string;
  biosVersion?: string;
  health?: string;
  processorCount?: number;
  coreCount?: number;
  processorModel?: string;
  memoryGiB?: number;
}

export interface RedfishInspectionResult extends RedfishSystemSummary {
  systemPath: string;
}

function envBoolean(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return defaultValue;
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

export function getBmcCredentials(): RedfishCredentials | null {
  const username = (process.env.METAL3_BMC_USERNAME || '').trim();
  const password = process.env.METAL3_BMC_PASSWORD || '';
  if (!username || !password) return null;
  return {
    username,
    password,
    insecureTls: envBoolean('METAL3_BMC_TLS_INSECURE', true),
    timeoutMs: Math.max(3000, Math.min(120000, Number(process.env.METAL3_BMC_TIMEOUT_MS) || 20000)),
  };
}

export function isRedfishLiveMode(): boolean {
  const explicit = (process.env.METAL3_BMC_EXECUTION || '').trim().toLowerCase();
  if (explicit === 'live') return true;
  if (explicit === 'simulation') return false;
  return getBmcCredentials() !== null;
}

export function normalizeRedfishAddress(address: string): { origin: string; systemPath: string | null } {
  const raw = String(address || '').trim();
  if (!raw) throw new Error('BMC address is empty.');
  let cleaned = raw
    .replace(/^redfish-virtualmedia\+/i, '')
    .replace(/^redfish\+/i, '')
    .replace(/^idrac\+/i, '')
    .replace(/^ilo5?\+/i, '')
    .replace(/^ipmi\+/i, '');
  if (!/^https?:\/\//i.test(cleaned)) cleaned = `https://${cleaned}`;
  const url = new URL(cleaned);
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`Unsupported BMC protocol '${url.protocol}'.`);
  }
  const systemIndex = url.pathname.toLowerCase().indexOf('/systems');
  const origin = url.origin;
  const systemPath = systemIndex >= 0 ? url.pathname : null;
  return { origin, systemPath };
}

export function resetTypeFor(action: RedfishPowerAction): 'On' | 'ForceOff' | 'ForceRestart' | 'Pxe' {
  switch (action) {
    case 'on':
      return 'On';
    case 'off':
      return 'ForceOff';
    case 'reboot':
      return 'ForceRestart';
    case 'pxe-boot':
      return 'Pxe';
    default:
      throw new Error(`Unsupported Redfish power action '${action}'.`);
  }
}

async function redfishRequest(
  url: string,
  credentials: RedfishCredentials,
  options: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: any }> {
  const target = new URL(url);
  const transport = target.protocol === 'http:' ? http : https;
  const payload = options.body === undefined ? null : JSON.stringify(options.body);
  const auth = Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64');
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Basic ${auth}`,
    ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
    ...(options.headers || {}),
  };

  return new Promise((resolve, reject) => {
    const req = transport.request(
      target,
      {
        method: options.method || 'GET',
        headers,
        timeout: credentials.timeoutMs,
        rejectUnauthorized: credentials.insecureTls ? false : true,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: any = null;
          if (text) {
            try {
              parsed = JSON.parse(text);
            } catch {
              parsed = text;
            }
          }
          if ((res.statusCode || 500) >= 400) {
            const message =
              parsed?.error?.message ||
              parsed?.['@Message.ExtendedInfo']?.[0]?.Message ||
              (typeof parsed === 'string' ? parsed.slice(0, 200) : `HTTP ${res.statusCode}`);
            reject(new Error(`Redfish ${options.method || 'GET'} ${target.pathname} failed (${res.statusCode}): ${message}`));
            return;
          }
          resolve({ status: res.statusCode || 200, body: parsed });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`Redfish request timed out after ${credentials.timeoutMs}ms.`)));
    req.on('error', (err) => reject(new Error(`Redfish transport error for ${target.host}: ${err.message}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

async function discoverSystemPath(
  address: string,
  credentials: RedfishCredentials,
): Promise<{ origin: string; systemPath: string }> {
  const normalized = normalizeRedfishAddress(address);
  if (normalized.systemPath) {
    return { origin: normalized.origin, systemPath: normalized.systemPath.replace(/\/$/, '') };
  }
  const collection = await redfishRequest(`${normalized.origin}/redfish/v1/Systems`, credentials);
  const first = Array.isArray(collection.body?.Members) ? collection.body.Members[0] : null;
  const id = first?.['@odata.id'];
  if (typeof id !== 'string' || !id.startsWith('/redfish/')) {
    throw new Error('BMC did not expose a Redfish Systems collection.');
  }
  return { origin: normalized.origin, systemPath: id.replace(/\/$/, '') };
}

export async function redfishSetPower(
  bmcAddress: string,
  action: RedfishPowerAction,
  credentials: RedfishCredentials = requireCredentials(),
): Promise<{ resetType: string; systemPath: string; httpStatus: number }> {
  const system = await discoverSystemPath(bmcAddress, credentials);
  const summary = await redfishRequest(`${system.origin}${system.systemPath}`, credentials);
  const resetTarget =
    summary.body?.Actions?.['#ComputerSystem.Reset']?.target ||
    `${system.systemPath}/Actions/ComputerSystem.Reset`;
  const resetUrl = String(resetTarget).startsWith('http')
    ? String(resetTarget)
    : `${system.origin}${String(resetTarget).startsWith('/') ? '' : '/'}${resetTarget}`;
  const resetType = resetTypeFor(action);
  const result = await redfishRequest(resetUrl, credentials, {
    method: 'POST',
    body: { ResetType: resetType },
  });
  return { resetType, systemPath: system.systemPath, httpStatus: result.status };
}

export async function redfishInspect(
  bmcAddress: string,
  credentials: RedfishCredentials = requireCredentials(),
): Promise<RedfishInspectionResult> {
  const system = await discoverSystemPath(bmcAddress, credentials);
  const summary = await redfishRequest(`${system.origin}${system.systemPath}`, credentials);
  const body = summary.body || {};
  return {
    systemPath: system.systemPath,
    powerState: body.PowerState,
    manufacturer: body.Manufacturer,
    model: body.Model,
    serialNumber: body.SerialNumber,
    biosVersion: body.BiosVersion,
    health: body.Status?.Health,
    processorCount: body.ProcessorSummary?.Count,
    coreCount: body.ProcessorSummary?.CoreCount,
    processorModel: body.ProcessorSummary?.Model,
    memoryGiB: body.MemorySummary?.TotalSystemMemoryGiB,
  };
}

function requireCredentials(): RedfishCredentials {
  const credentials = getBmcCredentials();
  if (!credentials) {
    throw new Error(
      'BMC credentials are not configured. Set METAL3_BMC_USERNAME and METAL3_BMC_PASSWORD, or switch METAL3_BMC_EXECUTION=simulation.',
    );
  }
  return credentials;
}
