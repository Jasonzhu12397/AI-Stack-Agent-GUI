import React, { useState, useEffect, useRef, useCallback } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  MapPin,
  Search,
  Navigation,
  Layers,
  Compass,
  AlertTriangle,
  CheckCircle2,
  Shield,
  Route,
  CloudSun,
  Car,
  Footprints,
  Bike,
  TrainFront,
  Loader2,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { apiFetch } from '../utils/apiClient';

interface CityPreset {
  name: string;
  name_zh: string;
  lat: number;
  lng: number;
  zoom: number;
}

interface AmapPlace {
  name: string;
  address: string;
  city: string;
  province: string;
  district: string;
  adcode: string;
  longitude: number;
  latitude: number;
  distance_m?: number;
  type?: string;
}

type RouteMode = 'driving' | 'walking' | 'bicycling' | 'transit';

interface RouteInfo {
  origin: string;
  destination: string;
  distance: string;
  duration: string;
  routeSteps: string[];
}

const CITY_PRESETS: CityPreset[] = [
  { name: 'Beijing', name_zh: '北京', lat: 39.9042, lng: 116.4074, zoom: 12 },
  { name: 'Shanghai', name_zh: '上海', lat: 31.2304, lng: 121.4737, zoom: 12 },
  { name: 'Shenzhen', name_zh: '深圳', lat: 22.5431, lng: 114.0579, zoom: 12 },
  { name: 'Hangzhou', name_zh: '杭州', lat: 30.2741, lng: 120.1551, zoom: 12 },
  { name: 'Chengdu', name_zh: '成都', lat: 30.5728, lng: 104.0668, zoom: 12 },
  { name: "Xi'an", name_zh: '西安', lat: 34.3416, lng: 108.9398, zoom: 12 },
];

// AMap raster tiles have separate endpoints for the standard 2D road map and
// satellite imagery. style=6 is satellite-only, which is why a page that always
// uses it looks like a "wrong" map when the operator expects the 2D base map.
const AMAP_2D_TILE_URL =
  'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}';
const AMAP_SATELLITE_TILE_URL =
  'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}';

type AmapMapMode = '2d' | 'satellite';

function formatDistance(meters?: number): string {
  if (!meters || !Number.isFinite(meters)) return '—';
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`;
}

function formatDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds)) return '—';
  const minutes = Math.round(seconds / 60);
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return `${hours} h ${rest} min`;
  }
  return `${minutes} min`;
}

function pointText(lng: number, lat: number): string {
  return `${lng.toFixed(6)},${lat.toFixed(6)}`;
}

export const AmapMapsView: React.FC = () => {
  const { language } = useLanguage();
  const zh = language === 'zh';

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerLayerRef = useRef<L.LayerGroup | null>(null);
  const poiLayerRef = useRef<L.LayerGroup | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const selectedMarkerRef = useRef<L.CircleMarker | null>(null);

  const [center, setCenter] = useState<{ lat: number; lng: number }>({ lat: 39.9042, lng: 116.4074 });
  const [zoom, setZoom] = useState<number>(12);
  const [activeCity, setActiveCity] = useState<string>('Beijing');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [markerTitle, setMarkerTitle] = useState<string>('北京 · 城市中心');
  const [poiResults, setPoiResults] = useState<AmapPlace[]>([]);
  const [selectedPoi, setSelectedPoi] = useState<AmapPlace | null>(null);
  const [loadingPoi, setLoadingPoi] = useState<boolean>(false);
  const [loadingRoute, setLoadingRoute] = useState<boolean>(false);
  const [loadingSearch, setLoadingSearch] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [distanceCalc, setDistanceCalc] = useState<RouteInfo | null>(null);
  const [routeMode, setRouteMode] = useState<RouteMode>('driving');
  const [weather, setWeather] = useState<any>(null);
  const [dataSource, setDataSource] = useState<string>('高德地图');
  const [mapReady, setMapReady] = useState<boolean>(false);
  const [mapMode, setMapMode] = useState<AmapMapMode>('2d');
  const lastGeoRequest = useRef<number>(0);

  const setMarker = useCallback((lng: number, lat: number, title: string) => {
    const map = mapRef.current;
    const layer = markerLayerRef.current;
    if (!map || !layer) return;
    if (selectedMarkerRef.current) {
      layer.removeLayer(selectedMarkerRef.current);
    }
    const marker = L.circleMarker([lat, lng], {
      radius: 9,
      color: '#00875A',
      weight: 3,
      fillColor: '#00A971',
      fillOpacity: 0.88,
    })
      .addTo(layer)
      .bindTooltip(title, { direction: 'top', offset: [0, -8] });
    selectedMarkerRef.current = marker;
  }, []);

  const placePoiMarkers = useCallback((items: AmapPlace[]) => {
    const layer = poiLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    items.slice(0, 12).forEach((poi, index) => {
      L.circleMarker([poi.latitude, poi.longitude], {
        radius: 5,
        color: '#3B5F82',
        weight: 1,
        fillColor: '#7FA6C9',
        fillOpacity: 0.9,
      })
        .addTo(layer)
        .bindTooltip(`${index + 1}. ${poi.name}${poi.distance_m ? ` · ${formatDistance(poi.distance_m)}` : ''}`, {
          direction: 'top',
        })
        .on('click', () => {
          setSelectedPoi(poi);
          setMarker(poi.longitude, poi.latitude, poi.name);
        });
    });
  }, [setMarker]);

  const fetchWeather = useCallback(async (cityName: string) => {
    try {
      const json: any = await apiFetch(`/workbench/weather?place=${encodeURIComponent(cityName)}`, { timeoutMs: 35_000 });
      if (json) setWeather(json);
    } catch {
      setWeather(null);
    }
  }, []);

  const fetchPois = useCallback(async (lng: number, lat: number, cityName: string) => {
    setLoadingPoi(true);
    setError(null);
    try {
      const json: any = await apiFetch(
        `/workbench/poi?longitude=${lng}&latitude=${lat}&radius=5000&limit=12&city=${encodeURIComponent(cityName)}`,
        { timeoutMs: 35_000 },
      );
      if (json?.source) setDataSource(String(json.source));
      const items: AmapPlace[] = Array.isArray(json?.items) ? json.items : [];
      setPoiResults(items);
      placePoiMarkers(items);
      if (items[0]) {
        setSelectedPoi(items[0]);
        setMarker(items[0].longitude, items[0].latitude, items[0].name);
        setMarkerTitle(items[0].name);
      } else {
        setSelectedPoi(null);
        setMarker(lng, lat, cityName);
        setMarkerTitle(cityName);
      }
    } catch (err: any) {
      setError(err?.message || (zh ? '高德周边检索失败' : 'Amap POI search failed'));
      setPoiResults([]);
    } finally {
      setLoadingPoi(false);
    }
  }, [placePoiMarkers, setMarker, zh]);

  const loadCity = useCallback(async (city: CityPreset) => {
    setActiveCity(city.name);
    setMarkerTitle(`${city.name_zh} · ${zh ? '城市中心' : 'City Center'}`);
    setDistanceCalc(null);
    setError(null);
    setCenter({ lat: city.lat, lng: city.lng });
    const map = mapRef.current;
    if (map) map.setView([city.lat, city.lng], city.zoom);
    setZoom(city.zoom);
    setMarker(city.lng, city.lat, city.name_zh);
    await Promise.all([fetchPois(city.lng, city.lat, city.name_zh), fetchWeather(city.name_zh)]);
  }, [fetchPois, fetchWeather, setMarker, zh]);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, {
      zoomControl: true,
      attributionControl: false,
      minZoom: 3,
      maxZoom: 18,
    }).setView([center.lat, center.lng], zoom);

    tileLayerRef.current = L.tileLayer(AMAP_2D_TILE_URL, {
      subdomains: ['1', '2', '3', '4'],
      maxZoom: 18,
      minZoom: 3,
    }).addTo(map);

    L.control.attribution({ position: 'bottomright', prefix: false })
      .addAttribution('© 高德地图 AutoNavi')
      .addTo(map);

    markerLayerRef.current = L.layerGroup().addTo(map);
    poiLayerRef.current = L.layerGroup().addTo(map);

    map.on('moveend', () => {
      const c = map.getCenter();
      setCenter({ lat: c.lat, lng: c.lng });
      setZoom(map.getZoom());
    });

    map.on('click', async (event: L.LeafletMouseEvent) => {
      const now = Date.now();
      if (now - lastGeoRequest.current < 800) return;
      lastGeoRequest.current = now;
      const { lat, lng } = event.latlng;
      setMarker(lng, lat, pointText(lng, lat));
      try {
        const json: any = await apiFetch(`/workbench/regeo?longitude=${lng}&latitude=${lat}`, { timeoutMs: 35_000 });
        const place = json?.place;
        if (place) {
          setMarkerTitle(place.name || place.address || pointText(lng, lat));
          setActiveCity(place.city || place.province || activeCity);
        }
      } catch {
        setMarkerTitle(pointText(lng, lat));
      }
    });

    mapRef.current = map;
    setMapReady(true);
    return () => {
      map.remove();
      mapRef.current = null;
      markerLayerRef.current = null;
      poiLayerRef.current = null;
      tileLayerRef.current = null;
      selectedMarkerRef.current = null;
      setMapReady(false);
    };
    // The map is intentionally initialized once. Subsequent camera changes are
    // applied imperatively so React state updates do not tear down Leaflet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!tileLayerRef.current) return;
    tileLayerRef.current.setUrl(mapMode === 'satellite' ? AMAP_SATELLITE_TILE_URL : AMAP_2D_TILE_URL);
  }, [mapMode]);

  useEffect(() => {
    if (!mapReady) return;
    void loadCity(CITY_PRESETS[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapReady]);

  const handleSelectCity = (city: CityPreset) => {
    void loadCity(city);
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const query = searchQuery.trim();
    if (!query) return;
    setLoadingSearch(true);
    setError(null);
    setDistanceCalc(null);
    try {
      const geo: any = await apiFetch(`/workbench/geocode?address=${encodeURIComponent(query)}&city=${encodeURIComponent(activeCity)}`, { timeoutMs: 35_000 });
      let place: AmapPlace | null = geo?.place || null;
      if (!place) {
        const search: any = await apiFetch(
          `/workbench/poi?query=${encodeURIComponent(query)}&city=${encodeURIComponent(activeCity)}&limit=1`,
          { timeoutMs: 35_000 },
        );
        place = Array.isArray(search?.items) ? search.items[0] : null;
      }
      if (!place) {
        setError(zh ? `没有找到“${query}”的高德坐标` : `No Amap match for "${query}"`);
        return;
      }
      setCenter({ lat: place.latitude, lng: place.longitude });
      setMarkerTitle(place.name || place.address || query);
      setSelectedPoi(null);
      mapRef.current?.setView([place.latitude, place.longitude], 14);
      setMarker(place.longitude, place.latitude, place.name || query);
      await Promise.all([
        fetchPois(place.longitude, place.latitude, place.city || activeCity),
        fetchWeather(place.city || query),
      ]);
    } catch (err: any) {
      setError(err?.message || (zh ? '高德地理编码请求失败' : 'Amap geocoding failed'));
    } finally {
      setLoadingSearch(false);
    }
  };

  const routeModeLabel = (mode: RouteMode = routeMode) => {
    if (mode === 'walking') return zh ? '步行' : 'Walking';
    if (mode === 'bicycling') return zh ? '骑行' : 'Cycling';
    if (mode === 'transit') return zh ? '公交 / 地铁' : 'Transit';
    return zh ? '驾车' : 'Driving';
  };

  const handleCalculateRoute = async (mode: RouteMode = routeMode, destinationOverride?: AmapPlace | null) => {
    setLoadingRoute(true);
    setError(null);
    try {
      let destination = destinationOverride || selectedPoi;
      if (!destination) {
        const airport: any = await apiFetch(
          `/workbench/poi?query=${encodeURIComponent(zh ? '机场' : 'airport')}&city=${encodeURIComponent(activeCity)}&limit=1`,
          { timeoutMs: 35_000 },
        );
        destination = Array.isArray(airport?.items) ? airport.items[0] : null;
      }
      if (!destination) {
        setError(zh ? '没有可用的路径终点' : 'No route destination available');
        return;
      }
      const route: any = await apiFetch(
        `/workbench/route?origin=${pointText(center.lng, center.lat)}&destination=${pointText(destination.longitude, destination.latitude)}` +
          `&mode=${mode}&city=${encodeURIComponent(activeCity)}`,
        { timeoutMs: 35_000 },
      );
      const r = route?.route;
      if (!r) {
        setError(zh ? '高德未返回可用路线' : 'Amap returned no usable route');
        return;
      }
      setDistanceCalc({
        origin: `${activeCity} · ${zh ? '当前中心' : 'Current center'}`,
        destination: destination.name,
        distance: formatDistance(r.distance_m),
        duration: formatDuration(r.duration_s),
        routeSteps: r.steps?.length ? r.steps : [zh ? '高德已返回路线，但未提供分段导航文本' : 'Amap returned a route without turn-by-turn text'],
      });
      setMarker(destination.longitude, destination.latitude, destination.name);
      if (destination !== selectedPoi) setSelectedPoi(destination);
      mapRef.current?.setView([destination.latitude, destination.longitude], 12);
    } catch (err: any) {
      setError(err?.message || (zh ? '高德路径规划失败' : 'Amap route planning failed'));
    } finally {
      setLoadingRoute(false);
    }
  };

  useEffect(() => {
    if (!selectedPoi) return;
    void handleCalculateRoute(routeMode, selectedPoi);
  }, [routeMode, selectedPoi?.longitude, selectedPoi?.latitude]);

  const weatherText = weather?.current
    ? `${Math.round(Number(weather.current.temperature_c))}°C · ${weather.current.condition || ''}`
    : null;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="p-6 rounded-2xl bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] text-white flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <span className="text-xs font-mono text-emerald-100 bg-white/10 border border-white/25 px-2.5 py-0.5 rounded flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-emerald-300" />
              {dataSource.includes('Fallback')
                ? (zh ? '内置地理索引（未配置 AMAP_API_KEY）' : 'Built-in Geo Index (Fallback)')
                : (zh ? '高德地图 Web 服务已连接' : 'Amap Web Service Connected')}
            </span>
            <span className="text-xs text-white/40">|</span>
            <span className="text-xs text-slate-100/90 font-mono">{dataSource}</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">
            {zh ? '高德地图空间地理服务' : 'Amap Geospatial Service'}
          </h1>
          <p className="text-xs text-slate-100/90 mt-1 max-w-2xl">
            {zh
              ? '实时高德底图、地理编码、周边 POI 检索、驾车/步行/骑行/公交导航与高德实时天气'
              : 'Live Amap tiles, geocoding, nearby POI search, driving/walking/cycling/transit routing, and real-time weather'}
          </p>
        </div>

        <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#14171C] border border-[#232830] text-xs font-mono">
          <Shield className="w-3.5 h-3.5 text-emerald-400" />
          <span className="text-slate-300">{zh ? '当前中心坐标' : 'Center'}:</span>
          <span className="text-emerald-400 font-bold tabular-nums">
            {center.lat.toFixed(4)}, {center.lng.toFixed(4)}
          </span>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 space-y-4">
          {/* Geocoding Search */}
          <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-3 shadow-sm">
            <form onSubmit={handleSearch} className="relative">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={zh ? '输入城市、地标或地址（北京、外滩、深圳湾）...' : 'Search city, landmark, or address...'}
                className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-9 pr-16 py-2 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:border-[#00A971] focus:bg-white"
              />
              <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-2.5" />
              <button
                type="submit"
                disabled={loadingSearch}
                className="absolute right-1 top-1 bottom-1 px-2.5 bg-[#00A971] hover:bg-[#009463] disabled:opacity-60 text-white rounded text-[11px] font-medium transition cursor-pointer flex items-center gap-1"
              >
                {loadingSearch ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                {zh ? '查询' : 'Go'}
              </button>
            </form>

            <div>
              <div className="text-[11px] text-slate-500 font-medium mb-1.5">
                {zh ? '预置核心枢纽城市' : 'Preset Hub Cities'}:
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {CITY_PRESETS.map((city) => {
                  const isSelected = activeCity === city.name || activeCity === city.name_zh;
                  return (
                    <button
                      key={city.name}
                      onClick={() => handleSelectCity(city)}
                      className={`px-2 py-1.5 rounded-lg text-xs font-medium text-center transition flex items-center justify-center gap-1 cursor-pointer ${
                        isSelected
                          ? 'bg-[#00A971] text-white shadow-sm'
                          : 'bg-slate-50 border border-slate-200 text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <Compass className="w-3 h-3 opacity-80" />
                      <span>{city.name_zh}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Live Weather */}
          <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-sm flex items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-semibold text-slate-900 flex items-center gap-1.5">
                <CloudSun className="w-3.5 h-3.5 text-amber-500" />
                {zh ? '高德实时天气' : 'Amap Live Weather'}
              </div>
              <div className="text-[10px] text-slate-500 mt-1">
                {weather?.place?.name || activeCity} · {weather?.source || 'AMAP'}
              </div>
            </div>
            <div className="text-right">
              <div className="text-lg font-bold text-[#00875A] tabular-nums">{weatherText || '—'}</div>
              <div className="text-[10px] text-slate-500">
                {weather?.current?.humidity_percent ? `${weather.current.humidity_percent}% RH` : ''}
                {weather?.current?.wind_kmh ? ` · ${weather.current.wind_kmh} km/h` : ''}
              </div>
            </div>
          </div>

          {/* POI List */}
          <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-3 shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <span className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-[#3B5F82]" />
                {zh ? '高德周边 POI 检索' : 'Nearby POI Search'}
              </span>
              {loadingPoi ? (
                <Loader2 className="w-3.5 h-3.5 text-[#00875A] animate-spin" />
              ) : (
                <span className="text-[10px] font-mono text-[#00875A] bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                  LIVE
                </span>
              )}
            </div>

            <div className="space-y-2 max-h-[300px] overflow-y-auto pr-1">
              {poiResults.length === 0 && !loadingPoi && (
                <div className="text-[11px] text-slate-500 py-4 text-center">
                  {zh ? '当前半径 5 km 内暂无 POI 结果' : 'No POI results within 5 km'}
                </div>
              )}
              {poiResults.map((poi) => (
                <button
                  key={`${poi.name}-${poi.longitude}-${poi.latitude}`}
                  onClick={() => {
                    setSelectedPoi(poi);
                    setMarker(poi.longitude, poi.latitude, poi.name);
                    setMarkerTitle(poi.name);
                    mapRef.current?.setView([poi.latitude, poi.longitude], 15);
                  }}
                  className={`w-full text-left p-2.5 rounded-lg border text-xs flex items-center justify-between transition cursor-pointer ${
                    selectedPoi?.name === poi.name
                      ? 'bg-emerald-50 border-emerald-200'
                      : 'bg-slate-50 border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="min-w-0 pr-2">
                    <div className="font-medium text-slate-900 truncate">{poi.name}</div>
                    <div className="text-[10px] text-slate-500 truncate">{poi.type || poi.address}</div>
                  </div>
                  <span className="text-[10px] font-mono text-[#3B5F82] bg-sky-50 px-2 py-0.5 rounded border border-sky-200 shrink-0">
                    {formatDistance(poi.distance_m)}
                  </span>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              {([
                { mode: 'driving' as RouteMode, label: zh ? '驾车' : 'Drive', Icon: Car },
                { mode: 'walking' as RouteMode, label: zh ? '步行' : 'Walk', Icon: Footprints },
                { mode: 'bicycling' as RouteMode, label: zh ? '骑行' : 'Cycle', Icon: Bike },
                { mode: 'transit' as RouteMode, label: zh ? '公交' : 'Transit', Icon: TrainFront },
              ]).map(({ mode, label, Icon }) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setRouteMode(mode)}
                  className={`py-2 rounded-lg border text-[11px] font-medium inline-flex items-center justify-center gap-1 transition cursor-pointer ${
                    routeMode === mode
                      ? 'bg-[#00A971] border-[#00A971] text-white shadow-sm'
                      : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void handleCalculateRoute()}
              disabled={loadingRoute}
              className="w-full py-2 px-3 rounded-lg bg-slate-50 hover:bg-slate-100 disabled:opacity-60 border border-slate-200 text-slate-700 text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              {loadingRoute ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Route className="w-3.5 h-3.5 text-[#3B5F82]" />}
              <span>{zh ? `测算到选中 POI 的${routeModeLabel()}路线` : `${routeModeLabel()} route to selected POI`}</span>
            </button>

            {distanceCalc && (
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-2">
                <div className="flex justify-between items-center gap-2 text-slate-900 font-semibold text-[11px]">
                  <span className="truncate">{distanceCalc.origin} → {distanceCalc.destination}</span>
                  <span className="text-[#00875A] font-mono shrink-0">{distanceCalc.distance}</span>
                </div>
                <div className="text-[11px] text-slate-500 font-mono">{routeModeLabel()} · {distanceCalc.duration}</div>
                <ol className="text-[10px] text-slate-600 list-decimal pl-4 space-y-0.5 max-h-[160px] overflow-y-auto">
                  {distanceCalc.routeSteps.map((step, idx) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        </div>

        {/* Map */}
        <div className="lg:col-span-8 p-4 rounded-xl bg-white border border-slate-200 flex flex-col shadow-sm">
          <div className="flex items-center justify-between mb-3 gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-[#00A971] shrink-0"></span>
              <span className="text-xs font-semibold text-slate-900 whitespace-nowrap">
                {zh ? '高德地图渲染画布' : 'Amap Geospatial Canvas'}
              </span>
              <span className="text-[10px] font-mono text-slate-500 truncate">
                ({center.lat.toFixed(4)}, {center.lng.toFixed(4)} | Zoom: {zoom})
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                {([
                  { mode: '2d' as AmapMapMode, label: zh ? '2D 标准' : '2D' },
                  { mode: 'satellite' as AmapMapMode, label: zh ? '卫星影像' : 'Satellite' },
                ]).map(({ mode, label }) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setMapMode(mode)}
                    className={`px-2 py-1 rounded-md text-[10px] font-medium transition cursor-pointer ${
                      mapMode === mode ? 'bg-[#00A971] text-white' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="text-[10px] font-mono text-slate-500 truncate max-w-[180px]">
                {zh ? '标记' : 'Marker'}: <span className="text-[#3B5F82]">{markerTitle}</span>
              </div>
            </div>
          </div>

          <div className="w-full h-[520px] rounded-lg overflow-hidden border border-slate-200 bg-slate-100 relative z-0">
            <div ref={mapContainerRef} className="w-full h-full" />
            <div className="absolute top-3 left-3 bg-white/95 backdrop-blur border border-slate-200 rounded-md px-2.5 py-1 text-[10px] text-slate-700 font-mono shadow-sm flex items-center gap-1.5 pointer-events-none z-[10]">
              <CheckCircle2 className="w-3 h-3 text-[#00A971]" />
              <span>AMAP Web Service · GCJ-02</span>
            </div>
            <div className="absolute bottom-8 left-3 bg-white/95 backdrop-blur border border-slate-200 rounded-md px-2.5 py-1 text-[10px] text-slate-700 font-mono shadow-sm flex items-center gap-1.5 pointer-events-none z-[10]">
              <Navigation className="w-3 h-3 text-[#3B5F82]" />
              <span>{zh ? '点击地图可反向地理编码' : 'Click the map to reverse geocode'}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
