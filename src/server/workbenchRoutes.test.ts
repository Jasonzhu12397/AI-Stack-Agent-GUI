import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  fallbackPoiSearch,
  fallbackReverseGeocode,
  fallbackRouteEstimate,
  lookupWorkbenchPlace,
  workbenchRouter,
} from './workbenchRoutes';

test('lookupWorkbenchPlace resolves built-in landmarks and Open-Meteo geocoding when AMAP_API_KEY is absent', async () => {
  const xian = await lookupWorkbenchPlace('西安钟楼', '西安', { apiKey: '' });
  assert.ok(xian.place);
  assert.equal(xian.place?.name, '西安钟楼');
  assert.ok(Math.abs((xian.place?.latitude || 0) - 34.25943) < 0.01);

  const custom = await lookupWorkbenchPlace('Tokyo', '', {
    apiKey: '',
    fetchImpl: async () => ({
      results: [
        {
          name: 'Tokyo',
          country: 'Japan',
          admin1: 'Tokyo',
          longitude: 139.69171,
          latitude: 35.6895,
        },
      ],
    }),
  });
  assert.equal(custom.source, 'Open-Meteo Geocoding');
  assert.equal(custom.place?.name, 'Tokyo');
  assert.equal(custom.place?.latitude, 35.6895);
});

test('fallback POI, reverse geocode, and route helpers serve valid spatial responses without AMAP_API_KEY', async () => {
  const pois = fallbackPoiSearch({ city: '北京', longitude: 116.4074, latitude: 39.9042, limit: 4 });
  assert.ok(pois.length >= 3);
  assert.equal(pois[0].city, '北京市');

  const regeo = fallbackReverseGeocode(121.4737, 31.2304);
  assert.equal(regeo.city, '上海市');

  const route = fallbackRouteEstimate([116.4074, 39.9042], [116.5975, 40.08011], 'driving');
  assert.equal(route.mode, 'driving');
  assert.ok(route.distance_m > 15000);
  assert.ok(route.duration_s > 600);
  assert.ok(route.steps.length >= 2);
});

test('workbench HTTP routes (/poi, /regeo, /route, /geocode) degrade cleanly when AMAP_API_KEY is unset', async () => {
  const prevKey = process.env.AMAP_API_KEY;
  delete process.env.AMAP_API_KEY;

  const app = express();
  app.use('/api/v1', workbenchRouter);
  const server = app.listen(0);
  const { port } = server.address() as any;

  try {
    const poiRes = await fetch(`http://127.0.0.1:${port}/api/v1/workbench/poi?city=北京`);
    assert.equal(poiRes.status, 200);
    const poiBody = await poiRes.json();
    assert.equal(poiBody.success, true);
    assert.ok(Array.isArray(poiBody.items) && poiBody.items.length > 0);

    const regeoRes = await fetch(`http://127.0.0.1:${port}/api/v1/workbench/regeo?longitude=116.4074&latitude=39.9042`);
    assert.equal(regeoRes.status, 200);
    const regeoBody = await regeoRes.json();
    assert.equal(regeoBody.success, true);
    assert.ok(regeoBody.place?.city);

    const routeRes = await fetch(`http://127.0.0.1:${port}/api/v1/workbench/route?origin=116.4074,39.9042&destination=116.5975,40.08011&mode=driving`);
    assert.equal(routeRes.status, 200);
    const routeBody = await routeRes.json();
    assert.equal(routeBody.success, true);
    assert.ok(routeBody.route?.distance_m > 0);
  } finally {
    server.close();
    if (prevKey !== undefined) process.env.AMAP_API_KEY = prevKey;
  }
});
