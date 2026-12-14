/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import {
  Brain,
  CheckCircle2,
  ClipboardCheck,
  SearchCheck,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';

interface AgentMemoryAndAcceptancePanelProps {
  language: 'zh' | 'en';
  safeJsonFetch: (url: string, options?: RequestInit) => Promise<any>;
  onRefreshFleet?: () => Promise<void>;
}

export const AgentMemoryAndAcceptancePanel: React.FC<AgentMemoryAndAcceptancePanelProps> = ({
  language,
  safeJsonFetch,
  onRefreshFleet,
}) => {
  const isZh = language === 'zh';
  const [selectedAgent, setSelectedAgent] = useState<'eph' | 'target'>('eph');
  const [memoryData, setMemoryData] = useState<any>(null);
  const [scriptInput, setScriptInput] = useState<string>('03-configure-registry.sh');
  const [phaseInput, setPhaseInput] = useState<string>('prekubeadm');
  const [errorInput, setErrorInput] = useState<string>(
    'x509: certificate signed by unknown authority on 10.240.10.20:5000',
  );
  const [fixInput, setFixInput] = useState<string>('install-registry-ca-hosts.sh');
  const [diagnosisResult, setDiagnosisResult] = useState<any>(null);
  const [acceptanceReport, setAcceptanceReport] = useState<any>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const loadMemory = async (agent: 'eph' | 'target' = selectedAgent) => {
    try {
      const res = await safeJsonFetch(`/api/v1/metal3/agents/memory?agent=${agent}`);
      if (res?.data) {
        setMemoryData(res.data);
      }
    } catch (err) {
      console.error('Failed to load agent SQLite memory:', err);
    }
  };

  useEffect(() => {
    void loadMemory(selectedAgent);
  }, [selectedAgent]);

  const handleDiagnoseAndLearn = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('diagnose');
    setNotice(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/agents/memory/diagnose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agent: selectedAgent,
          script: scriptInput.trim(),
          phase: phaseInput.trim(),
          error_output: errorInput.trim(),
          fix_action: fixInput.trim(),
          outcome: fixInput.trim() ? 'succeeded' : 'failed',
        }),
      });
      if (!res?.ok) {
        throw new Error(res?.error?.message || 'Diagnosis failed');
      }
      setDiagnosisResult(res.data?.diagnosis);
      if (res.data?.overview) {
        setMemoryData(res.data.overview);
      }
      setNotice({
        type: 'success',
        message: isZh
          ? `已完成失败签名识别 (${res.data?.diagnosis?.signature}) 并写入 ${selectedAgent}.sqlite3 记忆库`
          : `Diagnosed signature ${res.data?.diagnosis?.signature} and stored in ${selectedAgent}.sqlite3`,
      });
      if (onRefreshFleet) await onRefreshFleet();
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || 'Failed to diagnose log' });
    } finally {
      setBusy(null);
    }
  };

  const handlePruneOrForget = async (experienceId?: string) => {
    setBusy(experienceId || 'prune');
    setNotice(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/agents/memory/prune', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          experienceId
            ? { agent: selectedAgent, experience_id: experienceId }
            : { agent: selectedAgent, keep_experiences: 100, keep_fixes: 50 },
        ),
      });
      if (!res?.ok) {
        throw new Error(res?.error?.message || 'Memory prune failed');
      }
      if (res.data?.overview) {
        setMemoryData(res.data.overview);
      }
      setNotice({
        type: 'success',
        message: experienceId
          ? isZh
            ? `已遗忘经验条目 ${experienceId}`
            : `Forgot experience ${experienceId}`
          : isZh
            ? `已执行 ${selectedAgent} SQLite 记忆裁剪`
            : `Pruned ${selectedAgent} SQLite memory`,
      });
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || 'Failed to prune memory' });
    } finally {
      setBusy(null);
    }
  };

  const handleRunAcceptance = async () => {
    setBusy('acceptance');
    setNotice(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/acceptance/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res?.ok) {
        throw new Error(res?.error?.message || 'Acceptance check failed');
      }
      setAcceptanceReport(res.data);
    } catch (err: any) {
      setNotice({ type: 'error', message: err?.message || 'Acceptance audit error' });
    } finally {
      setBusy(null);
    }
  };

  const stats = memoryData?.stats || {};
  const experiences = memoryData?.experiences || [];

  return (
    <div className="space-y-4 pt-4 border-t border-slate-200">
      {/* 1. SQLite Agent Experience Memory & Failure Diagnosis */}
      <div data-testid="agent-memory-panel" className="space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-bold text-slate-900 flex items-center gap-2">
              <Brain className="w-4 h-4 text-[#00A971]" />
              <span>
                {isZh
                  ? 'AI Agent 持久化经验记忆库与故障自诊断 (SQLite · packages/agent_memory.py)'
                  : 'AI Agent Durable SQLite Experience Memory & Failure Diagnosis'}
              </span>
            </h4>
            <div className="text-[11px] font-mono text-slate-500 mt-0.5">
              experiences={stats.experiences ?? 0} · learned_fixes={stats.learned_fixes ?? 0} · success_rate=
              {stats.success_rate !== null && stats.success_rate !== undefined
                ? `${Math.round(stats.success_rate * 100)}%`
                : 'N/A'}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedAgent('eph');
                setScriptInput('03-configure-registry.sh');
                setPhaseInput('prekubeadm');
              }}
              className={`px-3 py-1 rounded-lg text-xs font-mono font-semibold border cursor-pointer ${
                selectedAgent === 'eph'
                  ? 'bg-[#3F6388] text-white border-[#3F6388]'
                  : 'bg-white text-slate-700 border-slate-300'
              }`}
            >
              eph.sqlite3
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedAgent('target');
                setScriptInput('04-configure-runtime.sh');
                setPhaseInput('postkubeadm');
              }}
              className={`px-3 py-1 rounded-lg text-xs font-mono font-semibold border cursor-pointer ${
                selectedAgent === 'target'
                  ? 'bg-[#3F6388] text-white border-[#3F6388]'
                  : 'bg-white text-slate-700 border-slate-300'
              }`}
            >
              target.sqlite3
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handlePruneOrForget()}
              className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
            >
              {isZh ? '按策略压缩记忆' : 'Prune Surplus'}
            </button>
          </div>
        </div>

        {notice && (
          <div
            className={`p-2.5 rounded-lg border text-xs font-mono flex items-center gap-2 ${
              notice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
                : 'bg-rose-50 border-rose-200 text-rose-700'
            }`}
          >
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <ShieldAlert className="w-4 h-4 shrink-0" />
            )}
            <span>{notice.message}</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          {/* Diagnosis & Learning Form */}
          <form
            onSubmit={handleDiagnoseAndLearn}
            className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5"
          >
            <div className="font-bold text-slate-900 flex items-center gap-1.5">
              <SearchCheck className="w-3.5 h-3.5 text-[#3B5F82]" />
              <span>
                {isZh
                  ? '日志指纹提取 · 历史修复召回 · 新修复入库'
                  : 'Failure Signature Diagnosis & Repair Learning'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] font-semibold text-slate-600 mb-0.5" htmlFor="diag-script-input">
                  Script
                </label>
                <input
                  id="diag-script-input"
                  type="text"
                  value={scriptInput}
                  onChange={(e) => setScriptInput(e.target.value)}
                  className="w-full px-2.5 py-1 rounded bg-white border border-slate-300 font-mono text-[11px]"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-600 mb-0.5" htmlFor="diag-phase-input">
                  Phase
                </label>
                <input
                  id="diag-phase-input"
                  type="text"
                  value={phaseInput}
                  onChange={(e) => setPhaseInput(e.target.value)}
                  className="w-full px-2.5 py-1 rounded bg-white border border-slate-300 font-mono text-[11px]"
                />
              </div>
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-600 mb-0.5" htmlFor="diag-error-input">
                {isZh ? '异常日志摘要 (Stderr / Error)' : 'Error Stderr Log'}
              </label>
              <input
                id="diag-error-input"
                type="text"
                value={errorInput}
                onChange={(e) => setErrorInput(e.target.value)}
                className="w-full px-2.5 py-1 rounded bg-white border border-slate-300 font-mono text-[11px]"
              />
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-600 mb-0.5" htmlFor="diag-fix-input">
                {isZh ? '验证修复脚本 (可选，填入即学习成功经验)' : 'Repair Script (optional, teaches SQLite fix)'}
              </label>
              <input
                id="diag-fix-input"
                type="text"
                value={fixInput}
                onChange={(e) => setFixInput(e.target.value)}
                placeholder="install-registry-ca-hosts.sh"
                className="w-full px-2.5 py-1 rounded bg-white border border-slate-300 font-mono text-[11px]"
              />
            </div>
            <button
              type="submit"
              disabled={busy !== null || !errorInput.trim()}
              className="px-3 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] disabled:opacity-60 text-white text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{isZh ? '执行诊断并学习写入 SQLite' : 'Diagnose & Learn Fix'}</span>
            </button>
            {diagnosisResult?.diagnosis && (
              <div className="p-2 rounded bg-white border border-slate-200 text-[11px] font-mono text-slate-700">
                sig={diagnosisResult.signature} · suggested=
                {diagnosisResult.diagnosis.trusted_repair?.repair_script ||
                  diagnosisResult.diagnosis.suggested_repairs?.[0]?.repair_script ||
                  'recorded'}
              </div>
            )}
          </form>

          {/* Recalled Experiences */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
            <div className="font-bold text-slate-900">
              {isZh ? '已持久化经验回放 (Recent SQLite Experiences)' : 'Recalled SQLite Experiences'}
            </div>
            <div className="space-y-1.5 max-h-52 overflow-y-auto">
              {experiences.map((exp: any) => (
                <div
                  key={exp.experience_id}
                  className="p-2 rounded bg-white border border-slate-200 flex items-start justify-between gap-2 text-[11px] font-mono"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${
                          exp.outcome === 'succeeded'
                            ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                            : 'bg-rose-50 text-rose-700 border-rose-200'
                        }`}
                      >
                        {exp.outcome}
                      </span>
                      <span className="font-semibold text-slate-900 truncate">{exp.script}</span>
                      <span className="text-[10px] text-slate-500">[{exp.phase}]</span>
                    </div>
                    <div className="text-[10px] text-slate-600 truncate mt-0.5">
                      {exp.detail} {exp.fix_applied ? `→ fix: ${exp.fix_applied}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handlePruneOrForget(exp.experience_id)}
                    className="p-1 rounded text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                    aria-label={`Forget ${exp.experience_id}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* 2. Unified Metal3 Readiness & Acceptance Certificate Gate */}
      <div
        data-testid="metal3-acceptance-panel"
        className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-bold text-slate-900 flex items-center gap-2">
              <ClipboardCheck className="w-4 h-4 text-[#3B5F82]" />
              <span>
                {isZh
                  ? 'Metal3 全链路交付综合验收证书门禁 (Unified Cluster Acceptance Gate)'
                  : 'Unified Metal3 Cluster Acceptance Gate (Hardware · LLD · /node_files · Etcd · Addons · Air-Gap)'}
              </span>
            </h4>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {isZh
                ? '一次性校验裸机控制面仲裁、6 平面 LLD/默认网络、17 份 /node_files SHA-256、Etcd 恢复点、5 套离线 Addon 与 Zero-GitHub 拦截。'
                : 'Consolidates control-plane quorum, 6-plane LLD/default VLANs, 17 /node_files SHA-256, Etcd restore points, 5 offline addons & Zero-GitHub guard.'}
            </p>
          </div>
          <button
            type="button"
            disabled={busy === 'acceptance'}
            onClick={() => void handleRunAcceptance()}
            className="px-3.5 py-1.5 rounded-lg bg-[#3F6388] hover:bg-[#355575] text-white text-xs font-semibold shrink-0 cursor-pointer"
          >
            {busy === 'acceptance'
              ? '...'
              : isZh
                ? '运行全链路综合验收门禁'
                : 'Run Acceptance Audit'}
          </button>
        </div>

        {acceptanceReport && (
          <div className="space-y-2">
            <div
              data-testid="acceptance-verdict-banner"
              className={`p-2.5 rounded-lg border text-xs font-mono font-bold flex items-center justify-between ${
                acceptanceReport.verdict === 'PASS'
                  ? 'bg-emerald-50 border-emerald-200 text-[#00875A]'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              <span>
                VERDICT: {acceptanceReport.verdict} ({acceptanceReport.passed_count}/
                {acceptanceReport.total_count} GATES PASSED) · {acceptanceReport.cluster_name}
              </span>
              <span className="text-[10px] font-normal">
                {new Date(acceptanceReport.generated_at).toLocaleTimeString()}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {(acceptanceReport.checks || []).map((chk: any) => (
                <div
                  key={chk.id}
                  className="p-2.5 rounded-lg bg-white border border-slate-200 text-[11px] space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2 font-bold text-slate-900">
                    <span className="truncate">{isZh ? chk.name_zh : chk.name}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded font-mono text-[9px] border shrink-0 ${
                        chk.passed
                          ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                          : 'bg-rose-50 text-rose-700 border-rose-200'
                      }`}
                    >
                      {chk.passed ? 'PASS' : 'FAIL'}
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-slate-600">{chk.detail}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
