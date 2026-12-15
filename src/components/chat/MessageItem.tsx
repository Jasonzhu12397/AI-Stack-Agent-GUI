import React, { useState } from 'react';
import {
  Copy,
  Check,
  RotateCcw,
  ThumbsUp,
  ThumbsDown,
  Download,
  FileText,
  BookOpen,
  AlertCircle,
  Edit3,
  RefreshCw,
  Square,
} from 'lucide-react';
import { ChatMessage, ChatRunDetails } from '../../contracts/chat';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ExecutionCard, shouldShowExecutionCard } from './ExecutionCard';
import { getActiveActorHeader, getAuthSessionToken } from '../../utils/apiClient';
import { useLanguage } from '../../context/LanguageContext';
import { formatChatAgentRole, shouldDisplayChatModel } from '../../domain/chatDisplay';

interface MessageItemProps {
  message: ChatMessage;
  onOpenTaskDetails: (run: ChatRunDetails) => void;
  onRegenerate?: (message: ChatMessage) => void;
  onEditResend?: (message: ChatMessage) => void;
  onFeedback?: (messageId: string, feedback: 'up' | 'down' | null) => void;
  onConfirmPlanHash?: (message: ChatMessage, planHash: string) => void;
  onCancelRun?: (runId: string) => void;
  onReconnectStream?: (runId: string) => void;
  streamDisconnected?: boolean;
}

export const MessageItem: React.FC<MessageItemProps> = ({
  message,
  onOpenTaskDetails,
  onRegenerate,
  onEditResend,
  onFeedback,
  onConfirmPlanHash,
  onCancelRun,
  onReconnectStream,
  streamDisconnected,
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const modelId = String(message.model_id || '');
  // Auto routing and local fallback engines are control-plane implementation
  // details. They must never leak into the user-facing chat transcript.
  const placeholderModel = !shouldDisplayChatModel(modelId);
  const displayAgentRole = formatChatAgentRole(message.run_details?.agent_role, isZh);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.content || '');
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownloadAttachment = async (fileId: string, fileName: string) => {
    const actor = getActiveActorHeader();
    const token = getAuthSessionToken();
    const res = await fetch(`/api/v1/files/${encodeURIComponent(fileId)}/download`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(!token && actor ? { 'X-Actor-ID': actor } : {}),
      },
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (message.role === 'user') {
    return (
      <div className="flex justify-end group">
        <div className="max-w-3xl w-full sm:w-auto flex flex-col items-end space-y-1.5">
          <div className="rounded-2xl bg-blue-50 border border-blue-200 px-4 py-3 text-sm text-slate-900 leading-relaxed whitespace-pre-wrap break-words">
            {message.content}
          </div>

          {/* Attachments */}
          {message.attachments && message.attachments.length > 0 && (
            <div className="flex flex-wrap justify-end gap-2">
              {message.attachments.map((att) => (
                <button
                  key={att.file_id}
                  type="button"
                  onClick={() => handleDownloadAttachment(att.file_id, att.name)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 transition-colors"
                >
                  <FileText className="w-3.5 h-3.5 text-[#3B5F82]" />
                  <span className="truncate max-w-[180px]">{att.name}</span>
                  <span className="text-[11px] font-mono tabular-nums text-slate-400">
                    {Math.max(1, Math.round(att.size_bytes / 1024))}KB
                  </span>
                  <Download className="w-3 h-3 text-slate-400" />
                </button>
              ))}
            </div>
          )}

          {/* Context & Knowledge summary (clean inline metadata) */}
          {((message.knowledge_refs && message.knowledge_refs.length > 0) ||
            (message.skills_used && message.skills_used.length > 0) ||
            (message.tools_used && message.tools_used.length > 0)) && (
            <div className="flex flex-wrap justify-end items-center gap-2 text-[11px] text-slate-500">
              {message.knowledge_refs && message.knowledge_refs.length > 0 && (
                <span className="inline-flex items-center gap-1">
                  <BookOpen className="w-3 h-3 text-[#3B5F82]" />
                  {isZh ? '资料引用: ' : 'Knowledge: '}
                  {message.knowledge_refs.map((k) => k.title).join(isZh ? '、' : ', ')}
                </span>
              )}
              {message.skills_used && message.skills_used.length > 0 && (
                <span>{isZh ? '技能: ' : 'Skills: '}{message.skills_used.join(', ')}</span>
              )}
              {message.tools_used && message.tools_used.length > 0 && (
                <span>{isZh ? '插件: ' : 'Plugins: '}{message.tools_used.join(', ')}</span>
              )}
            </div>
          )}

          {/* User actions */}
          <div className="flex items-center gap-2 text-[11px] text-slate-500 opacity-85 group-hover:opacity-100">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 hover:text-slate-900 transition-colors"
            >
              {copied ? <Check className="w-3 h-3 text-[#2563EB]" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制' : 'Copy')}</span>
            </button>
            {onEditResend && (
              <button
                type="button"
                onClick={() => onEditResend(message)}
                className="inline-flex items-center gap-1 hover:text-slate-900 transition-colors"
              >
                <Edit3 className="w-3 h-3" />
                <span>{isZh ? '编辑重发' : 'Edit & Resend'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const showExecutionCard = shouldShowExecutionCard(message.run_details);

  return (
    <div className="flex justify-start group">
      <div className="max-w-4xl w-full space-y-2">
        {/* Assistant header metadata */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <span className="font-semibold text-slate-800">
            {displayAgentRole}
          </span>
          {!placeholderModel && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-[11px] text-slate-500">{message.model_id}</span>
            </>
          )}
          {message.status === 'streaming' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-[#2563EB] font-medium">{isZh ? '正在流式生成' : 'Streaming'}</span>
              {!showExecutionCard && message.run_id && onCancelRun && (
                <button
                  type="button"
                  onClick={() => onCancelRun(message.run_id!)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-medium transition-colors"
                >
                  <Square className="w-2.5 h-2.5" />
                  <span>{isZh ? '停止' : 'Stop'}</span>
                </button>
              )}
            </>
          )}
          {message.status === 'cancelled' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-600 font-medium">{isZh ? '已停止' : 'Stopped'}</span>
            </>
          )}
        </div>

        {/* Error Card */}
        {message.error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 space-y-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-rose-700">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{message.error.code}: {message.error.message}</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-rose-600">
              request_id: {message.error.request_id}
            </div>
            {message.error.retryable && onRegenerate && (
              <button
                type="button"
                onClick={() => onRegenerate(message)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{isZh ? '重试请求' : 'Retry Request'}</span>
              </button>
            )}
          </div>
        )}

        {/* Reconnect banner when SSE dropped mid-run */}
        {streamDisconnected && message.run_id && message.status === 'streaming' && onReconnectStream && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 flex items-center justify-between gap-3 text-xs text-amber-800">
            <span>
              {isZh
                ? '实时事件流连接中断，服务端任务仍在运行中。'
                : 'Live event stream disconnected; server task is still running.'}
            </span>
            <button
              type="button"
              onClick={() => onReconnectStream(message.run_id!)}
              className="px-3 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white font-medium whitespace-nowrap"
            >
              {isZh ? '恢复实时连接' : 'Reconnect Stream'}
            </button>
          </div>
        )}

        {/* Markdown Body */}
        {message.content ? (
          <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3.5 shadow-2xs">
            <MarkdownRenderer content={message.content} />
          </div>
        ) : message.status === 'streaming' ? (
          <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-500 shadow-2xs">
            {isZh ? '正在思考并生成回复…' : 'Thinking and generating response…'}
          </div>
        ) : null}

        {/* Inline Execution Card (only shown for EPH/Target-Agent infra runs, tool invocations, or plan_hash confirmations) */}
        {showExecutionCard && message.run_details && (
          <ExecutionCard
            run={message.run_details}
            onOpenDetails={onOpenTaskDetails}
            onConfirmPlanHash={
              onConfirmPlanHash
                ? (planHash) => onConfirmPlanHash(message, planHash)
                : undefined
            }
            onCancelRun={onCancelRun}
          />
        )}

        {/* Assistant Actions */}
        {message.status !== 'streaming' && (
          <div className="flex items-center gap-3 text-[11px] text-slate-500 pt-0.5">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 hover:text-slate-900 transition-colors"
            >
              {copied ? <Check className="w-3 h-3 text-[#2563EB]" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制' : 'Copy')}</span>
            </button>
            {onRegenerate && (
              <button
                type="button"
                onClick={() => onRegenerate(message)}
                className="inline-flex items-center gap-1 hover:text-slate-900 transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                <span>{isZh ? '重新生成' : 'Regenerate'}</span>
              </button>
            )}
            {onFeedback && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label={isZh ? '有帮助' : 'Helpful'}
                  onClick={() => onFeedback(message.id, message.feedback === 'up' ? null : 'up')}
                  className={`p-1 rounded hover:bg-slate-200/70 transition-colors ${
                    message.feedback === 'up' ? 'text-[#2563EB]' : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  <ThumbsUp className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  aria-label={isZh ? '需改进' : 'Needs improvement'}
                  onClick={() => onFeedback(message.id, message.feedback === 'down' ? null : 'down')}
                  className={`p-1 rounded hover:bg-slate-200/70 transition-colors ${
                    message.feedback === 'down' ? 'text-rose-600' : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  <ThumbsDown className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
