import React, { useEffect, useRef } from 'react';
import { Terminal, BookOpen, GitBranch, Cpu } from 'lucide-react';
import { ChatMessage, ChatRunDetails, ConversationRecord } from '../../contracts/chat';
import { MessageItem } from './MessageItem';

interface MessageTimelineProps {
  conversation: ConversationRecord | null;
  messages: ChatMessage[];
  loading: boolean;
  disconnectedRunId?: string | null;
  onQuickPrompt: (prompt: string, targetOverride?: string) => void;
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
  onQuickPrompt,
  onOpenTaskDetails,
  onRegenerate,
  onEditResend,
  onFeedback,
  onConfirmPlanHash,
  onCancelRun,
  onReconnectStream,
}) => {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, messages[messages.length - 1]?.content]);

  if (loading) {
    return (
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
        <div className="max-w-4xl mx-auto space-y-4">
          <div className="h-12 w-2/3 ml-auto rounded-2xl bg-slate-900 border border-slate-800/80 animate-pulse" />
          <div className="h-32 w-full rounded-2xl bg-slate-900 border border-slate-800/80 animate-pulse" />
          <div className="h-16 w-4/5 rounded-2xl bg-slate-900 border border-slate-800/80 animate-pulse" />
        </div>
      </div>
    );
  }

  if (messages.length === 0) {
    const isTaskMode = conversation?.mode === 'task';
    const starters = isTaskMode
      ? [
          {
            icon: Cpu,
            title: 'EPH 与 Target-Agent 集群巡检',
            desc: '核验单节点 EPH 引导、Target-Agent 接管与 chronyd NTP 状态',
            prompt: '检查单节点 eph-node 与 Target-Agent 接管状态、chronyd NTP 对齐及 Multus+OVS+Calico+SR-IOV 收敛情况。',
            target: 'target-control-plane',
          },
          {
            icon: BookOpen,
            title: '资料库检索与合规问答',
            desc: '按租户/项目权限边界检索架构基线与 Registry Digest 规范',
            prompt: '结合资料库说明统一 Registry 镜像不可变 digest 交付链与两阶段 plan_hash 确认机制。',
            target: 'cloud-sandbox',
          },
          {
            icon: GitBranch,
            title: '工作流 DAG 编排验证',
            desc: '检查 Kahn 拓扑无环约束并评估发布前沙箱运行状态',
            prompt: '评估 Zero-Trust K8s & Cloud Change Workflow 的 DAG 依赖关系与高危变更防护。',
            target: 'cloud-sandbox',
          },
          {
            icon: Terminal,
            title: '高危动作 Plan-Hash 二次确认演示',
            desc: '触发带有 SHA-256 计划哈希绑定的破坏性操作确认流程',
            prompt: '重装节点并清理 BMH 注册清单',
            target: 'target-control-plane',
          },
        ]
      : [
          {
            icon: Terminal,
            title: '代码编写、重构与 Bug 排查',
            desc: '直接修复 TypeScript / Rust / Go / Python 代码问题并给出可执行方案',
            prompt: '帮我排查并优化一段异步并发请求重试逻辑，要求支持超时取消与幂等退避。',
            target: 'external-ai',
          },
          {
            icon: GitBranch,
            title: '系统架构设计与技术问答',
            desc: '通用工程问题讨论、API 设计与分布式架构选型分析',
            prompt: '对比 Rust Axum 与 Express 在 AI Gateway 流式 SSE 与多租户鉴权场景下的架构设计要点。',
            target: 'external-ai',
          },
          {
            icon: BookOpen,
            title: '资料库检索与文档分析',
            desc: '挂载项目知识库或上传文档附件进行精准解读',
            prompt: '结合资料库说明统一 Registry 镜像不可变 digest 交付链与两阶段 plan_hash 确认机制。',
            target: 'cloud-sandbox',
          },
          {
            icon: Cpu,
            title: '基础设施运维协同 (EPH / Target-Agent)',
            desc: '按需切换至集群环境执行 BareMetal / Kubernetes 检查',
            prompt: '检查单节点 eph-node 与 Target-Agent 接管状态、chronyd NTP 对齐及 Multus+OVS+Calico+SR-IOV 收敛情况。',
            target: 'target-control-plane',
          },
        ];

    return (
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-10 flex flex-col justify-center">
        <div className="max-w-3xl mx-auto w-full space-y-6">
          <div className="space-y-2">
            <div className="text-xs font-mono text-indigo-400">
              {isTaskMode ? '工作任务模式 · Target Execution' : 'AI Agent Studio · External AI & General Chat'}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight text-balance">
              {isTaskMode
                ? '从同一工作区下发受控基础设施与自动化任务'
                : '你好，有什么我可以帮你的？'}
            </h1>
            <p className="text-sm text-slate-400 max-w-2xl leading-relaxed">
              {isTaskMode
                ? '工作任务模式面向 EPH-Agent / Target-Agent 集群与工作流执行，高危动作强制经过 SHA-256 plan_hash 确认。'
                : '默认处于通用对话与编程模式；如需执行裸金属或集群运维，可在下方切换至 EPH-Agent / Target-Agent。'}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {starters.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.title}
                  type="button"
                  onClick={() => onQuickPrompt(item.prompt, item.target)}
                  className="text-left rounded-xl border border-slate-800 bg-slate-900/55 hover:bg-slate-900 hover:border-slate-700 p-4 transition-colors space-y-1.5"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-white">
                    <Icon className="w-4 h-4 text-indigo-400 shrink-0" />
                    <span>{item.title}</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">{item.desc}</p>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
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
