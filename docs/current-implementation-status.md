# Current Implementation and Readiness Status

Last reviewed: 2026-12-17  
Repository: `Jasonzhu12397/AI-Stack-Agent-GUI`  
Branch: `main`

This document describes this repository only. It does not describe the separate Rust-first `AI-Agent-Stack` repository.

## Status vocabulary

- **IMPLEMENTED** — implementation exists in the repository; this does not imply production readiness.
- **UNIT TESTED** — relevant automated tests pass in the tested environment.
- **SIMULATED** — behavior is modeled or uses fake/simulation adapters; not a real infrastructure operation.
- **PARTIAL** — some components exist, but the end-to-end contract is incomplete.
- **NOT VERIFIED** — required evidence has not been produced.
- **HARDWARE BLOCKED** — physical acceptance is not complete.

## Runtime baseline

| Component | Observed implementation | Status / qualification |
|---|---|---|
| Web console | React, TypeScript, Vite | Implemented; validate with frontend CI |
| Web application/API | TypeScript/Express entrypoint `server.ts` | Prototype/runtime path; not the Rust service |
| Metal3 service | Go under `backend-go/` | Separate service; Go CI/test status must be checked per commit |
| EPH-Agent | Python under `apps/eph_agent/` | Modules exist; full boot-to-bootstrap acceptance remains |
| Target-Agent | Python under `apps/target_agent/` | Modules exist; complete pivot and worker acceptance remains |
| Agent transport | Python package under `packages/agent_transport/` | mTLS/task/lease code exists; distributed race/replay/recovery tests remain |
| Offline image factory | Shell/Python and image build workflows | Simulation and metadata paths exist; real image build/boot evidence is required |
| Rust backend | Not the current GUI repository runtime | Target architecture belongs to the separate main product |
| Django | Deprecated | Must not be reintroduced |

## Confirmed documentation and implementation caveats

1. A passing offline image-factory workflow is not proof of a real disk image. The build path has a simulation default; record the exact execution mode and artifact evidence.
2. The Release Manager must propagate the selected CAPI/CAPM3/IPAM/BMO/Ironic versions consistently through the API, UI, provider manifests, OCI digests, binary checksums and image factory. A version string alone is not a verified release.
3. The CAPI selection field mapping between UI and Go release planning must be consistent and covered by an API-level test.
4. Release activation must not publish an active lock until all required artifacts and verification gates have passed. Candidate and active locks must not diverge from the lock consumed by Image Center/deployment.
5. Release Manager tests must load the repository catalog in CI rather than silently skipping when a relative path is wrong.
6. Asynchronous cluster deployment must return a detached state snapshot and synchronize background state updates; run race-enabled tests.
7. Python Agent package/contract CI and frontend typecheck/test/build failures must be treated as blockers until the current workflow run proves green.
8. The current release lock has previously contained unresolved or placeholder digest values. Only real upstream checksum/digest verification plus artifact inspection can close this gap.
9. KVM/KubeVirt readiness requires host kernel modules, CPU virtualization support, `/dev/kvm`, and node-level readiness evidence. Guest-side `qemu-guest-agent` is not proof of host KVM support.
10. The EPH-to-Target flow must prove the ordered lifecycle: bootstrap, pivot, BMH ownership reconciliation, worker provisioning, Target postflight, then EPH cleanup. Each stage needs retry, rollback and failure tests.
11. Agent task handling needs tests for duplicate claims, lease expiry/fencing, cancellation, idempotent result submission, process restart and capability/version validation.
12. Ironic production connectivity must enforce certificate verification and an explicit trusted CA policy; HTTP should not be accepted as a production default.

These are tracked review findings and closure requirements. Re-check the current code and CI before labeling an item fixed; do not infer that it remains unchanged if a later commit has addressed it.

## Metal3 end-to-end acceptance gates

| Gate | Evidence required | Current readiness |
|---|---|---|
| Shared model inference | EPH/Target use the Control Plane inference endpoint over HTTPS/mTLS; no provider API key in Agent secrets/images | Partial; trace and test the complete inference path |
| Agent identity | Separate EPH/Target identities, cluster binding, rotation and revocation | Not fully verified |
| Task protocol | Claim, lease renewal, cancellation, checkpoint, replay protection, idempotent result and recovery tests | Partial |
| EPH bootstrap | Bootable live ISO, RAM-root behavior, preinstalled kubeadm/kubelet/containerd/CNI and healthy control plane | Not hardware verified |
| Metal3 control stack | Ironic, BMO, CAPM3, IPAM, CRDs, webhooks, certificates and BMH reconciliation | Not end-to-end verified |
| CAPI lifecycle | Target cluster creation, control-plane readiness, worker provisioning and supported version skew | Not end-to-end verified |
| Pivot and ownership | Backup, clusterctl move, inventory reconciliation, BMH ownership transfer, rollback | Not end-to-end verified |
| Target OS and KubeVirt | Preinstalled Kubernetes binaries, KVM host modules, `/dev/kvm`, KubeVirt readiness | Not hardware verified |
| Offline artifacts | Real binaries, SHA256, provider manifests, OCI digests, SBOM/provenance and image contents | Partial; validate one immutable lock |
| Physical acceptance | Sushy-tools integration followed by at least one physical BMC-managed server; preserve logs and artifacts | HARDWARE BLOCKED |

## Release and version policy

- Keep Kubernetes, CAPI core/bootstrap/control-plane, CAPM3, IPAM, BMO and Ironic versions in one compatibility-aware release plan.
- Distinguish **latest upstream**, **supported**, **compatible**, **staged**, **built** and **tested**. These terms are not interchangeable.
- Resolve exact artifacts and checksums before promoting a candidate lock.
- Do not hard-code old provider versions into build logic.
- EPH, Target bare-metal and KubeVirt Target node images must derive from the same approved Kubernetes/runtime lock unless a documented compatibility exception exists.

## Updating this document

When code changes, update the relevant status row with:
1. commit SHA and changed paths;
2. exact test/build command and result;
3. artifact identifiers and checksums, where applicable;
4. whether the evidence is simulated, unit-tested, integration-tested or hardware-tested;
5. remaining limitations and rollback behavior.
