import { useEffect, useMemo, useState } from 'react';

type Component = {
  name: string;
  version: string;
  minor: string;
  repository: string;
  git_commit: string;
  digest: string;
  sha256: string;
  source: string;
};

type Plan = {
  status: string;
  channel: string;
  components: Component[];
  blockers: string[];
  warnings: string[];
  catalog_verified_at: string;
  lock: Record<string, unknown>;
};

type ActiveLock = {
  exists?: boolean;
  kubernetes_version?: string;
  generated_at?: string;
  components?: Component[];
  verified?: boolean;
  path?: string;
};

const COMPONENT_LABELS: Record<string, string> = {
  kubernetes: 'Kubernetes',
  capi: 'CAPI',
  clusterctl: 'clusterctl',
  capm3: 'CAPM3',
  ipam: 'IPAM',
  bmo: 'BMO',
  ironic: 'Ironic',
  calico: 'Calico',
};

export default function ReleaseManagerPanel({
  language,
  safeJsonFetch,
}: {
  language: 'zh' | 'en';
  safeJsonFetch: (url: string, init?: RequestInit) => Promise<any>;
}) {
  const zh = language === 'zh';
  const [discovery, setDiscovery] = useState<any>(null);
  const [active, setActive] = useState<ActiveLock | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [notice, setNotice] = useState<string>('');
  const [binaryMirror, setBinaryMirror] = useState<string>('');
  const [staged, setStaged] = useState<any>(null);
  const [versions, setVersions] = useState<Record<string, string>>({
    kubernetes: '',
    capi: '',
    capm3: '',
    ipam: '',
    bmo: '',
    ironic: '',
    calico: '',
  });

  const loadActive = async () => {
    const res = await safeJsonFetch('/api/v1/metal3/releases/active');
    const lock = res?.data ?? null;
    setActive(lock);
    if (lock?.components) {
      const next: Record<string, string> = {};
      for (const component of lock.components as Component[]) {
        next[component.name] = component.version;
      }
      setVersions((prev) => ({ ...prev, ...next }));
    }
  };

  useEffect(() => {
    void loadActive().catch(() => setActive(null));
    void safeJsonFetch('/api/v1/metal3/releases/discover', {
      method: 'POST',
      body: JSON.stringify({ force: false }),
    })
      .then((res) => setDiscovery(res?.data ?? null))
      .catch(() => setDiscovery(null));
  }, []);

  const latest = useMemo(() => {
    const map: Record<string, string> = {};
    const releases = discovery?.releases || {};
    for (const key of Object.keys(releases)) {
      if (Array.isArray(releases[key]) && releases[key].length > 0) {
        map[key] = releases[key][0].tag_name;
      }
    }
    return map;
  }, [discovery]);

  const runAction = async (name: string, fn: () => Promise<void>) => {
    setBusy(name);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const requestPayload = () => {
    const payload: Record<string, string> = {};
    for (const [key, value] of Object.entries(versions)) {
      // The API and release lock call this component cluster_api; capi is only
      // the shorter UI label. Send the canonical field so no layer needs to
      // infer the version from an alias.
      const field = key === 'capi' ? 'cluster_api' : key;
      if (value.trim()) payload[field] = value.trim();
    }
    return payload;
  };

  const handleDiscover = () =>
    runAction('discover', async () => {
      const res = await safeJsonFetch('/api/v1/metal3/releases/discover', {
        method: 'POST',
        body: JSON.stringify({ force: true }),
      });
      if (!res?.success) throw new Error(res?.error || 'Upstream discovery failed');
      setDiscovery(res.data);
      setNotice(zh ? '已刷新上游 GitHub Release 列表。' : 'Upstream GitHub releases refreshed.');
    });

  const handlePlan = () =>
    runAction('plan', async () => {
      const res = await safeJsonFetch('/api/v1/metal3/releases/plan', {
        method: 'POST',
        body: JSON.stringify(requestPayload()),
      });
      setPlan(res?.data ?? null);
      if (res?.data?.status === 'INCOMPATIBLE') {
        setNotice(zh ? '兼容性校验未通过，不能激活。' : 'Compatibility validation failed; activation is blocked.');
      } else {
        setNotice(zh ? '兼容性校验通过，可以激活。' : 'Compatibility validation passed; the plan can be activated.');
      }
    });

  const handleStage = () =>
    runAction('stage', async () => {
      const res = await safeJsonFetch('/api/v1/metal3/releases/stage', {
        method: 'POST',
        body: JSON.stringify({ ...requestPayload(), binary_mirror: binaryMirror.trim() }),
      });
      if (!res?.success) {
        setStaged(res?.data || null);
        throw new Error(res?.error || 'Offline asset staging failed');
      }
      setStaged(res.data);
      setNotice(zh ? '离线资产已下载、校验并暂存；现在可以构建该 Kubernetes 版本的 OS 镜像。' : 'Offline assets downloaded, verified and staged; the OS image for this Kubernetes version can now be built.');
    });

  const handleActivate = () =>
    runAction('activate', async () => {
      const res = await safeJsonFetch('/api/v1/metal3/releases/activate', {
        method: 'POST',
        body: JSON.stringify(requestPayload()),
      });
      if (!res?.success) throw new Error(res?.error || 'Activation refused');
      await loadActive();
      setNotice(zh ? '新的 Release Lock 已激活，上一版本已保留用于回滚。' : 'New release lock activated; the previous lock is retained for rollback.');
    });

  const handleRollback = () =>
    runAction('rollback', async () => {
      const res = await safeJsonFetch('/api/v1/metal3/releases/rollback', { method: 'POST' });
      if (!res?.success) throw new Error(res?.error || 'Rollback failed');
      await loadActive();
      setNotice(zh ? '已回滚到上一个可用 Release Lock。' : 'Rolled back to the previous release lock.');
    });

  const activeVersion = (name: string) => {
    const found = (active?.components || []).find((component) => component.name === name);
    return found?.version || active?.kubernetes_version || '—';
  };

  const input = (key: string, label: string) => (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] font-semibold text-slate-600 uppercase tracking-wide">{label}</span>
      <input
        value={versions[key] || ''}
        onChange={(event) => setVersions((prev) => ({ ...prev, [key]: event.target.value }))}
        placeholder={latest[key] || 'vX.Y.Z'}
        className="px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-emerald-200"
      />
      {latest[key] && (
        <button
          type="button"
          onClick={() => setVersions((prev) => ({ ...prev, [key]: latest[key] }))}
          className="text-[10px] text-left text-[#00875A] hover:underline cursor-pointer"
        >
          {zh ? '上游最新稳定：' : 'Latest stable: '}
          {latest[key]}
        </button>
      )}
    </label>
  );

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
        <div>
          <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
            Metal3 Release Manager
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-700">
              {plan?.status || (active?.exists ? 'ACTIVE LOCK' : 'NO LOCK')}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1 max-w-2xl">
            {zh
              ? 'Kubernetes 与 CAPM3 分别选择，由兼容性引擎决定组合是否可用。默认采用社区最新兼容稳定组合，不做单组件追新。'
              : 'Kubernetes and CAPM3 are selected independently; the compatibility engine decides whether the combination is valid. The default is the latest compatible stable set, never a single-component chase.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={handleDiscover}
            disabled={Boolean(busy)}
            className="px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
          >
            {busy === 'discover' ? '…' : zh ? '刷新上游版本' : 'Refresh upstream'}
          </button>
          <button
            onClick={handlePlan}
            disabled={Boolean(busy)}
            className="px-3 py-1.5 text-xs font-semibold rounded-md bg-[#3F6388] text-white hover:bg-[#365779] disabled:opacity-50 cursor-pointer"
          >
            {busy === 'plan' ? '…' : zh ? '校验并生成计划' : 'Validate & plan'}
          </button>
          <button
            onClick={handleActivate}
            disabled={Boolean(busy) || plan?.status === 'INCOMPATIBLE'}
            className="px-3 py-1.5 text-xs font-semibold rounded-md bg-[#00A971] text-white hover:bg-[#00875A] disabled:opacity-50 cursor-pointer"
          >
            {busy === 'activate' ? '…' : zh ? '激活 Release Lock' : 'Activate lock'}
          </button>
          <button
            onClick={handleStage}
            disabled={Boolean(busy) || plan?.status === 'INCOMPATIBLE'}
            className="px-3 py-1.5 text-xs font-semibold rounded-md bg-sky-700 text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
          >
            {busy === 'stage' ? (zh ? '下载校验中…' : 'Staging…') : zh ? '下载并暂存离线资产' : 'Stage offline assets'}
          </button>
          <button
            onClick={handleRollback}
            disabled={Boolean(busy) || !active?.exists}
            className="px-3 py-1.5 text-xs font-semibold rounded-md border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
          >
            {busy === 'rollback' ? '…' : zh ? '回滚上一版本' : 'Rollback'}
          </button>
        </div>
      </div>

      {error && <div className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded p-2">{error}</div>}
      {notice && <div className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded p-2">{notice}</div>}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 items-end">
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold text-slate-600 uppercase tracking-wide">
            {zh ? '内网 K8s 二进制镜像源（可选）' : 'Internal K8s binary mirror (optional)'}
          </span>
          <input
            value={binaryMirror}
            onChange={(event) => setBinaryMirror(event.target.value)}
            placeholder="http://mirror.internal/kubernetes"
            className="px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-emerald-200"
          />
          <span className="text-[10px] text-slate-500">
            {zh ? '留空时按内置镜像源顺序回退，最后才访问上游 dl.k8s.io。' : 'Blank uses the built-in mirror order and only falls back to upstream dl.k8s.io last.'}
          </span>
        </label>
       </div>

      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-2">
        {input('kubernetes', 'Kubernetes')}
        {input('capi', 'CAPI')}
        {input('capm3', 'CAPM3')}
        {input('ipam', 'IPAM')}
        {input('bmo', 'BMO')}
        {input('ironic', 'Ironic')}
        {input('calico', 'Calico')}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="border border-slate-200 rounded-lg p-3">
          <div className="text-[11px] font-bold text-slate-700 mb-2">
            {zh ? '当前激活的 Release Lock' : 'Active release lock'}
          </div>
          {!active?.exists ? (
            <div className="text-[11px] text-slate-500">
              {zh ? '尚无激活锁定。当前为旧版固定配置，必须先激活新组合。' : 'No active lock. The legacy fixed configuration is still in place; activate a validated combination first.'}
            </div>
          ) : (
            <div className="space-y-1">
              {(active.components || []).map((component) => (
                <div key={component.name} className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-600">{COMPONENT_LABELS[component.name] || component.name}</span>
                  <span className="font-mono font-semibold text-slate-900">{component.version || activeVersion(component.name)}</span>
                </div>
              ))}
              <div className="pt-2 text-[10px] text-slate-500 font-mono">
                {active.generated_at || ''} · verified={String(active.verified)} · {active.path || ''}
              </div>
            </div>
          )}
        </div>

        <div className="border border-slate-200 rounded-lg p-3">
          <div className="text-[11px] font-bold text-slate-700 mb-2">
            {zh ? '兼容性结论' : 'Compatibility result'}
          </div>
          {!plan ? (
            <div className="text-[11px] text-slate-500">
              {zh ? '点击“校验并生成计划”后显示阻塞项与警告。' : 'Run “Validate & plan” to see blockers and warnings.'}
            </div>
          ) : (
            <div className="space-y-2">
              {plan.components.map((component) => (
                <div key={component.name} className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-600">{COMPONENT_LABELS[component.name] || component.name}</span>
                  <span className="font-mono font-semibold text-slate-900">{component.version}</span>
                </div>
              ))}
              {plan.blockers.length > 0 && (
                <div className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded p-2 space-y-1">
                  {plan.blockers.map((blocker) => (
                    <div key={blocker}>{blocker}</div>
                  ))}
                </div>
              )}
              {plan.warnings.length > 0 && (
                <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded p-2 space-y-1">
                  {plan.warnings.map((warning) => (
                    <div key={warning}>{warning}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {staged && (
        <div className="text-[11px] text-slate-700 bg-slate-50 border border-slate-200 rounded p-2 space-y-1">
          <div className="font-semibold">
            {zh ? '暂存结果：' : 'Staged: '}
            {staged.state || '—'} · {zh ? '二进制' : 'binaries'} {staged.binaries?.length || 0} · {zh ? '清单' : 'manifests'} {staged.manifests?.length || 0}
          </div>
          {(staged.warnings || []).map((warning: string) => (
            <div key={warning} className="text-amber-700">{warning}</div>
          ))}
        </div>
      )}

      {discovery?.updated_at && (
        <div className="text-[10px] font-mono text-slate-500">
          upstream {new Date(discovery.updated_at).toISOString()} · cached={String(discovery.cached)}
          {discovery.error ? ` · warning: ${discovery.error}` : ''}
        </div>
      )}
    </div>
  );
}
