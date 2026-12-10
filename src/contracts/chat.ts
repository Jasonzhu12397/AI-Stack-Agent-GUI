export type ConversationMode = 'chat' | 'task';

export type SSEEventType =
  | 'message.started'
  | 'message.delta'
  | 'message.completed'
  | 'message.failed'
  | 'tool.started'
  | 'tool.progress'
  | 'tool.completed'
  | 'agent.plan'
  | 'agent.step.updated'
  | 'run.completed'
  | 'run.cancelled';

export interface SSEEventEnvelope {
  sequence: number;
  event: SSEEventType;
  conversation_id: string;
  message_id: string;
  run_id?: string;
  timestamp: string;
  data: Record<string, any>;
}

export interface UploadedFileRecord {
  file_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  tenant_id: string;
  project_id: string;
  uploaded_by: string;
  uploaded_at: string;
  scan_status: 'CLEAN' | 'BLOCKED';
  content_base64: string;
}

export interface KnowledgeReference {
  collection_id: string;
  document_id: string;
  title: string;
  source_uri: string;
  snippet?: string;
  relevance_score?: number;
}

export interface KnowledgeCollection {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  description: string;
  index_status: 'INDEXED' | 'SYNCING' | 'DEGRADED';
  document_count: number;
  last_synced_at: string;
  acl_roles: string[];
  documents: {
    id: string;
    title: string;
    source_uri: string;
    tags: string[];
    updated_at: string;
    excerpt: string;
  }[];
}

export interface ExecutionTargetInfo {
  id: 'external-ai' | 'cloud-sandbox' | 'eph-bootstrap' | 'target-control-plane' | 'local-desktop';
  name: string;
  name_zh: string;
  kind: 'EXTERNAL_AI' | 'CLOUD' | 'INFRA_BOOTSTRAP' | 'INFRA_TARGET' | 'LOCAL';
  available: boolean;
  status: 'CONNECTED' | 'STANDBY' | 'UNPAIRED' | 'PERMISSION_DENIED';
  description?: string;
  description_zh?: string;
  unavailable_reason?: string;
  unavailable_reason_zh?: string;
  endpoint?: string;
  required_permission?: string;
}

export interface AgentPlanStep {
  step_id: string;
  title: string;
  agent: 'Model Router' | 'External AI' | 'Cloud Control Agent' | 'EPH-Agent' | 'Target-Agent' | 'Workflow Engine' | 'Plugin Runtime';
  status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'WAITING_CONFIRMATION';
  output_summary?: string;
  started_at?: string;
  ended_at?: string;
  duration_ms?: number;
}

export interface ToolCallCard {
  tool_call_id: string;
  tool_id: string;
  tool_name: string;
  purpose: string;
  args_summary: Record<string, any>;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'CONFIRMATION_REQUIRED';
  progress?: number;
  status_text?: string;
  result_summary?: string;
  error_detail?: string;
  elapsed_ms?: number;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  requires_confirmation?: boolean;
  plan_hash?: string;
}

export interface ConfirmationPrompt {
  required: boolean;
  risk_level: 'HIGH' | 'CRITICAL';
  plan_hash: string;
  scope_summary: string;
  impact_summary: string;
  rollback_strategy: string;
  confirmed: boolean;
  confirmed_by?: string;
  confirmed_at?: string;
}

export interface ChatRunDetails {
  run_id: string;
  request_id: string;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'WAITING_CONFIRMATION';
  agent_role: string;
  model_id: string;
  execution_target: string;
  started_at: string;
  completed_at?: string;
  duration_ms?: number;
  context_summary_version: string;
  token_usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    budget_limit: number;
  };
  steps: AgentPlanStep[];
  tool_calls: ToolCallCard[];
  logs: string[];
  artifacts: { name: string; type: string; file_id?: string; summary: string }[];
  confirmation?: ConfirmationPrompt;
  error?: {
    code: string;
    message: string;
    request_id: string;
    retryable: boolean;
  };
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  created_at: string;
  updated_at?: string;
  request_id: string;
  run_id?: string;
  status: 'streaming' | 'completed' | 'failed' | 'cancelled' | 'waiting_confirmation';
  attachments?: {
    file_id: string;
    name: string;
    mime_type: string;
    size_bytes: number;
  }[];
  knowledge_refs?: KnowledgeReference[];
  skills_used?: string[];
  tools_used?: string[];
  project_id?: string;
  execution_target?: string;
  model_id?: string;
  run_details?: ChatRunDetails;
  feedback?: 'up' | 'down' | null;
  error?: {
    code: string;
    message: string;
    request_id: string;
    retryable: boolean;
  };
}

export interface ConversationRecord {
  id: string;
  title: string;
  mode: ConversationMode;
  tenant_id: string;
  project_id: string;
  execution_target: string;
  model_id: string;
  execution_mode: 'auto' | 'fast' | 'balanced' | 'deep';
  archived: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
  active_run_id?: string;
  message_count: number;
  last_message_preview?: string;
  context_budget: {
    max_tokens: number;
    used_tokens: number;
    summary_version: string;
  };
}

export interface ScheduledTaskRecord {
  id: string;
  name: string;
  prompt: string;
  cron: string;
  timezone: string;
  project_id: string;
  tenant_id: string;
  execution_target: string;
  status: 'ACTIVE' | 'PAUSED';
  next_run_at: string;
  last_run_at?: string;
  last_run_status?: 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
  last_run_summary?: string;
  last_conversation_id?: string;
  last_run_id?: string;
  created_by: string;
  created_at: string;
}
