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
import { BackendConsoleView } from './BackendConsoleView';
import { AuditView } from './AuditView';
import { DocsAndMatrixView } from './DocsAndMatrixView';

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
  onRunAgent: (id: string, inputQuery: string) => Promise<any>;
  onCreateAgent: (name: string, description: string) => Promise<void>;
  onValidateDAG: (wfId: string) => Promise<any>;
  onPublishWorkflow: (wfId: string) => Promise<void>;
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
  onRunAgent,
  onCreateAgent,
  onValidateDAG,
  onPublishWorkflow,
  onRunWorkflow,
  onDecideApproval,
  onInviteMember,
  onRevokeMember,
}) => {
  const subtabs = [
    { id: 'dashboard', label: '工作台总览' },
    { id: 'agents', label: '智能体编排' },
    { id: 'workflows', label: '工作流 DAG' },
    { id: 'metal3', label: 'Metal3 裸金属与 EPH' },
    { id: 'approvals', label: '治理与审批' },
    { id: 'org', label: '组织与权限' },
    { id: 'backend', label: '后端架构 & API' },
    { id: 'audits', label: '审计追踪' },
    { id: 'matrix', label: 'ADR 与验证矩阵' },
  ];

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#F5F7FA]">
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
                  ? 'bg-[#00A971] text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Workspace Content */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-8 py-6 bg-[#F5F7FA]">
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
              onUpdateAgent={onUpdateAgent}
              onPublishAgent={onPublishAgent}
              onRunAgent={onRunAgent}
              onCreateAgent={onCreateAgent}
              latestRun={latestRun}
            />
          )}

          {activeSubtab === 'workflows' && (
            <WorkflowStudioView
              workflows={workflows}
              tools={tools}
              models={models}
              onValidateDAG={onValidateDAG}
              onPublishWorkflow={onPublishWorkflow}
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

          {activeSubtab === 'metal3' && <Metal3FleetView currentPrincipal={currentPrincipal} />}

          {activeSubtab === 'backend' && (
            <BackendConsoleView
              currentPrincipal={currentPrincipal}
              onRefresh={async () => {
                await onRefresh();
              }}
            />
          )}

          {activeSubtab === 'audits' && <AuditView audits={audits} />}

          {activeSubtab === 'matrix' && <DocsAndMatrixView />}
        </div>
      </div>
    </div>
  );
};
