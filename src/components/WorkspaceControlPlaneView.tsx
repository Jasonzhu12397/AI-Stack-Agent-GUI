import React from 'react';
import {
  Principal,
  TenantInfo,
  ProjectInfo,
  UserMember,
  UserRole,
  ModelConfig,
  ToolDefinition,
  AgentDefinition,
  WorkflowDefinition,
  Run,
  ApprovalRecord,
  AuditEvent,
} from '../contracts/types';
import { DashboardView } from './DashboardView';
import { AgentStudioView } from './AgentStudioView';
import { WorkflowStudioView } from './WorkflowStudioView';
import { GovernanceView } from './GovernanceView';
import { OrgMembersView } from './OrgMembersView';
import { Metal3FleetView } from './Metal3FleetView';
import { NetworkFabricCenterView } from './NetworkFabricCenterView';
import { BackendConsoleView } from './BackendConsoleView';
import { AuditView } from './AuditView';
import { DocsAndMatrixView } from './DocsAndMatrixView';
import { QuantumAgentView } from './QuantumAgentView';
import { useLanguage } from '../context/LanguageContext';

interface WorkspaceControlPlaneViewProps {
  activeSubtab: string;
  onSelectSubtab: (tab: string) => void;
  metrics: any;
  runs: Run[];
  health: any;
  currentPrincipal: Principal | null;
  tenants: TenantInfo[];
  projects: ProjectInfo[];
  members: UserMember[];
  models: ModelConfig[];
  tools: ToolDefinition[];
  agents: AgentDefinition[];
  workflows: WorkflowDefinition[];
  approvals: ApprovalRecord[];
  audits: AuditEvent[];
  latestRun: Run | null;
  loadingRun: boolean;
  onRefresh: () => Promise<void> | void;
  onTriggerQuickRun: (q?: string) => void;
  onUpdateAgent: (id: string, draft: any) => Promise<void>;
  onPublishAgent: (id: string) => Promise<void>;
  onRollbackAgent?: (id: string, version: string) => Promise<void>;
  onRunAgent: (id: string, inputQuery: string) => Promise<any>;
  onCreateAgent: (name: string, description: string) => Promise<AgentDefinition | null>;
  onDeleteAgent?: (id: string) => Promise<void>;
  onListAgentMemory?: (id: string) => Promise<any[]>;
  onCreateAgentMemory?: (id: string, payload: { kind: string; content: string; tags?: string[]; importance?: number }) => Promise<any>;
  onDeleteAgentMemory?: (id: string, memoryId: string) => Promise<void>;
  onConsolidateAgentMemory?: (id: string) => Promise<any>;
  onRunAgentEvaluation?: (id: string, cases: any[]) => Promise<any>;
  onLoadAgentEvaluations?: (id: string) => Promise<any[]>;
  onRunAgentTeam?: (id: string, goal: string, assignments: any[]) => Promise<any>;
  onCreateWorkflow?: (payload: { name: string; description?: string; nodes: any[]; edges: any[] }) => Promise<{ data: WorkflowDefinition; validation: any } | null>;
  onUpdateWorkflow?: (id: string, payload: { name?: string; description?: string; nodes: any[]; edges: any[] }) => Promise<{ data: WorkflowDefinition; validation: any } | null>;
  onDeleteWorkflow?: (id: string) => Promise<void>;
  onValidateDAG: (wfId: string) => Promise<any>;
  onPublishWorkflow: (wfId: string) => Promise<void>;
  onRollbackWorkflow?: (wfId: string, version: string) => Promise<void>;
  onRunWorkflow: (wfId: string, params?: Record<string, any>) => Promise<any>;
  onDecideApproval: (id: string, decision: 'APPROVE' | 'REJECT', reason?: string) => Promise<void>;
  onInviteMember: (data: { name: string; email: string; role: UserRole; project_ids: string[] }) => Promise<void>;
  onRevokeMember: (userId: string) => Promise<void>;
}

export const WorkspaceControlPlaneView: React.FC<WorkspaceControlPlaneViewProps> = ({
  activeSubtab,
  onSelectSubtab,
  metrics,
  runs,
  health,
  currentPrincipal,
  tenants,
  projects,
  members,
  models,
  tools,
  agents,
  workflows,
  approvals,
  audits,
  latestRun,
  loadingRun,
  onRefresh,
  onTriggerQuickRun,
  onUpdateAgent,
  onPublishAgent,
  onRollbackAgent,
  onRunAgent,
  onCreateAgent,
  onDeleteAgent,
  onListAgentMemory,
  onCreateAgentMemory,
  onDeleteAgentMemory,
  onConsolidateAgentMemory,
  onRunAgentEvaluation,
  onLoadAgentEvaluations,
  onRunAgentTeam,
  onCreateWorkflow,
  onUpdateWorkflow,
  onDeleteWorkflow,
  onValidateDAG,
  onPublishWorkflow,
  onRollbackWorkflow,
  onRunWorkflow,
  onDecideApproval,
  onInviteMember,
  onRevokeMember,
}) => {
  const { language } = useLanguage();
  const isZh = language === 'zh';

  const subtabs = [
    { id: 'dashboard', label: isZh ? '工作台总览' : 'Overview' },
    { id: 'agents', label: isZh ? '智能体编排' : 'Agent Factory' },
    { id: 'workflows', label: isZh ? '工作流 DAG' : 'Workflow DAG' },
    { id: 'metal3', label: isZh ? 'Metal3 裸金属与 EPH' : 'Metal3 BareMetal & EPH' },
    { id: 'fabric', label: isZh ? '网络 Fabric 管理中心' : 'Network Fabric Center' },
    { id: 'metal3-images', label: isZh ? '镜像中心 (K8s·Pod·VM)' : 'Image Center (K8s·Pod·VM)' },
    { id: 'quantum', label: isZh ? '量子计算 AI Agent' : 'Quantum AI Agent' },
    { id: 'approvals', label: isZh ? '治理与审批' : 'Governance & Approvals' },
    { id: 'org', label: isZh ? '组织与权限' : 'Org & RBAC' },
    { id: 'backend', label: isZh ? '后端架构 & API' : 'Backend & API' },
    { id: 'audits', label: isZh ? '审计追踪' : 'Audit Trail' },
    { id: 'matrix', label: isZh ? 'ADR 与验证矩阵' : 'ADR & Matrix' },
  ];

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#F8FAFC]">
      {/* Sub-navigation bar */}
      <div className="shrink-0 border-b border-slate-200 bg-white px-4 sm:px-6">
        <div className="flex items-center gap-1.5 overflow-x-auto py-2.5 scrollbar-none">
          {subtabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectSubtab(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                activeSubtab === tab.id
                  ? 'bg-[#2563EB] text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Workspace Content */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-8 py-6 bg-[#F8FAFC]">
        <div className="max-w-7xl mx-auto">
          {activeSubtab === 'dashboard' && (
            <DashboardView
              metrics={metrics}
              runs={runs}
              health={health}
              currentPrincipal={currentPrincipal}
              onNavigate={onSelectSubtab}
              onTriggerRun={onTriggerQuickRun}
              onRefresh={onRefresh}
              loadingRun={loadingRun}
            />
          )}

          {activeSubtab === 'agents' && (
            <AgentStudioView
              agents={agents}
              tools={tools}
              models={models}
              runs={runs}
              onUpdateAgent={onUpdateAgent}
              onPublishAgent={onPublishAgent}
              onRollbackAgent={onRollbackAgent}
              onRunAgent={onRunAgent}
              onCreateAgent={onCreateAgent}
              onDeleteAgent={onDeleteAgent}
              onListAgentMemory={onListAgentMemory}
              onCreateAgentMemory={onCreateAgentMemory}
              onDeleteAgentMemory={onDeleteAgentMemory}
              onConsolidateAgentMemory={onConsolidateAgentMemory}
              onRunAgentEvaluation={onRunAgentEvaluation}
              onLoadAgentEvaluations={onLoadAgentEvaluations}
              onRunAgentTeam={onRunAgentTeam}
              latestRun={latestRun}
            />
          )}

          {activeSubtab === 'workflows' && (
            <WorkflowStudioView
              workflows={workflows}
              tools={tools}
              models={models}
              runs={runs}
              onCreateWorkflow={onCreateWorkflow}
              onUpdateWorkflow={onUpdateWorkflow}
              onDeleteWorkflow={onDeleteWorkflow}
              onValidateDAG={onValidateDAG}
              onPublishWorkflow={onPublishWorkflow}
              onRollbackWorkflow={onRollbackWorkflow}
              onRunWorkflow={onRunWorkflow}
              onTriggerRun={onTriggerQuickRun}
              onRefreshWorkflows={onRefresh}
            />
          )}

          {activeSubtab === 'approvals' && (
            <GovernanceView
              approvals={approvals}
              currentPrincipal={currentPrincipal}
              onDecideApproval={onDecideApproval}
              onRefresh={onRefresh}
            />
          )}

          {activeSubtab === 'org' && (
            <OrgMembersView
              members={members}
              currentPrincipal={currentPrincipal}
              tenants={tenants}
              projects={projects}
              onInviteMember={onInviteMember}
              onRevokeMember={onRevokeMember}
              onRefresh={onRefresh}
            />
          )}

          {(activeSubtab === 'metal3' || activeSubtab === 'metal3-images') && (
            <Metal3FleetView
              currentPrincipal={currentPrincipal}
              requestedSubTab={activeSubtab === 'metal3-images' ? 'images' : 'dashboard'}
              standaloneImageCenter={activeSubtab === 'metal3-images'}
              onNavigateWorkspaceTab={onSelectSubtab}
            />
          )}

          {activeSubtab === 'fabric' && <NetworkFabricCenterView />}

          {activeSubtab === 'backend' && (
            <BackendConsoleView
              currentPrincipal={currentPrincipal}
              onRefresh={async () => {
                await onRefresh();
              }}
            />
          )}

          {activeSubtab === 'quantum' && <QuantumAgentView />}

          {activeSubtab === 'audits' && <AuditView audits={audits} />}

          {activeSubtab === 'matrix' && <DocsAndMatrixView />}
        </div>
      </div>
    </div>
  );
};
