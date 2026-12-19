import { ToolCall, ToolDefinition, ToolResult } from '../contracts/types';
import { DataSanitizer } from './sanitizer';
import { QUANTUM_PRESETS, simulateQuantumCircuit, runH2VqeSweep, QuantumGateType } from './quantumAgent';
import { globalPaymentGateway } from './paymentGateway';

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
  public static async execute(
    call: ToolCall,
    definition: ToolDefinition,
    options?: { approval_granted?: boolean },
  ): Promise<ToolResult> {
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
        case 'quantum_vqe_optimize':
          return this.ok(call, this.vqe(call.args), startedAt);
        case 'alipay_refund_trade':
        case 'wechat_pay_refund':
        case 'stripe_refund_payment':
          return this.ok(call, this.refund(call.args, call), startedAt);
        case 'fake_db_query':
        case 'fake_cloud_deploy':
        case 'fake_send_notification':
          return this.error(
            call,
            `SIMULATION_ONLY: '${call.tool_id}' is a demo adapter and has no real backend; it must not be reported as executed.`,
            startedAt,
          );
      }

      const mcpServerId = (definition as any).mcp_server_id;
      if (typeof mcpServerId === 'string' && mcpServerId) {
        const mcpToolName = String((definition as any).mcp_tool_name || call.tool_id);
        const { globalMCPRegistry } = await import('./telemetryAndMcp');
        let response: any;
        try {
          response = await globalMCPRegistry.invokeTool(
            mcpServerId,
            mcpToolName,
            (call.args || {}) as Record<string, any>,
            definition.permissions || [],
            options?.approval_granted === true,
          );
        } catch (err: any) {
          return this.error(call, err?.message || String(err), startedAt);
        }
        if (response.decision === 'REQUIRE_APPROVAL') {
          return this.error(
            call,
            `MCP_APPROVAL_REQUIRED: ${response.message || 'high-risk MCP tool requires approval'}`,
            startedAt,
          );
        }

        return this.ok(call, response.result, startedAt);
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
    const sim = simulateQuantumCircuit({
      name: String(args.circuit_name || preset.name),
      description: preset.description,
      description_zh: preset.description_zh,
      num_qubits: args.num_qubits !== undefined ? Number(args.num_qubits) : preset.num_qubits,
      gates,
      preset_id: preset.id,
    }, { shots: Number(args.shots || 1024), noise_depolarizing: Number(args.noise_depolarizing || 0) });
    return {
      run_id: sim.run_id,
      execution_backend: sim.execution_backend,
      simulation_baseline: true,
      num_qubits: sim.circuit.num_qubits,
      circuit_depth: sim.circuit_depth,
      entanglement_entropy_bits: sim.entanglement_entropy_bits,
      overall_purity: sim.overall_purity,
      top_states: sim.measurement_histogram.slice().sort((a, b) => b.theoretical_prob - a.theoretical_prob).slice(0, 4),
      openqasm_2: sim.openqasm_2,
    };
  }

  private static vqe(args: Record<string, any>) {
    const vqe = runH2VqeSweep({
      steps: Math.max(9, Math.min(41, Number(args.steps || 21))),
      noise_depolarizing: Math.max(0, Math.min(0.2, Number(args.noise_depolarizing || 0))),
      shots: 1024,
      bond_length_angstrom: args.bond_length_angstrom !== undefined ? Number(args.bond_length_angstrom) : 0.735,
    });
    return {
      molecule: vqe.molecule,
      ansatz: vqe.ansatz,
      bond_length_angstrom: vqe.bond_length_angstrom,
      optimal_theta: vqe.optimal_theta,
      ground_energy_hartree: vqe.ground_energy_hartree,
      exact_fci_hartree: vqe.exact_fci_hartree,
      chemical_accuracy_delta_ha: vqe.chemical_accuracy_delta_ha,
      simulation_baseline: true,
    };
  }

  private static refund(args: Record<string, any>, call: ToolCall) {
    const outTradeNo = String(args.out_trade_no || '').trim();
    const refundAmount = String(args.refund_amount || '').trim();
    const order = globalPaymentGateway.getOrder(call.actor!, outTradeNo);
    const outRefundNo = String(args.out_refund_no || '').trim() || `REF_${outTradeNo}_${(order?.refunds.length || 0) + 1}`;
    const refunded = globalPaymentGateway.refundOrder(call.actor!, {
      out_trade_no: outTradeNo,
      refund_amount: refundAmount,
      out_refund_no: outRefundNo,
      reason: args.reason,
      confirmed_plan_hash: globalPaymentGateway.computeRefundPlanHash({
        out_trade_no: outTradeNo,
        refund_amount: Number(refundAmount).toFixed(2),
        out_refund_no: outRefundNo,
      }),
    });
    return refunded;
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
