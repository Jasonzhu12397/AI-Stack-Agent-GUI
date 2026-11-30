import React, { useEffect, useState } from 'react';
import { BookOpen, Search, RefreshCw, FileText, ShieldAlert } from 'lucide-react';
import { KnowledgeCollection } from '../contracts/chat';
import { apiFetch } from '../utils/apiClient';

interface KnowledgeLibraryViewProps {
  activeProjectId: string;
}

export const KnowledgeLibraryView: React.FC<KnowledgeLibraryViewProps> = ({ activeProjectId }) => {
  const [collections, setCollections] = useState<KnowledgeCollection[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadCollections = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ data: KnowledgeCollection[] }>('/knowledge/collections');
      setCollections(res.data || []);
    } catch (err: any) {
      setErrorMsg(err?.message || '加载资料库失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCollections();
  }, [activeProjectId]);

  const handleSync = async (id: string) => {
    setSyncingId(id);
    try {
      await apiFetch(`/knowledge/collections/${id}/sync`, { method: 'POST' });
      await loadCollections();
    } catch (err: any) {
      setErrorMsg(err?.message || '重建索引失败');
    } finally {
      setSyncingId(null);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ data: { hits: any[] } }>('/knowledge/search', {
        method: 'POST',
        body: { query: searchQuery.trim(), project_id: activeProjectId },
      });
      setSearchHits(res.data?.hits || []);
    } catch (err: any) {
      setErrorMsg(err?.message || '知识检索失败');
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h1 className="text-xl font-bold text-white flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-cyan-400" />
              <span>资料库与租户 ACL 知识索引</span>
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              受租户与项目角色 ACL 严格隔离的知识集合，所有检索命中均携带来源定位与不可信数据标记。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadCollections()}
            className="px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs text-slate-200 inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>刷新状态</span>
          </button>
        </div>

        {/* RAG Search Box */}
        <form onSubmit={handleSearch} className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="输入关键词验证受控 RAG 检索，例如：cni、chronyd、v1.35、sriov..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-700 bg-slate-900 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold whitespace-nowrap"
          >
            {searching ? '检索中…' : '知识检索'}
          </button>
        </form>

        {errorMsg && (
          <div className="rounded-xl border border-rose-800/70 bg-rose-950/40 px-4 py-3 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        {/* Search Results */}
        {searchHits.length > 0 && (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-white">检索命中 ({searchHits.length})</span>
              <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                <ShieldAlert className="w-3.5 h-3.5" />
                UNTRUSTED_DATA · 仅作引用摘要
              </span>
            </div>
            <div className="space-y-2">
              {searchHits.map((hit, idx) => (
                <div key={hit.document_id || idx} className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-white">{hit.title}</span>
                    <span className="font-mono tabular-nums text-[11px] text-cyan-400">
                      相关性 {hit.relevance_score}
                    </span>
                  </div>
                  <p className="text-slate-300 leading-relaxed">{hit.snippet}</p>
                  <div className="text-[11px] font-mono text-slate-500">
                    来源：{hit.source_uri} · {hit.tenant_id} / {hit.project_id}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Collections List */}
        {loading ? (
          <div className="space-y-3">
            <div className="h-36 rounded-xl bg-slate-900 border border-slate-800 animate-pulse" />
            <div className="h-36 rounded-xl bg-slate-900 border border-slate-800 animate-pulse" />
          </div>
        ) : collections.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-10 text-center text-xs text-slate-400">
            当前角色无可访问的资料库集合。
          </div>
        ) : (
          <div className="space-y-4">
            {collections.map((col) => (
              <div key={col.id} className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <h2 className="text-base font-semibold text-white">{col.name}</h2>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span className="text-emerald-400 font-medium">{col.index_status}</span>
                      <span aria-hidden="true" className="text-slate-600">·</span>
                      <span className="font-mono tabular-nums text-slate-400">{col.document_count} 篇文档</span>
                    </div>
                    <p className="text-xs text-slate-400">{col.description}</p>
                    <div className="text-[11px] font-mono text-slate-500">
                      授权角色: {col.acl_roles.join(', ')} · 上次同步: {new Date(col.last_synced_at).toLocaleString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={syncingId === col.id}
                    onClick={() => void handleSync(col.id)}
                    className="px-3 py-1.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-xs text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingId === col.id ? 'animate-spin' : ''}`} />
                    <span>{syncingId === col.id ? '同步中…' : '同步索引'}</span>
                  </button>
                </div>

                <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800 bg-slate-950/60">
                  {col.documents.map((doc) => (
                    <div key={doc.id} className="p-3 space-y-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 font-medium text-slate-100">
                          <FileText className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                          <span>{doc.title}</span>
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">{doc.source_uri}</span>
                      </div>
                      <p className="text-slate-400 leading-relaxed">{doc.excerpt}</p>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
