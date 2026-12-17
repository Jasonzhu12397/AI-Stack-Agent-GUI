# ADR 0001: Technology Selection, Execution Contracts and Runnable Skeleton

**Status: Historical decision (Accepted on 2026-11-01; implementation and architecture boundaries have since evolved).**

> This ADR records the initial technology decision and does not override current repository facts. See the [README](../../README.en.md) and [current implementation status](../current-implementation-status.en.md). When this record conflicts with newer decisions or current code, use the newer decision and actual implementation.

## Context

The initial goal was a runnable, testable and auditable AI Agent Studio skeleton with a Control Plane API, Agent/Workflow workers, Web Studio, fake providers, immutable publishing, tenant isolation, audit records and a secure execution state machine.

## Historical options

1. **Python FastAPI + Celery/ARQ + React:** strong Python ecosystem, with additional multi-process coordination in a single-container development experience.
2. **Node.js/TypeScript + Express/Vite:** shared types, OpenAPI/JSON Schema contracts and fast local tests.
3. **Premature microservices:** considered too operationally expensive before module boundaries were stable.

## Historical decision

The project selected a modular TypeScript/Express application with `/api/v1` contracts, Principal authentication, Run state machine, audit events and FakeModel/FakeTool/FakeMCPServer.

This explains the TypeScript/Express application service in the current GUI repository. It must not be interpreted as a claim that every backend service has been unified: the repository also contains a separate Go Metal3 service and Python Agents.

## Current constraints and evolution

- Current GUI repository runtime: React/TypeScript/Vite, TypeScript/Express, separate Go Metal3 service, Python EPH/Target Agents.
- Rust is the target backend direction for a separate main product; this GUI repository has not thereby become a Rust runtime.
- Django is deprecated. Do not add Django services, dependencies, migrations or compatibility layers.
- Omni and Metal3 are independent deployment modes.
- Feature status must be backed by code, tests and deployment evidence.

## Security and data principles

Do not persist plaintext credentials. Do not describe development Fake Providers as production integrations. Real external writes require an explicit environment, credentials, permissions and approval.

## Historical verification record

The original ADR recorded Node.js 22+, TypeScript 5.8+, `node:test` and a local health-check contract. This describes the validation scope at that time, not the CI state of the current HEAD.

## Unverified external dependencies

Production OIDC, real Kubernetes CRDs, remote MCP and real BMC/bare-metal operations require separate integration and acceptance evidence.
