# Metal3 Shared Inference and Hardware Acceptance Contract

## Architecture decision

EPH-Agent and Target-Agent are infrastructure execution workers, not independent model clients. Model inference belongs to the shared Control Plane:

- The Control Plane owns provider routing, provider API keys, model credentials, token budgets, retries, inference policy and audit records.
- Agents submit observations, evidence and task results to the Control Plane.
- The Control Plane returns typed, schema-validated instructions with explicit capabilities and preconditions.
- Agents execute only work authorized for their registered identity and active lease.
- Agents must never call model providers directly or receive provider API keys/tokens.

### Agent credentials

“No model API key on Agents” does not mean anonymous Agents.

| Credential | Where it lives | Purpose |
|---|---|---|
| Model-provider API key | Control Plane secret store only | Provider inference |
| Agent mTLS certificate/key | Individual EPH/Target worker | Authenticate to Control Plane |
| Short-lived work lease | Active task runtime | Authorize claim/renewal/result operations |
| Kubernetes ServiceAccount token | Target Agent pod, projected | Scoped Kubernetes API access, not inference |
| BMC/Ironic/registry credentials | Secret manager or scoped runtime mount | Infrastructure operations only |

The primary transport uses `AGENT_CONTROL_URL` over HTTPS with `AGENT_TLS_CA_FILE`, `AGENT_TLS_CERT_FILE` and `AGENT_TLS_KEY_FILE`. Python Agent transport must not require model-provider API keys.

## Metal3 is independent from Omni

Omni is a separate optional deployment integration. It is not a prerequisite for Metal3 and does not implement the Metal3 lifecycle.

The intended Metal3 lifecycle is:

1. Boot EPH into its RAM-backed OS and bootstrap its single-node Kubernetes control plane.
2. Prepare the local offline clusterctl repository from the selected Release Lock.
3. Configure the shared Agent Control endpoint and validate EPH/Target mTLS identities and source kubeconfigs.
4. Install CAPI, kubeadm bootstrap/control-plane, CAPM3, IPAM, Ironic and BMO; wait for controllers and CRDs.
5. Start Agents only after prerequisites are healthy.
6. EPH-Agent inventories/prepares BMH resources; CAPI/CAPM3 provisions the Target control plane and workers on the pre-baked Target OS.
7. Target-Agent obtains the CAPI-generated Target kubeconfig Secret and performs guarded `clusterctl move`.
8. Verify Cluster/Metal3Machine/BMH/Node identity continuity, reconcile ownership, run Target postflight, and clean up EPH only after all Target gates pass.

Applying manifests is not deployment success. Require controller readiness, Agent readiness, Target control-plane/worker readiness and post-pivot identity checks.

## Bootstrap Secret contract

Preflight must fail closed if required Secrets are missing and must never print Secret values.

| Namespace/Secret | Required keys |
|---|---|
| `metal3-system/eph-agent-identity` | `agent_id`, `installation_id` |
| `metal3-system/eph-agent-mtls` | `ca.crt`, `tls.crt`, `tls.key` |
| `metal3-system/eph-agent-kubeconfig` | `eph-admin.conf` |
| `capi-system/target-agent-identity` | `agent_id`, `installation_id`, `cluster_id` |
| `capi-system/target-agent-mtls` | `ca.crt`, `tls.crt`, `tls.key` |
| `capi-system/target-agent-source-kubeconfig` | `eph-admin.conf` |

The Target kubeconfig is not the EPH source kubeconfig. At pivot time, Target-Agent reads the CAPI-generated `<cluster-name>-kubeconfig` Secret from the Cluster namespace; the standard data key is `value`. Write it with mode `0600` into memory-backed temporary storage. If absent or invalid, block pivot; never fall back to EPH in-cluster credentials.

Only `AGENT_CONTROL_URL` over HTTPS/mTLS is allowed for shared inference. Never add provider keys, model tokens or provider environment variables to Agent Secrets or Pod manifests.

## Runtime contract

1. Control Plane creates a deployment workflow and invokes its inference gateway.
2. Gateway selects the configured model using Control Plane credentials.
3. Control Plane converts the plan into typed EPH/Target tasks with capabilities, preconditions, deadlines and approval requirements.
4. EPH-Agent authenticates, claims a task, validates lease/capability, executes and reports evidence.
5. Control Plane evaluates EPH evidence and schedules the next phase.
6. Target-Agent authenticates with its own identity and performs authorized CAPI/Metal3/network/NTP/storage/KubeVirt work.
7. Control Plane accepts independent postflight evidence before marking completion.
8. Retry, rollback, lease expiry, leadership change and handoff must be persisted and idempotent.

When Control Plane inference is unavailable, Agents must not fall back to local model inference. They stop claiming work, preserve checkpoints and report connectivity failure.

## Repository review notes

The contract is not yet hardware-accepted. Python mTLS Agent transport and manifests are the intended active path; legacy Go Agent/bearer-enrollment paths must not be packaged as active deployment Agents. Installer readiness checks, Secret preflight and Target kubeconfig boundary tests are useful safeguards, but they do not prove complete CAPI provisioning, BMH lifecycle, pivot, OS boot or physical acceptance. Re-check current code and CI before treating any historical review note as still current.

## Mandatory acceptance gates

| Gate | Evidence |
|---|---|
| Shared inference | No provider secrets in Agent images; correlated Control Plane inference/task records |
| Agent identity | Unique identities, cluster/role binding, rotation and revocation |
| Task protocol | Claim, lease renewal, cancellation, checkpoint, replay protection, timeout, duplicate delivery and idempotent result tests |
| EPH bootstrap | Bootable Live ISO, RAM-root, preinstalled kubeadm/kubelet/containerd/CNI, healthy control plane |
| Metal3 control stack | Ironic, BMO, CAPM3, IPAM, CRDs, webhooks, certificates, image serving and BMH reconciliation |
| BMH lifecycle | Discovery, inspection, cleaning, image deployment, provisioning, deprovisioning and recovery |
| CAPI lifecycle | Target creation, control-plane/worker readiness and supported version skew |
| Pivot | Backup, clusterctl move, inventory reconciliation, ownership transfer, EPH cleanup and rollback |
| Target operations | NTP, Multus, OVS/Kube-OVN, SR-IOV/DPDK, storage and KubeVirt readiness |
| Image factory | Real ISO/QCOW2, checksum verification, SBOM, signature/provenance and boot test |
| Recovery | Power loss, BMC timeout, registry failure, partial pivot, API outage, expired lease and worker replacement |
| Hardware | Sushy-tools E2E followed by at least one physical BMC-managed server, with retained evidence |

## Version policy

EPH, Target bare-metal and KubeVirt Target node images must derive from one authoritative Release Lock. It pins Kubernetes binaries/runtime, CAPI, CAPM3, IPAM, BMO, Ironic and all OCI digests. A version string or UI default change is not an upgrade. Keep the workflow in PARTIAL / SIMULATION until lock, manifests, images, checksums, OS builds and boot/integration evidence agree.

## Three independent data fabrics and host reconciliation

Metal3 target nodes must model three separate physical NIC assignments. They must not be collapsed into one external_data network:

| Fabric | LLD key | PCI driver | Responsibility |
| --- | --- | --- | --- |
| Ordinary workload data | external_data | Linux kernel netdevice | Standard Pod and workload IP traffic |
| OVS-DPDK | ovs_dpdk | vfio-pci | OVS userspace DPDK forwarding |
| RoCEv2 high-speed fabric | roce_v2 | mlx5_core | RDMA/RoCEv2, PFC and ECN |

Each fabric requires its own NIC names and PCI BDFs with one-to-one mapping. Duplicate interface or PCI assignments are rejected. None of the data fabrics may carry the node's default management route. DPDK NICs must have no IP addresses and must pass IOMMU-group isolation checks; a group containing an unassigned device blocks vfio-pci binding.

The Target Agent exposes a host reconciliation action:
- `target.network.host.reconcile` is read-only by default.
- DPDK driver changes require a change approval ID. The reconciler checks management routes, IP addresses, IOMMU groups and the previous driver before bringing the interface down and binding vfio-pci. A failed bind attempts to restore the original driver and link state.
- OVS-DPDK readiness checks the bridge `datapath_type=netdev`, DPDK initialization, PCI devargs, PMD CPU mask, and 1G HugePages and CPU locality on the NIC's NUMA node.
- RoCEv2 checks mlx5_core, an ACTIVE RDMA link, the configured GID and host PFC priority. Switch-side ECN/PFC still requires independent switch acceptance evidence; host checks cannot prove switch configuration.

The target OS must preinstall Open vSwitch, DPDK, RDMA tools and the vfio-pci kernel module. The Target Agent DaemonSet must access host `/sys`, `/lib/modules` and `/run/openvswitch`, with constrained host-network privileges. Missing OVS services, tools, NUMA/IOMMU evidence or switch QoS evidence must keep the deployment gate closed.

The reconciler and automated tests are implemented, but this is not evidence of acceptance on real NICs, switches or physical nodes. `deployment_gate_ready` can become true only after OVS-DPDK, RoCEv2 and switch-side QoS evidence all pass.

### Live Target Agent dispatch configuration

The Express API dispatches host-network work through Go Agent Control. Configure server-side `AGENT_CONTROL_API_URL` (the Go API root URL) and `AGENT_CONTROL_PLATFORM_KEY`; the key must remain in the server environment and must never be exposed to browser code. UI Plan/Execute creates read-only or mutating commands, and results are queried by deployment ID. Execute additionally requires `HOST_MANAGE`, explicit confirmation and a change ID.

The Target Agent image must include `iproute2`, `pciutils`, `kmod`, `rdma-core`, `ethtool` and OVS client tools. Its DaemonSet mounts host `/sys`, `/lib/modules` and `/run/openvswitch`; the host OS must run the Open vSwitch service. Missing Agent Control URL/key, host mounts or the OVSDB socket must fail closed rather than falling back to local simulation.

With Docker Compose, copy `.env.example` to `.env`, set `AGENT_CONTROL_PLATFORM_KEY`, then run `docker compose --profile go up -d agent-studio-backend agent-studio-go-backend`. Compose points the Express `AGENT_CONTROL_API_URL` at the Go service container.

The target OS must also enable `dev-hugepages.mount` (1GiB hugetlbfs) and order `openvswitch-switch.service` after that mount. Allocating HugePages in sysfs without the hugetlbfs mount does not qualify as OVS-DPDK readiness.

DPDK also requires Intel VT-d or AMD-Vi enabled in BIOS/UEFI and the matching IOMMU kernel boot option (Intel: `intel_iommu=on iommu=pt`; AMD: `amd_iommu=on iommu=pt`). The Target Agent checks `/sys/kernel/iommu_groups` and refuses vfio-pci binding when IOMMU is unavailable or a group contains unassigned devices.

Set `AGENT_CONTROL_PLATFORM_KEY` to a strong random value (for example, `openssl rand -hex 32`) in both Express and Go services. Go Agent Control returns HTTP 503 when the key is unset; platform command endpoints never fall back to an empty-key mode.

When `ovs_dpdk.restart_required=true`, the reconciler keeps the deployment gate closed and does not restart a production OVS service implicitly. During an approved maintenance window, an authorized operator must run and verify:
```bash
sudo systemctl restart openvswitch-switch
sudo ovs-vsctl get Open_vSwitch . dpdk_initialized
sudo ovs-vsctl get Bridge <bridge-name> datapath_type
sudo ovs-vsctl list-ports <bridge-name>
findmnt /dev/hugepages
grep -E 'HugePages|Hugepagesize' /proc/meminfo
rdma link show
dcb pfc show dev <roce-interface>
```
Run the read-only Plan again afterward. The deployment gate can open only when OVS-DPDK, RoCEv2 and switch-side QoS evidence are all present.

The real Target OS rootfs build needs `TARGET_OS_BUILD_NETWORK=default` or `host` to download and install Ubuntu apt packages. The resulting OCI image tar can be imported and deployed offline. A fully air-gapped build still requires a local apt mirror or staged `.deb` dependency repository, which is not implemented yet; do not describe the current builder as fully network-isolated.

The Offline OS Image Factory validates staging on push/PR; it does not build a real Target OS disk image or publish a public release. A real rootfs build runs only when the workflow is manually dispatched with `execute_real_disk_build=true`. `publish_release` defaults to false and must be explicitly enabled only after the real build is reviewed and accepted.

OVS-DPDK physical PFs are bound to `vfio-pci` by the Host Network Reconciler through host PCI/sysfs and must not be emitted as `SriovNetworkNodePolicy`. SR-IOV NodePolicies apply only to the `sriov` role, preventing the SR-IOV Operator and OVS-DPDK reconciler from competing for the same NIC.

### Signed switch-side QoS attestation for RoCEv2

The Target Agent does not declare a lossless RoCEv2 fabric ready based only on host-NIC PFC state. It also requires a short-lived HMAC-SHA256 attestation from the switch controller. Create the shared key in the \`capi-system\` namespace (the same key must be securely configured on the switch controller):

\`\`\`bash
kubectl -n capi-system create secret generic target-network-secrets \\
  --from-literal=roce-switch-qos-attestation-hmac-key="$(openssl rand -hex 32)"
\`\`\`

The Target Agent DaemonSet reads this Secret as \`ROCE_SWITCH_QOS_ATTESTATION_HMAC_KEY\`. The UI Switch QoS Attestation field accepts the switch-controller-signed JSON; the API forwards it unchanged and the Target Agent verifies it locally. The attestation must include \`schema_version=1\`, \`fabric=roce-v2\`, sorted \`interfaces\`, \`pfc_enabled=true\`, \`pfc_priority\` matching the LLD, \`ecn_enabled=true\`, \`switch_id\`, timezone-aware \`verified_at\`/\`expires_at\`, and a 64-character lowercase hexadecimal \`signature\`. The signature is HMAC-SHA256 over all fields except \`signature\`, serialized with sorted JSON keys and no whitespace. Validity must not exceed 24 hours. Missing keys, invalid signatures, mismatched interfaces/priorities or expired attestations keep the deployment gate closed. Never commit the shared key to the repository.

## Target host-network execution guardrails

The offline Python Target Agent runs as UID 0 inside its already-privileged DaemonSet because PCI driver binding writes to host sysfs. The DaemonSet mounts host `/sys`, `/lib/modules`, and `/run/openvswitch`. This is a high-privilege component: keep its ServiceAccount, mTLS identity, command lease, node placement, and network policy tightly scoped.

`target.network.host.reconcile` remains read-only by default. A host mutation is allowed only when all of the following are true:

- The command explicitly sets `execution_mode: execute`.
- The Target Agent process is UID 0.
- The deployment ConfigMap explicitly sets `TARGET_HOST_NETWORK_MUTATIONS_ENABLED=true` (the default is disabled).
- The command carries a non-empty `change_approval_id` accepted by the Control Plane workflow.
- The current command lease remains valid throughout execution.

The host command runner never invokes a shell. It accepts only the specific `ip link`, `modprobe vfio-pci`, `ovs-vsctl`, `rdma link show`, and `dcb pfc show` operations required by the reconciler. Unknown commands and arbitrary shell strings are rejected. Driver binding and OVS changes are reported as side effects; a failed operation attempts to restore the previous PCI driver and link state.

The switch-side RoCE QoS gate is independent from host-side checks. Configure the optional Kubernetes Secret `capi-system/target-agent-network-attestation` with key `hmac_key`, at least 32 random bytes, to provide `ROCE_SWITCH_QOS_ATTESTATION_HMAC_KEY`. The same key must be provisioned to the trusted Control Plane/network automation signer and this Target Agent Secret through their secret stores; it must never be sent in a task payload. If the Secret or key is absent, switch QoS evidence remains unverified and `deployment_gate_ready` stays false.

The Control Plane must pass `switch_qos_attestation` with these signed fields: `schema_version` (1), `fabric` (`roce-v2`), sorted `interfaces`, sorted `pci_addresses`, `switch_ports` mapping each interface to a physical switch port, `pfc_enabled` (`true`), `pfc_priority`, `ecn_enabled` (`true`), `switch_id`, `verified_at`, and `expires_at`. The `signature` is the lowercase hex HMAC-SHA256 over the canonical UTF-8 JSON of all fields except `signature`, serialized with sorted keys and separators `(",", ":")`. Attestations must be time-valid and expire within 24 hours of verification. Do not put the HMAC key in the task payload or Git.

For OVS-DPDK, the LLD VLAN ID is applied as the OVS Port `tag`, and the LLD MTU is applied as the DPDK Interface `mtu_request`. The DPDK PF is not emitted as a Linux/nmstate L3 interface; CIDR and gateway fields are disabled for this plane. The ordinary workload and RoCEv2 fabrics remain kernel-managed L3 interfaces on their own NICs.

A successful execute operation is not by itself a deployment acceptance. The deployment gate also requires all workload/RoCE NICs to be UP with their configured MTU, the DPDK driver transition to be complete, OVS-DPDK to be initialized and verified, and the signed switch PFC/ECN evidence to be valid. Physical switch behavior and throughput still require hardware acceptance.