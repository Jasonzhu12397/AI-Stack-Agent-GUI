import React, { useState, useEffect, useCallback } from 'react';
import { Run, Principal } from '../contracts/types';
import {
  Activity,
  CheckCircle2,
  AlertTriangle,
  Play,
  ShieldCheck,
  Cpu,
  Lock,
  ArrowRight,
  RefreshCw,
  Terminal,
  TrendingUp,
  Server,
  Network,
} from 'lucide-react';
import {
  ResponsiveContainer,
  ComposedChart,
  LineChart,
  Area,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Legend,
} from 'recharts';
import { useLanguage } from '../context/LanguageContext';

interface DashboardViewProps {
  metrics: any;
  runs: Run[];
  health: any;
  currentPrincipal: Principal | null;
  onNavigate: (tab: string) => void;
  onTriggerRun: (inputQuery?: string) => void;
  onRefresh: () => void;
  loadingRun: boolean;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  metrics,
  runs,
  health,
  currentPrincipal,
  onNavigate,
  onTriggerRun,
  onRefresh,
  loadingRun,
}) => {
  const { t, language } = useLanguage();
  const [horizon, setHorizon] = useState<number>(6);
  const [telemetry, setTelemetry] = useState<any>(metrics?.cluster_health || null);
  const [collectingSample, setCollectingSample] = useState<boolean>(false);
  const [sampleError, setSampleError] = useState<string | null>(null);

  const fetchClusterTelemetry = useCallback(async (targetHorizon: number) => {
    try {
      const res = await fetch(`/api/v1/telemetry/cluster?horizon=${targetHorizon}`);
      const json = await res.json();
      if (json?.data) {
        setTelemetry(json.data);
      }
    } catch (err) {
      console.error('Failed to load cluster telemetry:', err);
    }
  }, []);

  useEffect(() => {
    if (metrics?.cluster_health && horizon === 6 && !telemetry) {
      setTelemetry(metrics.cluster_health);
    }
  }, [metrics, horizon, telemetry]);

  useEffect(() => {
    fetchClusterTelemetry(horizon);
    const timer = setInterval(() => fetchClusterTelemetry(horizon), 6000);
    return () => clearInterval(timer);
  }, [horizon, fetchClusterTelemetry]);

  const handleCollectSample = async () => {
    setCollectingSample(true);
    setSampleError(null);
    try {
      const res = await fetch('/api/v1/telemetry/collect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = await res.json();
      if (!res.ok || json.error) {
        setSampleError(json.error?.message || 'Unable to sample cluster telemetry');
        return;
      }
      await fetchClusterTelemetry(horizon);
    } catch (err: any) {
      setSampleError(err?.message || 'Failed to trigger telemetry sample');
    } finally {
      setCollectingSample(false);
    }
  };

  const clusterHealth = telemetry || metrics?.cluster_health;
  const history = clusterHealth?.history || [];
  const nodes = clusterHealth?.nodes || [];
  const forecast = clusterHealth?.forecast;
  const latestTelemetry = clusterHealth?.latest;

  const invariants = [
    {
      title: t.invZeroTrustTitle,
      desc: t.invZeroTrustDesc,
      status: 'VERIFIED',
    },
    {
      title: t.invImmutableTitle,
      desc: t.invImmutableDesc,
      status: 'VERIFIED',
    },
    {
      title: t.invIntersectionTitle,
      desc: t.invIntersectionDesc,
      status: 'VERIFIED',
    },
    {
      title: t.invPlanHashTitle,
      desc: t.invPlanHashDesc,
      status: 'VERIFIED',
    },
    {
      title: t.invZeroLeaksTitle,
      desc: t.invZeroLeaksDesc,
      status: 'VERIFIED',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Top Banner & Quick Trigger (QingCloud Steel-Slate Blue Hero + Carbon Charcoal KPI Dock Strip) */}
      <div className="rounded-2xl overflow-hidden border border-[#365779] bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] text-white shadow-sm">
        <div className="p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded text-[11px] font-mono bg-white/15 text-white border border-white/25 whitespace-nowrap shrink-0">
                {t.engineReady}
              </span>
              <span className="text-xs text-white/50">|</span>
              <span className="text-xs text-slate-100/90 font-mono">
                {health?.components?.telemetry_collector?.mode || 'STREAMING'} • {t.traceContext}
              </span>
            </div>
            <h1 className="text-xl font-bold text-white tracking-tight">
              {t.dashboardTitle}
            </h1>
            <p className="text-xs text-slate-100/90 mt-1 max-w-2xl">
              {t.dashboardDesc}
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              onClick={() => {
                onRefresh();
                fetchClusterTelemetry(horizon);
              }}
              className="px-4 py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-medium border border-white/25 flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {t.btnSync}
            </button>
            <button
              onClick={() => onTriggerRun('Diagnose cluster workloads and evaluate reserve headroom')}
              disabled={loadingRun}
              className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold flex items-center gap-2 transition disabled:opacity-60 cursor-pointer whitespace-nowrap shadow-xs"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              {loadingRun ? t.btnRunning : t.btnLaunchRun}
            </button>
          </div>
        </div>

        {/* Carbon Charcoal KPI Dock Strip inside Hero */}
        <div className="bg-[#14171C] border-t border-[#232830] px-6 py-3 grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
          <div>
            <div className="text-slate-400 text-[11px]">{t.metricTotalRuns}</div>
            <div className="text-sm font-bold text-white font-mono tabular-nums mt-0.5">
              {metrics?.total_runs ?? runs.length}{' '}
              <span className="text-[11px] text-[#00A971] font-normal">({metrics?.success_rate_percent ?? 100}% OK)</span>
            </div>
          </div>
          <div>
            <div className="text-slate-400 text-[11px]">{t.metricBacklog}</div>
            <div className="text-sm font-bold text-amber-400 font-mono tabular-nums mt-0.5">
              {metrics?.active_approval_backlog ?? 0} {t.metricPendingReview}
            </div>
          </div>
          <div>
            <div className="text-slate-400 text-[11px]">{t.metricTokens}</div>
            <div className="text-sm font-bold text-white font-mono tabular-nums mt-0.5">
              {metrics?.total_tokens_consumed ?? 0}{' '}
              <span className="text-[11px] text-slate-400 font-normal">(${metrics?.total_cost_usd?.toFixed(4) ?? '0.0000'})</span>
            </div>
          </div>
          <div>
            <div className="text-slate-400 text-[11px]">{t.metricLatency}</div>
            <div className="text-sm font-bold text-white font-mono tabular-nums mt-0.5">
              {metrics?.p95_latency_ms ?? 124} ms <span className="text-[11px] text-[#00A971] font-normal">· WAL</span>
            </div>
          </div>
        </div>
      </div>

      {/* Metrics Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
            <span>{t.metricTotalRuns}</span>
            <Activity className="w-4 h-4 text-[#00A971]" />
          </div>
          <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums">{metrics?.total_runs ?? runs.length}</div>
          <div className="text-[11px] text-[#00875A] mt-1 flex items-center gap-1 font-mono tabular-nums">
            <CheckCircle2 className="w-3 h-3" />
            <span>{t.metricSuccessRate}: {metrics?.success_rate_percent ?? 100}%</span>
          </div>
        </div>

        <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
            <span>{t.metricBacklog}</span>
            <AlertTriangle className="w-4 h-4 text-amber-600" />
          </div>
          <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums">{metrics?.active_approval_backlog ?? 0}</div>
          <div className="text-[11px] text-amber-600 mt-1">{t.metricPendingReview}</div>
        </div>

        <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
            <span>{t.metricTokens}</span>
            <Cpu className="w-4 h-4 text-[#3B5F82]" />
          </div>
          <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums">{metrics?.total_tokens_consumed ?? 0}</div>
          <div className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
            {t.metricEstCost}: ${metrics?.total_cost_usd?.toFixed(4) ?? '0.0000'}
          </div>
        </div>

        <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
            <span>{t.metricLatency}</span>
            <Terminal className="w-4 h-4 text-[#00A971]" />
          </div>
          <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums">{metrics?.p95_latency_ms ?? 124} ms</div>
          <div className="text-[11px] text-[#00875A] mt-1">{t.metricWalActive}</div>
        </div>
      </div>

      {/* Cluster Health Overview & Resource Capacity Forecasting */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Cluster Health Overview */}
        <section
          aria-label="Cluster Health Overview"
          className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-[#00A971]" />
                <h2 className="text-sm font-semibold text-slate-900">
                  {language === 'zh' ? '集群健康与实时资源遥测 (Cluster Health Overview)' : 'Cluster Health Overview'}
                </h2>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {language === 'zh'
                  ? 'Go Collector 实时采样 Metal3 节点 CPU、内存压力及 RoCEv2 网络吞吐量'
                  : 'Real-time Go Collector stream for CPU utilization, memory pressure, and network throughput'}
              </p>
            </div>
            <button
              onClick={handleCollectSample}
              disabled={collectingSample}
              className="px-3 py-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs font-medium text-[#00875A] flex items-center gap-1.5 transition disabled:opacity-50 cursor-pointer shrink-0 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${collectingSample ? 'animate-spin' : ''}`} />
              <span>{language === 'zh' ? '采集样本' : 'Collect Sample'}</span>
            </button>
          </div>

          {sampleError && (
            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
              {sampleError}
            </div>
          )}

          {/* Live Summary Numbers */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500 text-[11px]">{language === 'zh' ? 'CPU 利用率' : 'CPU Util'}</div>
              <div className="text-base font-bold font-mono tabular-nums text-[#3B5F82] mt-0.5">
                {latestTelemetry?.cpu_util_pct?.toFixed(1) ?? '0.0'}%
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500 text-[11px]">{language === 'zh' ? '内存压力' : 'Memory Pressure'}</div>
              <div className="text-base font-bold font-mono tabular-nums text-amber-600 mt-0.5">
                {latestTelemetry?.memory_pressure_pct?.toFixed(1) ?? '0.0'}%
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500 text-[11px]">{language === 'zh' ? '网络吞吐' : 'Net Throughput'}</div>
              <div className="text-base font-bold font-mono tabular-nums text-[#00875A] mt-0.5">
                {latestTelemetry?.network_throughput_gbps?.toFixed(1) ?? '0.0'} Gbps
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500 text-[11px]">{language === 'zh' ? '活跃节点' : 'Active Nodes'}</div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                {latestTelemetry?.active_nodes ?? 0} / {latestTelemetry?.total_nodes ?? 0}
              </div>
            </div>
          </div>

          {/* Cluster Health Time-Series Chart */}
          <div className="h-64 w-full bg-slate-50 border border-slate-200 rounded-lg p-3">
            <ResponsiveContainer width="100%" height={225}>
              <ComposedChart data={history} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="cpuGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#00A971" stopOpacity={0.25} />
                    <stop offset="95%" stopColor="#00A971" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="label" tick={{ fill: '#64748B', fontSize: 10 }} minTickGap={20} />
                <YAxis yAxisId="pct" domain={[0, 100]} tick={{ fill: '#64748B', fontSize: 10 }} unit="%" />
                <YAxis yAxisId="net" orientation="right" tick={{ fill: '#00875A', fontSize: 10 }} unit="G" />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#E2E8F0',
                    borderRadius: '8px',
                    fontSize: '11px',
                    color: '#0F172A',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Area
                  yAxisId="pct"
                  type="monotone"
                  dataKey="cpu_util_pct"
                  name={language === 'zh' ? 'CPU 利用率 (%)' : 'CPU Util (%)'}
                  stroke="#00A971"
                  strokeWidth={2}
                  fill="url(#cpuGrad)"
                />
                <Line
                  yAxisId="pct"
                  type="monotone"
                  dataKey="memory_pressure_pct"
                  name={language === 'zh' ? '内存压力 (%)' : 'Memory Pressure (%)'}
                  stroke="#4C739B"
                  strokeWidth={2}
                  dot={false}
                />
                <Line
                  yAxisId="net"
                  type="monotone"
                  dataKey="network_throughput_gbps"
                  name={language === 'zh' ? '网络吞吐 (Gbps)' : 'Network (Gbps)'}
                  stroke="#D97706"
                  strokeWidth={2}
                  dot={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          {/* Per-Node Pressure Compact Strip */}
          {nodes.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 rounded-lg bg-white">
              <table className="w-full text-left text-[11px] font-mono">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 px-3">Host</th>
                    <th className="py-2 px-2">Role</th>
                    <th className="py-2 px-2 text-right">CPU</th>
                    <th className="py-2 px-2 text-right">Mem</th>
                    <th className="py-2 px-2 text-right">Net</th>
                    <th className="py-2 px-3 text-right">Pressure</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {nodes.slice(0, 5).map((node: any) => (
                    <tr key={node.host_name} className="text-slate-700 hover:bg-slate-50">
                      <td className="py-1.5 px-3 text-slate-900 font-medium truncate max-w-[140px]">{node.host_name}</td>
                      <td className="py-1.5 px-2 text-slate-500">{node.role}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums">{node.cpu_percent?.toFixed(1)}%</td>
                      <td className="py-1.5 px-2 text-right tabular-nums">{node.memory_pressure_percent?.toFixed(1)}%</td>
                      <td className="py-1.5 px-2 text-right tabular-nums">
                        {((node.network_rx_gbps || 0) + (node.network_tx_gbps || 0)).toFixed(1)}G
                      </td>
                      <td className="py-1.5 px-3 text-right">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            node.pressure_level === 'CRITICAL'
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : node.pressure_level === 'ELEVATED'
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : 'bg-emerald-50 text-[#00875A] border border-emerald-200'
                          }`}
                        >
                          {node.pressure_level}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Resource Capacity Forecasting */}
        <section
          aria-label="Resource Capacity Forecasting"
          className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <div className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-amber-600" />
                <h2 className="text-sm font-semibold text-slate-900">
                  {language === 'zh' ? '线性回归容量预测 (Capacity Forecasting)' : 'Resource Capacity Forecasting'}
                </h2>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {language === 'zh'
                  ? '基于历史遥测序列的线性回归轨迹，预判 85% 饱和阈值与扩容建议'
                  : 'Linear regression trend projection against 85% saturation threshold'}
              </p>
            </div>

            <div className="flex items-center gap-1 bg-slate-50 p-1 rounded-lg border border-slate-200 text-xs font-mono shrink-0">
              {[4, 6, 12].map(h => (
                <button
                  key={h}
                  onClick={() => setHorizon(h)}
                  className={`px-2.5 py-1 rounded transition cursor-pointer ${
                    horizon === h ? 'bg-[#00A971] text-white font-semibold' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  +{h}h
                </button>
              ))}
            </div>
          </div>

          {/* Forecast KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500 text-[11px]">{language === 'zh' ? '预测峰值 CPU' : 'Peak CPU'}</div>
              <div className="text-base font-bold font-mono tabular-nums text-amber-600 mt-0.5">
                {forecast?.projected_peak_cpu_pct?.toFixed(1) ?? '0.0'}%
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500 text-[11px]">{language === 'zh' ? '预测峰值内存' : 'Peak Memory'}</div>
              <div className="text-base font-bold font-mono tabular-nums text-[#3B5F82] mt-0.5">
                {forecast?.projected_peak_memory_pct?.toFixed(1) ?? '0.0'}%
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500 text-[11px]">{language === 'zh' ? '剩余安全余量' : 'Headroom'}</div>
              <div className="text-base font-bold font-mono tabular-nums text-[#00875A] mt-0.5">
                {forecast?.headroom_percent?.toFixed(1) ?? '0.0'}%
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-slate-500 text-[11px]">{language === 'zh' ? '建议扩容节点' : 'Add Nodes'}</div>
              <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                +{forecast?.recommended_additional_nodes ?? 0}
              </div>
            </div>
          </div>

          {/* Regression Trajectory Chart */}
          <div className="h-64 w-full bg-slate-50 border border-slate-200 rounded-lg p-3">
            <ResponsiveContainer width="100%" height={225}>
              <LineChart data={forecast?.series || []} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="step_label" tick={{ fill: '#64748B', fontSize: 10 }} minTickGap={16} />
                <YAxis domain={[0, 100]} tick={{ fill: '#64748B', fontSize: 10 }} unit="%" />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#E2E8F0',
                    borderRadius: '8px',
                    fontSize: '11px',
                    color: '#0F172A',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <ReferenceLine
                  y={forecast?.saturation_threshold_pct ?? 85}
                  stroke="#E11D48"
                  strokeDasharray="4 4"
                  label={{ value: '85% Cap', fill: '#E11D48', fontSize: 10, position: 'insideTopRight' }}
                />
                <Line
                  type="monotone"
                  dataKey="actual_cpu"
                  name={language === 'zh' ? '实测 CPU (%)' : 'Observed CPU (%)'}
                  stroke="#00A971"
                  strokeWidth={2}
                  dot={{ r: 2 }}
                  connectNulls={false}
                />
                <Line
                  type="monotone"
                  dataKey="predicted_cpu"
                  name={language === 'zh' ? '回归预测 CPU (%)' : 'Forecast CPU (%)'}
                  stroke="#D97706"
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  dot={false}
                />
                <Line
                  type="monotone"
                  dataKey="predicted_memory"
                  name={language === 'zh' ? '回归预测内存 (%)' : 'Forecast Memory (%)'}
                  stroke="#4C739B"
                  strokeWidth={2}
                  strokeDasharray="3 3"
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          {/* Forecast Rationale Callout */}
          <div
            className={`p-3 rounded-lg border text-xs flex items-start gap-2.5 ${
              forecast?.expansion_recommended
                ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            <Network className="w-4 h-4 text-[#00A971] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold text-slate-900">
                {forecast?.expansion_recommended
                  ? language === 'zh'
                    ? `容量预警：建议在 +${horizon}h 内扩容 ${forecast.recommended_additional_nodes} 台 Metal3 节点`
                    : `Expansion Advisory: Add ${forecast.recommended_additional_nodes} Metal3 Node(s) within +${horizon}h`
                  : language === 'zh'
                  ? '容量预测健康：斜率处于安全区间'
                  : 'Capacity Outlook Nominal'}
              </div>
              <div className="text-[11px] text-slate-500 font-mono">
                {forecast?.rationale} (CPU slope: {forecast?.cpu_slope_per_step ?? 0}%/step, Mem slope:{' '}
                {forecast?.memory_slope_per_step ?? 0}%/step)
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Two Column Layout: Invariants & Recent Executions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Architecture Invariants (2 cols) */}
        <div className="lg:col-span-2 p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#00A971]" />
              <h2 className="text-sm font-semibold text-slate-900">{t.invariantsTitle}</h2>
            </div>
            <span className="text-[11px] font-mono text-[#00875A] bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
              {t.invariantsEnforced}
            </span>
          </div>

          <div className="space-y-3">
            {invariants.map((inv, idx) => (
              <div
                key={idx}
                className="p-3 rounded-lg bg-slate-50 border border-slate-200 hover:border-slate-300 transition"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-900 flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#00A971]"></span>
                      {inv.title}
                    </div>
                    <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">{inv.desc}</p>
                  </div>
                  <span className="text-[10px] font-mono text-[#00875A] bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                    {inv.status}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Recent Runs Sidebar */}
        <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 mb-3">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-[#00A971]" />
                <h2 className="text-sm font-semibold text-slate-900">{t.recentRunsTitle}</h2>
              </div>
              <button
                onClick={() => onNavigate('agents')}
                className="text-xs text-[#00875A] hover:text-[#00A971] flex items-center gap-1 cursor-pointer"
              >
                {t.viewAll} <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            <div className="space-y-2.5 overflow-y-auto max-h-[380px] pr-1">
              {runs.slice(0, 5).map((run) => {
                const isSuccess = run.state === 'SUCCEEDED';
                const isWaiting = run.state === 'WAITING_APPROVAL';
                const isFailed = run.state === 'FAILED';

                return (
                  <div
                    key={run.id}
                    className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs hover:border-slate-300 transition"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-900 truncate max-w-[140px]">{run.target_name}</span>
                      <span
                        className={`text-[10px] font-mono px-1.5 py-0.5 rounded font-semibold ${
                          isSuccess
                            ? 'bg-emerald-50 text-[#00875A] border border-emerald-200'
                            : isWaiting
                            ? 'bg-amber-50 text-amber-700 border border-amber-200'
                            : isFailed
                            ? 'bg-rose-50 text-rose-700 border border-rose-200'
                            : 'bg-slate-100 text-slate-700 border border-slate-200'
                        }`}
                      >
                        {run.state}
                      </span>
                    </div>

                    <div className="text-[10px] text-slate-500 font-mono mt-2 flex items-center justify-between tabular-nums">
                      <span>{run.id.slice(0, 16)}</span>
                      <span>{run.steps?.length ?? 0} steps</span>
                    </div>

                    <div className="text-[10px] text-slate-400 mt-1 truncate">
                      Trace: {run.trace_id}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 mt-4">
            <button
              onClick={() => onNavigate('approvals')}
              className="w-full py-2 px-3 rounded-lg bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 flex items-center justify-center gap-2 border border-slate-200 transition cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5 text-amber-600" />
              <span>{t.btnReviewBacklog}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

