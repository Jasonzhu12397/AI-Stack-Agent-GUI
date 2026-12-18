/**
 * Generic Agent execution loop.
 *
 * The loop is deliberately model-agnostic: the caller supplies a `decide`
 * function that proposes the next action from the current observation
 * history, and an `executeTool` function that performs the action through the
 * governed ToolRuntime. This keeps policy checks, approvals and sandbox
 * boundaries outside the loop while the loop owns:
 *  - step limits and budget checks
 *  - tool selection / observation history
 *  - failure reflection (the next decision sees the error)
 *  - completion adjudication (a failed last action cannot be reported finished)
 */

export interface AgentLoopDecision {
  action: 'tool' | 'finish';
  thought?: string;
  tool_id?: string;
  arguments?: Record<string, any>;
  summary?: string;
}

export interface AgentLoopObservation {
  step: number;
  tool_id: string;
  status: 'SUCCESS' | 'ERROR' | 'WAITING_APPROVAL';
  arguments: Record<string, any>;
  output?: any;
  error?: string;
  duration_ms: number;
  approval_id?: string;
  policy_decision?: any;
}

export interface AgentLoopState {
  goal: string;
  observations: AgentLoopObservation[];
  last_error?: string;
  steps_used: number;
  max_steps: number;
}

export interface AgentToolExecution {
  status: 'SUCCESS' | 'ERROR' | 'WAITING_APPROVAL';
  output?: any;
  error?: string;
  duration_ms: number;
  approval_id?: string;
  policy_decision?: any;
}

export interface AgentLoopResult {
  status: 'SUCCEEDED' | 'FAILED' | 'WAITING_APPROVAL' | 'STEP_LIMIT_EXCEEDED';
  observations: AgentLoopObservation[];
  final_summary?: string;
  error?: string;
}

export class AgentLoopError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'AgentLoopError';
  }
}

export async function runAutonomousAgentLoop(input: {
  goal: string;
  maxSteps: number;
  decide: (state: AgentLoopState) => Promise<AgentLoopDecision>;
  executeTool: (toolId: string, args: Record<string, any>, step: number) => Promise<AgentToolExecution>;
  /** Optional judge; returning false turns a "finish" into a failure. */
  verifyCompletion?: (state: AgentLoopState, decision: AgentLoopDecision) => Promise<boolean>;
  /** Optional reflection prompt after a failed observation. */
  reflect?: (state: AgentLoopState, observation: AgentLoopObservation) => Promise<void>;
}): Promise<AgentLoopResult> {
  const maxSteps = Math.max(1, Math.min(input.maxSteps || 1, 25));
  const observations: AgentLoopObservation[] = [];
  let finalSummary: string | undefined;

  for (let step = 1; step <= maxSteps; step++) {
    const state: AgentLoopState = {
      goal: input.goal,
      observations: [...observations],
      last_error: observations.length > 0 && observations[observations.length - 1].status !== 'SUCCESS'
        ? observations[observations.length - 1].error
        : undefined,
      steps_used: step - 1,
      max_steps: maxSteps,
    };

    let decision: AgentLoopDecision;
    try {
      decision = await input.decide(state);
    } catch (err: any) {
      return {
        status: 'FAILED',
        observations,
        error: `PLANNER_ERROR: ${String(err?.message || err)}`,
      };
    }

    if (decision.action === 'finish') {
      // A failed action followed by an unconditional finish is not completion.
      if (state.last_error) {
        return {
          status: 'FAILED',
          observations,
          error: `COMPLETION_REJECTED: last action failed (${state.last_error})`,
        };
      }
      if (input.verifyCompletion && !(await input.verifyCompletion(state, decision))) {
        return {
          status: 'FAILED',
          observations,
          error: 'COMPLETION_REJECTED: verifier did not accept the result',
        };
      }
      return {
        status: 'SUCCEEDED',
        observations,
        final_summary: decision.summary || 'Agent loop completed.',
      };
    }

    const toolId = String(decision.tool_id || '').trim();
    if (!toolId) {
      return {
        status: 'FAILED',
        observations,
        error: 'PLANNER_ERROR: tool action is missing tool_id',
      };
    }

    const args = decision.arguments && typeof decision.arguments === 'object' ? decision.arguments : {};
    const execution = await input.executeTool(toolId, args, step);
    const observation: AgentLoopObservation = {
      step,
      tool_id: toolId,
      status: execution.status,
      arguments: args,
      output: execution.output,
      error: execution.error,
      duration_ms: execution.duration_ms,
      approval_id: execution.approval_id,
      policy_decision: execution.policy_decision,
    };
    observations.push(observation);

    if (execution.status === 'WAITING_APPROVAL') {
      return {
        status: 'WAITING_APPROVAL',
        observations,
        final_summary: `Tool '${toolId}' is waiting for approval (${execution.approval_id || 'unknown'}).`,
      };
    }

    if (execution.status === 'ERROR') {
      if (input.reflect) {
        try {
          await input.reflect({ ...state, observations: [...observations] }, observation);
        } catch {
          // Reflection failure must not hide the original tool error.
        }
      }
      if (step === maxSteps) {
        return {
          status: 'STEP_LIMIT_EXCEEDED',
          observations,
          error: `Tool '${toolId}' failed and the step limit ${maxSteps} was reached: ${execution.error || 'unknown error'}`,
        };
      }
    }
  }

  return {
    status: 'STEP_LIMIT_EXCEEDED',
    observations,
    final_summary: finalSummary,
    error: `Agent did not finish within ${maxSteps} steps.`,
  };
}
