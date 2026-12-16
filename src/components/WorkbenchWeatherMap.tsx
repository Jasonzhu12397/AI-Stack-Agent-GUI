import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CloudSun, MapPin, RefreshCw, Search, Wind } from 'lucide-react';
import { apiFetch } from '../utils/apiClient';

interface WorkbenchWeatherMapProps {
  language: 'zh' | 'en' | string;
}

interface WeatherDay {
  date: string;
  weather_code: number | null;
  temperature_max_c: number | null;
  temperature_min_c: number | null;
}

interface WeatherPayload {
  source?: string;
  place: { name: string; admin1?: string; country?: string };
  current: {
    temperature_c: number | null;
    apparent_temperature_c: number | null;
    humidity_percent: number | null;
    wind_kmh: number | null;
    weather_code: number | null;
    condition?: string;
    observed_at?: string;
  };
  days: WeatherDay[];
}

interface PlacePayload {
  source?: string;
  place: {
    name: string;
    address?: string;
    city?: string;
    admin1?: string;
    latitude: number | null;
    longitude: number | null;
  } | null;
}

const WEATHER_LABELS: Record<string, Record<number, string>> = {
  zh: {
    0: '晴', 1: '大部晴朗', 2: '局部多云', 3: '阴', 45: '雾', 48: '雾凇',
    51: '小毛毛雨', 53: '毛毛雨', 55: '大毛毛雨', 61: '小雨', 63: '中雨', 65: '大雨',
    71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒', 80: '小阵雨', 81: '阵雨',
    82: '强阵雨', 85: '小阵雪', 86: '大阵雪', 95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷暴伴冰雹',
  },
  en: {
    0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Rime fog',
    51: 'Light drizzle', 53: 'Drizzle', 55: 'Dense drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
    71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Light showers', 81: 'Showers',
    82: 'Heavy showers', 85: 'Snow showers', 86: 'Heavy snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Severe thunderstorm with hail',
  },
};

export const WorkbenchWeatherMap: React.FC<WorkbenchWeatherMapProps> = ({ language }) => {
  const isZh = language === 'zh';
  const defaultPlace = isZh ? '西安' : "Xi'an";
  const defaultMapQuery = '西安钟楼';
  const [weatherPlace, setWeatherPlace] = useState(defaultPlace);
  const [weather, setWeather] = useState<WeatherPayload | null>(null);
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [weatherError, setWeatherError] = useState('');
  const [mapQuery, setMapQuery] = useState(defaultMapQuery);
  const [mapPlace, setMapPlace] = useState<PlacePayload['place']>(null);
  const [mapSource, setMapSource] = useState<string>('');
  const [mapLoading, setMapLoading] = useState(false);
  const [mapError, setMapError] = useState('');

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const leafletMapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.CircleMarker | null>(null);

  const weatherLabel = (code: number | null | undefined, fallbackCondition?: string) =>
    (code === null || code === undefined ? '' : WEATHER_LABELS[isZh ? 'zh' : 'en'][code] || '') ||
    fallbackCondition ||
    (isZh ? '天气' : 'Weather');

  const loadWeather = async (place = weatherPlace) => {
    const next = place.trim() || defaultPlace;
    setWeatherLoading(true);
    setWeatherError('');
    try {
      const payload = await apiFetch<WeatherPayload & { success?: boolean }>(
        `/workbench/weather?place=${encodeURIComponent(next)}`,
        { timeoutMs: 35_000 },
      );
      setWeather(payload);
      setWeatherPlace(next);
      try {
        localStorage.setItem('nova.workbench.weather.place', next);
      } catch {
        // Storage is optional.
      }
    } catch (error: any) {
      setWeatherError(error?.message || (isZh ? '天气查询失败' : 'Weather lookup failed'));
    } finally {
      setWeatherLoading(false);
    }
  };

  const loadPlace = async (query = mapQuery) => {
    const next = query.trim() || defaultMapQuery;
    setMapLoading(true);
    setMapError('');
    try {
      const payload = await apiFetch<PlacePayload & { success?: boolean }>(
        `/workbench/place?query=${encodeURIComponent(next)}&city=${encodeURIComponent(weatherPlace)}`,
        { timeoutMs: 35_000 },
      );
      setMapPlace(payload.place);
      setMapSource(payload.source || '');
      setMapQuery(next);
      try {
        localStorage.setItem('nova.workbench.map.query', next);
      } catch {
        // Storage is optional.
      }
      if (!payload.place) setMapError(isZh ? '没有找到匹配地点' : 'No matching place found');
    } catch (error: any) {
      setMapError(error?.message || (isZh ? '地点查询失败' : 'Place lookup failed'));
    } finally {
      setMapLoading(false);
    }
  };

  useEffect(() => {
    let storedPlace = defaultPlace;
    let storedQuery = defaultMapQuery;
    try {
      storedPlace = localStorage.getItem('nova.workbench.weather.place') || defaultPlace;
      storedQuery = localStorage.getItem('nova.workbench.map.query') || defaultMapQuery;
    } catch {
      // Storage is optional.
    }
    void loadWeather(storedPlace);
    void loadPlace(storedQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!mapContainerRef.current || leafletMapRef.current) return;
    const initialLat = mapPlace?.latitude ?? 34.25943;
    const initialLng = mapPlace?.longitude ?? 108.94704;
    const map = L.map(mapContainerRef.current, {
      zoomControl: true,
      attributionControl: false,
      minZoom: 3,
      maxZoom: 18,
    }).setView([initialLat, initialLng], 14);

    L.tileLayer('https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}', {
      subdomains: ['1', '2', '3', '4'],
      maxZoom: 18,
      minZoom: 3,
    }).addTo(map);

    L.control.attribution({ position: 'bottomright', prefix: false })
      .addAttribution('© AutoNavi · Nova Atlas')
      .addTo(map);

    leafletMapRef.current = map;
    return () => {
      map.remove();
      leafletMapRef.current = null;
      markerRef.current = null;
    };
    // Initialize map once; subsequent location changes update imperatively.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map || !mapPlace?.latitude || !mapPlace?.longitude) return;
    const latLng: [number, number] = [mapPlace.latitude, mapPlace.longitude];
    map.setView(latLng, 14);
    if (markerRef.current) {
      markerRef.current.remove();
    }
    markerRef.current = L.circleMarker(latLng, {
      radius: 9,
      color: '#00875A',
      weight: 3,
      fillColor: '#00A971',
      fillOpacity: 0.9,
    })
      .addTo(map)
      .bindTooltip(mapPlace.name, { permanent: true, direction: 'top', offset: [0, -10] });
  }, [mapPlace]);

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-6" data-testid="workbench-weather-map">
      <section className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
          <div>
            <div className="text-[11px] font-semibold tracking-wider text-[#00875A] uppercase">
              {isZh ? '实时环境' : 'Live environment'}
            </div>
            <div className="flex items-center gap-2 mt-1">
              <CloudSun className="w-4 h-4 text-[#00A971]" />
              <h2 className="text-sm font-semibold text-slate-900">
                {isZh ? '当前天气' : 'Current weather'}
              </h2>
              {weather?.source && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-50 text-[#00875A] border border-emerald-200">
                  {weather.source}
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              aria-label={isZh ? '天气查询城市或地点' : 'Weather city or place'}
              value={weatherPlace}
              onChange={(event) => setWeatherPlace(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void loadWeather();
              }}
              placeholder={isZh ? '城市或地点' : 'City or place'}
              className="w-40 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 outline-none focus:border-[#00A971]"
            />
            <button
              type="button"
              onClick={() => void loadWeather()}
              disabled={weatherLoading}
              className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${weatherLoading ? 'animate-spin' : ''}`} />
              {isZh ? '刷新' : 'Refresh'}
            </button>
          </div>
        </div>

        {weatherError && (
          <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">{weatherError}</div>
        )}

        {weather ? (
          <div className="space-y-4">
            <div className="flex items-center gap-4">
              <div className="text-4xl font-bold text-[#00875A] font-mono tabular-nums leading-none">
                {weather.current.temperature_c === null ? '—' : Math.round(weather.current.temperature_c)}°C
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900">
                  {weatherLabel(weather.current.weather_code, weather.current.condition)}
                </div>
                <div className="text-xs text-slate-500 mt-0.5">
                  {weather.place.name}
                  {weather.place.admin1 ? ` · ${weather.place.admin1}` : ''}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {isZh ? '观测时间' : 'Observed'} {weather.current.observed_at || '—'}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 py-3 border-y border-slate-100 text-xs">
              <div>
                <div className="text-slate-500 text-[11px]">{isZh ? '体感' : 'Feels like'}</div>
                <div className="font-semibold text-slate-900 mt-0.5">
                  {weather.current.apparent_temperature_c ?? '—'}°C
                </div>
              </div>
              <div>
                <div className="text-slate-500 text-[11px]">{isZh ? '湿度' : 'Humidity'}</div>
                <div className="font-semibold text-slate-900 mt-0.5">
                  {weather.current.humidity_percent ?? '—'}%
                </div>
              </div>
              <div>
                <div className="text-slate-500 text-[11px]">{isZh ? '风速' : 'Wind'}</div>
                <div className="font-semibold text-slate-900 mt-0.5 flex items-center gap-1">
                  <Wind className="w-3 h-3 text-slate-400" />
                  {weather.current.wind_kmh ?? '—'} km/h
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {weather.days.slice(0, 3).map((day) => (
                <div key={day.date} className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                  <div className="text-[11px] text-slate-500">{day.date.slice(5)}</div>
                  <div className="text-xs font-semibold text-slate-900 mt-0.5">
                    {day.temperature_min_c ?? '—'}° / {day.temperature_max_c ?? '—'}°
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                    {weatherLabel(day.weather_code)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          !weatherLoading &&
          !weatherError && (
            <div className="text-xs text-slate-500 py-8 text-center">{isZh ? '暂无天气数据' : 'No weather data yet'}</div>
          )
        )}
      </section>

      <section className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
          <div>
            <div className="text-[11px] font-semibold tracking-wider text-[#00875A] uppercase">
              {isZh ? '空间地理服务' : 'Geospatial map'}
            </div>
            <div className="flex items-center gap-2 mt-1">
              <MapPin className="w-4 h-4 text-[#00A971]" />
              <h2 className="text-sm font-semibold text-slate-900">{isZh ? '地图' : 'Map'}</h2>
              {mapSource && (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                  {mapSource}
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              aria-label={isZh ? '地图地点检索' : 'Search map place'}
              value={mapQuery}
              onChange={(event) => setMapQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void loadPlace();
              }}
              placeholder={isZh ? '搜索地点' : 'Search a place'}
              className="w-40 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-900 outline-none focus:border-[#00A971]"
            />
            <button
              type="button"
              onClick={() => void loadPlace()}
              disabled={mapLoading}
              className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              {isZh ? '搜索' : 'Search'}
            </button>
          </div>
        </div>

        {mapError && (
          <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">{mapError}</div>
        )}

        <div
          ref={mapContainerRef}
          data-testid="workbench-leaflet-map"
          className="w-full h-56 rounded-lg border border-slate-200 bg-slate-50 overflow-hidden relative z-0"
        />

        {mapPlace && (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 truncate">{mapPlace.name}</div>
              <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                {mapPlace.address || mapPlace.city || mapPlace.admin1}
              </div>
            </div>
            <div className="text-[11px] text-slate-400 font-mono whitespace-nowrap">
              {mapPlace.longitude}, {mapPlace.latitude}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
