import React, { useState } from 'react';
import {
  FileText,
  CheckCircle2,
  Clock,
  Shield,
  Layers,
  Terminal,
  ExternalLink,
  ChevronRight,
  Sparkles,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

export const DocsAndMatrixView: React.FC = () => {
  const { t, language } = useLanguage();
  const [activeTab, setActiveTab] = useState<'v2spec' | 'matrix' | 'adr' | 'threat'>('v2spec');

  const v2Modules =
    language === 'zh'
      ? [
          {
            module: 'Chat Workspace、智能体编排、定时调度与在线资料创作',
            status: 'VERIFIED',
            details: 'External AI / Cloud Sandbox / EPH-Agent / Target-Agent / Local Runner 并列管理；支持 Agent Studio 创建与发布、定时任务立即执行 (`POST /schedules/:id/run`) 联动会话追踪、SSE 流式对话与 Chat/资料库在线创作发布 (`POST/DELETE /knowledge/documents`) + RAG 实时检索。',
            gap: '会话与知识索引持久化待从内存 WAL 迁移至 PostgreSQL + Redis。',
          },
          {
            module: 'External AI Gateway & Vault',
            status: 'TESTED',
            details: '独立于 Model Provider：支持 A2A / MCP / OpenAPI / REST / Webhook / OpenAI Compatible 注册、密钥 Vault 脱敏、SSRF 防护、工具白名单、原子预算与 HMAC 回调。',
            gap: '生产级需迁入 Rust `apps/external-ai-gateway` 并接入企业 KMS。',
          },
          {
            module: 'Model Gateway & Auto Router',
            status: 'VERIFIED',
            details: '支持 Gemini 直连与自动容错降级、OpenAI / Qwen / DeepSeek / Doubao 接口定义与重试逻辑。',
            gap: '待接入分布式 Redis 速率限制与月度计费对账。',
          },
          {
            module: 'Zero-Trust RBAC, OAuth 2.0 & Plan-Hash',
            status: 'VERIFIED',
            details: '四方权限交集、PKCE OAuth 2.0 授权闭环、SHA-256 plan_hash 防参数篡改经 node:test 全量验证。',
            gap: '待对接真实企业级 SSO / OIDC Identity Provider。',
          },
          {
            module: 'Metal3 / Ironic / CAPI / Omni 与裸机接入 / Site LLD / Hybrid Pools / Zero-GitHub',
            status: 'IMPLEMENTED',
            details: '支持 BareMetalHost (`POST/DELETE /metal3/bmh`) Redfish/IPMI 物理服务器台账接入、行内快速巡检/上下电与下架；EPH-Agent 与 Target-Agent 均以 K8s Pod 运行；CAPI/Metal3 严禁 github.com 仅走本地离线源，现场 6 平面网络 LLD 自动同步注入 Cloud-Init (`chronyd`/`node-bootstrap.env`) 与 Omni (`TalosControlPlane`/`Metal3DataTemplate`) 清单并支持在线预览；Pool1 专跑 KubeVirt VNF 虚机，Pool2 专跑云原生 CNF Pod。',
            gap: 'BLOCKED：受限于无物理服务器与 /dev/kvm / OVN / Ceph 实验室，真实硬件与 Rook-Ceph OSD 验证明确标为模拟基线 (simulation_baseline: true)。',
          },
          {
            module: '统一 Offline OS Image Factory 与独立镜像中心 (全自动构建 · 3目标一键部署)',
            status: 'IMPLEMENTED',
            details: '单份 release-lock.json 锁定 8 大预装二进制与 /node_files SHA-256；支持在独立镜像中心 UI 一键全自动构建 Debian 12 EPH ISO、Target 裸金属 OS、KubeVirt Guest qcow2 与 Air-Gap Pod OCI 镜像，支持按需导入/填写现场 6 平面网络 LLD（未配置时自动回退系统默认 VLAN 100/101/200/300/301）并一键部署裸机集群（联动 BMH ActiveInCluster 与 CAPI Pivot）、KubeVirt VM 与 Pool 2 Pod。',
            gap: '完整 SquashFS/ISO/qcow2 编译导出及真实 /dev/kvm 启动验证需在具备 Docker + qemu-utils + KVM 的 CI/实验室 Runner 执行（当前控制台标注 simulation_baseline: true）。',
          },
          {
            module: 'KubeVirt 持久化 VM (CDI DataVolume + PVC + Postflight)',
            status: 'IMPLEMENTED',
            details: '彻底替代易失 containerDisk，采用 CDI DataVolume + Rook-Ceph RBD PVC + cloudInitNoCloud 独立节点注入，提供 guest-agent / PVC / NIC / chrony / kubelet Postflight 验收。',
            gap: 'BLOCKED：真实 /dev/kvm、IOMMU 与 SR-IOV VF 直通吞吐待接入物理 KubeVirt 宿主机验证。',
          },
          {
            module: '支付网关（支付宝 / 微信支付 v3 / Stripe）与对账台',
            status: 'TESTED',
            details: 'Vault 密钥脱敏、幂等下单、Plan-Hash 二次确认退款、HMAC-SHA256 回调防重放验签与实时对账单测及 API 闭环通过。',
            gap: '当前为沙箱验签与模拟账本，生产需接入企业加密 KMS 与真实支付商户证书。',
          },
          {
            module: 'Rust 统一后端与 Django 彻底移除',
            status: 'NOT_STARTED',
            details: '完整 V2.0 规范已固化至 docs/architecture-v2.md（目标 Rust workspace apps/* + crates/*、SQLx PostgreSQL 迁移，零 Django 兼容层）。',
            gap: '当前运行态为 Express/TypeScript 联调控制面，待按 P0 优先级实施 Rust 生产服务迁移。',
          },
        ]
      : [
          {
            module: 'Chat Workspace, Agent Studio, Workflow DAG, Schedules & Knowledge Library',
            status: 'VERIFIED',
            details: 'Manages External AI, Cloud Sandbox, EPH-Agent, Target-Agent, and Local Runner with Agent Studio create/auto-select/delete (`POST/DELETE /agents`), custom Workflow DAG step composer + Kahn validation (`POST/DELETE /workflows`), immediate Schedule Run Now (`POST /schedules/:id/run`), streaming SSE responses, and Knowledge Collection CRUD (`POST/DELETE /knowledge/collections`) + document authoring synced to RAG search.',
            gap: 'Session & RAG document store still need migration from in-memory WAL to PostgreSQL + Redis.',
          },
          {
            module: 'External AI Gateway & Vault',
            status: 'TESTED',
            details: 'Supports A2A, MCP, OpenAPI, REST, Webhook, and OpenAI-Compatible agents with Vault redaction, SSRF guards, allowlists, atomic budgets, and HMAC callbacks.',
            gap: 'Production hardening requires migrating to Rust services backed by enterprise KMS.',
          },
          {
            module: 'Model Gateway & Auto Router',
            status: 'VERIFIED',
            details: 'Live Gemini streaming with failover, provider registry, retry logic, and token metering.',
            gap: 'Distributed Redis rate limiting and monthly billing reconciliation remain planned.',
          },
          {
            module: 'Zero-Trust RBAC, OAuth 2.0 & Plan-Hash',
            status: 'VERIFIED',
            details: 'Four-way permission intersection, PKCE OAuth 2.0, and SHA-256 plan_hash parameter binding verified by unit tests.',
            gap: 'Real enterprise SSO / OIDC IdP integration remains to be connected.',
          },
          {
            module: 'Metal3 / Ironic / BMH Onboarding / Dual-OS CAPI / Site LLD Sync & Hybrid Pools',
            status: 'IMPLEMENTED',
            details: 'Enrolls and decommissions BareMetalHost servers (`POST/DELETE /metal3/bmh`) with inline Redfish power & Ironic inspect actions, propagates active 6-Plane Site Network LLD live into Cloud-Init (`chronyd`/`node-bootstrap.env`) & Omni (`TalosControlPlane`/`Metal3DataTemplate`) manifests with inline YAML preview, separates Pool1 (VNF VMs) and Pool2 (CNF Pods), and isolates 6 network planes.',
            gap: 'BLOCKED: Hardware bare-metal servers, /dev/kvm, OVN, and Rook-Ceph OSD validation run under simulation_baseline: true.',
          },
          {
            module: 'Unified Offline OS Image Factory & Standalone Image Center (Full-Auto UI Build & 3-Target Deploy)',
            status: 'IMPLEMENTED',
            details: 'Single release-lock.json & deploy/offline/images.json pin all 8 binaries & /node_files SHA-256; standalone Image Center UI runs one-click full-auto builds for EPH ISO, Target Bare-Metal OS, KubeVirt qcow2 & Air-Gap Pod OCI, supports 6-plane Site Network LLD import/edit (auto-falling back to System Default VLANs 100/101/200/300/301), and one-click deploys BareMetal Cluster (syncing BMH ActiveInCluster & CAPI Pivot), KubeVirt VM, and Pool 2 Pod.',
            gap: 'Full SquashFS/ISO/qcow2 disk emission & /dev/kvm boot runs require CI runners with Docker/QEMU/KVM under simulation_baseline: true.',
          },
          {
            module: 'KubeVirt Persistent VM (CDI DataVolume + PVC + Postflight)',
            status: 'IMPLEMENTED',
            details: 'Replaces ephemeral containerDisk with CDI DataVolume + Rook-Ceph RBD PVC + cloudInitNoCloud Secret, plus live Postflight health checks (guest-agent, PVC, NIC, chrony, kubelet) and image upgrade/rollback.',
            gap: 'BLOCKED: Real /dev/kvm, IOMMU, and SR-IOV VF datapath require physical KubeVirt hosts.',
          },
          {
            module: 'Payment Gateways (Alipay / WeChat Pay v3 / Stripe) & Ledger',
            status: 'TESTED',
            details: 'Vault redaction, idempotent orders, plan-hash refund confirmation, HMAC-SHA256 webhook verification, and reconciliation verified in tests.',
            gap: 'Currently runs sandbox ledger/signing; production requires KMS & real merchant certs.',
          },
          {
            module: 'Rust Backend & Legacy Removal',
            status: 'NOT_STARTED',
            details: 'V2.0 specification documented for Rust workspace services + SQLx PostgreSQL migrations with zero legacy compatibility layer.',
            gap: 'Active runtime uses Express/TypeScript control plane pending Rust migration.',
          },
        ];

  const roadmapPhases = [
    {
      id: 'P0-1',
      title_zh: '技术决策与最小可运行骨架 (Architecture & Executable Skeleton)',
      title_en: 'Architecture Decisions & Executable Skeleton (P0-1)',
      scope_zh: 'Express/TS 控制面骨架（目标 Rust API 网关基线）、React UI、OpenAPI 3.1、健康检查、Fake 适配器、单测框架',
      scope_en: 'Express/TypeScript Control Plane (targeting Rust API Gateway), React UI, OpenAPI 3.1, Health Checks, node:test suite',
      status: 'VERIFIED',
      evidence_zh: '全量单元及 API 契约测试 100% 通过，/health 契约与浏览器交互闭环',
      evidence_en: 'Unit & API tests passed, /health contract & live Chromium verification passed',
    },
    {
      id: 'P1-1',
      title_zh: '组织、身份与授权 (Identity & RBAC)',
      title_en: 'Identity, Multi-Tenancy & RBAC Authorization (P1-1)',
      scope_zh: '多租户层级、RBAC 角色绑定、Principal 服务端鉴权中间件、对象级隔离',
      scope_en: 'Tenant boundaries, RBAC role bindings, Principal server-side auth middleware, object-level isolation',
      status: 'VERIFIED',
      evidence_zh: '四种身份角色切换实测通过，未授权行为被策略引擎严控',
      evidence_en: '4 enterprise roles verified in live switch bench, unauthorized actions intercepted by policy engine',
    },
    {
      id: 'P1-2',
      title_zh: '任务状态机、持久租约与审计 (State Machine & Ledger)',
      title_en: 'State Machine, Lease Heartbeats & Audit Ledger (P1-2)',
      scope_zh: 'CAS 原子比较交换、不可变终态保护、AuditEvent 结构化脱敏存储、Trace ID 关联',
      scope_en: 'Atomic CAS compare-and-swap, immutable terminal state protection, structured redacted AuditEvents, UTC Trace ID',
      status: 'VERIFIED',
      evidence_zh: '终态不可篡改单测通过，Deep Redactor 过滤敏感词',
      evidence_en: 'Terminal state immutability tested, Deep Redactor eliminates credential retention',
    },
    {
      id: 'P2-1',
      title_zh: '模型管理与 Model Gateway',
      title_en: 'Model Registry & Model Gateway (P2-1)',
      scope_zh: 'ModelConfig 版本化、Token 与成本计量、Auto Router 主备切换',
      scope_en: 'ModelConfig versioning, token & cost accounting, Auto Router failover',
      status: 'VERIFIED',
      evidence_zh: 'Gemini 4 实测流式与透明降级、API 错误解析与重试通过',
      evidence_en: 'Live Gemini streaming with backup failover & retry tests passed',
    },
    {
      id: 'P2-2',
      title_zh: 'External AI 网关与独立执行环境 (External AI Gateway)',
      title_en: 'External AI Gateway & Independent Target (P2-2)',
      scope_zh: '独立 External Agent Registry、Vault 密钥隔离、SSRF 阻断、工具白名单、原子预算与 HMAC 回调',
      scope_en: 'External Agent Registry, Secret Vault, SSRF block, tool allowlist, atomic budget & signed callbacks',
      status: 'TESTED',
      evidence_zh: 'API 与领域安全测试通过，Chat 执行环境选择器与控制台 UI 联动完成',
      evidence_en: 'API & security tests passed; Chat execution selector & Gateway UI wired',
    },
    {
      id: 'P3-1',
      title_zh: 'Workflow DAG 引擎与拓扑校验 (DAG Engine)',
      title_en: 'Workflow DAG Engine & Topological Validation (P3-1)',
      scope_zh: 'Kahn 算法拓扑排序、环检测、悬挂边校验、节点状态持久化',
      scope_en: "Kahn's topological sorting algorithm, cycle detection, dangling edge validation, node state persistence",
      status: 'VERIFIED',
      evidence_zh: 'DAGValidator 单元测试与 Studio 可视化画布通过',
      evidence_en: "DAGValidator unit tests passed and interactive Canvas pipeline rendered with topological layers",
    },
    {
      id: 'P4-2',
      title_zh: '审批中介与参数哈希绑定 (Plan-Hash Bound Gate)',
      title_en: 'Approval Gate & Cryptographic Plan-Hash Binding (P4-2)',
      scope_zh: '高危操作策略拦截、SHA-256 计划参数哈希绑定、防参数篡改验签',
      scope_en: 'High-risk tool interception, cryptographic SHA-256 parameter plan hash binding, anti-tampering verification',
      status: 'VERIFIED',
      evidence_zh: '修改 Replicas 导致计划哈希失配单测与界面模拟验证通过',
      evidence_en: 'Tampering simulation tests pass: altering replicas recalculates hash and halts execution',
    },
    {
      id: 'P5-1',
      title_zh: 'MCP 协议栈与沙箱隔离 (MCP Client/Server)',
      title_en: 'MCP Protocol Stack & Process Isolation (P5-1)',
      scope_zh: 'FakeMCPServer 工具发现与只读调用、路径穿透攻击防御 (Path Traversal)',
      scope_en: 'FakeMCPServer tool discovery, read-only safe calls, strict path traversal defense (/../ blocked)',
      status: 'VERIFIED',
      evidence_zh: 'FakeMCPServer 工具列表发现及沙箱安全测试通过',
      evidence_en: 'Tool listing endpoint and path containment verified in sandbox security tests',
    },
    {
      id: 'P6-P8',
      title_zh: 'Metal3 + Target OS Image Factory + KubeVirt CDI 持久化 VM (Simulation Baseline)',
      title_en: 'Metal3 + Target OS Image Factory + KubeVirt CDI Persistent VM (Simulation Baseline)',
      scope_zh: 'eph-node 引导、Ubuntu 24.04/openSUSE 15.6 双 Profile OS 工厂、CDI PVC + NoCloud 独立注入、Postflight 验收与镜像升级回滚',
      scope_en: 'eph-node bootstrap, Ubuntu 24.04/openSUSE 15.6 dual-profile OS factory, CDI PVC + NoCloud injection, Postflight verification & rollback',
      status: 'IMPLEMENTED',
      evidence_zh: 'OS 工厂构建/SBOM/回滚、NoCloud 隔离校验与 KubeVirt CDI Postflight 单测及浏览器交互闭环通过；物理/KVM 实验室待联调 (BLOCKED)',
      evidence_en: 'OS factory build/SBOM/rollback, NoCloud isolation, and KubeVirt CDI Postflight unit & E2E tests pass; physical/KVM lab remains BLOCKED',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="p-6 rounded-2xl bg-gradient-to-r from-[#3F6388] via-[#4C739B] to-[#365779] border border-[#365779] text-white flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-mono text-white bg-white/15 border border-white/25 px-2 py-0.5 rounded flex items-center gap-1.5">
              <Sparkles className="w-3 h-3" />
              AI-Agent-Stack Architecture V2.0
            </span>
            <span className="text-xs text-white/50">|</span>
            <span className="text-xs text-slate-100 font-mono">docs/architecture-v2.md</span>
          </div>
          <h1 className="text-xl font-bold text-white tracking-tight">
            {t.docsTitle}
          </h1>
          <p className="text-xs text-slate-100/90 mt-1 max-w-2xl">
            {t.docsSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setActiveTab('v2spec')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              activeTab === 'v2spec' ? 'bg-[#00A971] text-white' : 'bg-white/15 text-slate-100 hover:bg-white/25'
            }`}
          >
            {language === 'zh' ? 'V2.0 规范与差距矩阵' : 'V2.0 Spec & Gap Matrix'}
          </button>
          <button
            onClick={() => setActiveTab('matrix')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              activeTab === 'matrix' ? 'bg-[#00A971] text-white' : 'bg-white/15 text-slate-100 hover:bg-white/25'
            }`}
          >
            {t.btnTabMatrix}
          </button>
          <button
            onClick={() => setActiveTab('adr')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              activeTab === 'adr' ? 'bg-[#00A971] text-white' : 'bg-white/15 text-slate-100 hover:bg-white/25'
            }`}
          >
            {t.btnTabADR}
          </button>
          <button
            onClick={() => setActiveTab('threat')}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
              activeTab === 'threat' ? 'bg-[#00A971] text-white' : 'bg-white/15 text-slate-100 hover:bg-white/25'
            }`}
          >
            {t.btnTabThreat}
          </button>
        </div>
      </div>

      {/* Tab: V2.0 Spec & Honest Gap Matrix */}
      {activeTab === 'v2spec' && (
        <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {language === 'zh'
                  ? 'AI-Agent-Stack V2.0 完整架构规范与真实实现状态矩阵'
                  : 'AI-Agent-Stack V2.0 Architecture Spec & Implementation Status Matrix'}
              </h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {language === 'zh'
                  ? '后端路线：Rust + PostgreSQL + Redis；当前联调运行态控制面：strictly-typed 服务层；严格区分已验证与待开发。'
                  : 'Target backend: Rust + PostgreSQL + Redis; active control plane uses strictly-typed services with verified vs. pending statuses.'}
              </p>
            </div>
            <span className="text-[11px] font-mono text-[#00875A]">
              {language === 'zh' ? 'main 分支演进 · 零虚标' : 'Branch Evolution · Verified Statuses'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {v2Modules.map((item) => (
              <div key={item.module} className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">{item.module}</span>
                  <span
                    className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold border ${
                      item.status === 'VERIFIED' || item.status === 'TESTED'
                        ? 'bg-emerald-50 text-[#00875A] border-emerald-200'
                        : item.status === 'IMPLEMENTED'
                        ? 'bg-sky-50 text-sky-700 border-sky-200'
                        : 'bg-amber-50 text-amber-700 border-amber-200'
                    }`}
                  >
                    {item.status}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">{item.details}</p>
                <div className="text-[11px] text-slate-500 border-t border-slate-200 pt-1.5">
                  <span className="text-amber-700 font-medium">{language === 'zh' ? '后续演进差距：' : 'Roadmap Gap: '}</span>
                  {item.gap}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab: Matrix */}
      {activeTab === 'matrix' && (
        <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-2xs space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h2 className="text-sm font-semibold text-slate-900">{t.dodTitle}</h2>
            <span className="text-[11px] font-mono text-[#00875A]">
              {language === 'zh' ? '严格按真实测试与运行环境标定状态' : 'Statuses calibrated against real runtime evidence'}
            </span>
          </div>

          <div className="space-y-3">
            {roadmapPhases.map((phase) => (
              <div
                key={phase.id}
                className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-2 hover:border-slate-300 transition"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-[#3B5F82] bg-white px-2 py-0.5 rounded border border-slate-200 text-[11px]">
                      {phase.id}
                    </span>
                    <span className="font-bold text-slate-900 text-sm">
                      {language === 'zh' ? phase.title_zh : phase.title_en}
                    </span>
                  </div>
                  <span
                    className={`self-start sm:self-center text-[10px] font-mono px-2 py-0.5 rounded font-bold ${
                      phase.status === 'VERIFIED'
                        ? 'bg-emerald-50 text-[#00875A] border border-emerald-200'
                        : 'bg-amber-50 text-amber-700 border border-amber-200'
                    }`}
                  >
                    {phase.status}
                  </span>
                </div>

                <div className="text-slate-600 leading-relaxed text-[11px]">
                  {language === 'zh' ? phase.scope_zh : phase.scope_en}
                </div>
                <div className="p-2.5 rounded bg-white border border-slate-200 text-slate-700 font-mono text-[10px] flex items-center gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#00A971] flex-shrink-0" />
                  <span>
                    {t.dodEvidence} {language === 'zh' ? phase.evidence_zh : phase.evidence_en}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab: ADR */}
      {activeTab === 'adr' && (
        <div className="p-6 rounded-xl bg-white border border-slate-200 shadow-2xs text-xs text-slate-700 space-y-4">
          <div className="border-b border-slate-200 pb-3">
            <h2 className="text-base font-bold text-slate-900">
              {language === 'zh'
                ? 'ADR-0001: 全栈架构设计与不可变运行契约'
                : 'ADR-0001: Full-Stack Architecture Design & Immutable Runtime Contracts'}
            </h2>
            <p className="text-xs text-slate-500 mt-1">Status: Accepted | Author: Core Architecture Team</p>
          </div>

          <div className="space-y-4 leading-relaxed">
            <div>
              <h3 className="font-semibold text-slate-900 mb-1">
                {language === 'zh' ? '1. 背景与目标' : '1. Context & Objectives'}
              </h3>
              <p className="text-slate-600">
                {language === 'zh'
                  ? '为《AI Agent Studio》构建具备高保真图形交互界面与严格服务端零信任治理的运行时。满足“模型输出与外部工具输入均为不可信数据”、“运行锁定不可变版本快照”、“高风险写操作绑定 SHA-256 计划哈希”三大不变量。'
                  : 'Build a production-grade runtime for AI Agent Studio with high-fidelity visual UI and strict server-side zero-trust governance. Enforces three core invariants: all model outputs and tool responses are untrusted; runs strictly freeze immutable version snapshots; high-risk write operations bind cryptographic SHA-256 plan hashes.'}
              </p>
            </div>

            <div>
              <h3 className="font-semibold text-slate-900 mb-1">
                {language === 'zh' ? '2. 技术栈决议' : '2. Technology Stack Decisions'}
              </h3>
              <p className="text-slate-600">
                {language === 'zh'
                  ? '前端采用 React 19 + Vite + Tailwind CSS；控制面与运行引擎采用模块化控制平面提供一体化体验，并配备轻量级单元验证。'
                  : 'Frontend is built on React 19 + Vite + Tailwind CSS. The control plane and execution engine provide an integrated multi-tenant runtime with automated unit verification.'}
              </p>
            </div>

            <div>
              <h3 className="font-semibold text-slate-900 mb-1">
                {language === 'zh' ? '3. 隔离与安全策略' : '3. Isolation & Security Policy'}
              </h3>
              <p className="text-slate-600">
                {language === 'zh'
                  ? '开发与测试态全面依赖沙箱安全边界与模拟适配器，杜绝开发测试期间产生外部高额账单或误操作外部集群。'
                  : 'Development and testing strictly rely on sandboxed simulation boundaries, eliminating unintentional cloud billing or unauthorized external cluster side-effects.'}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Tab: Threat Model */}
      {activeTab === 'threat' && (
        <div className="p-6 rounded-xl bg-white border border-slate-200 shadow-2xs text-xs text-slate-700 space-y-4">
          <div className="border-b border-slate-200 pb-3">
            <h2 className="text-base font-bold text-slate-900">
              {language === 'zh'
                ? 'STRIDE 威胁模型与安全边界防御'
                : 'STRIDE Threat Model & Security Perimeter Defense'}
            </h2>
            <p className="text-xs text-slate-500 mt-1">Zero-Trust Security Matrix (docs/threat-model.md)</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="font-bold text-rose-700 font-mono">
                {language === 'zh' ? 'Spoofing (假冒身份)' : 'Spoofing'}
              </div>
              <p className="text-slate-600 mt-1 text-[11px] leading-relaxed">
                {language === 'zh'
                  ? '服务端由 Authorization 上下文判定权威 Principal，完全忽视客户端直接提交的未经验证的 tenant_id。'
                  : 'The server strictly determines authoritative Principal via Authorization header context, entirely disregarding client-supplied tenant_id query parameters.'}
              </p>
            </div>
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="font-bold text-amber-700 font-mono">
                {language === 'zh' ? 'Tampering (数据篡改)' : 'Tampering'}
              </div>
              <p className="text-slate-600 mt-1 text-[11px] leading-relaxed">
                {language === 'zh'
                  ? '发布应用生成不可变快照；高危工具调用参数强行绑定 SHA-256 计划哈希，执行前二次校验。'
                  : 'Publishing freezes an immutable snapshot hash; high-risk tool arguments cryptographically bind to a SHA-256 plan hash, re-verified immediately prior to side-effect execution.'}
              </p>
            </div>
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="font-bold text-[#3B5F82] font-mono">
                {language === 'zh' ? 'Information Disclosure (信息泄露)' : 'Information Disclosure'}
              </div>
              <p className="text-slate-600 mt-1 text-[11px] leading-relaxed">
                {language === 'zh'
                  ? 'DataSanitizer 递归脱敏所有 Trace、Prompt、Error 和审计事件，消除密码与 Token 暴露隐患。'
                  : 'DataSanitizer recursively scrubs all traces, prompts, errors, and audit events, preventing plain-text tokens or credentials from ever being persisted.'}
              </p>
            </div>
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="font-bold text-[#00875A] font-mono">
                {language === 'zh' ? 'Elevation of Privilege (越权提权)' : 'Elevation of Privilege'}
              </div>
              <p className="text-slate-600 mt-1 text-[11px] leading-relaxed">
                {language === 'zh'
                  ? '四方权限交集公式：有效权限 = Principal Grants ∩ Agent 白名单 ∩ 工具权限 ∩ 策略引擎。'
                  : 'Four-way permission intersection: Effective Grants = Principal Grants ∩ Agent Whitelist ∩ Tool Permissions ∩ Active Policy. Zero automatic privilege escalation.'}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
