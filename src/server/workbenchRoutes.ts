import { Router, Request, Response } from 'express';

// Weather and geospatial services used by the Workbench and Integration Hub.
// The browser never receives the Amap Web Service key: every upstream request is
// proxied through this server.
export const workbenchRouter = Router();

const AMAP_BASE = 'https://restapi.amap.com';
const DEFAULT_PLACE = '西安';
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

async function fetchImage(url: string, timeoutMs = 15000): Promise<globalThis.Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const upstream = await fetch(url, { signal: controller.signal });
    return upstream;
  } finally {
    clearTimeout(timer);
  }
}

function fail(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

function splitLocation(value: unknown): [number, number] | null {
  const parts = String(value || '').split(',').map(Number);
  if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return null;
  return [parts[0], parts[1]];
}

function amapOk(body: any): boolean {
  return body && String(body.status) === '1';
}

function amapError(body: any, fallback: string): Error {
  return new Error(String(body?.info || fallback));
}

export interface AmapPlace {
  name: string;
  address: string;
  city: string;
  province: string;
  district: string;
  adcode: string;
  longitude: number;
  latitude: number;
  level?: string;
}

export async function geocodeAmap(query: string, city?: string): Promise<AmapPlace | null> {
  const key = amapKey();
  if (!key) throw new Error('AMAP_API_KEY is not configured');
  const url =
    `${AMAP_BASE}/v3/geocode/geo?address=${encodeURIComponent(query)}` +
    (city ? `&city=${encodeURIComponent(city)}` : '') +
    `&key=${encodeURIComponent(key)}`;
  const body = await fetchJson(url);
  if (!amapOk(body)) throw amapError(body, 'Amap geocoding failed');
  const hit = Array.isArray(body.geocodes) ? body.geocodes[0] : null;
  if (!hit) return null;
  const location = splitLocation(hit.location);
  if (!location) return null;
  return {
    name: String(hit.formatted_address || query),
    address: String(hit.formatted_address || ''),
    city: String(hit.city || ''),
    province: String(hit.province || ''),
    district: String(hit.district || ''),
    adcode: String(hit.adcode || ''),
    longitude: location[0],
    latitude: location[1],
    level: String(hit.level || ''),
  };
}

async function reverseGeocodeAmap(longitude: number, latitude: number): Promise<AmapPlace | null> {
  const key = amapKey();
  if (!key) throw new Error('AMAP_API_KEY is not configured');
  const url =
    `${AMAP_BASE}/v3/geocode/regeo?location=${longitude.toFixed(6)},${latitude.toFixed(6)}` +
    `&extensions=base&key=${encodeURIComponent(key)}`;
  const body = await fetchJson(url);
  if (!amapOk(body)) throw amapError(body, 'Amap reverse geocoding failed');
  const hit = body.regeocode;
  if (!hit) return null;
  const component = hit.addressComponent || {};
  return {
    name: String(component.township || component.district || component.city || '当前位置'),
    address: String(hit.formatted_address || ''),
    city: String(component.city || component.province || ''),
    province: String(component.province || ''),
    district: String(component.district || ''),
    adcode: String(component.adcode || ''),
    longitude,
    latitude,
  };
}

function poiToPlace(poi: any): AmapPlace | null {
  const location = splitLocation(poi?.location);
  if (!location) return null;
  return {
    name: String(poi.name || ''),
    address: String(poi.address || ''),
    city: String(poi.cityname || ''),
    province: String(poi.pname || ''),
    district: String(poi.adname || ''),
    adcode: String(poi.adcode || ''),
    longitude: location[0],
    latitude: location[1],
    level: 'poi',
  };
}

export async function searchPoiAmap(params: {
  query?: string;
  city?: string;
  longitude?: number;
  latitude?: number;
  radius?: number;
  limit?: number;
}): Promise<Array<AmapPlace & { distance_m?: number; type?: string }>> {
  const key = amapKey();
  if (!key) throw new Error('AMAP_API_KEY is not configured');
  const limit = Math.max(1, Math.min(25, params.limit || 12));
  const useAround =
    params.longitude !== undefined &&
    params.latitude !== undefined &&
    Number.isFinite(params.longitude) &&
    Number.isFinite(params.latitude);
  const endpoint = useAround ? '/v3/place/around' : '/v3/place/text';
  const query = params.query ? `&keywords=${encodeURIComponent(params.query)}` : '';
  const location = useAround
    ? `&location=${params.longitude!.toFixed(6)},${params.latitude!.toFixed(6)}` +
      `&radius=${Math.max(200, Math.min(50000, params.radius || 3000))}`
    : '';
  const city = params.city ? `&city=${encodeURIComponent(params.city)}` : '';
  const url =
    `${AMAP_BASE}${endpoint}?offset=${limit}&page=1&extensions=base` +
    `${query}${location}${city}&key=${encodeURIComponent(key)}`;
  const body = await fetchJson(url);
  if (!amapOk(body)) throw amapError(body, 'Amap POI search failed');
  const pois = Array.isArray(body.pois) ? body.pois : [];
  return pois
    .map((poi: any) => {
      const place = poiToPlace(poi);
      if (!place) return null;
      return {
        ...place,
        type: String(poi.type || ''),
        distance_m: Number.isFinite(Number(poi.distance)) ? Number(poi.distance) : undefined,
      };
    })
    .filter(Boolean) as Array<AmapPlace & { distance_m?: number; type?: string }>;
}

export async function routeAmap(origin: [number, number], destination: [number, number], mode: string, city?: string) {
  const key = amapKey();
  if (!key) throw new Error('AMAP_API_KEY is not configured');
  const type = ['walking', 'bicycling', 'transit'].includes(mode) ? mode : 'driving';
  const originText = `${origin[0].toFixed(6)},${origin[1].toFixed(6)}`;
  const destinationText = `${destination[0].toFixed(6)},${destination[1].toFixed(6)}`;
  // Amap retired v3 bicycling; the live cycling service is only exposed on v4.
  const url = type === 'bicycling'
    ? `${AMAP_BASE}/v4/direction/bicycling?origin=${originText}&destination=${destinationText}&key=${encodeURIComponent(key)}`
    : type === 'transit'
      ? `${AMAP_BASE}/v3/direction/transit/integrated?origin=${originText}&destination=${destinationText}` +
        `&city=${encodeURIComponent(city || '')}&cityd=${encodeURIComponent(city || '')}&key=${encodeURIComponent(key)}`
      : `${AMAP_BASE}/v3/direction/${type}?origin=${originText}&destination=${destinationText}` +
        `&extensions=all&strategy=0&key=${encodeURIComponent(key)}`;
  const body = await fetchJson(url);
  if (type === 'bicycling') {
    if (body?.errcode !== 0) throw amapError(body, 'Amap bicycle route planning failed');
  } else if (!amapOk(body)) {
    throw amapError(body, 'Amap route planning failed');
  }
  const path = type === 'bicycling'
    ? body?.data?.paths?.[0]
    : type === 'transit'
      ? body?.route?.transits?.[0]
      : body?.route?.paths?.[0];
  if (!path) return null;

  let steps: string[] = [];
  if (type === 'transit') {
    for (const segment of path.segments || []) {
      for (const step of segment.walking?.steps || []) {
        if (step.instruction) steps.push(String(step.instruction).replace(/<[^>]+>/g, ''));
      }
      const busline = segment.bus?.buslines?.[0];
      if (busline) {
        steps.push(
          `乘坐 ${busline.name || busline.type || '公交'}：${busline.departure_stop?.name || '上车'} → ${busline.arrival_stop?.name || '下车'}` +
            (busline.via_num ? `（${busline.via_num} 站）` : ''),
        );
      }
      if (segment.railway?.name) {
        steps.push(`乘坐 ${segment.railway.name}：${segment.railway.departure_stop?.name || ''} → ${segment.railway.arrival_stop?.name || ''}`);
      }
      if (segment.taxi?.origin_name) {
        steps.push(`出租车：${segment.taxi.origin_name} → ${segment.taxi.destination_name}`);
      }
    }
  } else {
    steps = (path.steps || []).map((step: any) => String(step.instruction || '').replace(/<[^>]+>/g, ''));
  }

  const distanceM = Number(path.distance) || 0;
  const durationS = Number(path.duration) || 0;
  return {
    mode: type,
    distance_m: distanceM,
    duration_s: durationS,
    steps: steps.filter(Boolean).slice(0, 30),
    origin: originText,
    destination: destinationText,
    taxi_cost: path.tolls ? Number(path.tolls) : (path.cost ? Number(path.cost) : null),
    transfers: type === 'transit' ? Math.max(0, (path.segments?.length || 1) - 1) : 0,
  };
}

function openMeteoCodeToCondition(code: number | null | undefined): {
  condition: string;
  condition_code: string;
} {
  if (code === 0) return { condition: '晴', condition_code: 'SUNNY' };
  if ([1, 2, 3].includes(Number(code))) return { condition: '多云', condition_code: 'CLOUDY' };
  if ([45, 48].includes(Number(code))) return { condition: '阴', condition_code: 'OVERCAST' };
  if ([51, 53, 55, 56, 57, 61, 63, 66, 80, 81].includes(Number(code))) {
    return { condition: '小雨', condition_code: 'RAIN' };
  }
  if ([65, 67, 82].includes(Number(code))) return { condition: '大雨', condition_code: 'HEAVY_RAIN' };
  if ([71, 73, 75, 77, 85, 86].includes(Number(code))) return { condition: '雪', condition_code: 'SNOW' };
  if ([95, 96, 99].includes(Number(code))) return { condition: '雷阵雨', condition_code: 'THUNDERSTORM' };
  return { condition: '未知', condition_code: 'CLOUDY' };
}

function amapCondition(text: string): { condition: string; condition_code: string } {
  const value = String(text || '');
  if (/雷/.test(value)) return { condition: value || '雷阵雨', condition_code: 'THUNDERSTORM' };
  if (/暴雨|大雨/.test(value)) return { condition: value, condition_code: 'HEAVY_RAIN' };
  if (/雨/.test(value)) return { condition: value, condition_code: 'RAIN' };
  if (/雪|冰雹/.test(value)) return { condition: value, condition_code: 'SNOW' };
  if (/阴/.test(value)) return { condition: value, condition_code: 'OVERCAST' };
  if (/云/.test(value)) return { condition: value, condition_code: 'CLOUDY' };
  if (/晴/.test(value)) return { condition: value, condition_code: 'SUNNY' };
  return { condition: value || '未知', condition_code: 'CLOUDY' };
}

async function airQualityFor(latitude: number, longitude: number) {
  try {
    const body = await fetchJson(
      'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' +
        encodeURIComponent(String(latitude)) +
        '&longitude=' +
        encodeURIComponent(String(longitude)) +
        '&current=us_aqi,pm2_5,pm10,uv_index&timezone=auto',
    );
    const current = body?.current || {};
    const aqi = Number(current.us_aqi);
    const status = aqi <= 50 ? 'EXCELLENT' : aqi <= 100 ? 'GOOD' : aqi <= 150 ? 'MODERATE' : aqi <= 200 ? 'UNHEALTHY' : 'HAZARDOUS';
    return {
      aqi: Number.isFinite(aqi) ? aqi : 0,
      status,
      pm2_5: Number(current.pm2_5) || 0,
      pm10: Number(current.pm10) || 0,
      uv_index: Number(current.uv_index) || 0,
    };
  } catch {
    return { aqi: 0, status: 'GOOD', pm2_5: 0, pm10: 0, uv_index: 0 };
  }
}

async function openMeteoWeatherFor(placeName: string) {
  const geocodeUrl =
    'https://geocoding-api.open-meteo.com/v1/search?name=' +
    encodeURIComponent(placeName) +
    '&count=1&language=zh&format=json';
  const geo = await fetchJson(geocodeUrl);
  const hit = Array.isArray(geo?.results) ? geo.results[0] : null;
  if (!hit) throw new Error('No matching place found');
  const forecastUrl =
    'https://api.open-meteo.com/v1/forecast?latitude=' +
    encodeURIComponent(String(hit.latitude)) +
    '&longitude=' +
    encodeURIComponent(String(hit.longitude)) +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,surface_pressure,wind_speed_10m,weather_code' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min' +
    '&timezone=auto&forecast_days=5';
  const body = await fetchJson(forecastUrl);
  const current = body?.current || {};
  const daily = body?.daily || {};
  const condition = openMeteoCodeToCondition(current.weather_code);
  const air = await airQualityFor(Number(hit.latitude), Number(hit.longitude));
  return {
    source: 'Open-Meteo',
    place: {
      name: String(hit.name || placeName),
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
      pressure_hpa: current.surface_pressure ?? null,
      weather_code: current.weather_code ?? null,
      condition: condition.condition,
      condition_code: condition.condition_code,
      observed_at: current.time || '',
      aqi: air.aqi,
      aqi_status: air.status,
      pm2_5: air.pm2_5,
      pm10: air.pm10,
      uv_index: air.uv_index,
    },
    days: Array.isArray(daily.time)
      ? daily.time.map((date: string, index: number) => {
          const c = openMeteoCodeToCondition(daily.weather_code?.[index]);
          return {
            date,
            condition: c.condition,
            condition_code: c.condition_code,
            weather_code: daily.weather_code?.[index] ?? null,
            temperature_max_c: daily.temperature_2m_max?.[index] ?? null,
            temperature_min_c: daily.temperature_2m_min?.[index] ?? null,
          };
        })
      : [],
  };
}

export async function weatherForPlace(placeName: string) {
  const aliases: Record<string, string> = {
    Beijing: '北京',
    Shanghai: '上海',
    Shenzhen: '深圳',
    Hangzhou: '杭州',
    Chengdu: '成都',
    "Xi'an": '西安',
    Xian: '西安',
    Tokyo: '东京',
    'New York': '纽约',
    London: '伦敦',
    Paris: '巴黎',
    Singapore: '新加坡',
  };
  const requestedPlace = aliases[placeName.trim()] || placeName;
  const globalAliases: Record<string, string> = {
    Tokyo: 'Tokyo',
    '东京': 'Tokyo',
    'New York': 'New York',
    '纽约': 'New York',
    London: 'London',
    '伦敦': 'London',
    Paris: 'Paris',
    '巴黎': 'Paris',
    Singapore: 'Singapore',
    '新加坡': 'Singapore',
  };
  // Amap's weather product only covers Chinese administrative adcodes. Foreign
  // city names can be mis-geocoded to a Chinese district, so send them straight
  // to the global Open-Meteo provider.
  const globalName = globalAliases[placeName.trim()];
  if (globalName) return openMeteoWeatherFor(globalName);
  const key = amapKey();
  if (!key) return openMeteoWeatherFor(placeName);

  try {
    const geo = await geocodeAmap(requestedPlace);
    const adcode = geo?.adcode;
    if (!geo || !adcode) return openMeteoWeatherFor(requestedPlace);

    const [liveBody, forecastBody] = await Promise.all([
      fetchJson(
        `${AMAP_BASE}/v3/weather/weatherInfo?city=${encodeURIComponent(adcode)}` +
          `&extensions=base&key=${encodeURIComponent(key)}`,
      ),
      fetchJson(
        `${AMAP_BASE}/v3/weather/weatherInfo?city=${encodeURIComponent(adcode)}` +
          `&extensions=all&key=${encodeURIComponent(key)}`,
      ),
    ]);
    if (!amapOk(liveBody)) throw amapError(liveBody, 'Amap weather live lookup failed');
    if (!amapOk(forecastBody)) throw amapError(forecastBody, 'Amap weather forecast lookup failed');
    const live = Array.isArray(liveBody.lives) ? liveBody.lives[0] : null;
    const casts = Array.isArray(forecastBody.forecasts?.[0]?.casts) ? forecastBody.forecasts[0].casts : [];
    if (!live) throw new Error('Amap weather returned no live observation');

    const air = await airQualityFor(geo.latitude, geo.longitude);
    const condition = amapCondition(String(live.weather || ''));
    let pressure = 0;
    try {
      const p = await fetchJson(
        'https://api.open-meteo.com/v1/forecast?latitude=' +
          encodeURIComponent(String(geo.latitude)) +
          '&longitude=' +
          encodeURIComponent(String(geo.longitude)) +
          '&current=surface_pressure&timezone=auto',
      );
      pressure = Number(p?.current?.surface_pressure) || 0;
    } catch {
      pressure = 0;
    }

    return {
      source: '高德地图天气',
      place: {
        name: geo.city || geo.name || placeName,
        admin1: geo.province,
        country: '中国',
        latitude: geo.latitude,
        longitude: geo.longitude,
        adcode,
      },
      current: {
        temperature_c: Number(live.temperature) || null,
        apparent_temperature_c: null,
        humidity_percent: Number(live.humidity) || null,
        wind_kmh: Number(live.windpower) ? Number(live.windpower) * 3.6 : null,
        pressure_hpa: pressure || null,
        weather_code: null,
        condition: condition.condition,
        condition_code: condition.condition_code,
        observed_at: String(live.reporttime || new Date().toISOString()),
        aqi: air.aqi,
        aqi_status: air.status,
        pm2_5: air.pm2_5,
        pm10: air.pm10,
        uv_index: air.uv_index,
        wind_direction: String(live.winddirection || ''),
      },
      days: casts.map((cast: any) => {
        const c = amapCondition(String(cast.dayweather || cast.nightweather || ''));
        return {
          date: String(cast.date || ''),
          condition: c.condition,
          condition_code: c.condition_code,
          weather_code: null,
          temperature_max_c: Number(cast.daytemp) || null,
          temperature_min_c: Number(cast.nighttemp) || null,
        };
      }),
    };
  } catch (error: any) {
    console.warn('[Amap weather] falling back to Open-Meteo:', error?.message || error);
    return openMeteoWeatherFor(requestedPlace);
  }
}

workbenchRouter.get('/workbench/weather', async (req: Request, res: Response) => {
  const place = String(req.query.place || '').trim() || DEFAULT_PLACE;
  try {
    const payload = await weatherForPlace(place);
    res.json({ success: true, ...payload });
  } catch (error: any) {
    return fail(res, 502, 'WEATHER_UNAVAILABLE', error?.message || 'Weather lookup failed');
  }
});

workbenchRouter.get('/workbench/geocode', async (req: Request, res: Response) => {
  const query = String(req.query.address || req.query.query || '').trim();
  const city = String(req.query.city || '').trim() || undefined;
  if (!query) return fail(res, 400, 'QUERY_REQUIRED', 'address is required.');
  try {
    const place = await geocodeAmap(query, city);
    if (!place) {
      const pois = await searchPoiAmap({ query, city, limit: 1 });
      return res.json({ success: true, query, place: pois[0] || null, source: '高德地图' });
    }
    return res.json({ success: true, query, place, source: '高德地图' });
  } catch (error: any) {
    return fail(res, 502, 'GEOCODE_UNAVAILABLE', error?.message || 'Geocoding failed');
  }
});

workbenchRouter.get('/workbench/regeo', async (req: Request, res: Response) => {
  const longitude = Number(req.query.longitude);
  const latitude = Number(req.query.latitude);
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) {
    return fail(res, 400, 'INVALID_COORDINATES', 'longitude and latitude are required.');
  }
  try {
    const place = await reverseGeocodeAmap(longitude, latitude);
    if (!place) return res.json({ success: true, place: null });
    return res.json({ success: true, place, source: '高德地图' });
  } catch (error: any) {
    return fail(res, 502, 'REVERSE_GEOCODE_UNAVAILABLE', error?.message || 'Reverse geocoding failed');
  }
});

workbenchRouter.get('/workbench/poi', async (req: Request, res: Response) => {
  const query = String(req.query.query || '').trim();
  const city = String(req.query.city || '').trim() || undefined;
  const longitude = Number(req.query.longitude);
  const latitude = Number(req.query.latitude);
  const radius = Number(req.query.radius) || 3000;
  try {
    const pois = await searchPoiAmap({
      query: query || undefined,
      city,
      longitude: Number.isFinite(longitude) ? longitude : undefined,
      latitude: Number.isFinite(latitude) ? latitude : undefined,
      radius,
      limit: Number(req.query.limit) || 12,
    });
    return res.json({ success: true, query, city: city || '', items: pois, source: '高德地图' });
  } catch (error: any) {
    return fail(res, 502, 'POI_UNAVAILABLE', error?.message || 'POI search failed');
  }
});

workbenchRouter.get('/workbench/route', async (req: Request, res: Response) => {
  const origin = splitLocation(req.query.origin);
  const destination = splitLocation(req.query.destination);
  if (!origin || !destination) {
    return fail(res, 400, 'INVALID_ROUTE', 'origin and destination must be longitude,latitude pairs.');
  }
  try {
    const route = await routeAmap(origin, destination, String(req.query.mode || 'driving'), String(req.query.city || '').trim() || undefined);
    if (!route) return res.json({ success: true, route: null });
    return res.json({ success: true, route, source: '高德地图' });
  } catch (error: any) {
    return fail(res, 502, 'ROUTE_UNAVAILABLE', error?.message || 'Route planning failed');
  }
});

workbenchRouter.get('/workbench/place', async (req: Request, res: Response) => {
  const query = String(req.query.query || '').trim() || DEFAULT_MAP_QUERY;
  const city = String(req.query.city || '').trim();
  try {
    const results = city
      ? await searchPoiAmap({ query, city, limit: 1 })
      : await searchPoiAmap({ query, limit: 1 });
    const poi = results[0];
    if (!poi) {
      const geocoded = await geocodeAmap(query, city || undefined);
      return res.json({ success: true, query, place: geocoded });
    }
    res.json({
      success: true,
      query,
      place: {
        name: poi.name || query,
        address: poi.address || '',
        city: poi.city || '',
        admin1: poi.province || '',
        longitude: poi.longitude,
        latitude: poi.latitude,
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
    const upstream = await fetchImage(url, 15000);
    if (!upstream || !upstream.ok) return fail(res, 502, 'MAP_UNAVAILABLE', 'The map provider rejected the request.');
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


// Chat grounding: answer live weather / map questions from the same Amap and
// Open-Meteo sources used by the workbench, instead of letting a small local
// model claim it has no real-time data.
const GEO_CITY_HINTS: Array<[string, string]> = [
  ['西安', '西安'],
  ["Xi'an", '西安'],
  ['Xian', '西安'],
  ['北京', '北京'],
  ['Beijing', '北京'],
  ['上海', '上海'],
  ['Shanghai', '上海'],
  ['深圳', '深圳'],
  ['Shenzhen', '深圳'],
  ['杭州', '杭州'],
  ['Hangzhou', '杭州'],
  ['成都', '成都'],
  ['Chengdu', '成都'],
  ['纽约', '纽约'],
  ['New York', '纽约'],
  ['东京', '东京'],
  ['Tokyo', '东京'],
  ['伦敦', '伦敦'],
  ['London', '伦敦'],
  ['巴黎', '巴黎'],
  ['Paris', '巴黎'],
  ['新加坡', '新加坡'],
  ['Singapore', '新加坡'],
];

function findGeoCity(prompt: string): string | null {
  const lower = prompt.toLowerCase();
  for (const [hint, city] of GEO_CITY_HINTS) {
    if (prompt.includes(hint) || lower.includes(hint.toLowerCase())) return city;
  }
  return null;
}

function isCodeTroubleshooting(prompt: string): boolean {
  return /bug|报错|错误|异常|接口|代码|开发|修复|部署|超时|timeout|failed|stack trace|(?:查询|功能|页面|地图|天气).{0,10}(?:问题|故障|坏了|不正常|不能用|用不了|查不了)/i.test(prompt);
}

function formatWeatherContext(
  payload: Awaited<ReturnType<typeof weatherForPlace>>,
): LiveGeoResult {
  const current: any = payload.current || {};
  const days = Array.isArray(payload.days) ? payload.days.slice(0, 5) : [];
  const dayLines = days.map((d: any) => {
    const high = Number.isFinite(Number(d.temperature_max_c)) ? `${Math.round(Number(d.temperature_max_c))}°C` : '—';
    const low = Number.isFinite(Number(d.temperature_min_c)) ? `${Math.round(Number(d.temperature_min_c))}°C` : '—';
    return `- ${d.date}: ${d.condition || '未知'}，最高 ${high}，最低 ${low}`;
  });
  const context = [
    '[实时天气工具结果]',
    `数据源: ${payload.source}`,
    `地点: ${payload.place?.name || ''}${payload.place?.admin1 ? `，${payload.place.admin1}` : ''}`,
    `当前: ${current.temperature_c ?? '—'}°C，${current.condition || '未知'}，湿度 ${current.humidity_percent ?? '—'}%，风 ${current.wind_kmh ?? '—'} km/h${current.wind_direction ? `（${current.wind_direction}）` : ''}，AQI ${current.aqi ?? '—'}（${current.aqi_status || '未知'}）`,
    `观测时间: ${current.observed_at || '—'}`,
    dayLines.length ? `未来天气:\n${dayLines.join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const answer = [
    `**${payload.place?.name || '当前位置'}实时天气**（${payload.source}）`,
    `- 当前：${current.temperature_c ?? '—'}°C，${current.condition || '未知'}`,
    `- 湿度：${current.humidity_percent ?? '—'}%，风：${current.wind_kmh ?? '—'} km/h${current.wind_direction ? `（${current.wind_direction}）` : ''}`,
    `- 空气质量：AQI ${current.aqi ?? '—'}（${current.aqi_status || '未知'}）`,
    days.length
      ? `\n**未来几天**\n${days
          .slice(0, 3)
          .map((d: any) => `- ${d.date}：${d.condition || '未知'}，${Math.round(Number(d.temperature_min_c))}～${Math.round(Number(d.temperature_max_c))}°C`)
          .join('\n')}`
      : '',
    `\n观测时间：${current.observed_at || '—'}`,
  ]
    .filter(Boolean)
    .join('\n');
  return { context, answer };
}

function formatPoiContext(
  city: string,
  query: string,
  places: Array<AmapPlace & { distance_m?: number; type?: string }>,
): LiveGeoResult {
  const lines = places.slice(0, 8).map((p, index) => {
    const distance = Number.isFinite(Number(p.distance_m)) ? `，约 ${Math.round(Number(p.distance_m))} 米` : '';
    const type = p.type ? `（${p.type.split(';').slice(-1)[0]}）` : '';
    return `${index + 1}. **${p.name}**${type}${distance}\n   ${p.address || p.city || city}`;
  });
  const context = [
    '[实时地图工具结果]',
    `地点: ${city}｜检索: ${query}`,
    lines.length ? `高德地图返回:\n${lines.join('\n')}` : '高德地图未返回可用地点。',
  ].join('\n');
  const answer = lines.length
    ? `**${city} · ${query} 的高德实时结果**\n\n${lines.join('\n')}`
    : `高德地图没有返回“${query}”附近的地点，请换一个更具体的关键词。`;
  return { context, answer };
}

export interface LiveGeoResult {
  context: string;
  answer: string;
}

export async function buildLiveGeoContext(prompt: string): Promise<LiveGeoResult | null> {
  const text = String(prompt || '').trim();
  if (!text || isCodeTroubleshooting(text)) return null;
  const city = findGeoCity(text);

  const weatherIntent = /天气|气温|温度|下雨|降雨|湿度|空气质量|aqi|weather|forecast|temperature/i.test(text);
  if (weatherIntent) {
    const place = city || DEFAULT_PLACE;
    try {
      return formatWeatherContext(await weatherForPlace(place));
    } catch (error: any) {
      const message = `实时天气服务暂不可用：${error?.message || 'unknown'}`;
      return { context: `[实时天气工具失败]\n地点: ${place}\n${message}`, answer: message };
    }
  }

  const mapIntent = /地图|附近|周边|路线|导航|怎么走|多远|距离|地点|在哪|poi|map|route|nearby|direction/i.test(text);
  if (!mapIntent) return null;

  const routeMatch = text.match(/从(.{2,40}?)(?:到|去)(.{2,40}?)(?:怎么走|路线|导航|多远|距离|开车|驾车|步行|骑行|公交|地铁|$)/);
  if (routeMatch) {
    const originName = routeMatch[1].replace(/[，。！？?]/g, '').trim();
    const destinationName = routeMatch[2].replace(/[，。！？?]/g, '').trim();
    try {
      const [origin, destination] = await Promise.all([
        geocodeAmap(originName, city || undefined),
        geocodeAmap(destinationName, city || undefined),
      ]);
      if (!origin || !destination) {
        const answer = `无法在高德地图定位起点或终点（${originName} → ${destinationName}）。`;
        return { context: `[实时地图工具结果]\n${answer}`, answer };
      }
      const mode = /步行/.test(text) ? 'walking' : /骑行/.test(text) ? 'bicycling' : /公交|地铁/.test(text) ? 'transit' : 'driving';
      const route = await routeAmap([origin.longitude, origin.latitude], [destination.longitude, destination.latitude], mode, city || undefined);
      if (!route) {
        const answer = `高德地图未返回 ${originName} 到 ${destinationName} 的可用路线。`;
        return { context: `[实时地图工具结果]\n${answer}`, answer };
      }
      const distance = route.distance_m >= 1000 ? `${(route.distance_m / 1000).toFixed(1)} km` : `${route.distance_m} m`;
      const duration = route.duration_s >= 3600 ? `${(route.duration_s / 3600).toFixed(1)} 小时` : `${Math.round(route.duration_s / 60)} 分钟`;
      const steps = route.steps?.slice(0, 5) || [];
      const context = [
        '[实时地图工具结果]',
        `路线: ${originName} → ${destinationName}（${route.mode}）`,
        `距离: ${distance}，预计耗时: ${duration}`,
        steps.length ? `前几段导航:\n${steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      const answer = [
        `**${originName} → ${destinationName}**（高德地图 · ${route.mode}）`,
        `- 距离：${distance}`,
        `- 预计耗时：${duration}`,
        steps.length ? `\n**简要路线**\n${steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      return { context, answer };
    } catch (error: any) {
      const message = `路线服务暂不可用：${error?.message || 'unknown'}`;
      return { context: `[实时地图工具失败]\n${originName} → ${destinationName}\n${message}`, answer: message };
    }
  }

  const query = text
    .replace(/帮我|请|查一下|查询|看看|看一下|搜索|地图|附近|周边|有什么|推荐|在哪里|在哪|路线|导航|怎么走/g, ' ')
    .replace(/[，。！？?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const effectiveQuery = query || city;
  if (!effectiveQuery) return null;
  try {
    const places = await searchPoiAmap({ query: effectiveQuery, city: city || undefined, limit: 8 });
    return formatPoiContext(city || '中国', effectiveQuery, places);
  } catch (error: any) {
    const message = `地图服务暂不可用：${error?.message || 'unknown'}`;
    return { context: `[实时地图工具失败]\n检索: ${effectiveQuery}\n${message}`, answer: message };
  }
}
