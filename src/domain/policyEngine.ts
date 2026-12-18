import { Principal, ToolDefinition, PolicyDecision, RiskLevel } from '../contracts/types';
import { sha256Hex } from './sha256';

export class PolicyEngine {
  public static readonly CURRENT_POLICY_VERSION = 'v1.4.0-strict';

  /**
   * SHA-256 over a canonical JSON payload. Nested object keys are sorted so an
   * approval is bound to the exact tool, arguments and target.
   */
  public static canonicalize(value: any): string {
    if (Array.isArray(value)) return `[${value.map((item) => this.canonicalize(item)).join(',')}]`;
    if (value && typeof value === 'object') {
      const keys = Object.keys(value).sort();
      return `{${keys.map((key) => `${JSON.stringify(key)}:${this.canonicalize(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
  }

  public static computePlanHash(toolId: string, args: Record<string, any>, targetResource?: string): string {
    const canonicalPayload = this.canonicalize({
      tool_id: toolId,
      args: args || {},
      target: targetResource || 'DEFAULT_TARGET',
    });
    return `sha256_${sha256Hex(canonicalPayload)}`;
  }

  /**
   * Evaluates Tool Call authorization:
   * Effective Grants = Principal Grants ∩ Agent Whitelist ∩ Tool Permissions
   * Checks tool status, risk level, and required human approval.
   */
  public static evaluateToolCall(params: {
    principal: Principal;
    agentWhitelist: string[];
    tool: ToolDefinition;
    args: Record<string, any>;
    targetResource?: string;
    consumedApprovalHash?: string;
  }): PolicyDecision {
    const { principal, agentWhitelist, tool, args, targetResource, consumedApprovalHash } = params;

    // 1. Tool must be active
    if (!tool.is_active) {
      return {
        decision: 'DENY',
        reason: `Tool '${tool.name}' (${tool.id}) is emergency-disabled or inactive.`,
        policy_version: this.CURRENT_POLICY_VERSION,
        risk_level: tool.risk,
      };
    }

    // 2. Agent whitelist check
    if (!agentWhitelist.includes(tool.id) && !agentWhitelist.includes('*')) {
      return {
        decision: 'DENY',
        reason: `Tool '${tool.id}' is not permitted by Agent whitelist. Allowed: [${agentWhitelist.join(', ')}]`,
        policy_version: this.CURRENT_POLICY_VERSION,
        risk_level: tool.risk,
      };
    }

    // 3. Principal Grants intersection
    const principalGrants = new Set(principal.grants);
    const requiredPermissions = tool.permissions || [];
    const missingGrants = requiredPermissions.filter(perm => !principalGrants.has(perm) && !principalGrants.has('*'));

    if (missingGrants.length > 0) {
      return {
        decision: 'DENY',
        reason: `Actor '${principal.actor_name}' lacks required permissions: [${missingGrants.join(', ')}].`,
        policy_version: this.CURRENT_POLICY_VERSION,
        risk_level: tool.risk,
        missing_grants: missingGrants,
      };
    }

    // 4. Risk and Human Approval check
    const planHash = this.computePlanHash(tool.id, args, targetResource);
    const isDangerous = tool.risk === 'HIGH' || tool.risk === 'CRITICAL';

    if (isDangerous) {
      if (consumedApprovalHash) {
        if (consumedApprovalHash === planHash) {
          return {
            decision: 'ALLOW',
            reason: `High risk tool execution approved via matched plan hash (${planHash}).`,
            policy_version: this.CURRENT_POLICY_VERSION,
            risk_level: tool.risk,
            required_plan_hash: planHash,
            effective_grants: requiredPermissions,
          };
        } else {
          return {
            decision: 'DENY',
            reason: `Approval plan hash mismatch! Provided: ${consumedApprovalHash}, Expected for current parameters: ${planHash}. Possible parameter tampering.`,
            policy_version: this.CURRENT_POLICY_VERSION,
            risk_level: tool.risk,
          };
        }
      }

      // No approval hash provided -> must pause execution and request approval
      return {
        decision: 'REQUIRE_APPROVAL',
        reason: `Operation involves ${tool.risk} risk tool '${tool.name}'. Human authorization required.`,
        policy_version: this.CURRENT_POLICY_VERSION,
        risk_level: tool.risk,
        required_plan_hash: planHash,
      };
    }

    // 5. Low / Medium risk: ALLOW
    return {
      decision: 'ALLOW',
      reason: `Tool execution permitted under ${this.CURRENT_POLICY_VERSION}.`,
      policy_version: this.CURRENT_POLICY_VERSION,
      risk_level: tool.risk,
      effective_grants: requiredPermissions,
    };
  }
}
