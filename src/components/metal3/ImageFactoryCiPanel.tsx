import React, { useEffect, useState } from 'react';

type Artifact = { name: string; size_bytes: number; url: string; expired: boolean };
type Run = {
  id: number;
  status: string;
  conclusion: string;
  head_sha: string;
  created_at: string;
  updated_at: string;
  html_url: string;
  artifacts: Artifact[];
  artifacts_note?: string;
};
type State = {
  repository: string;
  workflow: string;
  token_ready: boolean;
  dispatchable: boolean;
  runs: Run[];
  note: string;
};

const formatBytes = (bytes: number) => {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
};

export default function ImageFactoryCiPanel({
  language,
  safeJsonFetch,
}: {
  language: 'zh' | 'en';
  safeJsonFetch: (url: string, options?: RequestInit) => Promise<any>;
}) {
  const zh = language === 'zh';
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>('');

  const load = async () => {
    const res = await safeJsonFetch('/api/v1/metal3/image-factory/status');
    if (res?.success) setState(res.data);
    else setNotice(res?.error || '');
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!state?.runs?.[0] || state.runs[0].status === 'completed') return;
    const timer = window.setInterval(() => void load(), 10000);
    return () => window.clearInterval(timer);
  }, [state?.runs?.[0]?.id, state?.runs?.[0]?.status]);

  const dispatch = async () => {
    setBusy(true);
    setNotice('');
    try {
      const res = await safeJsonFetch('/api/v1/metal3/image-factory/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res?.success) {
        setNotice(res?.error || (zh ? '镜像工厂触发失败' : 'Image factory dispatch failed'));
        return;
      }
      setState(res.data);
      setNotice(zh ? '真实 OS 镜像构建已进入 GitHub Actions 队列。' : 'The real OS image build is queued in GitHub Actions.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-bold text-slate-900">
            {zh ? 'OS 镜像工厂 · GitHub Actions' : 'OS Image Factory · GitHub Actions'}
          </div>
          <div className="text-[11px] text-slate-500 font-mono">
            {state?.repository || 'Jasonzhu12397/AI-Stack-Agent-GUI'} · offline-os-image-factory.yml
          </div>
        </div>
        <button
          onClick={() => void dispatch()}
          disabled={busy || state?.dispatchable === false}
          className="px-3 py-1.5 text-xs font-semibold rounded-md bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
        >
          {busy ? (zh ? '下发中…' : 'Dispatching…') : zh ? '构建当前 Release 的 OS 镜像' : 'Build OS images for the active release'}
        </button>
      </div>

      {notice && <div className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">{notice}</div>}
      {state?.note && <div className="text-[11px] text-slate-600">{state.note}</div>}

      <div className="space-y-2">
        {(state?.runs || []).map((run) => (
          <div key={run.id} className="border border-slate-200 rounded-lg p-2.5 text-[11px] space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`px-1.5 py-0.5 rounded font-mono font-bold ${
                  run.conclusion === 'success'
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : run.status !== 'completed'
                      ? 'bg-sky-50 text-sky-700 border border-sky-200'
                      : 'bg-rose-50 text-rose-700 border border-rose-200'
                }`}
              >
                {run.conclusion || run.status}
              </span>
              <span className="font-mono text-slate-700">run {run.id}</span>
              <span className="font-mono text-slate-400">{run.head_sha.slice(0, 8)}</span>
              <span className="text-slate-400">{new Date(run.created_at).toLocaleString()}</span>
              <a href={run.html_url} target="_blank" rel="noreferrer" className="ml-auto text-sky-700 hover:underline">
                {zh ? '查看日志' : 'View logs'}
              </a>
            </div>
            {run.artifacts?.map((artifact) => (
              <div key={artifact.name} className="flex flex-wrap items-center gap-2 text-slate-600">
                <span className="font-mono">{artifact.name}</span>
                <span>{formatBytes(artifact.size_bytes)}</span>
                {!artifact.expired && (
                  <a href={`${run.html_url}#artifacts`} target="_blank" rel="noreferrer" className="text-emerald-700 hover:underline">
                    {zh ? '在 Actions 页面下载制品' : 'Download from the Actions run page'}
                  </a>
                )}
              </div>
            ))}
            {run.artifacts_note && <div className="text-rose-600">{run.artifacts_note}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}
