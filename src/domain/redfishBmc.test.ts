import http from 'node:http';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import {
  normalizeRedfishAddress,
  redfishInspect,
  redfishSetPower,
  resetTypeFor,
  type RedfishCredentials,
} from './redfishBmc';

const credentials: RedfishCredentials = {
  username: 'admin',
  password: 'secret',
  insecureTls: true,
  timeoutMs: 5000,
};

let servers: http.Server[] = [];

after(async () => {
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  servers = [];
});

function startRedfishServer() {
  const requests: Array<{ method: string; path: string; body: string; auth?: string }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method || 'GET', path: req.url || '/', body, auth: req.headers.authorization });
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/redfish/v1/Systems/1/Actions/ComputerSystem.Reset') {
        res.statusCode = 204;
        res.end();
        return;
      }
      if (req.url === '/redfish/v1/Systems') {
        res.end(JSON.stringify({ Members: [{ '@odata.id': '/redfish/v1/Systems/1' }] }));
        return;
      }
      if (req.url === '/redfish/v1/Systems/1') {
        res.end(
          JSON.stringify({
            PowerState: 'On',
            Manufacturer: 'Dell Inc.',
            Model: 'PowerEdge R760',
            SerialNumber: 'SN-TEST-01',
            BiosVersion: '2.1.3',
            Status: { Health: 'OK' },
            ProcessorSummary: { Count: 2, CoreCount: 64, Model: 'Intel Xeon 6430' },
            MemorySummary: { TotalSystemMemoryGiB: 1024 },
            Actions: {
              '#ComputerSystem.Reset': {
                target: '/redfish/v1/Systems/1/Actions/ComputerSystem.Reset',
              },
            },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: { message: 'not found' } }));
    });
  });
  servers.push(server);
  return new Promise<{ origin: string; requests: typeof requests }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({ origin: `http://127.0.0.1:${address.port}`, requests });
    });
  });
}

describe('redfishBmc', () => {
  test('normalizes iDRAC virtual media addresses', () => {
    assert.deepEqual(normalizeRedfishAddress('redfish-virtualmedia+https://192.168.100.10/redfish/v1/Systems/System.Embedded.1'), {
      origin: 'https://192.168.100.10',
      systemPath: '/redfish/v1/Systems/System.Embedded.1',
    });
    assert.deepEqual(normalizeRedfishAddress('192.168.100.11'), {
      origin: 'https://192.168.100.11',
      systemPath: null,
    });
  });

  test('maps power actions to Redfish ResetType values', () => {
    assert.equal(resetTypeFor('on'), 'On');
    assert.equal(resetTypeFor('off'), 'ForceOff');
    assert.equal(resetTypeFor('reboot'), 'ForceRestart');
    assert.equal(resetTypeFor('pxe-boot'), 'Pxe');
  });

  test('executes a real Redfish power reset against the BMC', async () => {
    const { origin, requests } = await startRedfishServer();
    const result = await redfishSetPower(origin, 'off', credentials);
    assert.equal(result.resetType, 'ForceOff');
    assert.equal(result.httpStatus, 204);
    assert.equal(requests.some((r) => r.method === 'GET' && r.path === '/redfish/v1/Systems'), true);
    const reset = requests.find((r) => r.method === 'POST');
    assert.equal(reset?.path, '/redfish/v1/Systems/1/Actions/ComputerSystem.Reset');
    assert.deepEqual(JSON.parse(reset?.body || '{}'), { ResetType: 'ForceOff' });
    assert.equal(String(reset?.auth).startsWith('Basic '), true);
  });

  test('reads hardware inventory from the Redfish system resource', async () => {
    const { origin } = await startRedfishServer();
    const inventory = await redfishInspect(origin, credentials);
    assert.deepEqual(inventory, {
      systemPath: '/redfish/v1/Systems/1',
      powerState: 'On',
      manufacturer: 'Dell Inc.',
      model: 'PowerEdge R760',
      serialNumber: 'SN-TEST-01',
      biosVersion: '2.1.3',
      health: 'OK',
      processorCount: 2,
      coreCount: 64,
      processorModel: 'Intel Xeon 6430',
      memoryGiB: 1024,
    });
  });
});
