import React, { useEffect, useState } from 'react';

type Artifact = { id: number; name: string; size_bytes: number; url: string; expired: boolean };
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
  onUseForDeploy,
}: {
  language: 'zh' | 'en';
  safeJsonFetch: (url: string, options?: RequestInit) => Promise<any>;
  onUseForDeploy?: (url: string, sha256: string) => void;
}) {
  const zh = language === 'zh';
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>('');
  const [publishJob, setPublishJob] = useState<any>(null);
  const [publishingArtifact, setPublishingArtifact] = useState<number | null>(null);
  const [published, setPublished] = useState<any[]>([]);

  const load = async () => {
    const [res, publishedRes] = await Promise.all([
      safeJsonFetch('/api/v1/metal3/image-factory/status'),
      safeJsonFetch('/api/v1/metal3/os-artifacts'),
    ]);
    if (res?.success) setState(res.data);
    else setNotice(res?.error || '');
    if (publishedRes?.success) setPublished(publishedRes.data || []);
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

  const publish = async (runId: number, artifactId: number) => {
    setPublishingArtifact(artifactId);
    setNotice('');
    setPublishJob(null);
    try {
      const res = await safeJsonFetch('/api/v1/metal3/image-factory/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ run_id: runId, artifact_id: artifactId }),
      });
      if (!res?.success) {
        setNotice(res?.error || (zh ? '发布镜像失败' : 'Image publish failed'));
        return;
      }
      setPublishJob(res.data);
    } finally {
      setPublishingArtifact(null);
    }
  };

  useEffect(() => {
    if (!publishJob?.id || publishJob.status === 'READY' || publishJob.status === 'FAILED') return;
    const timer = window.setInterval(async () => {
      const res = await safeJsonFetch(`/api/v1/metal3/image-factory/publish/${encodeURIComponent(publishJob.id)}`);
      if (res?.success) setPublishJob(res.data);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [publishJob?.id, publishJob?.status]);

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
                  <>
                    <a href={`${run.html_url}#artifacts`} target="_blank" rel="noreferrer" className="text-emerald-700 hover:underline">
                      {zh ? '在 Actions 页面下载制品' : 'Download from the Actions run page'}
                    </a>
                    <button
                      onClick={() => void publish(run.id, artifact.id)}
                      disabled={publishingArtifact === artifact.id}
                      className="px-2 py-0.5 rounded border border-emerald-300 bg-emerald-50 text-emerald-800 font-semibold hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
                    >
                      {publishingArtifact === artifact.id
                        ? (zh ? '启动中…' : 'Starting…')
                        : (zh ? '发布为可部署镜像' : 'Publish as deployable image')}
                    </button>
                  </>
                )}
              </div>
            ))}
            {run.artifacts_note && <div className="text-rose-600">{run.artifacts_note}</div>}
          </div>
        ))}
      </div>

      {published.length > 0 && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-[11px] space-y-1.5">
          <div className="font-semibold text-emerald-900">{zh ? '已发布的 Ironic 可部署镜像' : 'Published Ironic-deployable images'}</div>
          {published.map((image: any) => (
            <div key={image.name} className="space-y-0.5 border-t border-emerald-200 pt-1.5 first:border-0 first:pt-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold text-emerald-900">{image.name}</span>
                <span className="text-slate-500">{formatBytes(image.size_bytes)}</span>
                <a href={image.url} target="_blank" rel="noreferrer" className="text-emerald-800 underline break-all">
                  {image.url}
                </a>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-slate-600 break-all">SHA256 {image.sha256}</span>
                {onUseForDeploy && (
                  <button
                    type="button"
                    onClick={() => onUseForDeploy(image.url, image.sha256)}
                    className="rounded border border-emerald-300 bg-white px-2 py-0.5 font-semibold text-emerald-800 hover:bg-emerald-100"
                  >
                    {zh ? '用于部署' : 'Use for deploy'}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {publishJob && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px] space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-800">{zh ? '镜像发布' : 'Image publish'}</span>
            <span className="font-mono text-slate-600">{publishJob.status}</span>
            <span className="text-slate-500">{publishJob.progress}</span>
          </div>
          {publishJob.error && <div className="text-rose-700 font-mono break-all">{publishJob.error}</div>}
          {publishJob.url && (
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="text-slate-500">{zh ? 'Ironic 直链' : 'Ironic URL'}</span>
                <a href={publishJob.url} target="_blank" rel="noreferrer" className="font-mono text-emerald-800 underline break-all">
                  {publishJob.url}
                </a>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-slate-500">SHA256</span>
                <span className="font-mono text-slate-800 break-all">{publishJob.sha256}</span>
              </div>
              <div className="text-slate-500">
                {zh ? '把直链和 SHA256 填入集群部署弹窗，Ironic 即可直接拉取。' : 'Put the URL and SHA256 into the cluster deploy dialog; Ironic will fetch it directly.'}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
