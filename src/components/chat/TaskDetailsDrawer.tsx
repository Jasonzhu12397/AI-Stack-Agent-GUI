import React, { useEffect } from 'react';
import { X, Square, FileJson, Terminal, Layers, Wrench } from 'lucide-react';
import { ChatRunDetails } from '../../contracts/chat';
import { useLanguage } from '../../context/LanguageContext';

interface TaskDetailsDrawerProps {
  run: ChatRunDetails | null;
  onClose: () => void;
  onCancelRun?: (runId: string) => void;
}

export const TaskDetailsDrawer: React.FC<TaskDetailsDrawerProps> = ({ run, onClose, onCancelRun }) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  useEffect(() => {
    if (!run) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [run, onClose]);

  if (!run) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-[1px]" role="dialog" aria-modal="true" aria-label={isZh ? '任务执行详情' : 'Task Execution Details'}>
      <div className="flex-1" onClick={onClose} />
      <aside className="w-full max-w-xl h-full bg-white border-l border-slate-200 flex flex-col shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900 truncate">
              {isZh ? `任务详情 · ${run.agent_role}` : `Task Details · ${run.agent_role}`}
            </h2>
            <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5 truncate">
              {run.run_id} · {run.request_id} · {run.status}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {run.status === 'RUNNING' && onCancelRun && (
              <button
                type="button"
                onClick={() => onCancelRun(run.run_id)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-200 hover:bg-rose-100 text-rose-700 text-xs font-medium whitespace-nowrap"
              >
                <Square className="w-3.5 h-3.5" />
                <span>{isZh ? '停止任务' : 'Stop Task'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={isZh ? '关闭任务详情抽屉' : 'Close task details drawer'}
              className="p-2 rounded-lg text-slate-400 hover:text-slate-900 hover:bg-slate-100 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs bg-[#F5F7FA]">
          {/* Runtime Overview */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-2 gap-3">
            <div>
              <div className="text-[11px] text-slate-500">{isZh ? '执行环境' : 'Execution Target'}</div>
              <div className="text-slate-900 font-mono mt-0.5">{run.execution_target}</div>
            </div>
            {!/fake|deterministic|sandbox/i.test(String(run.model_id || '')) && (
              <div>
                <div className="text-[11px] text-slate-500">{isZh ? '路由模型' : 'Routed Model'}</div>
                <div className="text-slate-900 font-mono mt-0.5">{run.model_id}</div>
              </div>
            )}
            <div>
              <div className="text-[11px] text-slate-500">{isZh ? 'Token 预算使用' : 'Token Budget Usage'}</div>
              <div className="text-slate-900 font-mono tabular-nums mt-0.5">
                {run.token_usage.total_tokens} / {run.token_usage.budget_limit} (Prompt {run.token_usage.prompt_tokens} · Comp {run.token_usage.completion_tokens})
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">{isZh ? '上下文摘要版本' : 'Context Summary Version'}</div>
              <div className="text-slate-900 font-mono mt-0.5">{run.context_summary_version}</div>
            </div>
          </div>

          {/* Plan Steps */}
          <section className="space-y-2">
            <h3 className="flex items-center gap-1.5 font-semibold text-slate-800">
              <Layers className="w-3.5 h-3.5 text-[#00A971]" />
              <span>{isZh ? `执行计划与步骤 (${run.steps.length})` : `Execution Plan & Steps (${run.steps.length})`}</span>
            </h3>
            <div className="rounded-xl border border-slate-200 divide-y divide-slate-200 bg-white">
              {run.steps.map((s) => (
                <div key={s.step_id} className="p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-900">{s.title}</span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500">
                      {s.status} {s.duration_ms ? `· ${s.duration_ms}ms` : ''}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {isZh ? `执行器：${s.agent}` : `Executor: ${s.agent}`} {s.output_summary ? `— ${s.output_summary}` : ''}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Tool Calls */}
          {run.tool_calls.length > 0 && (
            <section className="space-y-2">
              <h3 className="flex items-center gap-1.5 font-semibold text-slate-800">
                <Wrench className="w-3.5 h-3.5 text-[#3B5F82]" />
                <span>{isZh ? `工具调用追踪 (${run.tool_calls.length})` : `Tool Call Trace (${run.tool_calls.length})`}</span>
              </h3>
              <div className="space-y-2">
                {run.tool_calls.map((tc) => (
                  <div key={tc.tool_call_id} className="rounded-xl border border-slate-200 bg-white p-3 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[#3B5F82] font-medium">{tc.tool_name}</span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-500">
                        {tc.tool_call_id} · {tc.status}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono bg-slate-50 p-2 rounded border border-slate-200 text-slate-700 overflow-x-auto space-y-1">
                      {tc.args_summary && typeof tc.args_summary === 'object' ? (
                        Object.entries(tc.args_summary).map(([k, v]) => (
                          <div key={k} className="flex items-start gap-2">
                            <span className="text-slate-500 shrink-0">{k}:</span>
                            <span className="text-slate-800 break-all">{typeof v === 'string' ? v : JSON.stringify(v)}</span>
                          </div>
                        ))
                      ) : (
                        <div className="whitespace-pre-wrap break-words">{String(tc.args_summary ?? '')}</div>
                      )}
                    </div>
                    {tc.result_summary && (
                      <div className="text-[11px] text-[#00875A] font-mono">{tc.result_summary}</div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Execution Logs */}
          <section className="space-y-2">
            <h3 className="flex items-center gap-1.5 font-semibold text-slate-800">
              <Terminal className="w-3.5 h-3.5 text-[#00A971]" />
              <span>{isZh ? `运行日志流 (${run.logs.length})` : `Execution Logs (${run.logs.length})`}</span>
            </h3>
            <div className="rounded-xl border border-slate-200 bg-[#14171C] p-3 font-mono text-[11px] text-slate-200 space-y-1 max-h-60 overflow-y-auto">
              {run.logs.length === 0 ? (
                <div className="text-slate-400">{isZh ? '暂无日志输出' : 'No log output'}</div>
              ) : (
                run.logs.map((line, i) => (
                  <div key={i} className="break-words leading-relaxed">
                    {line}
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Artifacts */}
          {run.artifacts.length > 0 && (
            <section className="space-y-2">
              <h3 className="flex items-center gap-1.5 font-semibold text-slate-800">
                <FileJson className="w-3.5 h-3.5 text-[#3B5F82]" />
                <span>{isZh ? `执行产物 (${run.artifacts.length})` : `Artifacts (${run.artifacts.length})`}</span>
              </h3>
              <div className="space-y-2">
                {run.artifacts.map((art, i) => (
                  <div key={i} className="rounded-xl border border-slate-200 bg-white p-3">
                    <div className="font-mono text-slate-900 font-medium">{art.name}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {art.type} · {art.summary}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </aside>
    </div>
  );
};
