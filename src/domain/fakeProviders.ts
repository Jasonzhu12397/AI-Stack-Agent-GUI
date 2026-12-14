import { ToolDefinition, ToolResult, ToolCall, ModelConfig } from '../contracts/types';
import { DataSanitizer } from './sanitizer';
import { WeatherEngine } from './plugins';
import { globalPaymentGateway, PaymentProviderId } from './paymentGateway';
import { simulateQuantumCircuit, runH2VqeSweep, QUANTUM_PRESETS, QuantumGateType } from './quantumAgent';

export interface FakeModelGenerateOptions {
  modelConfig: ModelConfig;
  systemPrompt: string;
  messages: Array<{ role: string; content: string }>;
  structuredOutputSchema?: Record<string, any>;
  temperature?: number;
  maxTokens?: number;
}

export interface FakeModelResponse {
  content: string;
  structured_data?: any;
  finish_reason: 'stop' | 'length' | 'budget_exceeded';
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    estimated_cost_usd: number;
  };
}

export class FakeModel {
  public static async generate(options: FakeModelGenerateOptions): Promise<FakeModelResponse> {
    const { modelConfig, systemPrompt, messages, structuredOutputSchema } = options;
    const lastMessage = messages[messages.length - 1]?.content || '';

    // Estimate tokens: ~4 chars per token
    const promptChars = systemPrompt.length + messages.reduce((acc, m) => acc + m.content.length, 0);
    const promptTokens = Math.max(1, Math.ceil(promptChars / 4));

    let responseText = '';
    let structuredData: any = null;

    if (structuredOutputSchema) {
      structuredData = {
        action: 'PROCEED',
        summary: `Deterministic FakeModel analysis for: "${lastMessage.slice(0, 40)}"`,
        confidence: 0.98,
        plan_steps: [
          'Verify tenant authentication',
          'Evaluate tool policy constraints',
          'Execute sandboxed operation',
          'Record immutable audit log',
        ],
        timestamp: new Date().toISOString(),
      };
      responseText = JSON.stringify(structuredData, null, 2);
    } else {
      responseText = `[FakeModel:${modelConfig.name}] Processed query: "${lastMessage}". Policy verified. Response generated deterministically without calling external LLM providers.`;
    }

    const completionTokens = Math.max(1, Math.ceil(responseText.length / 4));
    const totalTokens = promptTokens + completionTokens;
    const cost = Number(
      ((promptTokens / 1000) * modelConfig.cost_per_1k_input +
        (completionTokens / 1000) * modelConfig.cost_per_1k_output).toFixed(6)
    );

    return {
      content: responseText,
      structured_data: structuredData,
      finish_reason: 'stop',
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: totalTokens,
        estimated_cost_usd: cost,
      },
    };
  }
}

export class FakeToolExecutor {
  private static idempotencyCache: Map<string, ToolResult> = new Map();

  /**
   * Executes a tool with sandboxing, schema checking, and idempotency cache
   */
  public static async execute(
    call: ToolCall,
    definition: ToolDefinition,
    options?: { approvedHighRisk?: boolean },
  ): Promise<ToolResult> {
    const startTime = Date.now();

    // Check idempotency cache if key provided
    if (call.idempotency_key && this.idempotencyCache.has(call.idempotency_key)) {
      const cached = this.idempotencyCache.get(call.idempotency_key)!;
      return {
        ...cached,
        idempotency_cached: true,
        trace_id: call.trace_id,
      };
    }

    // Validate required inputs based on schema
    const requiredFields = definition.input_schema.required || [];
    for (const field of requiredFields) {
      if (call.args[field] === undefined || call.args[field] === null || call.args[field] === '') {
        return {
          status: 'ERROR',
          sanitized_error: `Tool argument validation failed: Missing required argument '${field}'.`,
          elapsed_ms: Date.now() - startTime,
          trace_id: call.trace_id,
        };
      }
    }

    // Sandboxed execution of specific built-in Fake tools
    let output: any = null;
    try {
      switch (call.tool_id) {
        case 'fake_calculator': {
          const { a, b, operation } = call.args;
          const numA = Number(a);
          const numB = Number(b);
          let res = 0;
          if (operation === 'add') res = numA + numB;
          else if (operation === 'multiply') res = numA * numB;
          else if (operation === 'divide') {
            if (numB === 0) throw new Error('Division by zero');
            res = numA / numB;
          } else res = numA - numB;
          output = { result: res, operation, a: numA, b: numB };
          break;
        }

        case 'fake_db_query': {
          output = {
            rows: [
              { id: 'usr_101', name: 'Alice Enterprise', role: 'APP_DEVELOPER', active: true },
              { id: 'usr_102', name: 'Bob Auditor', role: 'AUDITOR', active: true },
            ],
            row_count: 2,
            query_plan: 'INDEX_SCAN on idx_tenant_id',
          };
          break;
        }

        case 'fake_cloud_deploy': {
          output = {
            cluster: call.args.cluster || 'k8s-prod-us-east',
            manifest: call.args.manifest_name || 'agent-worker-deployment',
            status: 'APPLIED_OBSERVING',
            message: 'Deployment declared in mock cluster. Waiting on PodReady condition.',
            conditions: [{ type: 'PodScheduled', status: 'True' }, { type: 'Ready', status: 'True' }],
          };
          break;
        }

        case 'fake_send_notification': {
          output = {
            channel: call.args.channel || '#ops-alerts',
            delivered: true,
            message_preview: DataSanitizer.sanitizeString(call.args.message || 'Notification test'),
            timestamp: new Date().toISOString(),
          };
          break;
        }

        case 'quantum_circuit_simulate': {
          const presetId = String(call.args.preset_id || 'bell');
          const preset = QUANTUM_PRESETS.find((p) => p.id === presetId) || QUANTUM_PRESETS[0];
          const shots = Math.max(32, Math.min(8192, Number(call.args.shots || 1024)));
          const noise = Math.max(0, Math.min(0.25, Number(call.args.noise_depolarizing || 0)));
          const customGates = Array.isArray(call.args.gates) && call.args.gates.length > 0
            ? call.args.gates.map((g: any, idx: number) => ({
                id: `qg_${idx + 1}`,
                gate: String(g.gate || 'H').toUpperCase() as QuantumGateType,
                targets: Array.isArray(g.targets) ? g.targets.map(Number) : [0],
                controls: Array.isArray(g.controls) ? g.controls.map(Number) : undefined,
                theta: g.theta !== undefined ? Number(g.theta) : undefined,
              }))
            : preset.gates;
          const numQubits = call.args.num_qubits !== undefined ? Number(call.args.num_qubits) : preset.num_qubits;
          const sim = simulateQuantumCircuit(
            {
              name: String(call.args.circuit_name || preset.name),
              description: preset.description,
              description_zh: preset.description_zh,
              num_qubits: numQubits,
              gates: customGates,
              preset_id: preset.id,
            },
            { shots, noise_depolarizing: noise },
          );
          output = {
            run_id: sim.run_id,
            execution_backend: sim.execution_backend,
            simulation_baseline: true,
            num_qubits: sim.circuit.num_qubits,
            circuit_depth: sim.circuit_depth,
            entanglement_entropy_bits: sim.entanglement_entropy_bits,
            overall_purity: sim.overall_purity,
            top_states: sim.measurement_histogram
              .slice()
              .sort((a, b) => b.theoretical_prob - a.theoretical_prob)
              .slice(0, 4),
            openqasm_2: sim.openqasm_2,
          };
          break;
        }

        case 'quantum_vqe_optimize': {
          const steps = Math.max(9, Math.min(41, Number(call.args.steps || 21)));
          const noise = Math.max(0, Math.min(0.2, Number(call.args.noise_depolarizing || 0)));
          const bondLength = call.args.bond_length_angstrom !== undefined ? Number(call.args.bond_length_angstrom) : 0.735;
          const vqe = runH2VqeSweep({
            steps,
            noise_depolarizing: noise,
            shots: 1024,
            bond_length_angstrom: bondLength,
          });
          output = {
            molecule: vqe.molecule,
            ansatz: vqe.ansatz,
            bond_length_angstrom: vqe.bond_length_angstrom,
            optimal_theta: vqe.optimal_theta,
            ground_energy_hartree: vqe.ground_energy_hartree,
            exact_fci_hartree: vqe.exact_fci_hartree,
            chemical_accuracy_delta_ha: vqe.chemical_accuracy_delta_ha,
            simulation_baseline: true,
          };
          break;
        }

        case 'maps_geocode':
        case 'amap_geocode': {
          const address = String(call.args.address || '');
          const lower = address.toLowerCase();
          let lat = 39.9042;
          let lng = 116.4074;
          let formatted = 'Beijing, China';
          if (lower.includes('shanghai')) {
            lat = 31.2304;
            lng = 121.4737;
            formatted = 'Shanghai, China';
          } else if (lower.includes('tokyo')) {
            lat = 35.6762;
            lng = 139.6503;
            formatted = 'Tokyo, Japan';
          } else if (lower.includes('new york') || lower.includes('nyc')) {
            lat = 40.7128;
            lng = -74.006;
            formatted = 'New York, NY, USA';
          } else if (lower.includes('london')) {
            lat = 51.5074;
            lng = -0.1278;
            formatted = 'London, UK';
          } else if (lower.includes('san francisco') || lower.includes('sf')) {
            lat = 37.7749;
            lng = -122.4194;
            formatted = 'San Francisco, CA, USA';
          }
          output = {
            lat,
            lng,
            formatted_address: formatted,
            place_id: `gmp_place_${Math.abs(Math.round(lat * 1000))}`,
            status: 'OK',
          };
          break;
        }

        case 'maps_places_search': {
          const q = String(call.args.query || 'point of interest');
          output = {
            query: q,
            results: [
              { name: `${q} - Central Hub`, rating: 4.8, user_ratings_total: 1420, open_now: true, address: 'Civic District 1' },
              { name: `${q} - High-Tech Park`, rating: 4.6, user_ratings_total: 890, open_now: true, address: 'Innovation Avenue 108' },
            ],
            total_count: 2,
          };
          break;
        }

        case 'weather_current': {
          const city = String(call.args.city || 'Beijing');
          const units = call.args.units === 'imperial' ? 'imperial' : 'metric';
          const weather = WeatherEngine.queryWeather(city, units);
          output = {
            city: weather.city,
            temperature: weather.temperature,
            unit: weather.temperature_unit,
            condition: weather.condition,
            humidity: `${weather.humidity_percent}%`,
            wind: `${weather.wind_speed_kmh} km/h (${weather.wind_direction})`,
            aqi: weather.air_quality,
            retrieved_at: weather.updated_at,
          };
          break;
        }

        case 'weather_forecast': {
          const city = String(call.args.city || 'Beijing');
          const weather = WeatherEngine.queryWeather(city, 'metric');
          output = {
            city: weather.city,
            forecast: weather.forecast,
            retrieved_at: weather.updated_at,
          };
          break;
        }

        case 'feishu_bot_notify': {
          output = {
            delivered: true,
            platform: 'feishu',
            message_id: `lark_om_${Date.now()}_91`,
            content_preview: DataSanitizer.sanitizeString(call.args.content || ''),
            signed: true,
            status: 'SUCCESS',
          };
          break;
        }

        case 'dingtalk_bot_notify': {
          output = {
            errcode: 0,
            errmsg: 'ok',
            delivered: true,
            platform: 'dingtalk',
            title: call.args.title || 'Agent Escalation',
            timestamp: Date.now(),
          };
          break;
        }

        case 'wecom_bot_notify': {
          output = {
            errcode: 0,
            errmsg: 'ok',
            delivered: true,
            platform: 'wecom',
            preview: DataSanitizer.sanitizeString(call.args.content || ''),
          };
          break;
        }

        case 'amap_geocode': {
          output = {
            location: '116.407526,39.904030',
            formatted_address: `北京市朝阳区科技园区 (${call.args.address || '标准测试点'})`,
            gcj02_verified: true,
          };
          break;
        }

        case 'wechat_send_template_msg': {
          output = {
            errcode: 0,
            errmsg: 'ok',
            msgid: 3881920391234,
            touser: call.args.touser || 'oUpF8uMuAJO_demo',
            delivered_at: new Date().toISOString(),
            status: 'SENT_TO_USER_DEVICE',
          };
          break;
        }

        case 'qq_bot_send_msg': {
          output = {
            id: `qq_msg_${Date.now()}`,
            channel_id: call.args.channel_id || '1099238821',
            timestamp: new Date().toISOString(),
            content_preview: call.args.content || 'Notice sent',
            delivered: true,
          };
          break;
        }

        case 'meituan_order_query': {
          output = {
            order_id: call.args.order_id || 'MT_20261103_889921',
            status: 'DELIVERING',
            status_desc: '骑手已取货，正在送往目的地',
            rider: { name: '王师傅', phone: '138****1234', lat: 31.2304, lng: 121.4737 },
            eta_minutes: 12,
            items: [
              { name: '美式香浓咖啡', count: 2, price: 42.0 },
              { name: '全麦金枪鱼三明治', count: 1, price: 28.5 },
            ],
            total_fee: 70.5,
          };
          break;
        }

        case 'rail12306_search_tickets': {
          output = {
            from: call.args.from_station || '北京南 (BJP)',
            to: call.args.to_station || '上海虹桥 (AOH)',
            travel_date: call.args.travel_date || '2026-11-05',
            trains: [
              { train_no: 'G1', depart_time: '09:00', arrive_time: '13:18', duration: '4h18m', second_seat: '有票', first_seat: '9张', business_seat: '2张' },
              { train_no: 'G3', depart_time: '14:00', arrive_time: '18:24', duration: '4h24m', second_seat: '有票', first_seat: '有票', business_seat: '无票(可候补)' },
              { train_no: 'G15', depart_time: '17:30', arrive_time: '21:58', duration: '4h28m', second_seat: '紧缺(余3)', first_seat: '无票', business_seat: '无票' },
            ],
          };
          break;
        }

        case 'flight_query_status': {
          output = {
            flight_no: 'CA1501',
            airline: 'Air China (中国国际航空)',
            route: `${call.args.departure_code || 'PEK'} → ${call.args.arrival_code || 'SHA'}`,
            scheduled_departure: '08:30',
            estimated_departure: '08:35',
            status: 'ON_TIME',
            lowest_fare_cny: 680,
            aircraft: 'Boeing 787-9 Dreamliner',
            boarding_gate: 'C28',
          };
          break;
        }

        case 'alipay_create_trade':
        case 'wechat_pay_create_order':
        case 'stripe_create_payment_intent': {
          const providerId: PaymentProviderId =
            call.tool_id === 'wechat_pay_create_order'
              ? 'wechat_pay'
              : call.tool_id === 'stripe_create_payment_intent'
                ? 'stripe'
                : 'alipay';
          const created = globalPaymentGateway.createOrder(call.actor, {
            provider_id: providerId,
            out_trade_no: call.args.out_trade_no,
            total_amount: call.args.total_amount,
            currency: call.args.currency,
            subject: call.args.subject,
            idempotency_key: call.idempotency_key || call.args.idempotency_key,
            auto_settle: call.args.auto_settle,
            confirmed_plan_hash: call.args.confirmed_plan_hash,
          });
          if (created.ok === false) {
            throw new Error(`[${created.code}] ${created.message}`);
          }
          output = {
            ...created.order,
            trade_status: created.order.status,
            idempotent_replay: created.idempotent_replay,
          };
          break;
        }

        case 'alipay_query_trade': {
          const order = globalPaymentGateway.getOrder(call.actor, String(call.args.out_trade_no || '').trim());
          if (!order) {
            throw new Error(`[ORDER_NOT_FOUND] Order '${call.args.out_trade_no}' not found in current tenant.`);
          }
          output = order;
          break;
        }

        case 'alipay_refund_trade':
        case 'wechat_pay_refund':
        case 'stripe_refund_payment': {
          const outTradeNo = String(call.args.out_trade_no || '').trim();
          const refundAmount = String(call.args.refund_amount || '').trim();
          const existingOrder = globalPaymentGateway.getOrder(call.actor, outTradeNo);
          const outRefundNo =
            String(call.args.out_refund_no || '').trim() ||
            `REF_${outTradeNo}_${(existingOrder?.refunds.length || 0) + 1}`;
          const effectivePlanHash = options?.approvedHighRisk
            ? globalPaymentGateway.computeRefundPlanHash({
                out_trade_no: outTradeNo,
                refund_amount: Number(refundAmount).toFixed(2),
                out_refund_no: outRefundNo,
              })
            : call.args.confirmed_plan_hash;

          const refunded = globalPaymentGateway.refundOrder(call.actor, {
            out_trade_no: outTradeNo,
            refund_amount: refundAmount,
            out_refund_no: outRefundNo,
            reason: call.args.reason,
            confirmed_plan_hash: effectivePlanHash,
          });
          if (refunded.ok === false) {
            throw new Error(`[${refunded.code}] ${refunded.message}`);
          }
          output = {
            order_status: refunded.order.status,
            out_trade_no: refunded.order.out_trade_no,
            refunded_total: refunded.order.refunded_amount,
            refund: refunded.refund,
            idempotent_replay: refunded.idempotent_replay,
          };
          break;
        }

        default:
          output = {
            tool_id: call.tool_id,
            args: DataSanitizer.sanitizeObject(call.args),
            executed_at: new Date().toISOString(),
            mock_success: true,
          };
      }
    } catch (err: any) {
      return {
        status: 'ERROR',
        sanitized_error: DataSanitizer.sanitizeString(err.message || 'Tool execution error'),
        elapsed_ms: Date.now() - startTime,
        trace_id: call.trace_id,
      };
    }

    const result: ToolResult = {
      status: 'SUCCESS',
      validated_output: output,
      elapsed_ms: Date.now() - startTime,
      trace_id: call.trace_id,
    };

    if (call.idempotency_key) {
      this.idempotencyCache.set(call.idempotency_key, result);
    }

    return result;
  }
}

export class FakeMCPServer {
  public static readonly SERVER_NAME = 'local-controlled-mcp-v1';
  public static readonly SERVER_VERSION = '2026.11-spec';

  public static getTools(): ToolDefinition[] {
    return [
      {
        id: 'mcp_filesystem_read',
        name: 'MCP Controlled File Reader',
        version: '1.0.0',
        description: 'Read sandboxed file content within authorized project directory only.',
        category: 'SYSTEM',
        input_schema: {
          type: 'object',
          properties: {
            filepath: { type: 'string', description: 'Relative path inside sandbox' },
          },
          required: ['filepath'],
        },
        output_schema: {
          type: 'object',
          properties: {
            content: { type: 'string' },
            size_bytes: { type: 'number' },
          },
        },
        permissions: ['FILESYSTEM_READ'],
        risk: 'LOW',
        idempotency_mode: 'IDEMPOTENT',
        timeout_ms: 3000,
        retry_policy: { max_retries: 2, backoff_ms: 100 },
        network_targets: [],
        is_active: true,
        is_fake: true,
      },
      {
        id: 'mcp_git_inspect',
        name: 'MCP Git Repository Inspector',
        version: '1.0.0',
        description: 'Inspect commit history and branches in local repository without remote write access.',
        category: 'CODE',
        input_schema: {
          type: 'object',
          properties: {
            revision: { type: 'string', default: 'HEAD' },
          },
        },
        output_schema: {
          type: 'object',
          properties: {
            commit: { type: 'string' },
            author: { type: 'string' },
          },
        },
        permissions: ['GIT_READ'],
        risk: 'LOW',
        idempotency_mode: 'IDEMPOTENT',
        timeout_ms: 5000,
        retry_policy: { max_retries: 1, backoff_ms: 200 },
        network_targets: [],
        is_active: true,
        is_fake: true,
      },
    ];
  }

  public static async executeMCPTool(toolId: string, args: Record<string, any>): Promise<any> {
    if (toolId === 'mcp_filesystem_read') {
      const path = args.filepath || 'manifest.json';
      if (path.includes('..') || path.startsWith('/')) {
        throw new Error('Path traversal detected: Attempted to break out of MCP sandbox.');
      }
      return {
        content: `{"project": "ai-agent-studio", "status": "sandboxed_mcp_ok", "path": "${path}"}`,
        size_bytes: 84,
      };
    }
    if (toolId === 'mcp_git_inspect') {
      return {
        commit: '7f9c2d1',
        branch: 'main',
        author: 'Agent Studio Local Bot',
        message: 'chore: initial executable Vibe Coding skeleton P0-1',
      };
    }
    throw new Error(`MCP Tool '${toolId}' not recognized on ${this.SERVER_NAME}`);
  }
}
