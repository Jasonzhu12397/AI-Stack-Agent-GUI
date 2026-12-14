import React, { useState } from 'react';
import { AuditEvent } from '../contracts/types';
import {
  ShieldCheck,
  Search,
  Filter,
  CheckCircle2,
  AlertOctagon,
  Clock,
  Terminal,
  Lock,
  Download,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

interface AuditViewProps {
  audits: AuditEvent[];
}

export const AuditView: React.FC<AuditViewProps> = ({ audits }) => {
  const { t, language } = useLanguage();
  const isZh = language === 'zh';
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedEventType, setSelectedEventType] = useState('ALL');
  const [inspectedEvent, setInspectedEvent] = useState<AuditEvent | null>(null);

  const eventTypes = Array.from(
    new Set([
      'RUN_CREATED',
      'POLICY_EVALUATION',
      'APPROVAL_DECIDED',
      'AGENT_PUBLISHED',
      'WORKFLOW_PUBLISHED',
      'TOOL_INVOKED',
      'EMERGENCY_TOOL_DISABLE',
      'CONFIG_UPDATED',
      ...audits.map((a) => a.event_type),
    ]),
  ).sort();

  const filteredAudits = audits.filter((ev) => {
    const matchesSearch =
      ev.trace_id.toLowerCase().includes(searchTerm.toLowerCase()) ||
      ev.summary.toLowerCase().includes(searchTerm.toLowerCase()) ||
      ev.actor_name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      ev.target_resource.toLowerCase().includes(searchTerm.toLowerCase());

    const matchesType = selectedEventType === 'ALL' || ev.event_type === selectedEventType;

    return matchesSearch && matchesType;
  });

  const handleExportAudit = (format: 'json' | 'csv') => {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    let content = '';
    let mime = 'application/json;charset=utf-8';
    if (format === 'json') {
      content = JSON.stringify(filteredAudits, null, 2);
    } else {
      mime = 'text/csv;charset=utf-8';
      const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const header = ['timestamp', 'trace_id', 'actor_name', 'actor_role', 'event_type', 'target_resource', 'status', 'summary'];
      const rows = filteredAudits.map((ev) =>
        [ev.timestamp, ev.trace_id, ev.actor_name, ev.actor_role, ev.event_type, ev.target_resource, ev.status, ev.summary]
          .map(esc)
          .join(','),
      );
      content = [header.join(','), ...rows].join('\n');
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `audit-trail-${stamp}.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="p-6 rounded-2xl bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] text-white flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-mono text-white bg-white/15 border border-white/25 px-2 py-0.5 rounded flex items-center gap-1.5">
              <Lock className="w-3 h-3" />
              {t.invZeroLeaksTitle}
            </span>
            <span className="text-xs text-white/50">|</span>
            <span className="text-xs text-slate-100 font-mono">Trace ID Correlated</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">
            {t.auditTitle}
          </h1>
          <p className="text-xs text-slate-100/90 mt-1 max-w-2xl">
            {t.auditSubtitle}
          </p>
        </div>
      </div>

      {/* Filters, Search & Compliance Export */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 p-4 rounded-xl bg-white border border-slate-200 shadow-2xs">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder={t.searchPlaceholder}
            className="w-full bg-slate-50 border border-slate-200 rounded-lg pl-9 pr-3 py-1.5 text-xs text-slate-900 focus:outline-none focus:bg-white focus:border-[#00A971] font-mono"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
          <span className="text-xs text-slate-500 font-mono">{t.filterEventType}</span>
          <select
            aria-label={t.filterEventType}
            value={selectedEventType}
            onChange={(e) => setSelectedEventType(e.target.value)}
            className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-[#00A971]"
          >
            <option value="ALL">{isZh ? `全部事件 (${audits.length})` : `All Event Types (${audits.length})`}</option>
            {eventTypes.map((et) => (
              <option key={et} value={et}>
                {et}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => handleExportAudit('json')}
            disabled={filteredAudits.length === 0}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5 text-[#3B5F82]" />
            <span>JSON</span>
          </button>
          <button
            type="button"
            onClick={() => handleExportAudit('csv')}
            disabled={filteredAudits.length === 0}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5 text-[#00A971]" />
            <span>CSV</span>
          </button>
        </div>
      </div>

      {/* Audits Table */}
      <div className="rounded-xl bg-white border border-slate-200 shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-700">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-mono text-slate-500 uppercase">
              <tr>
                <th className="px-4 py-3">{t.colTimeTrace}</th>
                <th className="px-4 py-3">{t.colActor}</th>
                <th className="px-4 py-3">{t.colType}</th>
                <th className="px-4 py-3">{t.colResource}</th>
                <th className="px-4 py-3">{t.colSummary}</th>
                <th className="px-4 py-3">{t.colPayload}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-mono text-[11px]">
              {filteredAudits.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center font-sans text-xs text-slate-400">
                    {isZh ? '没有符合筛选条件的审计事件记录。' : 'No audit events match the current filter criteria.'}
                  </td>
                </tr>
              ) : (
                filteredAudits.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-50 transition">
                    <td className="px-4 py-3">
                      <div className="text-slate-600 font-sans text-xs">
                        {new Date(ev.timestamp).toLocaleTimeString()}
                      </div>
                      <div className="text-[#3B5F82] text-[10px] mt-0.5">{ev.trace_id}</div>
                    </td>
                    <td className="px-4 py-3 font-sans">
                      <div className="font-semibold text-slate-900">{ev.actor_name}</div>
                      <div className="text-[10px] text-slate-500 font-mono">{ev.actor_role}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] text-[10px]">
                        {ev.event_type}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{ev.target_resource}</td>
                    <td className="px-4 py-3 font-sans text-slate-700 max-w-xs truncate">{ev.summary}</td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => setInspectedEvent(ev)}
                        className="px-2 py-1 rounded bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-[10px] transition cursor-pointer"
                      >
                        {t.btnViewRedacted}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Redacted Payload Modal */}
      {inspectedEvent && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="max-w-lg w-full bg-white border border-slate-200 rounded-2xl p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">{t.modalTitle}</h3>
                <p className="text-[11px] font-mono text-[#3B5F82]">{inspectedEvent.trace_id}</p>
              </div>
              <button
                onClick={() => setInspectedEvent(null)}
                className="text-slate-600 hover:text-slate-900 text-xs px-2 py-1 rounded border border-slate-200 bg-slate-50"
              >
                {t.btnClose}
              </button>
            </div>

            <div className="space-y-2 text-xs">
              <div className="text-slate-500">
                Action: <span className="text-slate-900 font-medium">{inspectedEvent.summary}</span>
              </div>
              <div className="text-slate-500">Sanitized Ingestion Payload (No Secret Leaks):</div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-slate-800 text-[11px] font-mono overflow-y-auto max-h-60 space-y-1.5">
                {inspectedEvent.payload_redacted && typeof inspectedEvent.payload_redacted === 'object' ? (
                  Object.entries(inspectedEvent.payload_redacted).map(([k, v]) => (
                    <div key={k} className="flex flex-col sm:flex-row sm:items-start gap-1 sm:gap-3 border-b border-slate-200/70 pb-1 last:border-b-0 last:pb-0">
                      <span className="text-slate-500 shrink-0 min-w-28">{k}:</span>
                      <span className="text-slate-800 break-all whitespace-pre-wrap">{typeof v === 'string' ? v : JSON.stringify(v)}</span>
                    </div>
                  ))
                ) : (
                  <div className="whitespace-pre-wrap break-words">{String(inspectedEvent.payload_redacted ?? '')}</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
