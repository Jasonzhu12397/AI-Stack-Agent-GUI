import React, { useEffect, useState } from 'react';
import { Clock, Plus, Pause, Play, Trash2, RefreshCw, Zap, ExternalLink, Pencil } from 'lucide-react';
import { ExecutionTargetInfo, ScheduledTaskRecord } from '../contracts/chat';
import { ProjectInfo } from '../contracts/types';
import { apiFetch } from '../utils/apiClient';
import { useLanguage } from '../context/LanguageContext';

interface SchedulesViewProps {
  activeProjectId: string;
  projects: ProjectInfo[];
  executionTargets: ExecutionTargetInfo[];
  onOpenConversation?: (conversationId: string) => void;
}

export const SchedulesView: React.FC<SchedulesViewProps> = ({
  activeProjectId,
  projects,
  executionTargets,
  onOpenConversation,
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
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
  const [runningId, setRunningId] = useState<string | null>(null);
  const [lastTriggeredConv, setLastTriggeredConv] = useState<{ id: string; name: string } | null>(null);
  const [editingScheduleId, setEditingScheduleId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editPrompt, setEditPrompt] = useState('');
  const [editCron, setEditCron] = useState('');
  const [editTimezone, setEditTimezone] = useState('Asia/Shanghai');
  const [editTargetId, setEditTargetId] = useState('cloud-sandbox');
  const [savingEdit, setSavingEdit] = useState(false);

  const fetchSchedules = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ data: ScheduledTaskRecord[] }>('/schedules');
      setSchedules(res.data || []);
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '加载定时任务失败' : 'Failed to load scheduled tasks'));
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
      setErrorMsg(err?.message || (isZh ? '创建定时任务失败' : 'Failed to create scheduled task'));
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
      setErrorMsg(err?.message || (isZh ? '更新定时任务状态失败' : 'Failed to update schedule status'));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiFetch(`/schedules/${id}`, { method: 'DELETE' });
      await fetchSchedules();
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '删除定时任务失败' : 'Failed to delete schedule'));
    }
  };

  const handleRunNow = async (item: ScheduledTaskRecord) => {
    setRunningId(item.id);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{
        data: { schedule: ScheduledTaskRecord; conversation: { id: string; title: string } };
      }>(`/schedules/${item.id}/run`, { method: 'POST' });
      if (res.data?.conversation?.id) {
        setLastTriggeredConv({ id: res.data.conversation.id, name: item.name });
      }
      await fetchSchedules();
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '立即执行定时任务失败' : 'Failed to execute schedule now'));
    } finally {
      setRunningId(null);
    }
  };

  const openEditSchedule = (item: ScheduledTaskRecord) => {
    setEditingScheduleId(item.id);
    setEditName(item.name);
    setEditPrompt(item.prompt);
    setEditCron(item.cron);
    setEditTimezone(item.timezone || 'Asia/Shanghai');
    setEditTargetId(item.execution_target || 'cloud-sandbox');
    setErrorMsg(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingScheduleId || !editName.trim() || !editPrompt.trim()) return;
    setSavingEdit(true);
    setErrorMsg(null);
    try {
      await apiFetch(`/schedules/${encodeURIComponent(editingScheduleId)}`, {
        method: 'PATCH',
        body: {
          name: editName.trim(),
          prompt: editPrompt.trim(),
          cron: editCron.trim(),
          timezone: editTimezone,
          execution_target: editTargetId,
        },
      });
      setEditingScheduleId(null);
      await fetchSchedules();
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '更新定时任务失败' : 'Failed to update schedule'));
    } finally {
      setSavingEdit(false);
    }
  };

  const projectMap = new Map(projects.map((p) => [p.id, p.name]));

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-[#F5F7FA]">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="rounded-2xl bg-gradient-to-r from-[#0F172A] via-[#1E293B] to-[#1E3A5F] border border-slate-800 p-6 text-white flex flex-wrap items-center justify-between gap-4 shadow-sm">
          <div>
            <h1 className="text-xl font-bold text-white flex items-center gap-2">
              <Clock className="w-5 h-5 text-blue-300" />
              <span>{isZh ? '自主巡检与定时任务 (Automations)' : 'Scheduled Automations'}</span>
            </h1>
            <p className="text-xs text-slate-200/90 mt-1">
              {isZh
                ? '由 Personal Agent 定期执行集群巡检、健康检查或工作流调度，并保留会话执行轨迹。'
                : 'Schedule recurring cluster inspections, health checks, and Personal Agent automations.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchSchedules()}
              className="px-3 py-2 rounded-lg border border-white/25 bg-white/10 hover:bg-white/20 text-xs text-white inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{isZh ? '刷新' : 'Refresh'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shadow-sm transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{isZh ? '新建巡检计划' : 'New Automation'}</span>
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
            {errorMsg}
          </div>
        )}

        {lastTriggeredConv && (
          <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-900 flex flex-wrap items-center justify-between gap-2">
            <span>
              {isZh
                ? `已立即触发定时任务「${lastTriggeredConv.name}」，执行流水已派发至会话 ${lastTriggeredConv.id}。`
                : `Schedule '${lastTriggeredConv.name}' executed immediately -> linked conversation ${lastTriggeredConv.id}.`}
            </span>
            {onOpenConversation && (
              <button
                type="button"
                onClick={() => onOpenConversation(lastTriggeredConv.id)}
                className="px-3 py-1 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{isZh ? '打开执行会话' : 'Open Run Conversation'}</span>
              </button>
            )}
          </div>
        )}

        {showCreate && (
          <form onSubmit={handleCreate} className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 text-xs shadow-sm">
            <div className="text-sm font-semibold text-slate-900">{isZh ? '创建定期执行计划' : 'Create Recurring Schedule'}</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-slate-700 font-medium mb-1">{isZh ? '任务名称' : 'Schedule Name'}</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={isZh ? '例如：每日凌晨 EPH 与 chronyd 巡检' : 'e.g. Daily EPH & chronyd health check'}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#2563EB] focus:bg-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? 'Cron 表达式' : 'Cron Expression'}</label>
                  <input
                    type="text"
                    required
                    value={cron}
                    onChange={(e) => setCron(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 font-mono focus:outline-none focus:border-[#2563EB] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? '时区' : 'Timezone'}</label>
                  <select
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#2563EB] focus:bg-white"
                  >
                    <option value="Asia/Shanghai">Asia/Shanghai (UTC+8)</option>
                    <option value="UTC">UTC</option>
                    <option value="America/Los_Angeles">America/Los_Angeles</option>
                  </select>
                </div>
              </div>
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">{isZh ? '执行环境' : 'Execution Target'}</label>
              <select
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                className="w-full sm:w-80 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#2563EB] focus:bg-white"
              >
                {executionTargets
                  .filter((t) => t.available)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {isZh ? t.name_zh : t.name}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">{isZh ? '执行指令 (Prompt)' : 'Prompt'}</label>
              <textarea
                rows={3}
                required
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={isZh ? '输入到期时自动提交给 Agent 执行的指令内容...' : 'Enter the instruction dispatched automatically when triggered...'}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#2563EB] focus:bg-white"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold cursor-pointer"
              >
                {submitting ? (isZh ? '提交中…' : 'Submitting…') : (isZh ? '创建并启用' : 'Create & Enable')}
              </button>
            </div>
          </form>
        )}

        {editingScheduleId && (
          <form onSubmit={handleSaveEdit} className="rounded-xl border border-blue-200 bg-white p-5 space-y-4 text-xs shadow-sm">
            <div className="text-sm font-semibold text-slate-900">{isZh ? '编辑定时执行计划' : 'Edit Scheduled Task'}</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-slate-700 font-medium mb-1">{isZh ? '任务名称' : 'Schedule Name'}</label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#2563EB] focus:bg-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? 'Cron 表达式' : 'Cron Expression'}</label>
                  <input
                    type="text"
                    required
                    value={editCron}
                    onChange={(e) => setEditCron(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 font-mono focus:outline-none focus:border-[#2563EB] focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-700 font-medium mb-1">{isZh ? '时区' : 'Timezone'}</label>
                  <select
                    value={editTimezone}
                    onChange={(e) => setEditTimezone(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#2563EB] focus:bg-white"
                  >
                    <option value="Asia/Shanghai">Asia/Shanghai (UTC+8)</option>
                    <option value="UTC">UTC</option>
                    <option value="America/Los_Angeles">America/Los_Angeles</option>
                  </select>
                </div>
              </div>
            </div>
            <div>
              <label className="block text-slate-700 font-medium mb-1">{isZh ? '执行环境' : 'Execution Target'}</label>
              <select
                value={editTargetId}
                onChange={(e) => setEditTargetId(e.target.value)}
                className="w-full sm:w-80 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#2563EB] focus:bg-white"
              >
                {executionTargets
                  .filter((t) => t.available)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {isZh ? t.name_zh : t.name}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-slate-700 font-medium mb-1">{isZh ? '执行指令 (Prompt)' : 'Prompt'}</label>
              <textarea
                rows={3}
                required
                value={editPrompt}
                onChange={(e) => setEditPrompt(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-900 focus:outline-none focus:border-[#2563EB] focus:bg-white"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingScheduleId(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {savingEdit ? (isZh ? '保存中…' : 'Saving…') : (isZh ? '保存修改' : 'Save Changes')}
              </button>
            </div>
          </form>
        )}

        {loading ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
            {isZh ? '正在同步服务端定时任务列表…' : 'Loading scheduled tasks…'}
          </div>
        ) : schedules.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center space-y-3 shadow-sm">
            <div className="text-sm font-semibold text-slate-800">{isZh ? '暂无已配置的定时任务' : 'No scheduled tasks configured'}</div>
            <p className="text-xs text-slate-500">
              {isZh
                ? '创建定时任务以周期性核验集群状态、资料索引或连接器告警。'
                : 'Create a schedule to periodically verify cluster health, knowledge indexes, or connector alerts.'}
            </p>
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
                    <span className={s.status === 'ACTIVE' ? 'text-emerald-700 font-medium' : 'text-amber-600 font-medium'}>
                      {s.status === 'ACTIVE' ? (isZh ? '运行中' : 'Active') : (isZh ? '已暂停' : 'Paused')}
                    </span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="font-mono text-slate-500">{s.cron} ({s.timezone})</span>
                  </div>
                  <p className="text-xs text-slate-600 break-words">{s.prompt}</p>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums text-slate-500">
                    <span>{isZh ? '项目: ' : 'Project: '}{projectMap.get(s.project_id) || s.project_id}</span>
                    <span aria-hidden="true">/</span>
                    <span>{isZh ? '目标环境: ' : 'Target: '}{s.execution_target}</span>
                    <span aria-hidden="true">/</span>
                    <span>{isZh ? '下次触发: ' : 'Next run: '}{new Date(s.next_run_at).toLocaleString()}</span>
                  </div>
                  {s.last_run_summary && (
                    <div className="text-[11px] text-emerald-700 pt-0.5">
                      {isZh ? `最近执行 (${s.last_run_status}): ` : `Last run (${s.last_run_status}): `}{s.last_run_summary}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={runningId === s.id}
                    onClick={() => void handleRunNow(s)}
                    className="px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition"
                  >
                    <Zap className={`w-3.5 h-3.5 ${runningId === s.id ? 'animate-pulse' : ''}`} />
                    <span>
                      {runningId === s.id
                        ? isZh ? '执行中…' : 'Running…'
                        : isZh ? '立即执行' : 'Run Now'}
                    </span>
                  </button>
                  {s.last_conversation_id && onOpenConversation && (
                    <button
                      type="button"
                      onClick={() => onOpenConversation(s.last_conversation_id!)}
                      className="px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-medium text-[#1D4ED8] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>{isZh ? '查看结果' : 'View Run'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleToggle(s)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    {s.status === 'ACTIVE' ? (
                      <>
                        <Pause className="w-3.5 h-3.5 text-amber-600" />
                        <span>{isZh ? '暂停' : 'Pause'}</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 text-[#2563EB]" />
                        <span>{isZh ? '恢复' : 'Resume'}</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    aria-label={isZh ? `编辑定时任务 ${s.name}` : `Edit schedule ${s.name}`}
                    onClick={() => openEditSchedule(s)}
                    className="p-2 rounded-lg border border-slate-200 hover:border-blue-300 hover:bg-blue-50 text-slate-500 hover:text-[#2563EB] transition-colors cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label={isZh ? `删除定时任务 ${s.name}` : `Delete schedule ${s.name}`}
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
