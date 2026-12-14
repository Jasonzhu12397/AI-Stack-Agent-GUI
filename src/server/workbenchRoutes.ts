import { Router, Request, Response } from 'express';

// Dashboard weather and map widgets. The browser never receives the Amap key:
// place search and the static map image are proxied through this server.
export const workbenchRouter = Router();

const AMAP_BASE = 'https://restapi.amap.com';
const DEFAULT_PLACE = "Xi'an";
const DEFAULT_MAP_QUERY = '西安钟楼';

function amapKey(): string {
  return (process.env.AMAP_API_KEY || '').trim();
}

async function fetchJson(url: string, timeoutMs = 12000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Upstream returned ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function fail(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

async function weatherFor(place: string) {
  const geocodeUrl =
    'https://geocoding-api.open-meteo.com/v1/search?name=' +
    encodeURIComponent(place) +
    '&count=1&language=zh&format=json';
  const geo = await fetchJson(geocodeUrl);
  const hit = Array.isArray(geo?.results) ? geo.results[0] : null;
  if (!hit) {
    const fallback = await fetchJson(
      'https://geocoding-api.open-meteo.com/v1/search?name=' +
        encodeURIComponent(DEFAULT_PLACE) +
        '&count=1&language=zh&format=json',
    );
    const fallbackHit = Array.isArray(fallback?.results) ? fallback.results[0] : null;
    if (!fallbackHit) throw new Error('No matching place found');
    return weatherForCoordinates(fallbackHit, place);
  }
  return weatherForCoordinates(hit, place);
}

async function weatherForCoordinates(hit: any, requestedPlace: string) {
  const forecastUrl =
    'https://api.open-meteo.com/v1/forecast?latitude=' +
    encodeURIComponent(String(hit.latitude)) +
    '&longitude=' +
    encodeURIComponent(String(hit.longitude)) +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min' +
    '&timezone=auto&forecast_days=3';
  const body = await fetchJson(forecastUrl);
  const current = body?.current || {};
  const daily = body?.daily || {};
  const days = Array.isArray(daily.time)
    ? daily.time.map((date: string, index: number) => ({
        date,
        weather_code: daily.weather_code?.[index] ?? null,
        temperature_max_c: daily.temperature_2m_max?.[index] ?? null,
        temperature_min_c: daily.temperature_2m_min?.[index] ?? null,
      }))
    : [];
  const placeName = String(hit.name || requestedPlace || DEFAULT_PLACE);
  return {
    place: {
      name: placeName,
      admin1: hit.admin1 || '',
      country: hit.country || '',
      latitude: hit.latitude,
      longitude: hit.longitude,
    },
    current: {
      temperature_c: current.temperature_2m ?? null,
      apparent_temperature_c: current.apparent_temperature ?? null,
      humidity_percent: current.relative_humidity_2m ?? null,
      wind_kmh: current.wind_speed_10m ?? null,
      weather_code: current.weather_code ?? null,
      observed_at: current.time || '',
    },
    days,
  };
}

workbenchRouter.get('/workbench/weather', async (req: Request, res: Response) => {
  const place = String(req.query.place || '').trim() || DEFAULT_PLACE;
  try {
    const payload = await weatherFor(place);
    res.json({ success: true, ...payload });
  } catch (error: any) {
    return fail(res, 502, 'WEATHER_UNAVAILABLE', error?.message || 'Weather lookup failed');
  }
});

workbenchRouter.get('/workbench/place', async (req: Request, res: Response) => {
  const query = String(req.query.query || '').trim() || DEFAULT_MAP_QUERY;
  const city = String(req.query.city || '').trim();
  const key = amapKey();
  if (!key) return fail(res, 503, 'AMAP_NOT_CONFIGURED', 'AMAP_API_KEY is not configured.');
  const url =
    `${AMAP_BASE}/v3/place/text?keywords=${encodeURIComponent(query)}` +
    (city ? `&city=${encodeURIComponent(city)}` : '') +
    `&offset=1&page=1&extensions=base&key=${encodeURIComponent(key)}`;
  try {
    const body = await fetchJson(url);
    const poi = Array.isArray(body?.pois) ? body.pois[0] : null;
    if (!poi) return res.json({ success: true, query, place: null });
    const [longitude, latitude] = String(poi.location || '').split(',').map(Number);
    res.json({
      success: true,
      query,
      place: {
        name: poi.name || query,
        address: poi.address || '',
        city: poi.cityname || '',
        admin1: poi.pname || '',
        longitude: Number.isFinite(longitude) ? longitude : null,
        latitude: Number.isFinite(latitude) ? latitude : null,
      },
    });
  } catch (error: any) {
    return fail(res, 502, 'PLACE_UNAVAILABLE', error?.message || 'Place lookup failed');
  }
});

workbenchRouter.get('/workbench/static-map', async (req: Request, res: Response) => {
  const key = amapKey();
  if (!key) return fail(res, 503, 'AMAP_NOT_CONFIGURED', 'AMAP_API_KEY is not configured.');
  const longitude = Number(req.query.longitude);
  const latitude = Number(req.query.latitude);
  const zoom = Math.min(18, Math.max(3, Number(req.query.zoom) || 16));
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) {
    return fail(res, 400, 'INVALID_COORDINATES', 'longitude and latitude are required.');
  }
  const location = `${longitude.toFixed(6)},${latitude.toFixed(6)}`;
  const url =
    `${AMAP_BASE}/v3/staticmap?location=${encodeURIComponent(location)}` +
    `&zoom=${zoom}&size=640*360&scale=2` +
    `&markers=mid,0x0A7F58,A:${encodeURIComponent(location)}` +
    `&key=${encodeURIComponent(key)}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const upstream = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!upstream.ok) return fail(res, 502, 'MAP_UNAVAILABLE', 'The map provider rejected the request.');
    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) {
      return fail(res, 502, 'MAP_UNAVAILABLE', 'The map provider returned no image.');
    }
    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.send(buffer);
  } catch (error: any) {
    return fail(res, 502, 'MAP_UNAVAILABLE', error?.message || 'The map provider is unreachable.');
  }
});
