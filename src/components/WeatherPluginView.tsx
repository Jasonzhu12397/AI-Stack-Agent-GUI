import React, { useState, useEffect } from 'react';
import {
  CloudSun,
  Sun,
  CloudRain,
  Cloud,
  Wind,
  Droplets,
  Gauge,
  Activity,
  Search,
  RefreshCw,
  Terminal,
  CheckCircle2,
  Calendar,
  Sparkles,
} from 'lucide-react';
import type { WeatherData } from '../domain/plugins';
import { useLanguage } from '../context/LanguageContext';
import { apiFetch } from '../utils/apiClient';

const PRESET_CITIES = [
  { name: 'Beijing', name_zh: '北京' },
  { name: 'Shanghai', name_zh: '上海' },
  { name: 'Hangzhou', name_zh: '杭州' },
  { name: 'Shenzhen', name_zh: '深圳' },
  { name: 'Tokyo', name_zh: '东京' },
  { name: 'New York', name_zh: '纽约' },
  { name: 'London', name_zh: '伦敦' },
  { name: 'Paris', name_zh: '巴黎' },
  { name: 'Singapore', name_zh: '新加坡' },
];

export const WeatherPluginView: React.FC = () => {
  const { t, language } = useLanguage();
  const [selectedCity, setSelectedCity] = useState<string>('Beijing');
  const [units, setUnits] = useState<'metric' | 'imperial'>('metric');
  const [weatherData, setWeatherData] = useState<WeatherData | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [searchCity, setSearchCity] = useState<string>('');
  const [agentJsonOutput, setAgentJsonOutput] = useState<any>(null);
  const [weatherError, setWeatherError] = useState<string | null>(null);

  const fetchWeather = async (city: string, unit: 'metric' | 'imperial') => {
    setLoading(true);
    setWeatherError(null);
    try {
      const json = await apiFetch('/weather/query', {
        method: 'POST',
        body: { city, units: unit },
        timeoutMs: 35_000,
      });
      if (json.data) {
        setWeatherData(json.data);
        setAgentJsonOutput({
          tool: 'weather_current',
          invoked_at: json.data.updated_at,
          status: 'SUCCESS',
          output: {
            city: json.data.city,
            temperature: `${json.data.temperature}${json.data.temperature_unit}`,
            condition: json.data.condition,
            humidity: `${json.data.humidity_percent}%`,
            wind: `${json.data.wind_speed_kmh} km/h (${json.data.wind_direction})`,
            aqi: json.data.air_quality,
          },
        });
      }
    } catch (err: any) {
      setWeatherError(err?.message || (language === 'zh' ? '气象查询失败' : 'Weather lookup failed'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchWeather(selectedCity, units);
  }, [selectedCity, units]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (searchCity.trim()) {
      setSelectedCity(searchCity.trim());
      setSearchCity('');
    }
  };

  const getConditionIcon = (conditionCode?: string) => {
    switch (conditionCode) {
      case 'SUNNY':
        return <Sun className="w-10 h-10 text-amber-500" />;
      case 'RAIN':
      case 'HEAVY_RAIN':
        return <CloudRain className="w-10 h-10 text-[#3B5F82]" />;
      case 'THUNDERSTORM':
        return <CloudRain className="w-10 h-10 text-indigo-600" />;
      case 'CLOUDY':
      case 'OVERCAST':
        return <Cloud className="w-10 h-10 text-slate-500" />;
      default:
        return <CloudSun className="w-10 h-10 text-amber-500" />;
    }
  };

  const getAqiColor = (status?: string) => {
    switch (status) {
      case 'EXCELLENT':
        return 'text-[#00875A] bg-emerald-50 border-emerald-200';
      case 'GOOD':
        return 'text-[#3B5F82] bg-sky-50 border-sky-200';
      case 'MODERATE':
        return 'text-amber-700 bg-amber-50 border-amber-200';
      default:
        return 'text-rose-700 bg-rose-50 border-rose-200';
    }
  };

  return (
    <div className="space-y-6">
      {weatherError && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
          {weatherError}
        </div>
      )}
      {/* Top Banner */}
      <div className="p-6 rounded-2xl bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] text-white flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <span className="text-xs font-mono text-emerald-100 bg-white/10 border border-white/25 px-2.5 py-0.5 rounded flex items-center gap-1.5">
              <CloudSun className="w-3.5 h-3.5 text-amber-300" />
              Meteorological Intelligence API
            </span>
            <span className="text-xs text-white/40">|</span>
            <span className="text-xs text-slate-100/90 font-mono">Real-time Telemetry & Forecasting</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">{t.weatherTitle}</h1>
          <p className="text-xs text-slate-100/90 mt-1 max-w-2xl">{t.weatherSubtitle}</p>
        </div>

        {/* Unit Toggle & Refresh */}
        <div className="flex items-center gap-2">
          <div className="flex items-center bg-white/10 border border-white/25 rounded-lg p-0.5 text-xs font-mono">
            <button
              onClick={() => setUnits('metric')}
              className={`px-2.5 py-1 rounded transition cursor-pointer ${
                units === 'metric'
                  ? 'bg-[#00A971] text-white font-bold'
                  : 'text-slate-100 hover:text-white'
              }`}
            >
              °C (Metric)
            </button>
            <button
              onClick={() => setUnits('imperial')}
              className={`px-2.5 py-1 rounded transition cursor-pointer ${
                units === 'imperial'
                  ? 'bg-[#00A971] text-white font-bold'
                  : 'text-slate-100 hover:text-white'
              }`}
            >
              °F (Imperial)
            </button>
          </div>

          <button
            onClick={() => fetchWeather(selectedCity, units)}
            disabled={loading}
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 border border-white/25 text-white transition cursor-pointer"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-emerald-300' : ''}`} />
          </button>
        </div>
      </div>

      {/* Preset Cities Strip */}
      <div className="p-4 rounded-xl bg-white border border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0 scrollbar-none">
          {PRESET_CITIES.map((city) => {
            const isSelected = selectedCity.toLowerCase() === city.name.toLowerCase();
            return (
              <button
                key={city.name}
                onClick={() => setSelectedCity(city.name)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition cursor-pointer ${
                  isSelected
                    ? 'bg-[#00A971] text-white shadow-sm'
                    : 'bg-slate-50 border border-slate-200 text-slate-700 hover:border-slate-300'
                }`}
              >
                {language === 'zh' ? city.name_zh : city.name}
              </button>
            );
          })}
        </div>

        <form onSubmit={handleSearch} className="relative min-w-[220px]">
          <input
            type="text"
            value={searchCity}
            onChange={(e) => setSearchCity(e.target.value)}
            placeholder={t.weatherSearchPlaceholder}
            className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-8 pr-14 py-1.5 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:border-[#00A971] focus:bg-white"
          />
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
          <button
            type="submit"
            className="absolute right-1 top-1 bottom-1 px-2 bg-[#00A971] hover:bg-[#009463] text-white rounded text-[10px] font-medium transition cursor-pointer"
          >
            Query
          </button>
        </form>
      </div>

      {/* Weather Dashboard Grid */}
      {weatherData && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Main Weather Card */}
          <div className="lg:col-span-7 p-6 rounded-xl bg-white border border-slate-200 flex flex-col justify-between space-y-6 shadow-sm">
            <div className="flex items-start justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-2xl font-bold text-slate-900 tracking-tight">
                    {weatherData.city}
                  </h2>
                  <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700">
                    {weatherData.country}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-1 font-mono">
                  Telemetry Updated: {new Date(weatherData.updated_at).toLocaleTimeString()}
                </p>
              </div>
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                {getConditionIcon(weatherData.condition_code)}
              </div>
            </div>

            {/* Temperature Big Display */}
            <div className="flex items-baseline gap-4">
              <span className="text-6xl font-extrabold text-slate-900 tracking-tighter tabular-nums">
                {weatherData.temperature}{weatherData.temperature_unit}
              </span>
              <div>
                <div className="text-sm font-semibold text-slate-800">
                  {weatherData.condition}
                </div>
                <div className="text-xs text-slate-500 mt-0.5">
                  UV Index: {weatherData.uv_index} / 10 • Pressure: {weatherData.pressure_hpa} hPa
                </div>
              </div>
            </div>

            {/* Detailed Metric Gauges */}
            <div className="grid grid-cols-3 gap-3">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                  <Droplets className="w-3.5 h-3.5 text-[#3B5F82]" />
                  <span>{t.weatherHumidity}</span>
                </div>
                <div className="text-base font-bold text-slate-900 tabular-nums">
                  {weatherData.humidity_percent}%
                </div>
                <div className="text-[10px] text-slate-500">Relative Saturation</div>
              </div>

              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                  <Wind className="w-3.5 h-3.5 text-[#3B5F82]" />
                  <span>{t.weatherWind}</span>
                </div>
                <div className="text-base font-bold text-slate-900 tabular-nums">
                  {weatherData.wind_speed_kmh} km/h
                </div>
                <div className="text-[10px] text-slate-500">
                  Direction: {weatherData.wind_direction}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-[#00A971]" />
                  <span>{t.weatherAqi}</span>
                </div>
                <div className="flex items-baseline gap-2">
                  <span className="text-base font-bold text-slate-900 tabular-nums">
                    {weatherData.air_quality.aqi}
                  </span>
                  <span
                    className={`text-[10px] font-mono px-1.5 py-0.5 rounded border font-semibold ${getAqiColor(
                      weatherData.air_quality.status
                    )}`}
                  >
                    {weatherData.air_quality.status}
                  </span>
                </div>
                <div className="text-[10px] text-slate-500">
                  PM2.5: {weatherData.air_quality.pm2_5} μg/m³
                </div>
              </div>
            </div>

            {/* 5-Day Forecast Row */}
            <div>
              <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5 mb-2.5">
                <Calendar className="w-3.5 h-3.5 text-[#3B5F82]" />
                <span>{t.weatherForecast5Day}</span>
              </div>
              <div className="grid grid-cols-5 gap-2">
                {weatherData.forecast.map((day, idx) => (
                  <div
                    key={idx}
                    className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-center space-y-1"
                  >
                    <div className="text-[11px] font-medium text-slate-500">{day.day}</div>
                    <div className="text-xs font-bold text-slate-900 tabular-nums">
                      {day.temp_high}° / <span className="text-slate-500 font-normal">{day.temp_low}°</span>
                    </div>
                    <div className="text-[10px] text-slate-500 truncate">{day.condition}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Right Column: Agent Tool Invocation Payload & Schema Inspector */}
          <div className="lg:col-span-5 p-5 rounded-xl bg-white border border-slate-200 space-y-4 flex flex-col justify-between shadow-sm">
            <div>
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div className="flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-[#00A971]" />
                  <h3 className="text-xs font-semibold text-slate-900">
                    {t.weatherAgentJsonPreview}
                  </h3>
                </div>
                <span className="text-[10px] font-mono text-[#3B5F82] bg-sky-50 border border-sky-200 px-2 py-0.5 rounded">
                  Schema Strict
                </span>
              </div>

              <p className="text-[11px] text-slate-600 mt-2.5 leading-relaxed">
                {language === 'zh'
                  ? '当编排自治智能体（如 SRE Sentinel 或 Weather Assistant）并在提示词中要求查询某地天气时，执行引擎在沙箱内调用 weather_current 工具，返回如下标准结构：'
                  : 'When autonomous agents execute tools during runs, the sandbox invokes weather_current and returns this structured payload to the model:'}
              </p>

              {agentJsonOutput && (
                <div className="mt-3 p-3 rounded-lg bg-slate-50 border border-slate-200 font-mono text-[11px] text-slate-800 overflow-auto max-h-[360px] whitespace-pre-wrap break-words">
                  {JSON.stringify(agentJsonOutput, null, 2)}
                </div>
              )}
            </div>

            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-800 flex items-start gap-2">
              <Sparkles className="w-4 h-4 text-[#00A971] flex-shrink-0 mt-0.5" />
              <span>
                {language === 'zh'
                  ? '此插件已注册为平台全局可用工具，并赋予 APP_DEVELOPER 权限。在「智能体编排」的工具白名单中可直接勾选 weather_current 与 weather_forecast。'
                  : 'Registered as a global platform tool with APP_DEVELOPER grant. Ready to be added to any agent tool whitelist.'}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
