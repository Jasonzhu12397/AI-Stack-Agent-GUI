# AI Agent Studio Threat Model and Security Requirements

## Assets and trust boundaries

1. **Browser/client → Control Plane API**
   - Threats: request forgery, spoofed `tenant_id`, token theft and cross-tenant access.
   - Controls: derive a read-only Principal from server-validated authentication; scope every storage query by tenant and project on the server.
2. **Control Plane → model gateway/providers**
   - Threats: prompt injection, jailbreaks and fabricated tool instructions.
   - Controls: treat model output as untrusted; validate structured output with code-owned schemas; execute tools only after policy authorization.
3. **Worker → tools/plugins/MCP**
   - Threats: SSRF, private-network access, cloud metadata probing and credential leakage.
   - Controls: egress restrictions, DNS/IP validation, metadata endpoint blocking, no broad cluster credentials, and short-lived narrowly scoped credentials.
4. **Approval system → production execution**
   - Threats: time-of-check/time-of-use changes after approval.
   - Controls: bind approval to a SHA-256 plan hash and revalidate both the hash and effective permissions immediately before execution.

## STRIDE controls

| Threat | Required controls |
|---|---|
| Spoofing | Validate Principal server-side; never trust client-supplied identity fields |
| Tampering | Immutable published versions; transactional updates and optimistic/pessimistic concurrency controls |
| Repudiation | Auditable security events with trace IDs and protected retention |
| Information disclosure | Redact logs, traces, audit records and errors; never expose plaintext secrets |
| Denial of service | Per-run step limits, timeouts, loop protection, rate limits and tenant quotas |
| Elevation of privilege | Enforce the intersection of Principal grants, Agent allowlist, connector grants and active policy |

```text
Effective Permissions =
  Principal Grants
  INTERSECT Agent/Workflow Allowlist
  INTERSECT Connector Grants
  INTERSECT Active Policy
```

## Additional mandatory controls

- Provider URL validation must resist SSRF, DNS rebinding and redirect-based bypasses. Resolve and pin approved addresses for the connection and reject private, loopback, link-local and metadata ranges unless explicitly allowed by policy.
- Bound request/response sizes, connection timeouts, redirect count and decompression expansion.
- OAuth refresh must be concurrency-safe across replicas; an in-process mutex is not sufficient for a multi-replica deployment.
- Login, token exchange and expensive plugin actions require atomic rate limits.
- MCP stdio and plugin executors must run with least privilege, resource limits, filesystem isolation and explicit network policy.
- Agent mTLS identities must be unique, scoped to installation/cluster/role, rotatable and revocable. Work leases require expiry fencing and idempotent result handling.
- Ironic/BMC endpoints must use verified TLS and a trusted CA policy in production.
- Secrets must be stored in a secret manager or encrypted vault, never in source, browser state, public manifests or logs.
- Production writes require approval, plan-hash binding, idempotency and an auditable result.

This document is a security baseline, not proof that every control is implemented. Track implementation and test evidence in [current implementation status](current-implementation-status.md) and [verification matrix](verification-matrix.md).
