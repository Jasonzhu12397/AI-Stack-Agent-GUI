import React, { useEffect, useState } from 'react';
import { BookOpen, Search, RefreshCw, FileText, ShieldAlert, Plus, Trash2, X, Upload, Eye, Pencil } from 'lucide-react';
import { KnowledgeCollection } from '../contracts/chat';
import { apiFetch } from '../utils/apiClient';
import { useLanguage } from '../context/LanguageContext';

interface KnowledgeLibraryViewProps {
  activeProjectId: string;
  onCollectionsChanged?: () => void;
}

export const KnowledgeLibraryView: React.FC<KnowledgeLibraryViewProps> = ({ activeProjectId, onCollectionsChanged }) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const [collections, setCollections] = useState<KnowledgeCollection[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showAuthorModal, setShowAuthorModal] = useState(false);
  const [authorColId, setAuthorColId] = useState('');
  const [authorTitle, setAuthorTitle] = useState('');
  const [authorTags, setAuthorTags] = useState('runbook,authored');
  const [authorContent, setAuthorContent] = useState('');
  const [authorBusy, setAuthorBusy] = useState(false);
  const [showCreateColModal, setShowCreateColModal] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [newColDesc, setNewColDesc] = useState('');
  const [newColRoles, setNewColRoles] = useState<string[]>(['PLATFORM_ADMIN', 'APP_DEVELOPER', 'OPERATOR']);
  const [creatingCol, setCreatingCol] = useState(false);

  const loadCollections = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ data: KnowledgeCollection[] }>('/knowledge/collections');
      setCollections(res.data || []);
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '加载资料库失败' : 'Failed to load knowledge collections'));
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
      setErrorMsg(err?.message || (isZh ? '重建索引失败' : 'Failed to rebuild index'));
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
      const res = await apiFetch<{ data: any[] | { hits: any[] } }>('/knowledge/search', {
        method: 'POST',
        body: { query: searchQuery.trim(), project_id: activeProjectId },
      });
      const hits = Array.isArray(res.data) ? res.data : res.data?.hits || [];
      setSearchHits(hits);
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '知识检索失败' : 'Knowledge search failed'));
    } finally {
      setSearching(false);
    }
  };

  const handleAuthorDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authorTitle.trim() || !authorContent.trim()) return;
    setAuthorBusy(true);
    setErrorMsg(null);
    try {
      await apiFetch('/knowledge/documents', {
        method: 'POST',
        body: {
          collection_id: authorColId || collections[0]?.id,
          title: authorTitle.trim(),
          tags: authorTags,
          content: authorContent.trim(),
        },
      });
      setAuthorTitle('');
      setAuthorContent('');
      setShowAuthorModal(false);
      await loadCollections();
      onCollectionsChanged?.();
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '创作发布资料失败' : 'Failed to publish document'));
    } finally {
      setAuthorBusy(false);
    }
  };

  const handleDeleteDoc = async (collectionId: string, docId: string) => {
    try {
      await apiFetch(`/knowledge/documents/${encodeURIComponent(collectionId)}/${encodeURIComponent(docId)}`, {
        method: 'DELETE',
      });
      await loadCollections();
      onCollectionsChanged?.();
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '删除资料失败' : 'Failed to delete document'));
    }
  };

  const handleCreateCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newColName.trim()) return;
    setCreatingCol(true);
    setErrorMsg(null);
    try {
      await apiFetch('/knowledge/collections', {
        method: 'POST',
        body: {
          name: newColName.trim(),
          description: newColDesc.trim() || undefined,
          acl_roles: newColRoles,
          project_id: activeProjectId,
        },
      });
      setNewColName('');
      setNewColDesc('');
      setShowCreateColModal(false);
      await loadCollections();
      onCollectionsChanged?.();
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '创建集合失败' : 'Failed to create collection'));
    } finally {
      setCreatingCol(false);
    }
  };

  const [importedFileName, setImportedFileName] = useState<string | null>(null);

  const handleImportLocalFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      if (file.size > 512 * 1024) {
        setErrorMsg(isZh ? '文件大小超过 512KB 上限，请拆分后导入。' : 'File exceeds 512KB text limit.');
        return;
      }
      const text = await file.text();
      if (!text.trim()) {
        setErrorMsg(isZh ? '所选文件为空，无法导入知识库。' : 'Selected file is empty.');
        return;
      }
      const ext = file.name.includes('.') ? file.name.split('.').pop()?.toLowerCase() || '' : '';
      const baseTitle = file.name.replace(/\.[^.]+$/, '');
      if (!authorTitle.trim()) {
        setAuthorTitle(baseTitle);
      }
      if (ext && !authorTags.includes(ext)) {
        setAuthorTags((prev) => (prev.trim() ? `${prev.trim()},${ext},uploaded` : `${ext},uploaded`));
      }
      setAuthorContent(text);
      setImportedFileName(file.name);
      if (!authorColId && collections[0]?.id) {
        setAuthorColId(collections[0].id);
      }
      setShowAuthorModal(true);
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '读取本地文件失败' : 'Failed to read local file'));
    } finally {
      e.target.value = '';
    }
  };

  const handleDeleteCollection = async (collectionId: string) => {
    setErrorMsg(null);
    try {
      await apiFetch(`/knowledge/collections/${encodeURIComponent(collectionId)}`, {
        method: 'DELETE',
      });
      await loadCollections();
      onCollectionsChanged?.();
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '删除集合失败' : 'Failed to delete collection'));
    }
  };

  const [inspectDocModal, setInspectDocModal] = useState<{
    collectionId: string;
    docId: string;
    title: string;
    tags: string;
    content: string;
    sourceUri: string;
    editable: boolean;
    editing: boolean;
  } | null>(null);
  const [savingDocEdit, setSavingDocEdit] = useState(false);

  const handleOpenDocInspector = async (collectionId: string, docId: string, startEditing = false) => {
    setErrorMsg(null);
    try {
      const res = await apiFetch<{
        data: {
          collection: KnowledgeCollection;
          document: KnowledgeCollection['documents'][number];
          content: string;
        };
      }>(`/knowledge/documents/${encodeURIComponent(collectionId)}/${encodeURIComponent(docId)}`);
      const d = res.data.document;
      const editable = d.source_uri.startsWith('kb://authored/');
      setInspectDocModal({
        collectionId,
        docId,
        title: d.title,
        tags: (d.tags || []).join(', '),
        content: res.data.content,
        sourceUri: d.source_uri,
        editable,
        editing: editable && startEditing,
      });
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '读取文档正文失败' : 'Failed to load document content'));
    }
  };

  const handleSaveDocEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectDocModal) return;
    setSavingDocEdit(true);
    setErrorMsg(null);
    try {
      await apiFetch(
        `/knowledge/documents/${encodeURIComponent(inspectDocModal.collectionId)}/${encodeURIComponent(inspectDocModal.docId)}`,
        {
          method: 'PATCH',
          body: {
            title: inspectDocModal.title.trim(),
            tags: inspectDocModal.tags,
            content: inspectDocModal.content.trim(),
          },
        },
      );
      setInspectDocModal(null);
      await loadCollections();
      onCollectionsChanged?.();
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '保存文档修改失败' : 'Failed to save document updates'));
    } finally {
      setSavingDocEdit(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-[#F5F7FA]">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="rounded-2xl bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] p-6 text-white flex flex-wrap items-center justify-between gap-4 shadow-sm">
          <div>
            <h1 className="text-xl font-bold text-white flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-emerald-300" />
              <span>{isZh ? '资料库与租户 ACL 知识索引' : 'Knowledge Library & Tenant ACL Index'}</span>
            </h1>
            <p className="text-xs text-slate-100/90 mt-1">
              {isZh
                ? '受租户与项目角色 ACL 严格隔离的知识集合，支持在线创作发布与 RAG 检索来源追踪。'
                : 'Tenant- and project-ACL isolated collections supporting live document authoring and attributed RAG retrieval.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowCreateColModal(true)}
              className="px-3.5 py-2 rounded-lg border border-white/30 bg-white/15 hover:bg-white/25 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isZh ? '新建知识集合' : 'New Collection'}</span>
            </button>
            <label className="px-3.5 py-2 rounded-lg border border-white/30 bg-white/15 hover:bg-white/25 text-xs font-semibold text-white inline-flex items-center gap-1.5 transition cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>{isZh ? '导入本地文档' : 'Import File'}</span>
              <input
                type="file"
                accept=".md,.markdown,.txt,.json,.yaml,.yml,.csv,.log"
                onChange={(e) => void handleImportLocalFile(e)}
                className="hidden"
              />
            </label>
            <button
              type="button"
              onClick={() => {
                setAuthorColId(collections[0]?.id || '');
                setImportedFileName(null);
                setShowAuthorModal(true);
              }}
              className="px-3.5 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-xs font-semibold text-white inline-flex items-center gap-1.5 transition cursor-pointer shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isZh ? '创作发布资料' : 'Author Document'}</span>
            </button>
            <button
              type="button"
              onClick={() => void loadCollections()}
              className="px-3 py-2 rounded-lg border border-white/25 bg-white/10 hover:bg-white/20 text-xs text-white inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{isZh ? '刷新状态' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* RAG Search Box */}
        <form onSubmit={handleSearch} className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={isZh ? '输入关键词验证受控 RAG 检索，例如：cni、chronyd、v1.35、sriov...' : 'Enter keywords for ACL-filtered RAG search (e.g. cni, chronyd, v1.35, sriov)...'}
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#00A971] shadow-sm"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-semibold whitespace-nowrap shadow-sm transition cursor-pointer"
          >
            {searching ? (isZh ? '检索中…' : 'Searching…') : (isZh ? '知识检索' : 'Search Knowledge')}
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
              <span className="font-semibold text-slate-900">{isZh ? `检索命中 (${searchHits.length})` : `Search Hits (${searchHits.length})`}</span>
              <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                <ShieldAlert className="w-3.5 h-3.5" />
                {isZh ? 'UNTRUSTED_DATA · 仅作引用摘要' : 'UNTRUSTED_DATA · Citation Snippet Only'}
              </span>
            </div>
            <div className="space-y-2">
              {searchHits.map((hit, idx) => (
                <div key={hit.document_id || idx} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">{hit.title}</span>
                    <span className="font-mono tabular-nums text-[11px] text-[#00875A] font-medium">
                      {isZh ? '相关性 ' : 'Score '}{hit.relevance_score}
                    </span>
                  </div>
                  <p className="text-slate-700 leading-relaxed">{hit.snippet}</p>
                  <div className="text-[11px] font-mono text-slate-500">
                    {isZh ? '来源：' : 'Source: '}{hit.source_uri} · {hit.tenant_id} / {hit.project_id}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Collections List */}
        {loading ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
            {isZh ? '正在加载租户隔离知识库集合…' : 'Loading tenant-isolated knowledge collections…'}
          </div>
        ) : collections.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500 shadow-sm">
            {isZh ? '当前角色无可访问的资料库集合。' : 'No accessible knowledge collections for current role.'}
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
                      <span className="font-mono tabular-nums text-slate-500">
                        {col.document_count} {isZh ? '篇文档' : 'docs'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">{col.description}</p>
                    <div className="text-[11px] font-mono text-slate-500">
                      {isZh ? '授权角色: ' : 'ACL Roles: '}{col.acl_roles.join(', ')} · {isZh ? '上次同步: ' : 'Last synced: '}{new Date(col.last_synced_at).toLocaleString()}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={syncingId === col.id}
                      onClick={() => void handleSync(col.id)}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${syncingId === col.id ? 'animate-spin' : ''}`} />
                      <span>{syncingId === col.id ? (isZh ? '同步中…' : 'Syncing…') : (isZh ? '同步索引' : 'Sync Index')}</span>
                    </button>
                    {!col.id.startsWith('kb_') && (
                      <button
                        type="button"
                        aria-label={isZh ? `删除集合 ${col.name}` : `Delete collection ${col.name}`}
                        onClick={() => void handleDeleteCollection(col.id)}
                        className="px-2.5 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-xs inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{isZh ? '删除集合' : 'Delete Collection'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {col.documents.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-500">
                    {isZh
                      ? '该集合暂无文档 — 点击「创作发布资料」为其录入知识文档。'
                      : 'No documents in this collection yet — click "Author Document" to add runbooks.'}
                  </div>
                ) : (
                <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-slate-50">
                  {col.documents.map((doc) => (
                    <div key={doc.id} className="p-3 space-y-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 font-medium text-slate-900">
                          <FileText className="w-3.5 h-3.5 text-[#3B5F82] shrink-0" />
                          <span>{doc.title}</span>
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-slate-500">{doc.source_uri}</span>
                          <button
                            type="button"
                            onClick={() => void handleOpenDocInspector(col.id, doc.id, false)}
                            className="p-1 rounded hover:bg-slate-200/70 text-slate-500 hover:text-slate-900 cursor-pointer"
                            aria-label={isZh ? `查看文档 ${doc.title}` : `Inspect document ${doc.title}`}
                            title={isZh ? '查看全文' : 'View full text'}
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          {doc.source_uri.startsWith('kb://authored/') && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleOpenDocInspector(col.id, doc.id, true)}
                                className="p-1 rounded hover:bg-blue-50 text-slate-500 hover:text-[#2563EB] cursor-pointer"
                                aria-label={isZh ? `编辑文档 ${doc.title}` : `Edit document ${doc.title}`}
                                title={isZh ? '编辑文档' : 'Edit document'}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteDoc(col.id, doc.id)}
                                className="p-1 rounded hover:bg-rose-50 text-slate-400 hover:text-rose-600 cursor-pointer"
                                aria-label={isZh ? '删除文档' : 'Delete document'}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      <p className="text-slate-600 leading-relaxed">{doc.excerpt}</p>
                    </div>
                  ))}
                </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {showAuthorModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleAuthorDocument}
            className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden text-xs"
          >
            <div className="px-5 py-3.5 bg-[#3F6388] text-white flex items-center justify-between">
              <span className="font-semibold">{isZh ? '创作发布知识库资料' : 'Author & Publish Knowledge Document'}</span>
              <button type="button" onClick={() => setShowAuthorModal(false)} className="text-white/80 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              {collections.length > 0 && (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">{isZh ? '目标集合' : 'Collection'}</label>
                  <select
                    value={authorColId}
                    onChange={(e) => setAuthorColId(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-900"
                  >
                    {collections.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">{isZh ? '文档标题 *' : 'Title *'}</label>
                  <input
                    type="text"
                    required
                    value={authorTitle}
                    onChange={(e) => setAuthorTitle(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">{isZh ? '标签' : 'Tags'}</label>
                  <input
                    type="text"
                    value={authorTags}
                    onChange={(e) => setAuthorTags(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 font-mono text-slate-900"
                  />
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-medium text-slate-700">{isZh ? '正文内容 *' : 'Content *'}</label>
                  <label className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2563EB] hover:text-[#1D4ED8] cursor-pointer">
                    <Upload className="w-3 h-3" />
                    <span>
                      {importedFileName
                        ? `${isZh ? '已载入: ' : 'Loaded: '}${importedFileName}`
                        : isZh
                        ? '从 .md/.txt/.json/.yaml 文件载入'
                        : 'Load from .md/.txt/.json/.yaml'}
                    </span>
                    <input
                      type="file"
                      accept=".md,.markdown,.txt,.json,.yaml,.yml,.csv,.log"
                      onChange={(e) => void handleImportLocalFile(e)}
                      className="hidden"
                    />
                  </label>
                </div>
                <textarea
                  rows={5}
                  required
                  value={authorContent}
                  onChange={(e) => setAuthorContent(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-slate-900"
                />
              </div>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAuthorModal(false)}
                className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-medium cursor-pointer"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={authorBusy}
                className="px-4 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {authorBusy ? (isZh ? '发布中…' : 'Publishing…') : (isZh ? '发布并更新索引' : 'Publish & Index')}
              </button>
            </div>
          </form>
        </div>
      )}

      {showCreateColModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateCollection}
            className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden text-xs"
          >
            <div className="px-5 py-3.5 bg-[#3F6388] text-white flex items-center justify-between">
              <span className="font-semibold">{isZh ? '新建 ACL 知识库集合' : 'Create Knowledge Collection'}</span>
              <button type="button" onClick={() => setShowCreateColModal(false)} className="text-white/80 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">{isZh ? '集合名称 *' : 'Collection Name *'}</label>
                <input
                  type="text"
                  required
                  value={newColName}
                  onChange={(e) => setNewColName(e.target.value)}
                  placeholder={isZh ? '例如：SR-IOV 网卡故障排查库' : 'e.g. ConnectX-7 SR-IOV Playbooks'}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-slate-900"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">{isZh ? '集合描述' : 'Description'}</label>
                <textarea
                  rows={2}
                  value={newColDesc}
                  onChange={(e) => setNewColDesc(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-slate-900"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">{isZh ? 'ACL 授权角色' : 'Authorized ACL Roles'}</label>
                <div className="flex flex-wrap gap-2">
                  {['PLATFORM_ADMIN', 'APP_DEVELOPER', 'OPERATOR', 'APPROVER', 'AUDITOR'].map((role) => {
                    const checked = newColRoles.includes(role);
                    return (
                      <label
                        key={role}
                        className={`px-2 py-1 rounded border font-mono text-[11px] cursor-pointer flex items-center gap-1.5 ${
                          checked ? 'bg-emerald-50 border-[#00A971] text-[#00875A]' : 'bg-slate-50 border-slate-200 text-slate-600'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setNewColRoles((prev) =>
                              prev.includes(role)
                                ? prev.length > 1
                                  ? prev.filter((r) => r !== role)
                                  : prev
                                : [...prev, role],
                            );
                          }}
                        />
                        <span>{role}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateColModal(false)}
                className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-medium cursor-pointer"
              >
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={creatingCol}
                className="px-4 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {creatingCol ? (isZh ? '创建中…' : 'Creating…') : (isZh ? '创建集合' : 'Create Collection')}
              </button>
            </div>
          </form>
        </div>
      )}

      {inspectDocModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveDocEdit}
            className="w-full max-w-2xl rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden text-xs"
          >
            <div className="px-5 py-3.5 bg-[#0F172A] text-white flex items-center justify-between gap-2">
              <div className="truncate">
                <span className="font-semibold">
                  {inspectDocModal.editing
                    ? isZh ? '编辑知识库文档' : 'Edit Knowledge Document'
                    : inspectDocModal.title}
                </span>
                <span className="ml-2 font-mono text-[11px] text-slate-300">{inspectDocModal.sourceUri}</span>
              </div>
              <button
                type="button"
                onClick={() => setInspectDocModal(null)}
                className="text-white/80 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              {inspectDocModal.editing ? (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">{isZh ? '文档标题' : 'Title'}</label>
                      <input
                        type="text"
                        required
                        value={inspectDocModal.title}
                        onChange={(e) =>
                          setInspectDocModal((prev) => (prev ? { ...prev, title: e.target.value } : null))
                        }
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">{isZh ? '标签' : 'Tags'}</label>
                      <input
                        type="text"
                        value={inspectDocModal.tags}
                        onChange={(e) =>
                          setInspectDocModal((prev) => (prev ? { ...prev, tags: e.target.value } : null))
                        }
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-300 font-mono text-slate-900"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">{isZh ? '正文内容' : 'Full Content'}</label>
                    <textarea
                      rows={10}
                      required
                      value={inspectDocModal.content}
                      onChange={(e) =>
                        setInspectDocModal((prev) => (prev ? { ...prev, content: e.target.value } : null))
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono text-slate-900"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="text-[11px] font-mono text-slate-500">
                    {isZh ? '标签: ' : 'Tags: '}{inspectDocModal.tags || 'none'}
                  </div>
                  <pre className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-slate-800 font-mono text-xs whitespace-pre-wrap max-h-96 overflow-y-auto leading-relaxed">
                    {inspectDocModal.content}
                  </pre>
                </>
              )}
            </div>
            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              {inspectDocModal.editable && !inspectDocModal.editing && (
                <button
                  type="button"
                  onClick={() => setInspectDocModal((prev) => (prev ? { ...prev, editing: true } : null))}
                  className="px-3.5 py-1.5 rounded-lg border border-blue-200 bg-blue-50 text-[#2563EB] font-semibold cursor-pointer"
                >
                  {isZh ? '切换编辑模式' : 'Edit Document'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setInspectDocModal(null)}
                className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-medium cursor-pointer"
              >
                {inspectDocModal.editing ? (isZh ? '取消' : 'Cancel') : (isZh ? '关闭' : 'Close')}
              </button>
              {inspectDocModal.editing && (
                <button
                  type="submit"
                  disabled={savingDocEdit}
                  className="px-4 py-1.5 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  {savingDocEdit ? (isZh ? '保存中…' : 'Saving…') : (isZh ? '保存并重建索引' : 'Save & Re-Index')}
                </button>
              )}
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
