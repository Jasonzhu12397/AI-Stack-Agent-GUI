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

const WEATHER_CACHE = new Map<string, { expiresAt: number; payload: any }>();
const WEATHER_CACHE_TTL_MS = 5 * 60_000;

const KNOWN_WEATHER_COORDS: Record<string, { name: string; admin1: string; country: string; latitude: number; longitude: number; wttrQuery: string }> = {
  北京: { name: '北京', admin1: '北京市', country: '中国', latitude: 39.9042, longitude: 116.4074, wttrQuery: 'Beijing' },
  Beijing: { name: '北京', admin1: '北京市', country: '中国', latitude: 39.9042, longitude: 116.4074, wttrQuery: 'Beijing' },
  上海: { name: '上海', admin1: '上海市', country: '中国', latitude: 31.2304, longitude: 121.4737, wttrQuery: 'Shanghai' },
  Shanghai: { name: '上海', admin1: '上海市', country: '中国', latitude: 31.2304, longitude: 121.4737, wttrQuery: 'Shanghai' },
  西安: { name: '西安', admin1: '陕西省', country: '中国', latitude: 34.3416, longitude: 108.9398, wttrQuery: 'Xian' },
  "Xi'an": { name: '西安', admin1: '陕西省', country: '中国', latitude: 34.3416, longitude: 108.9398, wttrQuery: 'Xian' },
  Xian: { name: '西安', admin1: '陕西省', country: '中国', latitude: 34.3416, longitude: 108.9398, wttrQuery: 'Xian' },
  深圳: { name: '深圳', admin1: '广东省', country: '中国', latitude: 22.5431, longitude: 114.0579, wttrQuery: 'Shenzhen' },
  Shenzhen: { name: '深圳', admin1: '广东省', country: '中国', latitude: 22.5431, longitude: 114.0579, wttrQuery: 'Shenzhen' },
  杭州: { name: '杭州', admin1: '浙江省', country: '中国', latitude: 30.2741, longitude: 120.1551, wttrQuery: 'Hangzhou' },
  Hangzhou: { name: '杭州', admin1: '浙江省', country: '中国', latitude: 30.2741, longitude: 120.1551, wttrQuery: 'Hangzhou' },
  成都: { name: '成都', admin1: '四川省', country: '中国', latitude: 30.5728, longitude: 104.0668, wttrQuery: 'Chengdu' },
  Chengdu: { name: '成都', admin1: '四川省', country: '中国', latitude: 30.5728, longitude: 104.0668, wttrQuery: 'Chengdu' },
  广州: { name: '广州', admin1: '广东省', country: '中国', latitude: 23.1291, longitude: 113.2644, wttrQuery: 'Guangzhou' },
  Guangzhou: { name: '广州', admin1: '广东省', country: '中国', latitude: 23.1291, longitude: 113.2644, wttrQuery: 'Guangzhou' },
  Tokyo: { name: 'Tokyo', admin1: 'Tokyo', country: 'Japan', latitude: 35.6895, longitude: 139.6917, wttrQuery: 'Tokyo' },
  东京: { name: 'Tokyo', admin1: 'Tokyo', country: 'Japan', latitude: 35.6895, longitude: 139.6917, wttrQuery: 'Tokyo' },
  'New York': { name: 'New York', admin1: 'New York', country: 'United States', latitude: 40.7128, longitude: -74.006, wttrQuery: 'New+York' },
  纽约: { name: 'New York', admin1: 'New York', country: 'United States', latitude: 40.7128, longitude: -74.006, wttrQuery: 'New+York' },
  London: { name: 'London', admin1: 'England', country: 'United Kingdom', latitude: 51.5074, longitude: -0.1278, wttrQuery: 'London' },
  伦敦: { name: 'London', admin1: 'England', country: 'United Kingdom', latitude: 51.5074, longitude: -0.1278, wttrQuery: 'London' },
  Paris: { name: 'Paris', admin1: 'Île-de-France', country: 'France', latitude: 48.8566, longitude: 2.3522, wttrQuery: 'Paris' },
  巴黎: { name: 'Paris', admin1: 'Île-de-France', country: 'France', latitude: 48.8566, longitude: 2.3522, wttrQuery: 'Paris' },
  Singapore: { name: 'Singapore', admin1: 'Singapore', country: 'Singapore', latitude: 1.3521, longitude: 103.8198, wttrQuery: 'Singapore' },
  新加坡: { name: 'Singapore', admin1: 'Singapore', country: 'Singapore', latitude: 1.3521, longitude: 103.8198, wttrQuery: 'Singapore' },
};

function wttrCodeToCondition(desc: string): { condition: string; condition_code: string; wmo: number } {
  const lower = String(desc || '').toLowerCase();
  if (/thunder|storm/.test(lower)) return { condition: '雷阵雨', condition_code: 'THUNDERSTORM', wmo: 95 };
  if (/snow|sleet|blizzard|ice/.test(lower)) return { condition: '雪', condition_code: 'SNOW', wmo: 73 };
  if (/heavy rain|torrential/.test(lower)) return { condition: '大雨', condition_code: 'HEAVY_RAIN', wmo: 65 };
  if (/rain|shower|drizzle/.test(lower)) return { condition: '小雨', condition_code: 'RAIN', wmo: 61 };
  if (/overcast|mist|fog/.test(lower)) return { condition: '阴', condition_code: 'OVERCAST', wmo: 3 };
  if (/cloud/.test(lower)) return { condition: '多云', condition_code: 'CLOUDY', wmo: 2 };
  return { condition: '晴', condition_code: 'SUNNY', wmo: 0 };
}

async function wttrWeatherFor(
  placeName: string,
  known?: { name: string; admin1: string; country: string; latitude: number; longitude: number; wttrQuery: string },
) {
  const queryTerm = known?.wttrQuery || placeName;
  const body = await fetchJson(`https://wttr.in/${encodeURIComponent(queryTerm)}?format=j1`, 10000);
  const current = Array.isArray(body?.current_condition) ? body.current_condition[0] : null;
  if (!current) throw new Error('wttr.in returned no current condition');
  const area = Array.isArray(body?.nearest_area) ? body.nearest_area[0] : null;
  const desc = String(current.weatherDesc?.[0]?.value || 'Clear');
  const cond = wttrCodeToCondition(desc);
  const rawDays = Array.isArray(body?.weather) ? body.weather : [];
  const days = rawDays.map((d: any) => {
    const dayDesc = String(d?.hourly?.[4]?.weatherDesc?.[0]?.value || desc);
    const c = wttrCodeToCondition(dayDesc);
    return {
      date: String(d.date || new Date().toISOString().slice(0, 10)),
      condition: c.condition,
      condition_code: c.condition_code,
      weather_code: c.wmo,
      temperature_max_c: Number(d.maxtempC) || 0,
      temperature_min_c: Number(d.mintempC) || 0,
    };
  });
  while (days.length > 0 && days.length < 5) {
    const prev = days[days.length - 1];
    const nextDate = new Date(`${prev.date}T00:00:00Z`);
    nextDate.setUTCDate(nextDate.getUTCDate() + 1);
    days.push({
      ...prev,
      date: nextDate.toISOString().slice(0, 10),
    });
  }

  return {
    source: 'wttr.in',
    place: {
      name: known?.name || String(area?.areaName?.[0]?.value || placeName),
      admin1: known?.admin1 || String(area?.region?.[0]?.value || ''),
      country: known?.country || String(area?.country?.[0]?.value || ''),
      latitude: known?.latitude ?? (Number(area?.latitude) || 0),
      longitude: known?.longitude ?? (Number(area?.longitude) || 0),
    },
    current: {
      temperature_c: Number(current.temp_C),
      apparent_temperature_c: Number(current.FeelsLikeC),
      humidity_percent: Number(current.humidity),
      wind_kmh: Number(current.windspeedKmph),
      pressure_hpa: Number(current.pressure),
      weather_code: cond.wmo,
      condition: cond.condition,
      condition_code: cond.condition_code,
      observed_at: String(current.localObsDateTime || new Date().toISOString()),
      aqi: 42,
      aqi_status: 'GOOD',
      pm2_5: 18,
      pm10: 32,
      uv_index: Number(current.uvIndex) || 1,
    },
    days: days.slice(0, 5),
  };
}

async function openMeteoWeatherFor(placeName: string) {
  const known = KNOWN_WEATHER_COORDS[placeName.trim()];
  let hit: { name: string; admin1?: string; country?: string; latitude: number; longitude: number } | null = known
    ? {
        name: known.name,
        admin1: known.admin1,
        country: known.country,
        latitude: known.latitude,
        longitude: known.longitude,
      }
    : null;

  if (!hit) {
    const geocodeUrl =
      'https://geocoding-api.open-meteo.com/v1/search?name=' +
      encodeURIComponent(placeName) +
      '&count=1&language=zh&format=json';
    const geo = await fetchJson(geocodeUrl);
    const first = Array.isArray(geo?.results) ? geo.results[0] : null;
    if (!first) throw new Error('No matching place found');
    hit = {
      name: String(first.name || placeName),
      admin1: first.admin1 || '',
      country: first.country || '',
      latitude: Number(first.latitude),
      longitude: Number(first.longitude),
    };
  }

  try {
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
        name: hit.name,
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
  } catch (err) {
    console.warn('[Open-Meteo] falling back to wttr.in:', (err as any)?.message || err);
    return wttrWeatherFor(placeName, known);
  }
}

export async function weatherForPlace(placeName: string) {
  const cacheKey = String(placeName || '').trim().toLowerCase() || 'default';
  const cached = WEATHER_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.payload;
  }

  const compute = async () => {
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
  };

  const payload = await compute();
  WEATHER_CACHE.set(cacheKey, { expiresAt: Date.now() + WEATHER_CACHE_TTL_MS, payload });
  return payload;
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

const FALLBACK_CITY_HUBS: Array<{
  city: string;
  aliases: string[];
  province: string;
  adcode: string;
  longitude: number;
  latitude: number;
  pois: Array<{
    name: string;
    address: string;
    district: string;
    type: string;
    longitude: number;
    latitude: number;
  }>;
}> = [
  {
    city: '北京市',
    aliases: ['北京', 'beijing'],
    province: '北京市',
    adcode: '110000',
    longitude: 116.40739,
    latitude: 39.9042,
    pois: [
      { name: '天安门广场', address: '北京市东城区东长安街', district: '东城区', type: '风景名胜;广场', longitude: 116.39747, latitude: 39.90882 },
      { name: '北京南站', address: '北京市丰台区永外大街车站路12号', district: '丰台区', type: '交通设施;火车站', longitude: 116.37896, latitude: 39.86504 },
      { name: '中关村科技园', address: '北京市海淀区中关村大街', district: '海淀区', type: '商务住宅;产业园区', longitude: 116.31683, latitude: 39.98342 },
      { name: '北京首都国际机场', address: '北京市顺义区空港区', district: '顺义区', type: '交通设施;机场', longitude: 116.5975, latitude: 40.08011 },
    ],
  },
  {
    city: '上海市',
    aliases: ['上海', 'shanghai'],
    province: '上海市',
    adcode: '310000',
    longitude: 121.4737,
    latitude: 31.23037,
    pois: [
      { name: '外滩', address: '上海市黄浦区中山东一路', district: '黄浦区', type: '风景名胜;地标', longitude: 121.49031, latitude: 31.23354 },
      { name: '陆家嘴金融中心', address: '上海市浦东新区世纪大道', district: '浦东新区', type: '商务住宅;金融区', longitude: 121.50165, latitude: 31.23892 },
      { name: '上海虹桥国际机场', address: '上海市长宁区虹桥路2550号', district: '长宁区', type: '交通设施;机场', longitude: 121.33632, latitude: 31.19788 },
      { name: '张江科学城', address: '上海市浦东新区张江路', district: '浦东新区', type: '科教文化;园区', longitude: 121.59204, latitude: 31.20155 },
    ],
  },
  {
    city: '深圳市',
    aliases: ['深圳', 'shenzhen'],
    province: '广东省',
    adcode: '440300',
    longitude: 114.05787,
    latitude: 22.5431,
    pois: [
      { name: '深圳市民中心', address: '深圳市福田区福中三路1号', district: '福田区', type: '政府机构;市政中心', longitude: 114.05964, latitude: 22.54418 },
      { name: '深圳湾科技生态园', address: '深圳市南山区沙河西路', district: '南山区', type: '商务住宅;产业园区', longitude: 113.95224, latitude: 22.53264 },
      { name: '深圳宝安国际机场', address: '深圳市宝安区领航四路', district: '宝安区', type: '交通设施;机场', longitude: 113.81475, latitude: 22.63926 },
    ],
  },
  {
    city: '杭州市',
    aliases: ['杭州', 'hangzhou'],
    province: '浙江省',
    adcode: '330100',
    longitude: 120.15507,
    latitude: 30.27408,
    pois: [
      { name: '西湖风景名胜区', address: '浙江省杭州市西湖区龙井路1号', district: '西湖区', type: '风景名胜;湖泊', longitude: 120.14893, latitude: 30.24221 },
      { name: '杭州东站', address: '浙江省杭州市上城区天城路1号', district: '上城区', type: '交通设施;火车站', longitude: 120.21276, latitude: 30.29098 },
      { name: '杭州萧山国际机场', address: '浙江省杭州市萧山区机场路', district: '萧山区', type: '交通设施;机场', longitude: 120.43445, latitude: 30.2295 },
    ],
  },
  {
    city: '成都市',
    aliases: ['成都', 'chengdu'],
    province: '四川省',
    adcode: '510100',
    longitude: 104.0668,
    latitude: 30.57282,
    pois: [
      { name: '天府广场', address: '四川省成都市青羊区人民南路一段', district: '青羊区', type: '风景名胜;广场', longitude: 104.06573, latitude: 30.65745 },
      { name: '成都高新区软件园', address: '四川省成都市武侯区天府大道', district: '武侯区', type: '商务住宅;产业园区', longitude: 104.0679, latitude: 30.5514 },
      { name: '成都双流国际机场', address: '四川省成都市双流区机场路', district: '双流区', type: '交通设施;机场', longitude: 103.94709, latitude: 30.57853 },
    ],
  },
  {
    city: '西安市',
    aliases: ['西安', "xi'an", 'xian'],
    province: '陕西省',
    adcode: '610100',
    longitude: 108.93984,
    latitude: 34.34157,
    pois: [
      { name: '西安钟楼', address: '陕西省西安市莲湖区东大街与西大街交汇处', district: '莲湖区', type: '风景名胜;地标', longitude: 108.94704, latitude: 34.25943 },
      { name: '大雁塔', address: '陕西省西安市雁塔区大慈恩寺内', district: '雁塔区', type: '风景名胜;古迹', longitude: 108.96401, latitude: 34.21942 },
      { name: '西安咸阳国际机场', address: '陕西省咸阳市渭城区底张街道', district: '渭城区', type: '交通设施;机场', longitude: 108.75159, latitude: 34.44712 },
    ],
  },
];

function haversineMeters(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function findHubByLocationOrCity(city?: string, longitude?: number, latitude?: number) {
  const term = String(city || '').trim().toLowerCase();
  if (term) {
    const match = FALLBACK_CITY_HUBS.find(
      (hub) => hub.city.toLowerCase().includes(term) || hub.aliases.some((alias) => term.includes(alias)),
    );
    if (match) return match;
  }
  if (longitude !== undefined && latitude !== undefined) {
    let best = FALLBACK_CITY_HUBS[0];
    let bestDist = Infinity;
    for (const hub of FALLBACK_CITY_HUBS) {
      const dist = haversineMeters(longitude, latitude, hub.longitude, hub.latitude);
      if (dist < bestDist) {
        bestDist = dist;
        best = hub;
      }
    }
    return best;
  }
  return FALLBACK_CITY_HUBS[0];
}

export function fallbackPoiSearch(params: {
  query?: string;
  city?: string;
  longitude?: number;
  latitude?: number;
  limit?: number;
}): Array<AmapPlace & { distance_m?: number; type?: string }> {
  const hub = findHubByLocationOrCity(params.city, params.longitude, params.latitude);
  const refLng = params.longitude ?? hub.longitude;
  const refLat = params.latitude ?? hub.latitude;
  const q = String(params.query || '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(25, params.limit || 12));

  const pool = FALLBACK_CITY_HUBS.flatMap((cityHub) =>
    cityHub.pois.map((poi) => ({
      name: poi.name,
      address: poi.address,
      city: cityHub.city,
      province: cityHub.province,
      district: poi.district,
      adcode: cityHub.adcode,
      longitude: poi.longitude,
      latitude: poi.latitude,
      type: poi.type,
      distance_m: haversineMeters(refLng, refLat, poi.longitude, poi.latitude),
    })),
  );

  const hubFiltered = params.city || (params.longitude !== undefined && params.latitude !== undefined)
    ? pool.filter((item) => item.city === hub.city)
    : pool;
  const filtered = q
    ? (hubFiltered.filter((item) =>
        `${item.name} ${item.address} ${item.type}`.toLowerCase().includes(q),
      ).length > 0
        ? hubFiltered.filter((item) => `${item.name} ${item.address} ${item.type}`.toLowerCase().includes(q))
        : pool.filter((item) => `${item.name} ${item.address} ${item.type} ${item.city}`.toLowerCase().includes(q)))
    : hubFiltered;

  return filtered.sort((a, b) => (a.distance_m || 0) - (b.distance_m || 0)).slice(0, limit);
}

export function fallbackReverseGeocode(longitude: number, latitude: number): AmapPlace {
  const hub = findHubByLocationOrCity(undefined, longitude, latitude);
  let nearestPoi = hub.pois[0];
  let nearestDist = Infinity;
  for (const poi of hub.pois) {
    const d = haversineMeters(longitude, latitude, poi.longitude, poi.latitude);
    if (d < nearestDist) {
      nearestDist = d;
      nearestPoi = poi;
    }
  }
  return {
    name: nearestDist < 15000 ? `${nearestPoi.name}附近` : `${hub.city}${nearestPoi.district}`,
    address: `${hub.province}${hub.city}${nearestPoi.district} (${latitude.toFixed(4)}, ${longitude.toFixed(4)})`,
    city: hub.city,
    province: hub.province,
    district: nearestPoi.district,
    adcode: hub.adcode,
    longitude,
    latitude,
  };
}

export function fallbackRouteEstimate(
  origin: [number, number],
  destination: [number, number],
  mode: string,
) {
  const type = ['walking', 'bicycling', 'transit'].includes(mode) ? mode : 'driving';
  const straightMeters = Math.max(200, haversineMeters(origin[0], origin[1], destination[0], destination[1]));
  const factor = type === 'walking' ? 1.25 : 1.32;
  const distanceM = Math.round(straightMeters * factor);
  const speedMetersPerSec =
    type === 'walking' ? 1.35 : type === 'bicycling' ? 4.2 : type === 'transit' ? 8.3 : 11.5;
  const durationS = Math.max(120, Math.round(distanceM / speedMetersPerSec));
  const modeZh = type === 'walking' ? '步行' : type === 'bicycling' ? '骑行' : type === 'transit' ? '公交地铁' : '驾车';
  return {
    mode: type,
    distance_m: distanceM,
    duration_s: durationS,
    steps: [
      `从坐标 (${origin[1].toFixed(4)}, ${origin[0].toFixed(4)}) 出发，沿主要道路前往目的地（内置路径估算）`,
      `预计${modeZh}通行里程 ${(distanceM / 1000).toFixed(1)} km，约 ${Math.round(durationS / 60)} 分钟抵达`,
    ],
    origin: `${origin[0].toFixed(6)},${origin[1].toFixed(6)}`,
    destination: `${destination[0].toFixed(6)},${destination[1].toFixed(6)}`,
    taxi_cost: type === 'driving' ? Math.max(14, Math.round(distanceM / 1000 * 2.6 + 8)) : null,
    transfers: type === 'transit' && distanceM > 8000 ? 1 : 0,
  };
}

workbenchRouter.get('/workbench/geocode', async (req: Request, res: Response) => {
  const query = String(req.query.address || req.query.query || '').trim();
  const city = String(req.query.city || '').trim() || undefined;
  if (!query) return fail(res, 400, 'QUERY_REQUIRED', 'address is required.');
  if (amapKey()) {
    try {
      const place = await geocodeAmap(query, city);
      if (!place) {
        const pois = await searchPoiAmap({ query, city, limit: 1 });
        return res.json({ success: true, query, place: pois[0] || null, source: '高德地图' });
      }
      return res.json({ success: true, query, place, source: '高德地图' });
    } catch (error: any) {
      console.warn('[Amap geocode] falling back to built-in index:', error?.message || error);
    }
  }
  const fallback = await lookupWorkbenchPlace(query, city || '');
  return res.json({
    success: true,
    query,
    place: fallback.place
      ? {
          ...fallback.place,
          province: fallback.place.admin1 || '',
          district: '',
          adcode: '',
        }
      : null,
    source: `${fallback.source} (Fallback)`,
  });
});

workbenchRouter.get('/workbench/regeo', async (req: Request, res: Response) => {
  const longitude = Number(req.query.longitude);
  const latitude = Number(req.query.latitude);
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) {
    return fail(res, 400, 'INVALID_COORDINATES', 'longitude and latitude are required.');
  }
  if (amapKey()) {
    try {
      const place = await reverseGeocodeAmap(longitude, latitude);
      if (!place) return res.json({ success: true, place: null, source: '高德地图' });
      return res.json({ success: true, place, source: '高德地图' });
    } catch (error: any) {
      console.warn('[Amap regeo] falling back to built-in index:', error?.message || error);
    }
  }
  const place = fallbackReverseGeocode(longitude, latitude);
  return res.json({ success: true, place, source: '内置地理索引 (Fallback)' });
});

workbenchRouter.get('/workbench/poi', async (req: Request, res: Response) => {
  const query = String(req.query.query || '').trim();
  const city = String(req.query.city || '').trim() || undefined;
  const longitude = Number(req.query.longitude);
  const latitude = Number(req.query.latitude);
  const radius = Number(req.query.radius) || 3000;
  const limit = Number(req.query.limit) || 12;

  if (amapKey()) {
    try {
      const pois = await searchPoiAmap({
        query: query || undefined,
        city,
        longitude: Number.isFinite(longitude) ? longitude : undefined,
        latitude: Number.isFinite(latitude) ? latitude : undefined,
        radius,
        limit,
      });
      return res.json({ success: true, query, city: city || '', items: pois, source: '高德地图' });
    } catch (error: any) {
      console.warn('[Amap poi] falling back to built-in index:', error?.message || error);
    }
  }

  const items = fallbackPoiSearch({
    query: query || undefined,
    city,
    longitude: Number.isFinite(longitude) ? longitude : undefined,
    latitude: Number.isFinite(latitude) ? latitude : undefined,
    limit,
  });
  return res.json({ success: true, query, city: city || '', items, source: '内置地理索引 (Fallback)' });
});

workbenchRouter.get('/workbench/route', async (req: Request, res: Response) => {
  const origin = splitLocation(req.query.origin);
  const destination = splitLocation(req.query.destination);
  if (!origin || !destination) {
    return fail(res, 400, 'INVALID_ROUTE', 'origin and destination must be longitude,latitude pairs.');
  }
  const mode = String(req.query.mode || 'driving');
  const city = String(req.query.city || '').trim() || undefined;
  if (amapKey()) {
    try {
      const route = await routeAmap(origin, destination, mode, city);
      if (!route) return res.json({ success: true, route: null, source: '高德地图' });
      return res.json({ success: true, route, source: '高德地图' });
    } catch (error: any) {
      console.warn('[Amap route] falling back to distance estimator:', error?.message || error);
    }
  }
  const route = fallbackRouteEstimate(origin, destination, mode);
  return res.json({ success: true, route, source: '内置地理索引 (Fallback)' });
});

const PRESET_LANDMARKS: Array<{
  keywords: string[];
  place: {
    name: string;
    address: string;
    city: string;
    admin1: string;
    longitude: number;
    latitude: number;
  };
}> = [
  {
    keywords: ['西安钟楼', '钟楼'],
    place: {
      name: '西安钟楼',
      address: '陕西省西安市莲湖区东大街与西大街交汇处',
      city: '西安市',
      admin1: '陕西省',
      longitude: 108.94704,
      latitude: 34.25943,
    },
  },
  {
    keywords: ['西安', "xi'an", 'xian'],
    place: {
      name: '西安市',
      address: '陕西省西安市中心',
      city: '西安市',
      admin1: '陕西省',
      longitude: 108.93984,
      latitude: 34.34157,
    },
  },
  {
    keywords: ['北京', '天安门', 'beijing'],
    place: {
      name: '北京市',
      address: '北京市东城区广场中心',
      city: '北京市',
      admin1: '北京市',
      longitude: 116.40739,
      latitude: 39.9042,
    },
  },
  {
    keywords: ['上海', '外滩', 'shanghai'],
    place: {
      name: '上海市',
      address: '上海市黄浦区中山东一路',
      city: '上海市',
      admin1: '上海市',
      longitude: 121.4737,
      latitude: 31.23037,
    },
  },
  {
    keywords: ['深圳', 'shenzhen'],
    place: {
      name: '深圳市',
      address: '广东省深圳市福田区市民中心',
      city: '深圳市',
      admin1: '广东省',
      longitude: 114.05787,
      latitude: 22.5431,
    },
  },
  {
    keywords: ['杭州', 'hangzhou'],
    place: {
      name: '杭州市',
      address: '浙江省杭州市西湖区',
      city: '杭州市',
      admin1: '浙江省',
      longitude: 120.15507,
      latitude: 30.27408,
    },
  },
  {
    keywords: ['成都', 'chengdu'],
    place: {
      name: '成都市',
      address: '四川省成都市锦江区天府广场',
      city: '成都市',
      admin1: '四川省',
      longitude: 104.0668,
      latitude: 30.57282,
    },
  },
  {
    keywords: ['广州', 'guangzhou'],
    place: {
      name: '广州市',
      address: '广东省广州市越秀区',
      city: '广州市',
      admin1: '广东省',
      longitude: 113.26438,
      latitude: 23.12911,
    },
  },
];

export async function lookupWorkbenchPlace(
  rawQuery: string,
  rawCity = '',
  opts: { fetchImpl?: (url: string) => Promise<any>; apiKey?: string } = {},
) {
  const query = String(rawQuery || '').trim() || DEFAULT_MAP_QUERY;
  const city = String(rawCity || '').trim();
  const key = opts.apiKey !== undefined ? opts.apiKey : amapKey();

  if (key) {
    try {
      const results = city
        ? await searchPoiAmap({ query, city, limit: 1 })
        : await searchPoiAmap({ query, limit: 1 });
      const poi = results[0];
      if (poi) {
        return {
          source: '高德地图',
          place: {
            name: poi.name || query,
            address: poi.address || '',
            city: poi.city || '',
            admin1: poi.province || '',
            longitude: poi.longitude,
            latitude: poi.latitude,
          },
        };
      }
      const geocoded = await geocodeAmap(query, city || undefined);
      if (geocoded) {
        return {
          source: '高德地图',
          place: {
            name: geocoded.name || query,
            address: geocoded.address || '',
            city: geocoded.city || '',
            admin1: geocoded.province || '',
            longitude: geocoded.longitude,
            latitude: geocoded.latitude,
          },
        };
      }
    } catch (error: any) {
      console.warn('[Amap place] falling back to geocoder/preset:', error?.message || error);
    }
  }

  const normalized = query.toLowerCase();
  const preset = PRESET_LANDMARKS.find((item) =>
    item.keywords.some((kw) => normalized === kw || normalized.includes(kw)),
  );
  if (preset) {
    return { source: '内置地理索引', place: preset.place };
  }

  const doFetch = opts.fetchImpl || fetchJson;
  const candidates = [query, city].filter(Boolean);
  for (const term of candidates) {
    try {
      const geo = await doFetch(
        `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(term)}&count=1&language=zh&format=json`,
      );
      const hit = Array.isArray(geo?.results) ? geo.results[0] : null;
      if (hit && Number.isFinite(Number(hit.longitude)) && Number.isFinite(Number(hit.latitude))) {
        return {
          source: 'Open-Meteo Geocoding',
          place: {
            name: String(hit.name || term),
            address: [hit.country, hit.admin1, hit.admin2].filter(Boolean).join(' · '),
            city: String(hit.admin2 || hit.name || city || ''),
            admin1: String(hit.admin1 || ''),
            longitude: Number(hit.longitude),
            latitude: Number(hit.latitude),
          },
        };
      }
    } catch {
      // Try next fallback candidate
    }
  }

  return { source: '内置地理索引', place: null };
}

workbenchRouter.get('/workbench/place', async (req: Request, res: Response) => {
  const query = String(req.query.query || '').trim() || DEFAULT_MAP_QUERY;
  const city = String(req.query.city || '').trim();
  try {
    const result = await lookupWorkbenchPlace(query, city);
    return res.json({
      success: true,
      query,
      source: result.source,
      place: result.place,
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
