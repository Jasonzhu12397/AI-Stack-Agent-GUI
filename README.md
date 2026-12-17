# Nova Atlas — AI Agent Studio & Metal3 Control Plane

[简体中文](README.zh-CN.md) | [English](README.en.md)

Nova Atlas is an AI Agent Studio and infrastructure automation control plane. This repository contains the web console, TypeScript/Express application server, Go Metal3 service, Python EPH/Target agents and offline image/deployment tooling.

> **Implementation truth:** documentation distinguishes code present, automated tests, simulated execution and real hardware acceptance. A passing simulation or CI workflow is not proof of a bootable image or successful physical bare-metal deployment.

## Start here

- Chinese documentation: [README.zh-CN.md](README.zh-CN.md)
- English documentation: [README.en.md](README.en.md)
- [Current implementation and readiness status](docs/current-implementation-status.md)
- [Architecture and product requirements](docs/architecture-v2.md)
- [Metal3 release management](docs/metal3-release-management.md)
- [Kubernetes and provider version upgrades](docs/kubernetes-version-upgrades.md)
- [Shared inference and hardware acceptance](docs/metal3-shared-inference-and-hardware-acceptance.md)
- [Verification matrix](docs/verification-matrix.md)
- [Threat model](docs/threat-model.md)
- [Offline Metal3 deployment guide](deploy/metal3-offline/README.md)

## Repository runtime at a glance

| Area | Current implementation in this repository |
|---|---|
| Web UI | React + TypeScript + Vite |
| Web application/API prototype | TypeScript + Express, started by `npm run dev` |
| Metal3 service | Go service under `backend-go/`, started separately |
| Infrastructure agents | Python EPH-Agent and Target-Agent |
| Agent transport | Shared mTLS transport and task/lease protocol |
| Offline tooling | Shell/Python build, staging and verification tools |
| Rust backend | Architectural direction for the separate main product; not the current runtime of this GUI repository |
| Django | Deprecated; do not add Django dependencies, services, migrations or compatibility shims |

## Quick start

Requirements: Node.js 22+, npm 10+, Go 1.22+ for Go service/tests, Python 3.12+ for Agent and image tooling.

```bash
npm ci
npm run lint
npm test
npm run dev
```

The web console starts at `http://localhost:3000`. The Go service can be built and run separately:

```bash
npm run build:go
npm run dev:backend
```

Check the actual API routes and service ports in the current configuration before integrating another service; do not assume the web development server and Go service share the same listener.

## Important Metal3 status

Metal3 is an independent deployment mode; Omni is another deployment mode and does not replace Metal3. The intended Metal3 lifecycle is EPH bootstrap → CAPI/Metal3 control plane → Target pivot → BMH ownership reconciliation → Target worker provisioning → EPH cleanup. Each transition must be backed by persisted state, idempotency and postflight evidence.

The release manager must select compatible Kubernetes, CAPI, CAPM3, IPAM, BMO and Ironic versions from a versioned release catalog. A version label alone is not sufficient: provider manifests, OCI digests, Kubernetes binaries and OS images must be staged and verified against one release lock.

**Do not treat the current repository as hardware-accepted.** Real ISO/QCOW2 builds, boot tests, full provider reconciliation, physical BMC provisioning, complete EPH-to-Target pivot and recovery tests remain explicit acceptance gates. See [current status](docs/current-implementation-status.md).

## Development rules

- Work against the repository's actual implementation; update docs when behavior changes.
- Keep secrets out of source, manifests, logs and browser responses.
- Treat model output, plugin data, MCP metadata and external callbacks as untrusted input.
- Use least-privilege RBAC, mTLS identities, bounded requests, idempotency keys and auditable state transitions.
- Keep source code and code comments in English.
- Do not introduce Django or describe simulated paths as production-ready.

## Documentation / 文档中心

- [中文文档索引](docs/README.md) · [English documentation index](docs/README.en.md)
