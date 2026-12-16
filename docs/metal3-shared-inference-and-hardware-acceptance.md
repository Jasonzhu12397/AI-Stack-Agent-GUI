# Metal3 Shared Inference and Hardware Acceptance Contract

## Architecture decision

EPH-Agent and Target-Agent are execution workers, not independent AI model clients.

All model inference is owned by the shared Control Plane:

- The Control Plane owns model routing, provider API keys, model credentials, token budgets, retries, audit records, and inference policy.
- EPH-Agent and Target-Agent submit observations, evidence, and task results to the Control Plane.
- The Control Plane performs model inference and returns typed, schema-validated work instructions.
- Agents execute only capabilities granted to their registered identity and current work lease.
- Agents must never call an external model provider directly or receive provider API keys, model access tokens, or model-provider environment variables.

### Credentials that agents still require

The phrase "agents do not need AI API keys" does not mean that agents are unauthenticated.

| Credential | Location | Purpose |
|---|---|---|
| Model-provider API key | Control Plane secret store only | Calls OpenAI, Gemini, Qwen, Doubao, vLLM, or another configured provider |
| Agent mTLS certificate and private key | Individual EPH/Target worker | Authenticates the worker to the Control Plane |
| Short-lived task/work lease | In-memory for the active task | Authorizes one claimed task and its renewal/result operations |
| Kubernetes ServiceAccount token | Target Agent pod, projected by Kubernetes | Scoped Kubernetes API access; never used for model inference |
| BMC/Ironic and registry credentials | Secret store / narrowly scoped runtime mounts | Infrastructure operations only; never model credentials |

The primary Agent transport is AGENT_CONTROL_URL over HTTPS with AGENT_TLS_CA_FILE, AGENT_TLS_CERT_FILE, and AGENT_TLS_KEY_FILE. The Python Agent transport does not require any model-provider API key.

## Required runtime flow

1. The Control Plane creates a deployment workflow and invokes its shared inference gateway.
2. The inference gateway selects the configured model and performs planning using Control Plane credentials.
3. The Control Plane converts the plan into typed EPH or Target tasks with explicit capabilities, preconditions, deadlines, and approval requirements.
4. EPH-Agent authenticates with mTLS, claims a task, validates the lease and capability, executes the EPH bootstrap operation, and reports evidence.
5. The Control Plane evaluates EPH evidence and schedules the next phase.
6. Target-Agent authenticates with its own mTLS identity, claims the Target task, and executes CAPI, Metal3, networking, NTP, storage, and KubeVirt operations.
7. The Control Plane evaluates every phase transition and only marks the deployment complete after independent postflight evidence is accepted.
8. Any retry, rollback, lease expiry, leadership change, or handoff must be idempotent and persisted in the Control Plane.

Agents must not silently fall back to local model inference when the Control Plane is unavailable. They must stop claiming new work, preserve the current checkpoint, and report an explicit control-plane connectivity failure when possible.

## Implementation gaps found during repository review

The following items prevent claiming that this contract is fully implemented:

- packages/agent_transport/config.py and packages/agent_transport/client.py implement the desired Python mTLS control-plane transport and do not require model-provider API keys.
- apps/eph_agent/runtime_worker.py still provides a separate bearer-enrollment-token transport. It is a restricted legacy path and must not become the default EPH/Target deployment path.
- backend-go/cmd/eph-agent/main.go and backend-go/cmd/target-agent/main.go contain separate Go daemon entry points with hard-coded fallback identities and HTTP coordinator defaults. They are not equivalent to the Python mTLS task/lease transport. They must be migrated to the shared Agent Control API or removed from the production image path.
- The OS factory and Image Center currently expose a simulation baseline. A successful UI build request or a simulated artifact is not evidence that a bootable ISO/QCOW2 image has been produced.
- The offline release lock, pre-baked binary manifest, image factory defaults, and CAPI/Metal3 provider manifests have inconsistent Kubernetes and provider versions. They must be reconciled before the new Kubernetes version is used for a physical deployment.

## Mandatory closure gates before hardware acceptance

| Gate | Required evidence |
|---|---|
| Shared inference | Agent images contain no model-provider secrets; Control Plane inference request and response are correlated with deployment/task IDs |
| Agent identity | Unique EPH and Target mTLS identities, certificate rotation/revocation, role and cluster binding |
| Task protocol | Claim, lease renewal, cancellation, result, checkpoint, replay protection, timeout, and duplicate delivery tests |
| EPH bootstrap | Bootable EPH ISO, RAM-root behavior, preinstalled kubeadm/kubelet/containerd/CNI, control-plane readiness |
| Metal3 control stack | Ironic, BMO, CAPM3, IPAM, CRDs, webhooks, certificates, image serving, and BMH reconciliation |
| BMH lifecycle | Discovery, inspection, cleaning, image deployment, provisioning, deprovisioning, and failure recovery |
| CAPI lifecycle | Cluster creation, control-plane readiness, worker provisioning, health checks, and supported version skew |
| EPH-to-Target pivot | Backup, clusterctl move, resource inventory reconciliation, ownership transfer, EPH cleanup, and rollback |
| Target operations | Target control plane, workers, NTP, Multus, OVS/Kube-OVN, SR-IOV/DPDK, storage, and KubeVirt readiness |
| Image factory | Real ISO/QCOW2 build, binary checksum verification, SBOM, signature/provenance, boot test, and artifact publication |
| Recovery | Power loss, BMC timeout, registry failure, partial pivot, API outage, expired lease, and failed worker replacement tests |
| Hardware acceptance | End-to-end run against Sushy-tools first, then at least one physical BMC-managed server, with saved logs and evidence |

## Kubernetes release policy

The current upstream stable Kubernetes release identified for this update is v1.37.4. The OS factory must use one authoritative release lock for EPH, Target bare metal, and KubeVirt Target node images. The lock must pin exact Kubernetes binaries, CRI/runtime, CNI plugins, crictl, CAPI, CAPM3, IPAM, BMO, Ironic, and all corresponding OCI images.

Kubernetes v1.37 requires a compatible Cluster API release (CAPI v1.14.1 or later according to the upstream compatibility matrix). Metal3 provider components must also be upgraded to currently supported releases and their actual release manifests must be staged into the local offline clusterctl repository. Merely changing a version string or UI default is not an acceptable upgrade.

The repository must remain in a non-production / simulation state until the release lock, provider manifests, images, checksums, OS builds, and automated boot tests agree.
