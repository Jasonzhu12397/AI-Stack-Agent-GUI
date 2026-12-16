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

## Metal3 is an independent deployment path

Omni is an optional, separate cluster-management/deployment integration. It is not a prerequisite for, and does not implement, the Metal3 workflow.

The Metal3 workflow is owned by the EPH-Agent and Target-Agent pair:

1. Boot the EPH OS into its RAM-backed runtime and start the single-node EPH Kubernetes control plane.
2. Prepare the local offline clusterctl repository from the selected Release Lock.
3. Configure the shared Agent Control endpoint and validate the EPH/Target mTLS identities and source kubeconfigs.
4. Install CAPI, Kubeadm Bootstrap, Kubeadm Control Plane, CAPM3, IPAM, Ironic, and BMO; wait for controllers and required CRDs to become ready.
5. Start EPH-Agent and Target-Agent only after the control-plane prerequisites pass.
6. EPH-Agent inventories and prepares BMH resources. CAPI/CAPM3 then provisions the Target control plane and workers using the pre-baked Target OS image.
7. Target-Agent reads the CAPI-generated `<cluster-name>-kubeconfig` Secret from the EPH cluster, validates that it points to the Target API, and performs the guarded `clusterctl move`.
8. Verify BMH/Metal3Machine/Cluster/Node identity continuity, transfer ownership, remove EPH-only workloads, and run Target postflight checks.

The installer must not report a successful Metal3 deployment merely because manifests were applied. It must wait for CAPI/Metal3 controllers and both Agent workloads to become Ready. The Target cluster is not considered deployed until the CAPI cluster, control plane, workers, and post-pivot identity checks have passed.

## Agent bootstrap Secret contract

The deployment preflight fails closed unless the following Kubernetes Secrets exist before Agent workloads are created. Secret data values are never printed by the preflight script.

| Namespace / Secret | Required data keys |
|---|---|
| `metal3-system/eph-agent-identity` | `agent_id`, `installation_id` |
| `metal3-system/eph-agent-mtls` | `ca.crt`, `tls.crt`, `tls.key` |
| `metal3-system/eph-agent-kubeconfig` | `eph-admin.conf` |
| `capi-system/target-agent-identity` | `agent_id`, `installation_id`, `cluster_id` |
| `capi-system/target-agent-mtls` | `ca.crt`, `tls.crt`, `tls.key` |
| `capi-system/target-agent-source-kubeconfig` | `eph-admin.conf` |

The Target Agent's target kubeconfig is not the EPH source kubeconfig. It is read at pivot time from the CAPI-generated Secret named `<cluster-name>-kubeconfig` in the Cluster's namespace, using the Target Agent's namespace-scoped Secret read permission. The standard CAPI Secret key is `value`. The file is written with mode `0600` into the Agent's memory-backed temporary filesystem. If the Secret is absent or invalid, pivot is blocked; the Agent must never silently use the EPH in-cluster credentials as the Target credentials.

The only shared model-inference endpoint is `AGENT_CONTROL_URL` over HTTPS/mTLS. Model-provider API keys, model tokens, and provider environment variables must not be added to either Agent Secret or Agent Pod manifest.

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

- The production EPH/Target manifests use the Python mTLS Agent transport and contain no model-provider API key configuration. The Go Agent binaries and the legacy bearer-enrollment transport remain non-production paths and must not be packaged as the active deployment Agents.
- The offline installer now renders the shared control endpoint into both Agent namespaces, validates the required Secret key sets without logging Secret values, installs CAPI/Metal3 controllers before Agents, and waits for controller/CRD/Agent readiness.
- Target pivot now requires the CAPI-generated Target kubeconfig Secret and no longer falls back to the EPH in-cluster kubeconfig. A focused regression test covers this boundary.
- The source synchronization and image build scripts now read component versions from the selected Release Lock and fail if required upstream source trees or image archives are missing.
- These changes close important bootstrap and version-propagation gaps, but they do not constitute a hardware acceptance result. The new candidate OCI images, pre-baked OS images, full CAPI provisioning, BMH lifecycle, and EPH-to-Target pivot still require build and integration validation.
- The OS factory and Image Center still expose a simulation baseline in parts of the workflow. A successful UI build request or a simulated artifact is not evidence that a bootable ISO/QCOW2 image has been produced.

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
