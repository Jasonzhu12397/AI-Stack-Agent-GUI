# Current Implementation and Readiness Status

Updated: 2026-12-17  
Repository: `Jasonzhu12397/AI-Stack-Agent-GUI`  
Branch: `main`

This file describes this GUI repository only, not the separate Rust-first main product.

## Status vocabulary

- **IMPLEMENTED:** code exists; production readiness is not implied.
- **UNIT TESTED:** relevant automated tests passed in the stated environment.
- **SIMULATED:** fake adapters or simulated state are used, not real infrastructure operations.
- **PARTIAL:** components exist but the end-to-end contract is incomplete.
- **NOT VERIFIED:** required evidence has not been produced.
- **HARDWARE BLOCKED:** physical acceptance is incomplete.

## Runtime baseline

| Component | Current implementation | Qualification |
|---|---|---|
| Web console | React, TypeScript, Vite | Validate against current frontend CI |
| Web application/API | TypeScript/Express, `server.ts` | Current application prototype path; not Rust |
| Metal3 service | Go under `backend-go/` | Separate service; validate Go build/tests per commit |
| EPH-Agent | Python under `apps/eph_agent/` | Modules exist; physical boot/bootstrap not accepted |
| Target-Agent | Python under `apps/target_agent/` | Modules exist; full pivot/worker acceptance incomplete |
| Agent transport | Python under `packages/agent_transport/` | mTLS/task/lease code exists; distributed race/recovery remains |
| Offline image factory | Shell/Python and image workflows | Simulation/metadata paths exist; real image and boot evidence required |
| Rust backend | Not this GUI repository's current runtime | Target architecture belongs to the separate main product |
| Django | Deprecated | Must not be reintroduced |

## Known gaps and closure conditions

1. A passing offline image CI workflow does not prove a real disk image was built. Record execution mode, artifact, checksum and boot evidence.
2. Selected CAPI/CAPM3/IPAM/BMO/Ironic versions must propagate consistently through API, UI, provider manifests, OCI digests, binary checksums and Image Factory.
3. CAPI field mapping between the UI and Go Release Planner must be consistent and covered by an API-level test.
4. Activate a Release Lock only after every required artifact and verification gate passes. Candidate and active locks must match what Image Center/deployment consumes.
5. Release Manager tests must load the repository catalog in CI; path errors must not be hidden by skipped tests.
6. Async cluster deployment must return a detached state snapshot and synchronize background updates; add race-enabled tests.
7. Python Agent package/contracts CI and frontend typecheck/test/build failures block release until a current workflow run is green.
8. Unresolved or placeholder digests are not artifact verification. Verify official upstream SHA256 and local artifacts.
9. KVM/KubeVirt readiness requires host kernel modules, CPU virtualization, `/dev/kvm` and node readiness evidence. Guest `qemu-guest-agent` does not prove host KVM support.
10. Prove the ordered EPH-to-Target lifecycle: bootstrap, pivot, BMH ownership reconciliation, worker provisioning, Target postflight, then EPH cleanup. Test retry, rollback and failure recovery at every stage.
11. Test duplicate task claims, lease-expiry fencing, cancellation, idempotent result submission, process restart and Agent capability/version validation.
12. Production Ironic connectivity must verify certificates and use an explicit trusted CA policy; do not default to HTTP.

These are review findings and closure requirements. Re-check current code and CI before marking any item fixed; later commits may have changed the implementation.

## Metal3 acceptance gates

| Gate | Required evidence | Readiness |
|---|---|---|
| Shared model inference | EPH/Target call Control Plane inference over HTTPS/mTLS; no provider key in Agent secrets/images | Partial; trace and test the complete path |
| Agent identity | Separate identities, cluster binding, certificate rotation/revocation | Not fully verified |
| Task protocol | Claim, lease renewal, cancellation, checkpoint, replay protection, idempotent result and recovery tests | Partial |
| EPH bootstrap | Bootable Live ISO, RAM-root, preinstalled kubeadm/kubelet/containerd/CNI, healthy control plane | Not hardware verified |
| Metal3 control stack | Ironic, BMO, CAPM3, IPAM, CRDs, webhooks, certificates and BMH reconciliation | Not end-to-end verified |
| CAPI lifecycle | Target cluster creation, control-plane readiness, worker provisioning and version-skew validation | Not end-to-end verified |
| Pivot and ownership | Backup, clusterctl move, inventory reconciliation, BMH ownership transfer and rollback | Not end-to-end verified |
| Target OS/KubeVirt | Preinstalled Kubernetes binaries, KVM host modules, `/dev/kvm`, KubeVirt readiness | Not hardware verified |
| Offline artifacts | Real binaries, SHA256, provider manifests, OCI digests, SBOM/provenance and image contents | Partial; unify under one Release Lock |
| Physical acceptance | Sushy-tools followed by at least one physical BMC-managed server; preserve logs/artifacts | **HARDWARE BLOCKED** |

## Release policy

- Manage Kubernetes, CAPI core/bootstrap/control-plane, CAPM3, IPAM, BMO and Ironic through one compatibility-aware release plan.
- Distinguish latest upstream, supported, compatible, staged, built and tested versions.
- Promote a candidate lock only after artifact and checksum verification.
- Do not hard-code obsolete provider versions in build logic.
- EPH, Target bare-metal and KubeVirt Target node images should use the same approved Kubernetes/runtime lock unless a compatibility exception is documented.

## Required status update evidence

For each change, record commit SHA, changed paths, exact test command/result, artifact identifiers/checksums, evidence level (simulation/unit/integration/hardware), remaining limitations and rollback behavior.
