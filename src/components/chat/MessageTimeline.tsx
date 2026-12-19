import React, { useEffect, useRef } from 'react';
import { Terminal, BookOpen, GitBranch, Cpu, Brain, SlidersHorizontal } from 'lucide-react';
import {
  ChatMessage,
  ChatRunDetails,
  ConversationRecord,
  PersonalAgentProfile,
  PersonalMemoryItem,
} from '../../contracts/chat';
import { MessageItem } from './MessageItem';
import { useLanguage } from '../../context/LanguageContext';

interface MessageTimelineProps {
  conversation: ConversationRecord | null;
  messages: ChatMessage[];
  loading: boolean;
  disconnectedRunId?: string | null;
  activePersonalAgent?: PersonalAgentProfile | null;
  pinnedMemories?: PersonalMemoryItem[];
  onOpenPersonalHub?: () => void;
  onQuickPrompt: (prompt: string, targetOverride?: string) => void;
  showInfrastructureStarters?: boolean;
  onOpenTaskDetails: (run: ChatRunDetails) => void;
  onRegenerate: (message: ChatMessage) => void;
  onEditResend: (message: ChatMessage) => void;
  onFeedback: (messageId: string, feedback: 'up' | 'down' | null) => void;
  onConfirmPlanHash: (message: ChatMessage, planHash: string) => void;
  onCancelRun: (runId: string) => void;
  onReconnectStream: (runId: string) => void;
}

export const MessageTimeline: React.FC<MessageTimelineProps> = ({
  conversation,
  messages,
  loading,
  disconnectedRunId,
  activePersonalAgent,
  pinnedMemories = [],
  onOpenPersonalHub,
  onQuickPrompt,
  showInfrastructureStarters = true,
  onOpenTaskDetails,
  onRegenerate,
  onEditResend,
  onFeedback,
  onConfirmPlanHash,
  onCancelRun,
  onReconnectStream,
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, messages[messages.length - 1]?.content]);

  if (loading) {
    return (
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6 bg-[#F8FAFC]">
        <div className="max-w-4xl mx-auto space-y-4">
          <div className="h-12 w-2/3 ml-auto rounded-2xl bg-slate-200/70 border border-slate-200" />
          <div className="h-32 w-full rounded-2xl bg-white border border-slate-200" />
          <div className="h-16 w-4/5 rounded-2xl bg-white border border-slate-200" />
        </div>
      </div>
    );
  }

  if (messages.length === 0) {
    const isInfraAgent =
      activePersonalAgent?.id === 'pa_atlas' ||
      conversation?.execution_target === 'target-control-plane' ||
      conversation?.execution_target === 'eph-bootstrap';

    const starters = isInfraAgent
      ? isZh
        ? [
            {
              icon: Cpu,
              title: 'EPH 与 Target-Agent 集群巡检',
              desc: '核验单节点 eph-live、Target-Agent 接管与 chronyd 时钟层级',
              prompt: '检查单节点 eph-node 与 Target-Agent 接管状态、chronyd NTP 对齐及 Multus+OVS+Calico+SR-IOV 收敛情况。',
              target: 'target-control-plane',
            },
            {
              icon: BookOpen,
              title: '知识库合规与离线基线核验',
              desc: '结合项目资料库检查 Zero-GitHub 与 Registry Digest 约束',
              prompt: '结合资料库说明统一 Registry 镜像不可变 digest 交付链与两阶段 plan_hash 确认机制。',
              target: 'cloud-sandbox',
            },
            {
              icon: GitBranch,
              title: '混合池 Pool1/Pool2 与拓扑评估',
              desc: '核查 KubeVirt 3PP VNF 虚机与 CNF Pod 隔离状态',
              prompt: '核查当前 Pool 1 (KubeVirt VNF VM) 与 Pool 2 (CNF Pod) 资源分配与 Rook-Ceph 双网状态。',
              target: 'target-control-plane',
            },
            {
              icon: Terminal,
              title: '高危动作 Plan-Hash 二次确认',
              desc: '发起绑定 SHA-256 计划哈希的受控变更流程验证',
              prompt: '重装节点并清理 BMH 注册清单',
              target: 'target-control-plane',
            },
          ]
        : [
            {
              icon: Cpu,
              title: 'EPH & Target-Agent Cluster Inspection',
              desc: 'Verify single-node eph-live, Target-Agent pivot, and chronyd sync',
              prompt: 'Inspect single-node eph-node & Target-Agent handover status, chronyd NTP sync, and Multus+OVS+Calico+SR-IOV convergence.',
              target: 'target-control-plane',
            },
            {
              icon: BookOpen,
              title: 'Knowledge Compliance & Air-Gap Audit',
              desc: 'Check Zero-GitHub policy & immutable Registry digest enforcement',
              prompt: 'Explain the immutable unified Registry digest delivery chain and two-phase plan_hash confirmation using the knowledge base.',
              target: 'cloud-sandbox',
            },
            {
              icon: GitBranch,
              title: 'Hybrid Pool1/Pool2 & Topology Check',
              desc: 'Inspect KubeVirt 3PP VNF VMs vs CNF Pods isolation and Rook-Ceph planes',
              prompt: 'Inspect Pool 1 (KubeVirt VNF VMs) and Pool 2 (CNF Pods) placement and Rook-Ceph dual-network state.',
              target: 'target-control-plane',
            },
            {
              icon: Terminal,
              title: 'Plan-Hash High-Risk Confirmation Demo',
              desc: 'Verify SHA-256 plan_hash confirmation for destructive actions',
              prompt: 'Reprovision node and clean BMH registration manifest',
              target: 'target-control-plane',
            },
          ]
      : isZh
        ? [
            {
              icon: Terminal,
              title: '委派代码编写、重构与排错',
              desc: '结合你的长期编码偏好直接产出高质量 TypeScript / Go / Rust 方案',
              prompt: '帮我排查并优化一段异步并发请求重试逻辑，要求支持超时取消与幂等退避。',
              target: 'external-ai',
            },
            {
              icon: GitBranch,
              title: '架构选型与系统设计评审',
              desc: '对比 Gateway、事件流、权限边界与多租户隔离设计权衡',
              prompt: '对比 Rust Axum 与 Express 在 AI Gateway 流式 SSE 与多租户鉴权场景下的架构设计要点。',
              target: 'external-ai',
            },
            {
              icon: BookOpen,
              title: '挂载个人知识库分析资料',
              desc: '引用租户文档或上传本地日志/设计稿进行精准解读',
              prompt: '结合资料库说明统一 Registry 镜像不可变 digest 交付链与两阶段 plan_hash 确认机制。',
              target: 'cloud-sandbox',
            },
            {
              icon: Cpu,
              title: '协同 Target-Agent 检查集群状态',
              desc: '随时将指令路由至 Metal3 / EPH 控制面核验硬件与网络',
              prompt: '检查单节点 eph-node 与 Target-Agent 接管状态、chronyd NTP 对齐及 Multus+OVS+Calico+SR-IOV 收敛情况。',
              target: 'target-control-plane',
            },
          ]
        : [
            {
              icon: Terminal,
              title: 'Delegate Coding & Debugging',
              desc: 'Generate clean TypeScript / Go / Rust implementations guided by your memory',
              prompt: 'Help me debug and optimize an async concurrent request retry loop with timeout cancellation and idempotent backoff.',
              target: 'external-ai',
            },
            {
              icon: GitBranch,
              title: 'Architecture & Systems Design Review',
              desc: 'Evaluate streaming gateways, RBAC boundaries, and distributed trade-offs',
              prompt: 'Compare Rust Axum and Express for AI Gateway SSE streaming and multi-tenant authorization.',
              target: 'external-ai',
            },
            {
              icon: BookOpen,
              title: 'Analyze Knowledge & Uploaded Docs',
              desc: 'Attach project collections or upload specs/logs for grounded answers',
              prompt: 'Explain the immutable unified Registry digest delivery chain and two-phase plan_hash confirmation using the knowledge base.',
              target: 'cloud-sandbox',
            },
            {
              icon: Cpu,
              title: 'Collaborate with Target-Agent Fleet',
              desc: 'Route operational prompts directly to Metal3 / EPH control plane when needed',
              prompt: 'Inspect single-node eph-node & Target-Agent handover status, chronyd NTP sync, and Multus+OVS+Calico+SR-IOV convergence.',
              target: 'target-control-plane',
            },
          ];

    const agentName = activePersonalAgent?.name || 'Nova';
    const agentRole = activePersonalAgent
      ? isZh
        ? activePersonalAgent.role_title_zh
        : activePersonalAgent.role_title
      : isZh
        ? '专属个人智能代理'
        : 'Personal Agent';
    const relevantPinned = pinnedMemories.filter(
      (m) => m.pinned && (m.agent_id === null || m.agent_id === activePersonalAgent?.id),
    );

    return (
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-8 flex flex-col justify-center bg-[#F8FAFC]">
        <div className="max-w-3xl mx-auto w-full space-y-5">
          {/* Active Personal Agent Hero */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 shadow-2xs space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-11 h-11 rounded-xl bg-[#0F172A] text-white flex items-center justify-center text-sm font-bold shrink-0">
                  {activePersonalAgent?.avatar_initials || 'PA'}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-mono text-[#2563EB] font-semibold">
                    <span>PERSONAL AGENT</span>
                    <span aria-hidden="true">·</span>
                    <span>{activePersonalAgent?.autonomy_level || 'BALANCED'}</span>
                  </div>
                  <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight truncate">
                    {agentName} — {agentRole}
                  </h1>
                </div>
              </div>

              {onOpenPersonalHub && (
                <button
                  type="button"
                  onClick={onOpenPersonalHub}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#2563EB]" />
                  <span>{isZh ? '人设与长期记忆' : 'Persona & Memory'}</span>
                </button>
              )}
            </div>

            {activePersonalAgent?.persona_prompt && (
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                {activePersonalAgent.persona_prompt}
              </p>
            )}

            {/* Pinned Long-Term Memory Preview */}
            {relevantPinned.length > 0 && (
              <div className="pt-3 border-t border-slate-100 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
                  <span className="inline-flex items-center gap-1.5">
                    <Brain className="w-3.5 h-3.5 text-[#2563EB]" />
                    <span>
                      {isZh
                        ? `已自动注入 ${relevantPinned.length} 条长期记忆`
                        : `${relevantPinned.length} Pinned Long-Term Memories Active`}
                    </span>
                  </span>
                  {onOpenPersonalHub && (
                    <button
                      type="button"
                      onClick={onOpenPersonalHub}
                      className="text-[#2563EB] hover:text-[#1D4ED8] cursor-pointer"
                    >
                      {isZh ? '管理记忆' : 'Manage'}
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {relevantPinned.slice(0, 2).map((mem) => (
                    <div
                      key={mem.id}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-700 line-clamp-2"
                    >
                      {mem.content}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Delegation Starters: infrastructure examples are ops/admin only. */}
          {showInfrastructureStarters && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {starters.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.title}
                  type="button"
                  onClick={() => onQuickPrompt(item.prompt, item.target)}
                  className="text-left rounded-xl border border-slate-200 bg-white hover:border-[#2563EB] hover:shadow-xs p-4 transition-all space-y-1.5 cursor-pointer"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <Icon className="w-4 h-4 text-[#2563EB] shrink-0" />
                    <span>{item.title}</span>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed">{item.desc}</p>
                </button>
              );
            })}
          </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6 bg-[#F8FAFC]">
      <div className="max-w-4xl mx-auto space-y-6">
        {messages.map((msg) => (
          <MessageItem
            key={msg.id}
            message={msg}
            onOpenTaskDetails={onOpenTaskDetails}
            onRegenerate={onRegenerate}
            onEditResend={onEditResend}
            onFeedback={onFeedback}
            onConfirmPlanHash={onConfirmPlanHash}
            onCancelRun={onCancelRun}
            onReconnectStream={onReconnectStream}
            streamDisconnected={Boolean(disconnectedRunId && msg.run_id === disconnectedRunId)}
          />
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  );
};
