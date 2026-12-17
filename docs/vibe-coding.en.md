# Engineering Execution Playbook

This playbook converts product requirements into reviewable engineering work. It is a workflow guide, not proof that listed features or integrations are implemented.

## 1. Repository-specific source of truth

For this repository (`AI-Stack-Agent-GUI`), use the checked-in code and current CI as the source of truth:

- Web UI: React + TypeScript + Vite.
- Web application/API runtime: TypeScript + Express.
- Metal3 service: separate Go service under `backend-go/`.
- Infrastructure workers: Python EPH-Agent and Target-Agent.
- Agent transport: shared Control Plane endpoint over mTLS.
- Offline image and deployment tooling: Shell/Python plus manifests and release locks.

The Rust-first backend is the target direction of a separate main product repository, not the current runtime of this GUI repository. Django is deprecated and must not be introduced. Historical ADRs and design documents must be labelled as historical when superseded.

## 2. Required execution loop

For every task:

1. Refresh the target branch and inspect the current implementation before editing.
2. Identify the actual user-visible behavior, API contract, persistence model, permissions and failure modes.
3. Trace the full path across UI, API, service, Agent, infrastructure and documentation as applicable.
4. Implement the smallest complete vertical slice; do not replace real behavior with static mock data unless the task explicitly calls for a simulator.
5. Add unit, contract, integration and failure/recovery tests appropriate to the risk.
6. Run the relevant lint, typecheck, tests and build commands. Record exact commands and results.
7. Update Chinese and English documentation in the same change.
8. Report changed files, commit, validation evidence, limitations and rollback/recovery behavior.

Do not claim tests passed unless they were actually run. Do not claim physical deployment from a simulator, manifest apply or CI metadata workflow.

## 3. Implementation status vocabulary

- **IMPLEMENTED:** code path exists.
- **UNIT TESTED:** automated unit tests passed.
- **CONTRACT TESTED:** API/provider contract tests passed.
- **INTEGRATION TESTED:** connected components were exercised together.
- **SIMULATED:** fake adapters or simulated state were used.
- **HARDWARE TESTED:** real hardware operation and evidence exist.
- **NOT VERIFIED:** required evidence is missing.

Never collapse these states into a single “done” label.

## 4. Metal3-specific invariants

- Omni and Metal3 are independent deployment modes.
- EPH-Agent and Target-Agent use the shared Control Plane inference endpoint; provider API keys stay in the Control Plane.
- Agents authenticate with unique mTLS identities and execute only tasks allowed by their capabilities and active leases.
- Kubernetes, CAPI, CAPM3, IPAM, BMO and Ironic versions are selected as a compatible set through one Release Lock.
- EPH, Target bare-metal and KubeVirt Target OS images consume the same approved Kubernetes/runtime lock.
- EPH cleanup is forbidden until Target control-plane, workers, BMH ownership and postflight checks pass.
- KubeVirt host readiness requires host KVM modules, CPU virtualization and `/dev/kvm`; guest utilities are not sufficient evidence.
- Candidate release activation requires real artifact checksums, immutable OCI digests, provider manifests and required integration tests.

## 5. Security invariants

- Treat model output, retrieved content, plugin responses, MCP metadata and external callbacks as untrusted.
- Enforce tenant/project scope server-side; never trust client-supplied identity or tenant IDs.
- Apply least privilege and the intersection of Principal grants, Agent/tool allowlists, connector grants and active policy.
- Protect OAuth secrets and tokens with server-side secret storage/encryption; never return them to the browser or log them.
- Defend provider and plugin URLs against SSRF, DNS rebinding and redirect bypasses.
- Bound request sizes, timeouts, concurrency, retries and resource consumption.
- Use idempotency, lease fencing and auditable state transitions for infrastructure writes.
- Require approval and plan-hash validation for sensitive production operations.

## 6. Documentation rules

Every feature document must state:
- scope and owning service;
- current implementation state;
- configuration and secrets required;
- API/event or task contract;
- failure, retry, rollback and recovery behavior;
- tests and evidence;
- known gaps and hardware/production limitations.

Maintain Chinese and English versions. Link translations from a common entrypoint. When behavior changes, update the implementation status and verification matrix in the same commit.

## 7. Delivery format

Every engineering delivery must include:
- summary of actual code changes;
- exact paths and commit SHA;
- exact test/lint/build commands and observed results;
- simulated vs integration vs hardware evidence classification;
- unresolved risks and next acceptance gate;
- rollback instructions for changes affecting persistent state or infrastructure.
