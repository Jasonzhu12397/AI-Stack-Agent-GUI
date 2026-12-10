import React, { useState } from 'react';
import { ApprovalRecord, Principal } from '../contracts/types';
import { PolicyEngine } from '../domain/policyEngine';
import {
  ShieldAlert,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Lock,
  UserCheck,
  RefreshCw,
  Hash,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

interface GovernanceViewProps {
  approvals: ApprovalRecord[];
  currentPrincipal: Principal | null;
  onDecideApproval: (id: string, decision: 'APPROVE' | 'REJECT', reason?: string) => Promise<void>;
  onRefresh: () => void;
}

export const GovernanceView: React.FC<GovernanceViewProps> = ({
  approvals,
  currentPrincipal,
  onDecideApproval,
  onRefresh,
}) => {
  const { t } = useLanguage();
  const [testCluster, setTestCluster] = useState('prod-us-east-1');
  const [testReplicas, setTestReplicas] = useState(4);

  const canApprove =
    currentPrincipal?.grants.includes('APPROVE_HIGH_RISK') ||
    currentPrincipal?.role === 'PLATFORM_ADMIN';

  // Live computed hash based on test inputs
  const liveCalculatedHash = PolicyEngine.computePlanHash('fake_cloud_deploy', {
    cluster: testCluster,
    manifest_name: 'ingress-controller-v3',
    replicas: Number(testReplicas),
  });

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="p-6 rounded-2xl bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] text-white flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-mono text-amber-200 bg-white/15 border border-white/25 px-2 py-0.5 rounded flex items-center gap-1.5">
              <Lock className="w-3 h-3" />
              {t.invPlanHashTitle}
            </span>
            <span className="text-xs text-white/50">|</span>
            <span className="text-xs text-slate-100 font-mono">{t.govGateActive}</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">
            {t.govTitle}
          </h1>
          <p className="text-xs text-slate-100/90 mt-1 max-w-2xl">
            {t.govSubtitle}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={onRefresh}
            className="px-3 py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-medium border border-white/25 flex items-center gap-1.5 transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {t.btnRefreshQueue}
          </button>
        </div>
      </div>

      {/* RBAC Notice if user cannot approve */}
      {!canApprove && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0 text-amber-600" />
            <span>
              {t.rbacNoticeDesc
                .replace('{actor}', currentPrincipal?.actor_name || 'User')
                .replace('{role}', currentPrincipal?.role || 'NONE')}
            </span>
          </div>
        </div>
      )}

      {/* Main Approvals Table */}
      <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-4">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-600" />
            <h2 className="text-sm font-semibold text-slate-900">{t.pendingQueueTitle} ({approvals.length})</h2>
          </div>
          <span className="text-[11px] font-mono text-slate-500">Time-of-Use Verification</span>
        </div>

        <div className="space-y-3">
          {approvals.map((appr) => {
            const isPending = appr.status === 'PENDING';
            const isApproved = appr.status === 'APPROVED';

            return (
              <div
                key={appr.id}
                className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-900 text-sm">{appr.target_name}</span>
                      <span className="px-2 py-0.5 rounded font-mono text-[10px] bg-rose-50 text-rose-700 border border-rose-200 font-semibold">
                        {appr.risk_level} RISK
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Requested by <span className="text-slate-800 font-medium">{appr.requested_by}</span> for tool <code>{appr.tool_id}</code>
                    </div>
                  </div>

                  <span
                    className={`self-start sm:self-center text-[10px] font-mono px-2 py-1 rounded font-bold ${
                      isPending
                        ? 'bg-amber-50 text-amber-700 border border-amber-200'
                        : isApproved
                        ? 'bg-emerald-50 text-[#00875A] border border-emerald-200'
                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                    }`}
                  >
                    STATUS: {appr.status}
                  </span>
                </div>

                {/* Plan Hash & Arguments */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 bg-white p-3 rounded-lg border border-slate-200 font-mono text-[11px]">
                  <div>
                    <span className="text-slate-500 block mb-1">{t.targetArgsLabel}</span>
                    <div className="bg-slate-50 border border-slate-200 p-2 rounded text-slate-700 overflow-x-auto space-y-1">
                      {appr.args_summary && typeof appr.args_summary === 'object' ? (
                        Object.entries(appr.args_summary).map(([k, v]) => (
                          <div key={k} className="flex items-start gap-2">
                            <span className="text-slate-500 shrink-0">{k}:</span>
                            <span className="text-slate-800 break-all">{typeof v === 'string' ? v : JSON.stringify(v)}</span>
                          </div>
                        ))
                      ) : (
                        <div className="whitespace-pre-wrap break-words">{String(appr.args_summary ?? '')}</div>
                      )}
                    </div>
                  </div>
                  <div>
                    <span className="text-slate-500 block mb-1">{t.boundHashLabel}</span>
                    <div className="p-2 rounded bg-slate-50 border border-slate-200 text-[#3B5F82] break-all select-all">
                      {appr.plan_hash}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-1 font-sans">
                      {t.hashExplainer}
                    </div>
                  </div>
                </div>

                {/* Decision Actions */}
                {isPending && (
                  <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
                    <div className="text-[11px] text-slate-500">
                      Expires: {new Date(appr.expires_at).toLocaleTimeString()}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => onDecideApproval(appr.id, 'REJECT', 'Rejected during security audit')}
                        disabled={!canApprove}
                        className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-medium transition disabled:opacity-40"
                      >
                        {t.btnReject}
                      </button>
                      <button
                        onClick={() => onDecideApproval(appr.id, 'APPROVE')}
                        disabled={!canApprove}
                        className="px-4 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-medium flex items-center gap-1.5 transition disabled:opacity-40"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {t.btnApprove}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Interactive Anti-Tampering Hash Verifier */}
      <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-3">
        <div className="flex items-center gap-2">
          <Hash className="w-4 h-4 text-[#00A971]" />
          <h3 className="text-sm font-semibold text-slate-900">{t.tamperTitle}</h3>
        </div>
        <p className="text-xs text-slate-600">
          {t.tamperDesc}
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
          <div>
            <label className="block text-xs text-slate-700 mb-1">{t.fieldCluster}</label>
            <input
              type="text"
              value={testCluster}
              onChange={(e) => setTestCluster(e.target.value)}
              className="w-full bg-slate-50 border border-slate-200 rounded px-3 py-2 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-700 mb-1">{t.fieldReplicas}</label>
            <input
              type="number"
              value={testReplicas}
              onChange={(e) => setTestReplicas(parseInt(e.target.value, 10))}
              className="w-full bg-slate-50 border border-slate-200 rounded px-3 py-2 text-xs text-slate-900 font-mono focus:outline-none focus:border-[#00A971]"
            />
          </div>
        </div>

        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono">
          <div className="text-slate-500 mb-1">{t.recalculatedHash}</div>
          <div className="text-[#00875A] font-bold">{liveCalculatedHash}</div>
        </div>
      </div>
    </div>
  );
};
