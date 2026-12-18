import { ToolCall, ToolDefinition, ToolResult } from '../contracts/types';
import { DataSanitizer } from './sanitizer';
import { QUANTUM_PRESETS, simulateQuantumCircuit, QuantumGateType } from './quantumAgent';

/**
 * Single execution path for tool calls. It never reports SUCCESS for an
 * operation that was not actually performed.
 *
 * - deterministic built-ins (calculator, quantum simulator) execute real logic
 * - tools that declare an HTTP endpoint are called for real
 * - simulation-only adapters (cloud deploy, database query, notification)
 *   return ERROR/SIMULATION_ONLY instead of pretending to succeed
 */
export class ToolRuntime {
  public static async execute(call: ToolCall, definition: ToolDefinition): Promise<ToolResult> {
    const startedAt = Date.now();
    const required = definition.input_schema?.required || [];
    for (const field of required) {
      if (call.args?.[field] === undefined || call.args?.[field] === null || call.args?.[field] === '') {
        return this.error(call, `Tool argument validation failed: missing required argument '${field}'.`, startedAt);
      }
    }

    try {
      switch (call.tool_id) {
        case 'fake_calculator':
          return this.ok(call, this.calculate(call.args), startedAt);
        case 'quantum_circuit_simulate':
          return this.ok(call, this.quantum(call.args), startedAt);
        case 'fake_db_query':
        case 'fake_cloud_deploy':
        case 'fake_send_notification':
          return this.error(
            call,
            `SIMULATION_ONLY: '${call.tool_id}' is a demo adapter and has no real backend; it must not be reported as executed.`,
            startedAt,
          );
      }

      const endpoint = (definition as any).endpoint || (definition as any).http_endpoint;
      if (typeof endpoint === 'string' && /^https?:\/\//.test(endpoint)) {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tool_id: call.tool_id, args: call.args }),
          signal: AbortSignal.timeout(Math.max(1000, definition.timeout_ms || 10000)),
        });
        const text = await res.text();
        if (!res.ok) return this.error(call, `Tool endpoint returned HTTP ${res.status}: ${text.slice(0, 200)}`, startedAt);
        return this.ok(call, text ? JSON.parse(text) : {}, startedAt);
      }

      return this.error(
        call,
        `TOOL_NOT_EXECUTABLE: '${call.tool_id}' has no registered executor, endpoint or MCP binding.`,
        startedAt,
      );
    } catch (error: any) {
      return this.error(call, error?.message || String(error), startedAt);
    }
  }

  private static calculate(args: Record<string, any>) {
    const a = Number(args.a);
    const b = Number(args.b);
    if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error('Calculator arguments must be finite numbers.');
    const operation = String(args.operation || 'add');
    let result: number;
    if (operation === 'add') result = a + b;
    else if (operation === 'multiply') result = a * b;
    else if (operation === 'divide') {
      if (b === 0) throw new Error('Division by zero');
      result = a / b;
    } else if (operation === 'subtract') result = a - b;
    else throw new Error(`Unsupported operation '${operation}'.`);
    return { result, operation, a, b };
  }

  private static quantum(args: Record<string, any>) {
    const preset = QUANTUM_PRESETS.find((item) => item.id === String(args.preset_id || 'bell')) || QUANTUM_PRESETS[0];
    const gates = Array.isArray(args.gates) && args.gates.length
      ? args.gates.map((gate: any, index: number) => ({
          id: `qg_${index + 1}`,
          gate: String(gate.gate || 'H').toUpperCase() as QuantumGateType,
          targets: Array.isArray(gate.targets) ? gate.targets.map(Number) : [0],
          controls: Array.isArray(gate.controls) ? gate.controls.map(Number) : undefined,
          theta: gate.theta !== undefined ? Number(gate.theta) : undefined,
        }))
      : preset.gates;
    return simulateQuantumCircuit({
      name: String(args.circuit_name || preset.name),
      description: preset.description,
      description_zh: preset.description_zh,
      num_qubits: args.num_qubits !== undefined ? Number(args.num_qubits) : preset.num_qubits,
      gates,
      preset_id: preset.id,
    }, { shots: Number(args.shots || 1024), noise_depolarizing: Number(args.noise_depolarizing || 0) });
  }

  private static ok(call: ToolCall, output: any, startedAt: number): ToolResult {
    return {
      status: 'SUCCESS',
      validated_output: output,
      elapsed_ms: Date.now() - startedAt,
      trace_id: call.trace_id,
    };
  }

  private static error(call: ToolCall, message: string, startedAt: number): ToolResult {
    return {
      status: 'ERROR',
      sanitized_error: DataSanitizer.sanitizeString(message),
      elapsed_ms: Date.now() - startedAt,
      trace_id: call.trace_id,
    };
  }
}
