import React, { useEffect, useState } from 'react';
import { Clock, Plus, Pause, Play, Trash2, RefreshCw } from 'lucide-react';
import { ExecutionTargetInfo, ScheduledTaskRecord } from '../contracts/chat';
import { ProjectInfo } from '../contracts/types';
import { apiFetch } from '../utils/apiClient';

interface SchedulesViewProps {
  activeProjectId: string;
  projects: ProjectInfo[];
  executionTargets: ExecutionTargetInfo[];
}

export const SchedulesView: React.FC<SchedulesViewProps> = ({
  activeProjectId,
  projects,
  executionTargets,
}) => {
  const [schedules, setSchedules] = useState<ScheduledTaskRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [cron, setCron] = useState('0 * * * *');
  const [timezone, setTimezone] = useState('Asia/Shanghai');
  const [targetId, setTargetId] = useState('cloud-sandbox');
  const [submitting, setSubmitting] = useState(false);

  const fetchSchedules = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ data: ScheduledTaskRecord[] }>('/schedules');
      setSchedules(res.data || []);
    } catch (err: any) {
      setErrorMsg(err?.message || '加载定时任务失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchSchedules();
  }, [activeProjectId]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !prompt.trim()) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await apiFetch('/schedules', {
        method: 'POST',
        body: {
          name: name.trim(),
          prompt: prompt.trim(),
          cron: cron.trim(),
          timezone,
          project_id: activeProjectId,
          execution_target: targetId,
        },
      });
      setName('');
      setPrompt('');
      setShowCreate(false);
      await fetchSchedules();
    } catch (err: any) {
      setErrorMsg(err?.message || '创建定时任务失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (item: ScheduledTaskRecord) => {
    const action = item.status === 'ACTIVE' ? 'pause' : 'resume';
    try {
      await apiFetch(`/schedules/${item.id}/${action}`, { method: 'POST' });
      await fetchSchedules();
    } catch (err: any) {
      setErrorMsg(err?.message || '更新定时任务状态失败');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiFetch(`/schedules/${id}`, { method: 'DELETE' });
      await fetchSchedules();
    } catch (err: any) {
      setErrorMsg(err?.message || '删除定时任务失败');
    }
  };

  const projectMap = new Map(projects.map((p) => [p.id, p.name]));

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-[#F5F7FA]">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="rounded-2xl bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] p-6 text-white flex flex-wrap items-center justify-between gap-4 shadow-sm">
          <div>
            <h1 className="text-xl font-bold text-white flex items-center gap-2">
              <Clock className="w-5 h-5 text-emerald-300" />
              <span>定时任务调度 (Scheduled Tasks)</span>
            </h1>
            <p className="text-xs text-slate-100/90 mt-1">
              基于服务端 Schedule API 创建、暂停与恢复定期巡检、集群健康检查或工作流调度任务。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchSchedules()}
              className="px-3 py-2 rounded-lg border border-white/25 bg-white/10 hover:bg-white/20 text-xs text-white inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>刷新</span>
            </button>
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shadow-sm transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>新建定时任务</span>
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
            {errorMsg}
          </div>
        )}

        {showCreate && (
          <form onSubmit={handleCreate} className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 text-xs shadow-sm">
            <div className="text-sm font-semibold text-slate-900">创建定期执行计划</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-slate-700 font-medium mb-1">任务名称</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：每日凌晨 EPH 与 chronyd 巡检"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">Cron 表达式</label>
                  <input
                    type="text"
                    required
                    value={cron}
                    onChange={(e) => setCron(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 font-mono focus:outline-none focus:border-[#00A971] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">时区</label>
                  <select
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
                  >
                    <option value="Asia/Shanghai">Asia/Shanghai (UTC+8)</option>
                    <option value="UTC">UTC</option>
                    <option value="America/Los_Angeles">America/Los_Angeles</option>
                  </select>
                </div>
              </div>
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">执行环境</label>
              <select
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                className="w-full sm:w-80 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
              >
                {executionTargets
                  .filter((t) => t.available)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name_zh}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">执行指令 (Prompt)</label>
              <textarea
                rows={3}
                required
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="输入到期时自动提交给 Agent 执行的指令内容..."
                className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#00A971] focus:bg-white"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-semibold cursor-pointer"
              >
                {submitting ? '提交中…' : '创建并启用'}
              </button>
            </div>
          </form>
        )}

        {loading ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
            正在同步服务端定时任务列表…
          </div>
        ) : schedules.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center space-y-3 shadow-sm">
            <div className="text-sm font-semibold text-slate-800">暂无已配置的定时任务</div>
            <p className="text-xs text-slate-500">创建定时任务以周期性核验集群状态、资料索引或连接器告警。</p>
          </div>
        ) : (
          <div className="space-y-3">
            {schedules.map((s) => (
              <div
                key={s.id}
                className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-sm font-semibold text-slate-900">{s.name}</span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className={s.status === 'ACTIVE' ? 'text-[#00875A] font-medium' : 'text-amber-600 font-medium'}>
                      {s.status === 'ACTIVE' ? '运行中' : '已暂停'}
                    </span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="font-mono text-slate-500">{s.cron} ({s.timezone})</span>
                  </div>
                  <p className="text-xs text-slate-600 break-words">{s.prompt}</p>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums text-slate-500">
                    <span>项目: {projectMap.get(s.project_id) || s.project_id}</span>
                    <span aria-hidden="true">/</span>
                    <span>目标环境: {s.execution_target}</span>
                    <span aria-hidden="true">/</span>
                    <span>下次触发: {new Date(s.next_run_at).toLocaleString()}</span>
                  </div>
                  {s.last_run_summary && (
                    <div className="text-[11px] text-[#00875A] pt-0.5">
                      最近执行 ({s.last_run_status}): {s.last_run_summary}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleToggle(s)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    {s.status === 'ACTIVE' ? (
                      <>
                        <Pause className="w-3.5 h-3.5 text-amber-600" />
                        <span>暂停</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 text-[#00A971]" />
                        <span>恢复</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label={`删除定时任务 ${s.name}`}
                    onClick={() => void handleDelete(s.id)}
                    className="p-2 rounded-lg border border-slate-200 hover:border-rose-300 hover:bg-rose-50 text-slate-500 hover:text-rose-600 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
