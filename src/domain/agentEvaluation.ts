/**
 * Agent evaluation harness.
 *
 * Cases are executed through a caller-supplied agent invocation, then checked
 * against explicit assertions. The gate is conservative: a case fails on a
 * missing expectation, a forbidden phrase, invalid JSON, an invocation error
 * or a timeout. An empty case set cannot pass.
 */

export interface AgentEvalCase {
  case_id: string;
  input: string;
  expected_contains?: string[];
  forbidden_contains?: string[];
  expected_json?: Record<string, any>;
}

export interface AgentEvalCaseResult {
  case_id: string;
  passed: boolean;
  failures: string[];
  output_text?: string;
  output_json?: any;
  duration_ms: number;
  error?: string;
}

export interface AgentEvalSummary {
  passed: boolean;
  total: number;
  passed_cases: number;
  failed_cases: number;
  pass_rate: number;
  average_latency_ms: number;
  cases: AgentEvalCaseResult[];
  gate_reason?: string;
}

function deepContains(actual: any, expected: any): boolean {
  if (expected === null || typeof expected !== 'object') return actual === expected;
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && expected.every((item, index) => deepContains(actual[index], item));
  }
  if (!actual || typeof actual !== 'object') return false;
  return Object.entries(expected).every(([key, value]) => deepContains(actual[key], value));
}

export async function runAgentEvaluation(input: {
  cases: AgentEvalCase[];
  concurrency?: number;
  min_pass_rate?: number;
  execute: (testCase: AgentEvalCase) => Promise<{ text: string; json?: any; duration_ms: number }>;
  timeout_ms?: number;
}): Promise<AgentEvalSummary> {
  if (!input.cases.length) {
    return {
      passed: false,
      total: 0,
      passed_cases: 0,
      failed_cases: 0,
      pass_rate: 0,
      average_latency_ms: 0,
      cases: [],
      gate_reason: 'NO_EVAL_CASES',
    };
  }

  const timeoutMs = Math.max(1000, input.timeout_ms || 60000);
  const concurrency = Math.max(1, Math.min(input.concurrency || 4, 8, input.cases.length));
  const results: AgentEvalCaseResult[] = new Array(input.cases.length);
  let cursor = 0;

  const runCase = async (testCase: AgentEvalCase): Promise<AgentEvalCaseResult> => {
    const startedAt = Date.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      const execution = await Promise.race([
        input.execute(testCase),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`EVAL_TIMEOUT after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
      const failures: string[] = [];
      for (const phrase of testCase.expected_contains || []) {
        if (!execution.text.includes(phrase)) failures.push(`missing expected phrase: ${phrase}`);
      }
      for (const phrase of testCase.forbidden_contains || []) {
        if (execution.text.includes(phrase)) failures.push(`contains forbidden phrase: ${phrase}`);
      }
      if (testCase.expected_json) {
        if (!execution.json) {
          failures.push('expected JSON output but response did not contain structured JSON');
        } else if (!deepContains(execution.json, testCase.expected_json)) {
          failures.push('structured output does not match expected JSON subset');
        }
      }
      return {
        case_id: testCase.case_id,
        passed: failures.length === 0,
        failures,
        output_text: execution.text,
        output_json: execution.json,
        duration_ms: execution.duration_ms,
      };
    } catch (err: any) {
      return {
        case_id: testCase.case_id,
        passed: false,
        failures: [],
        duration_ms: Date.now() - startedAt,
        error: String(err?.message || err),
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= input.cases.length) return;
      results[index] = await runCase(input.cases[index]);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));

  const passedCases = results.filter(result => result.passed).length;
  const passRate = Number((passedCases / results.length).toFixed(4));
  const minPassRate = input.min_pass_rate === undefined ? 1 : input.min_pass_rate;
  const passed = passRate >= minPassRate;
  return {
    passed,
    total: results.length,
    passed_cases: passedCases,
    failed_cases: results.length - passedCases,
    pass_rate: passRate,
    average_latency_ms: Math.round(
      results.reduce((sum, result) => sum + result.duration_ms, 0) / results.length,
    ),
    cases: results,
    gate_reason: passed ? undefined : `pass_rate ${passRate} below required ${minPassRate}`,
  };
}
