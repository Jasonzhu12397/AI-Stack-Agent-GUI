import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  ShieldAlert,
  Wrench,
  CheckCircle2,
  XCircle,
  Clock,
  Square,
} from 'lucide-react';
import { ChatRunDetails } from '../../contracts/chat';

interface ExecutionCardProps {
  run: ChatRunDetails;
  onOpenDetails: (run: ChatRunDetails) => void;
  onConfirmPlanHash?: (planHash: string) => void;
  onCancelRun?: (runId: string) => void;
}

export function shouldShowExecutionCard(run?: ChatRunDetails | null): boolean {
  if (!run) return false;
  const isPureChatRole = run.agent_role === 'External AI' || run.agent_role === 'Cloud Control Agent';
  if (!isPureChatRole) return true;
  return run.tool_calls.length > 0 || Boolean(run.confirmation?.required);
}

export const ExecutionCard: React.FC<ExecutionCardProps> = ({
  run,
  onOpenDetails,
  onConfirmPlanHash,
  onCancelRun,
}) => {
  const isGeneralChatCompleted =
    (run.agent_role === 'Cloud Control Agent' || run.agent_role === 'External AI') &&
    run.status === 'SUCCEEDED' &&
    run.tool_calls.length === 0 &&
    !run.confirmation?.required;

  const [expandedTools, setExpandedTools] = useState(false);
  const [expandedSteps, setExpandedSteps] = useState(!isGeneralChatCompleted);

  const completedSteps = run.steps.filter((s) => s.status === 'SUCCEEDED').length;
  const totalSteps = Math.max(run.steps.length, 1);

  const statusTextColor =
    run.status === 'SUCCEEDED'
      ? 'text-emerald-400'
      : run.status === 'FAILED'
      ? 'text-rose-400'
      : run.status === 'CANCELLED'
      ? 'text-slate-400'
      : run.status === 'WAITING_CONFIRMATION'
      ? 'text-amber-400'
      : 'text-cyan-400';

  const statusLabel =
    run.status === 'SUCCEEDED'
      ? '执行完成'
      : run.status === 'FAILED'
      ? '执行失败'
      : run.status === 'CANCELLED'
      ? '已取消'
      : run.status === 'WAITING_CONFIRMATION'
      ? '等待高危操作确认'
      : '运行中';

  return (
    <div className="mt-2.5 rounded-xl border border-slate-800/80 bg-slate-900/60 px-4 py-3 space-y-2.5">
      {/* Top Row: Clean typographic summary */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setExpandedSteps((v) => !v)}
            className="inline-flex items-center gap-1 font-semibold text-white hover:text-indigo-300 transition-colors"
            title="展开或收起执行步骤"
          >
            {expandedSteps ? <ChevronDown className="w-3.5 h-3.5 text-slate-400" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
            <span>{run.agent_role}</span>
          </button>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className={`font-medium ${statusTextColor}`}>{statusLabel}</span>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <span className="font-mono tabular-nums text-slate-400">
            步骤 {completedSteps}/{totalSteps}
          </span>
          {run.duration_ms !== undefined && (
            <>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-400">{run.duration_ms}ms</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {run.status === 'RUNNING' && onCancelRun && (
            <button
              type="button"
              onClick={() => onCancelRun(run.run_id)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-rose-800/70 bg-rose-950/50 hover:bg-rose-900/60 text-rose-300 text-[11px] font-medium transition-colors whitespace-nowrap"
            >
              <Square className="w-3 h-3" />
              <span>停止任务</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenDetails(run)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-700 hover:bg-slate-800 text-slate-200 text-[11px] font-medium transition-colors whitespace-nowrap"
          >
            <span>任务详情</span>
            <ExternalLink className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Planned Steps List */}
      {expandedSteps && run.steps.length > 0 && (
        <div className="space-y-1.5 border-t border-slate-800/80 pt-2.5">
          {run.steps.map((step) => (
            <div key={step.step_id} className="flex items-start justify-between gap-3 text-xs">
              <div className="flex items-start gap-2 min-w-0">
                <span className="mt-0.5 shrink-0">
                  {step.status === 'SUCCEEDED' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  ) : step.status === 'FAILED' || step.status === 'CANCELLED' ? (
                    <XCircle className="w-3.5 h-3.5 text-slate-400" />
                  ) : step.status === 'WAITING_CONFIRMATION' ? (
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                  ) : (
                    <Clock className="w-3.5 h-3.5 text-cyan-400" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="text-slate-200 font-medium break-words">
                    {step.title}
                  </div>
                  {step.output_summary && (
                    <div className="text-[11px] text-slate-400 mt-0.5 break-words">
                      {step.agent} / {step.output_summary}
                    </div>
                  )}
                </div>
              </div>
              {step.duration_ms !== undefined && (
                <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                  {step.duration_ms}ms
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Tool Calls Summary */}
      {run.tool_calls.length > 0 && (
        <div className="border-t border-slate-800/80 pt-2.5">
          <button
            type="button"
            onClick={() => setExpandedTools((v) => !v)}
            className="flex items-center gap-1.5 text-xs text-slate-300 hover:text-white transition-colors"
          >
            {expandedTools ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <Wrench className="w-3.5 h-3.5 text-indigo-400" />
            <span>工具与技能调用 ({run.tool_calls.length})</span>
          </button>

          {expandedTools && (
            <div className="mt-2 space-y-2">
              {run.tool_calls.map((tc) => (
                <div
                  key={tc.tool_call_id}
                  className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-medium text-indigo-300">{tc.tool_name}</span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-400">
                      {tc.status} · {tc.risk_level}
                      {tc.elapsed_ms !== undefined ? ` · ${tc.elapsed_ms}ms` : ''}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400">{tc.purpose}</div>
                  {tc.result_summary && (
                    <div className="text-[11px] text-emerald-300/90 font-mono break-words">
                      {tc.result_summary}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Explicit High-Risk Plan-Hash Secondary Confirmation */}
      {run.confirmation?.required && !run.confirmation.confirmed && onConfirmPlanHash && (
        <div className="rounded-lg border border-amber-700/60 bg-amber-950/30 p-3 space-y-2 text-xs">
          <div className="flex items-center gap-2 font-semibold text-amber-300">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>高危基础设施变更确认（绑定 SHA-256 计划哈希）</span>
          </div>
          <div className="grid grid-cols-1 gap-1 text-[11px] text-slate-300">
            <div>
              <span className="text-slate-400">影响范围：</span>
              {run.confirmation.scope_summary}
            </div>
            <div>
              <span className="text-slate-400">影响评估：</span>
              {run.confirmation.impact_summary}
            </div>
            <div>
              <span className="text-slate-400">回滚策略：</span>
              {run.confirmation.rollback_strategy}
            </div>
            <div className="font-mono tabular-nums text-amber-200/90">
              plan_hash: {run.confirmation.plan_hash}
            </div>
          </div>
          <div className="pt-1">
            <button
              type="button"
              onClick={() => onConfirmPlanHash(run.confirmation!.plan_hash)}
              className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-slate-950 font-semibold text-xs transition-colors whitespace-nowrap"
            >
              确认高危操作并执行 ({run.confirmation.plan_hash})
            </button>
          </div>
        </div>
      )}

      {/* Trace Correlation Footer */}
      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums text-slate-500 pt-1">
        <span>run_id: {run.run_id}</span>
        <span aria-hidden="true">/</span>
        <span>request_id: {run.request_id}</span>
        <span aria-hidden="true">/</span>
        <span>tokens: {run.token_usage.total_tokens}/{run.token_usage.budget_limit}</span>
      </div>
    </div>
  );
};
