import React, { useEffect } from 'react';
import { X, Square, FileJson, Terminal, Layers, Wrench } from 'lucide-react';
import { ChatRunDetails } from '../../contracts/chat';

interface TaskDetailsDrawerProps {
  run: ChatRunDetails | null;
  onClose: () => void;
  onCancelRun?: (runId: string) => void;
}

export const TaskDetailsDrawer: React.FC<TaskDetailsDrawerProps> = ({ run, onClose, onCancelRun }) => {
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
    <div className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[1px]" role="dialog" aria-modal="true" aria-label="任务执行详情">
      <div className="flex-1" onClick={onClose} />
      <aside className="w-full max-w-xl h-full bg-slate-950 border-l border-slate-800 flex flex-col shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-white truncate">
              任务详情 · {run.agent_role}
            </h2>
            <p className="text-[11px] font-mono tabular-nums text-slate-400 mt-0.5 truncate">
              {run.run_id} · {run.request_id} · {run.status}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {run.status === 'RUNNING' && onCancelRun && (
              <button
                type="button"
                onClick={() => onCancelRun(run.run_id)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-950/60 border border-rose-800 hover:bg-rose-900/70 text-rose-200 text-xs font-medium whitespace-nowrap"
              >
                <Square className="w-3.5 h-3.5" />
                <span>停止任务</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭任务详情抽屉"
              className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {/* Runtime Overview */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 grid grid-cols-2 gap-3">
            <div>
              <div className="text-[11px] text-slate-400">执行环境</div>
              <div className="text-slate-100 font-mono mt-0.5">{run.execution_target}</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">路由模型</div>
              <div className="text-slate-100 font-mono mt-0.5">{run.model_id}</div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">Token 预算使用</div>
              <div className="text-slate-100 font-mono tabular-nums mt-0.5">
                {run.token_usage.total_tokens} / {run.token_usage.budget_limit} (Prompt {run.token_usage.prompt_tokens} · Comp {run.token_usage.completion_tokens})
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-400">上下文摘要版本</div>
              <div className="text-slate-100 font-mono mt-0.5">{run.context_summary_version}</div>
            </div>
          </div>

          {/* Plan Steps */}
          <section className="space-y-2">
            <h3 className="flex items-center gap-1.5 font-semibold text-slate-200">
              <Layers className="w-3.5 h-3.5 text-indigo-400" />
              <span>执行计划与步骤 ({run.steps.length})</span>
            </h3>
            <div className="rounded-xl border border-slate-800 divide-y divide-slate-800/80 bg-slate-900/40">
              {run.steps.map((s) => (
                <div key={s.step_id} className="p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-white">{s.title}</span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-400">
                      {s.status} {s.duration_ms ? `· ${s.duration_ms}ms` : ''}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    执行器：{s.agent} {s.output_summary ? `— ${s.output_summary}` : ''}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Tool Calls */}
          {run.tool_calls.length > 0 && (
            <section className="space-y-2">
              <h3 className="flex items-center gap-1.5 font-semibold text-slate-200">
                <Wrench className="w-3.5 h-3.5 text-cyan-400" />
                <span>工具调用追踪 ({run.tool_calls.length})</span>
              </h3>
              <div className="space-y-2">
                {run.tool_calls.map((tc) => (
                  <div key={tc.tool_call_id} className="rounded-xl border border-slate-800 bg-slate-900/50 p-3 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-indigo-300 font-medium">{tc.tool_name}</span>
                      <span className="font-mono tabular-nums text-[11px] text-slate-400">
                        {tc.tool_call_id} · {tc.status}
                      </span>
                    </div>
                    <pre className="text-[11px] font-mono bg-slate-950 p-2 rounded border border-slate-800 text-slate-300 overflow-x-auto">
                      {JSON.stringify(tc.args_summary, null, 2)}
                    </pre>
                    {tc.result_summary && (
                      <div className="text-[11px] text-emerald-300 font-mono">{tc.result_summary}</div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Execution Logs */}
          <section className="space-y-2">
            <h3 className="flex items-center gap-1.5 font-semibold text-slate-200">
              <Terminal className="w-3.5 h-3.5 text-emerald-400" />
              <span>运行日志流 ({run.logs.length})</span>
            </h3>
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] text-slate-300 space-y-1 max-h-60 overflow-y-auto">
              {run.logs.length === 0 ? (
                <div className="text-slate-500">暂无日志输出</div>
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
              <h3 className="flex items-center gap-1.5 font-semibold text-slate-200">
                <FileJson className="w-3.5 h-3.5 text-indigo-400" />
                <span>执行产物 ({run.artifacts.length})</span>
              </h3>
              <div className="space-y-2">
                {run.artifacts.map((art, i) => (
                  <div key={i} className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                    <div className="font-mono text-white font-medium">{art.name}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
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
