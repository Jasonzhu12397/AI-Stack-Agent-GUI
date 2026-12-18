# Nova Atlas — AI Agent Studio and Metal3 Control Plane

**Language:** [简体中文](README.zh-CN.md) | [English](README.en.md) | [Bilingual index](README.md)

Nova Atlas is a general-purpose AI Agent Studio and infrastructure automation control plane. This repository contains the web console, TypeScript/Express application service, Go Metal3 service, Python EPH/Target agents, and offline image/deployment toolchain.

> **Implementation truth:** documentation separates code presence, automated test coverage, simulated execution, and real hardware acceptance. A successful simulation or CI workflow does not prove that a bootable image was produced or that bare-metal provisioning works.

## Documentation

- [Current implementation status and open gaps](docs/current-implementation-status.md)
- [Product architecture and requirements](docs/architecture-v2.md)
- [Architecture baseline](docs/architecture-baseline.md)
- [Data Fabric and Network Architecture](docs/network-fabric.md) · [简体中文](docs/network-fabric.zh-CN.md)
- [Metal3 release management](docs/metal3-release-management.md)
- [Kubernetes/CAPI/Metal3 version upgrades](docs/kubernetes-version-upgrades.md)
- [Shared inference and hardware acceptance](docs/metal3-shared-inference-and-hardware-acceptance.md)
- [Verification matrix](docs/verification-matrix.md)
- [Security threat model](docs/threat-model.md)
- [Fully offline Metal3 deployment guide](deploy/metal3-offline/README.md)
- [Development conventions](docs/vibe-coding.md)

## Repository runtime

| Area | Current implementation |
|---|---|
| Web UI | React + TypeScript + Vite |
| Web application/API prototype | TypeScript + Express, started with `npm run dev` |
| Metal3 service | Go service under `backend-go/`, built and run separately |
| Infrastructure agents | Python EPH-Agent and Target-Agent |
| Agent communication | Shared mTLS transport, task claiming and lease protocol |
| Offline tooling | Shell/Python build, staging and verification tools |
| Rust backend | Target architecture for the separate main product; not this GUI repository's current runtime |
| Django | Deprecated. Do not add Django dependencies, services, migrations or compatibility shims. |

## Quick start

Requirements: Node.js 22+, npm 10+, Go 1.22+ for the Go service and tests, and Python 3.12+ for Agent and image tooling.

```bash
npm ci
npm run lint
npm test
npm run dev
```

The web console is available at `http://localhost:3000`.

Build and start the Go service separately:

```bash
npm run build:go
npm run dev:backend
```

The web development server and Go service have separate entry points. Check the current configuration and routes before integrating services; do not assume they listen on the same port.

## Metal3 deployment mode

Metal3 is an independent deployment mode. Omni is a separate mode and does not replace Metal3. The intended Metal3 lifecycle is:

1. Bootstrap a single-node Kubernetes environment on EPH.
2. Deploy and verify the CAPI, CAPM3, IPAM, BMO and Ironic control stack.
3. Execute CAPI pivot after the Target cluster is ready.
4. Reconcile and transfer BMH resource ownership.
5. Provision and scale Target workers through Target-Agent.
6. Clean up EPH only after the Target control plane, workers and critical services pass health checks.

Every transition requires persisted state, idempotency, recovery behavior and auditable postflight evidence. The existence of individual modules is not proof of a complete end-to-end workflow.

## Version management

Kubernetes, CAPI, CAPM3, IPAM, BMO and Ironic must be managed through a compatibility catalog and a unified Release Lock. Version selection must propagate to real provider manifests, OCI image digests, Kubernetes binary SHA256 values, EPH/Target OS images and deployment manifests. Changing a UI default or version string alone is not a completed upgrade.

## Acceptance limitations

**Real hardware acceptance has not been established.** Actual ISO/QCOW2 builds, boot tests, full provider reconciliation, physical BMC-managed provisioning, complete EPH-to-Target pivot and failure-recovery tests remain mandatory acceptance gates.

## Development rules

- Document observed repository behavior, not intended behavior as if it were shipped.
- Keep secrets out of source, public manifests, logs and browser responses.
- Treat model output, plugin data, MCP metadata and external callbacks as untrusted input.
- Enforce least privilege, mTLS identity, bounded requests, idempotency and auditable state transitions.
- Keep source code and comments in English.
- Never reintroduce Django or describe simulated paths as production-ready.

## Documentation index

- [Full documentation index — Chinese](docs/README.md) · [English](docs/README.en.md)
- [Current implementation status — Chinese](docs/current-implementation-status.zh-CN.md) · [English](docs/current-implementation-status.en.md)
- [Metal3 release management — Chinese](docs/metal3-release-management.zh-CN.md) · [English](docs/metal3-release-management.en.md)
- [Shared inference and hardware acceptance — Chinese](docs/metal3-shared-inference-and-hardware-acceptance.zh-CN.md) · [English](docs/metal3-shared-inference-and-hardware-acceptance.en.md)
- [OAuth setup — Chinese](docs/integrations/oauth-setup.zh-CN.md) · [English](docs/integrations/oauth-setup.en.md)
- [Security threat model — Chinese](docs/threat-model.zh-CN.md) · [English](docs/threat-model.en.md)
