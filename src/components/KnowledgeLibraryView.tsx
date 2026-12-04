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
    <div className="flex-1 overflow-y-auto p-6 bg-[#F5F7FA]">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="rounded-2xl bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] p-6 text-white flex flex-wrap items-center justify-between gap-4 shadow-sm">
          <div>
            <h1 className="text-xl font-bold text-white flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-emerald-300" />
              <span>资料库与租户 ACL 知识索引</span>
            </h1>
            <p className="text-xs text-slate-100/90 mt-1">
              受租户与项目角色 ACL 严格隔离的知识集合，所有检索命中均携带来源定位与不可信数据标记。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadCollections()}
            className="px-3 py-2 rounded-lg border border-white/25 bg-white/10 hover:bg-white/20 text-xs text-white inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>刷新状态</span>
          </button>
        </div>

        {/* RAG Search Box */}
        <form onSubmit={handleSearch} className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="输入关键词验证受控 RAG 检索，例如：cni、chronyd、v1.35、sriov..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#00A971] shadow-sm"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold whitespace-nowrap shadow-sm transition cursor-pointer"
          >
            {searching ? '检索中…' : '知识检索'}
          </button>
        </form>

        {errorMsg && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
            {errorMsg}
          </div>
        )}

        {/* Search Results */}
        {searchHits.length > 0 && (
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 shadow-sm">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-900">检索命中 ({searchHits.length})</span>
              <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                <ShieldAlert className="w-3.5 h-3.5" />
                UNTRUSTED_DATA · 仅作引用摘要
              </span>
            </div>
            <div className="space-y-2">
              {searchHits.map((hit, idx) => (
                <div key={hit.document_id || idx} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">{hit.title}</span>
                    <span className="font-mono tabular-nums text-[11px] text-[#00875A] font-medium">
                      相关性 {hit.relevance_score}
                    </span>
                  </div>
                  <p className="text-slate-700 leading-relaxed">{hit.snippet}</p>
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
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
            正在加载租户隔离知识库集合…
          </div>
        ) : collections.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500 shadow-sm">
            当前角色无可访问的资料库集合。
          </div>
        ) : (
          <div className="space-y-4">
            {collections.map((col) => (
              <div key={col.id} className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <h2 className="text-base font-semibold text-slate-900">{col.name}</h2>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="text-[#00875A] font-medium">{col.index_status}</span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="font-mono tabular-nums text-slate-500">{col.document_count} 篇文档</span>
                    </div>
                    <p className="text-xs text-slate-600">{col.description}</p>
                    <div className="text-[11px] font-mono text-slate-500">
                      授权角色: {col.acl_roles.join(', ')} · 上次同步: {new Date(col.last_synced_at).toLocaleString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={syncingId === col.id}
                    onClick={() => void handleSync(col.id)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingId === col.id ? 'animate-spin' : ''}`} />
                    <span>{syncingId === col.id ? '同步中…' : '同步索引'}</span>
                  </button>
                </div>

                <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-slate-50">
                  {col.documents.map((doc) => (
                    <div key={doc.id} className="p-3 space-y-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 font-medium text-slate-900">
                          <FileText className="w-3.5 h-3.5 text-[#3B5F82] shrink-0" />
                          <span>{doc.title}</span>
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">{doc.source_uri}</span>
                      </div>
                      <p className="text-slate-600 leading-relaxed">{doc.excerpt}</p>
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
