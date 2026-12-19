import React from 'react';
import { ShieldAlert } from 'lucide-react';
import { ChatRunDetails } from '../../contracts/chat';
import { useLanguage } from '../../context/LanguageContext';

interface ExecutionCardProps {
  run: ChatRunDetails;
  onOpenDetails?: (run: ChatRunDetails) => void;
  onConfirmPlanHash?: (planHash: string) => void;
  onCancelRun?: (runId: string) => void;
}

/**
 * Chat never renders step-by-step execution telemetry. The only inline
 * execution UI left is the explicit high-risk plan-hash confirmation, because
 * that action must remain a deliberate human decision.
 */
export function shouldShowExecutionCard(run?: ChatRunDetails | null): boolean {
  return Boolean(run?.confirmation?.required && !run.confirmation.confirmed);
}

export const ExecutionCard: React.FC<ExecutionCardProps> = ({ run, onConfirmPlanHash }) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';

  if (!shouldShowExecutionCard(run) || !onConfirmPlanHash) return null;

  return (
    <div className="mt-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2 text-xs">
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
          {run.confirmation!.scope_summary}
        </div>
        <div>
          <span className="text-slate-500">{isZh ? '影响评估：' : 'Impact: '}</span>
          {run.confirmation!.impact_summary}
        </div>
        <div>
          <span className="text-slate-500">{isZh ? '回滚策略：' : 'Rollback: '}</span>
          {run.confirmation!.rollback_strategy}
        </div>
        <div className="font-mono tabular-nums text-amber-800">
          plan_hash: {run.confirmation!.plan_hash}
        </div>
      </div>
      <div className="pt-1">
        <button
          type="button"
          onClick={() => onConfirmPlanHash(run.confirmation!.plan_hash)}
          className="px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold text-xs transition-colors whitespace-nowrap"
        >
          {isZh
            ? `确认高危操作并执行 (${run.confirmation!.plan_hash})`
            : `Confirm & Execute (${run.confirmation!.plan_hash})`}
        </button>
      </div>
    </div>
  );
};
