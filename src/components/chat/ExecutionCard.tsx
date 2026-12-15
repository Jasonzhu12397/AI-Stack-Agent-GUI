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
import { useLanguage } from '../../context/LanguageContext';
import { formatChatAgentRole } from '../../domain/chatDisplay';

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

  const { language } = useLanguage();
  const isZh = language === 'zh';
  const [expandedTools, setExpandedTools] = useState(false);
  const [expandedSteps, setExpandedSteps] = useState(!isGeneralChatCompleted);

  const completedSteps = run.steps.filter((s) => s.status === 'SUCCEEDED').length;
  const totalSteps = Math.max(run.steps.length, 1);

  const statusTextColor =
    run.status === 'SUCCEEDED'
      ? 'text-emerald-700'
      : run.status === 'FAILED'
      ? 'text-rose-600'
      : run.status === 'CANCELLED'
      ? 'text-slate-500'
      : run.status === 'WAITING_CONFIRMATION'
      ? 'text-amber-600'
      : 'text-[#3B5F82]';

  const statusLabel =
    run.status === 'SUCCEEDED'
      ? isZh ? '执行完成' : 'Completed'
      : run.status === 'FAILED'
      ? isZh ? '执行失败' : 'Failed'
      : run.status === 'CANCELLED'
      ? isZh ? '已取消' : 'Cancelled'
      : run.status === 'WAITING_CONFIRMATION'
      ? isZh ? '等待高危操作确认' : 'Awaiting Confirmation'
      : isZh ? '运行中' : 'Running';

  return (
    <div className="mt-2.5 rounded-xl border border-slate-200 bg-white px-4 py-3 space-y-2.5 shadow-2xs">
      {/* Top Row: Clean typographic summary */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setExpandedSteps((v) => !v)}
            className="inline-flex items-center gap-1 font-semibold text-slate-900 hover:text-[#1D4ED8] transition-colors"
            title={isZh ? '展开或收起执行步骤' : 'Toggle execution steps'}
          >
            {expandedSteps ? <ChevronDown className="w-3.5 h-3.5 text-slate-400" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
            <span>{formatChatAgentRole(run.agent_role, isZh)}</span>
          </button>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className={`font-medium ${statusTextColor}`}>{statusLabel}</span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="font-mono tabular-nums text-slate-500">
            {isZh ? `步骤 ${completedSteps}/${totalSteps}` : `Steps ${completedSteps}/${totalSteps}`}
          </span>
          {run.duration_ms !== undefined && (
            <>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-500">{run.duration_ms}ms</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {run.status === 'RUNNING' && onCancelRun && (
            <button
              type="button"
              onClick={() => onCancelRun(run.run_id)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-medium transition-colors whitespace-nowrap"
            >
              <Square className="w-3 h-3" />
              <span>{isZh ? '停止任务' : 'Stop Task'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenDetails(run)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-[11px] font-medium transition-colors whitespace-nowrap"
          >
            <span>{isZh ? '执行追踪' : 'Run Trace'}</span>
            <ExternalLink className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Planned Steps List */}
      {expandedSteps && run.steps.length > 0 && (
        <div className="space-y-1.5 border-t border-slate-200 pt-2.5">
          {run.steps.map((step) => (
            <div key={step.step_id} className="flex items-start justify-between gap-3 text-xs">
              <div className="flex items-start gap-2 min-w-0">
                <span className="mt-0.5 shrink-0">
                  {step.status === 'SUCCEEDED' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#2563EB]" />
                  ) : step.status === 'FAILED' || step.status === 'CANCELLED' ? (
                    <XCircle className="w-3.5 h-3.5 text-slate-400" />
                  ) : step.status === 'WAITING_CONFIRMATION' ? (
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
                  ) : (
                    <Clock className="w-3.5 h-3.5 text-[#3B5F82]" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="text-slate-800 font-medium break-words">
                    {step.title}
                  </div>
                  {step.output_summary && (
                    <div className="text-[11px] text-slate-500 mt-0.5 break-words">
                      {step.agent} / {step.output_summary}
                    </div>
                  )}
                </div>
              </div>
              {step.duration_ms !== undefined && (
                <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                  {step.duration_ms}ms
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Tool Calls Summary */}
      {run.tool_calls.length > 0 && (
        <div className="border-t border-slate-200 pt-2.5">
          <button
            type="button"
            onClick={() => setExpandedTools((v) => !v)}
            className="flex items-center gap-1.5 text-xs text-slate-700 hover:text-slate-900 transition-colors"
          >
            {expandedTools ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <Wrench className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>{isZh ? `工具与技能调用 (${run.tool_calls.length})` : `Tool & Skill Calls (${run.tool_calls.length})`}</span>
          </button>

          {expandedTools && (
            <div className="mt-2 space-y-2">
              {run.tool_calls.map((tc) => (
                <div
                  key={tc.tool_call_id}
                  className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-medium text-[#3B5F82]">{tc.tool_name}</span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-500">
                      {tc.status} · {tc.risk_level}
                      {tc.elapsed_ms !== undefined ? ` · ${tc.elapsed_ms}ms` : ''}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600">{tc.purpose}</div>
                  {tc.result_summary && (
                    <div className="text-[11px] text-emerald-700 font-mono break-words">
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
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2 text-xs">
          <div className="flex items-center gap-2 font-semibold text-amber-800">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>
              {isZh
                ? '高危基础设施变更确认（绑定 SHA-256 计划哈希）'
                : 'High-Risk Infrastructure Change Confirmation (SHA-256 Plan-Hash Bound)'}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-1 text-[11px] text-slate-700">
            <div>
              <span className="text-slate-500">{isZh ? '影响范围：' : 'Scope: '}</span>
              {run.confirmation.scope_summary}
            </div>
            <div>
              <span className="text-slate-500">{isZh ? '影响评估：' : 'Impact: '}</span>
              {run.confirmation.impact_summary}
            </div>
            <div>
              <span className="text-slate-500">{isZh ? '回滚策略：' : 'Rollback: '}</span>
              {run.confirmation.rollback_strategy}
            </div>
            <div className="font-mono tabular-nums text-amber-800">
              plan_hash: {run.confirmation.plan_hash}
            </div>
          </div>
          <div className="pt-1">
            <button
              type="button"
              onClick={() => onConfirmPlanHash(run.confirmation!.plan_hash)}
              className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold text-xs transition-colors whitespace-nowrap"
            >
              {isZh
                ? `确认高危操作并执行 (${run.confirmation.plan_hash})`
                : `Confirm & Execute (${run.confirmation.plan_hash})`}
            </button>
          </div>
        </div>
      )}

      {/* Trace Correlation Footer */}
      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums text-slate-400 pt-1">
        <span>run_id: {run.run_id}</span>
        <span aria-hidden="true">/</span>
        <span>request_id: {run.request_id}</span>
        <span aria-hidden="true">/</span>
        <span>tokens: {run.token_usage.total_tokens}/{run.token_usage.budget_limit}</span>
      </div>
    </div>
  );
};
