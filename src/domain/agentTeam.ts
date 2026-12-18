/**
 * Agent Team orchestration primitives.
 *
 * A lead agent delegates independent assignments to member agents, runs them
 * concurrently under a fixed concurrency budget, records a shared task state,
 * and only reports overall success when every assignment produced a verified
 * result. Failures are aggregated and handed back to the lead; they are never
 * silently treated as success.
 */

export interface AgentTeamAssignment {
  assignment_id: string;
  agent_id: string;
  role: string;
  task: string;
  arguments?: Record<string, any>;
}

export interface AgentTeamMemberResult {
  assignment_id: string;
  agent_id: string;
  role: string;
  status: 'SUCCEEDED' | 'FAILED';
  output?: any;
  error?: string;
  duration_ms: number;
  tool_id?: string;
  trace?: string[];
}

export interface AgentTeamRunResult {
  status: 'SUCCEEDED' | 'FAILED';
  results: AgentTeamMemberResult[];
  shared_state: Record<string, any>;
  summary: string;
  error?: string;
}

export const MAX_TEAM_CONCURRENCY = 8;

export async function runAgentTeam(input: {
  lead_agent_id: string;
  goal: string;
  assignments: AgentTeamAssignment[];
  concurrency?: number;
  delegate: (assignment: AgentTeamAssignment) => Promise<AgentTeamMemberResult>;
  /** Lead-side synthesis after all member results are available. */
  aggregate?: (
    results: AgentTeamMemberResult[],
    sharedState: Record<string, any>,
  ) => Promise<{ summary: string; ok: boolean }>;
}): Promise<AgentTeamRunResult> {
  if (!input.assignments.length) {
    return {
      status: 'FAILED',
      results: [],
      shared_state: {},
      summary: 'Agent team has no assignments.',
      error: 'NO_ASSIGNMENTS',
    };
  }

  const seen = new Set<string>();
  for (const assignment of input.assignments) {
    if (!assignment.assignment_id || !assignment.agent_id) {
      return {
        status: 'FAILED',
        results: [],
        shared_state: {},
        summary: 'Assignment is missing assignment_id or agent_id.',
        error: 'INVALID_ASSIGNMENT',
      };
    }
    if (seen.has(assignment.assignment_id)) {
      return {
        status: 'FAILED',
        results: [],
        shared_state: {},
        summary: `Duplicate assignment_id '${assignment.assignment_id}'.`,
        error: 'DUPLICATE_ASSIGNMENT',
      };
    }
    seen.add(assignment.assignment_id);
  }

  const concurrency = Math.max(
    1,
    Math.min(input.concurrency || input.assignments.length, MAX_TEAM_CONCURRENCY),
  );
  const results: AgentTeamMemberResult[] = new Array(input.assignments.length);
  let cursor = 0;

  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= input.assignments.length) return;
      const assignment = input.assignments[index];
      try {
        results[index] = await input.delegate(assignment);
      } catch (err: any) {
        results[index] = {
          assignment_id: assignment.assignment_id,
          agent_id: assignment.agent_id,
          role: assignment.role,
          status: 'FAILED',
          error: `DELEGATION_ERROR: ${String(err?.message || err)}`,
          duration_ms: 0,
        };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, input.assignments.length) }, worker));

  const sharedState: Record<string, any> = {
    lead_agent_id: input.lead_agent_id,
    goal: input.goal,
    assignments: input.assignments.map(assignment => ({
      assignment_id: assignment.assignment_id,
      agent_id: assignment.agent_id,
      role: assignment.role,
      task: assignment.task,
    })),
    outputs: Object.fromEntries(
      results.filter(result => result.status === 'SUCCEEDED').map(result => [result.assignment_id, result.output]),
    ),
    failures: results.filter(result => result.status !== 'SUCCEEDED').map(result => ({
      assignment_id: result.assignment_id,
      agent_id: result.agent_id,
      error: result.error || 'unknown failure',
    })),
  };

  const failed = results.filter(result => result.status !== 'SUCCEEDED');
  if (failed.length > 0) {
    return {
      status: 'FAILED',
      results,
      shared_state: sharedState,
      summary: `Agent team failed: ${failed.length}/${results.length} assignments failed.`,
      error: failed.map(result => `${result.assignment_id}: ${result.error || 'failed'}`).join('; '),
    };
  }

  if (input.aggregate) {
    const aggregate = await input.aggregate(results, sharedState);
    return {
      status: aggregate.ok ? 'SUCCEEDED' : 'FAILED',
      results,
      shared_state: { ...sharedState, aggregated_summary: aggregate.summary },
      summary: aggregate.summary,
      error: aggregate.ok ? undefined : 'LEAD_AGGREGATION_REJECTED',
    };
  }

  return {
    status: 'SUCCEEDED',
    results,
    shared_state: sharedState,
    summary: `Agent team completed ${results.length} assignments.`,
  };
}
