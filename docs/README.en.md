# Documentation Index

[简体中文](README.md) | [English](README.en.md)

This index covers the current `AI-Stack-Agent-GUI` repository. Historical decisions, target architecture and current implementation status are documented separately.

## Project entry points and status

- [Project README — Chinese](../README.zh-CN.md) · [English](../README.en.md)
- [Current implementation status — Chinese](current-implementation-status.zh-CN.md) · [English](current-implementation-status.en.md)
- [Verification matrix](verification-matrix.md)
- [Capability inventory](capability-status.md)

## Architecture and development

- [Architecture baseline](architecture-baseline.md)
- [Architecture design V2](architecture-v2.md)
- [ADR 0001 — historical technology decision (Chinese)](adr/0001-technology-stack-and-executable-skeleton.zh-CN.md) · [English](adr/0001-technology-stack-and-executable-skeleton.en.md)
- [Engineering playbook — Chinese](vibe-coding.md) · [English](vibe-coding.en.md)

## Security and integrations

- [Threat model — Chinese](threat-model.zh-CN.md) · [English](threat-model.en.md)
- [OAuth setup — Chinese](integrations/oauth-setup.zh-CN.md) · [English](integrations/oauth-setup.en.md)

## Metal3 / Kubernetes

- [Release management — Chinese](metal3-release-management.zh-CN.md) · [English](metal3-release-management.en.md)
- [Kubernetes version upgrades — Chinese](kubernetes-version-upgrades.zh-CN.md) · [English](kubernetes-version-upgrades.en.md)
- [Shared inference and hardware acceptance — Chinese](metal3-shared-inference-and-hardware-acceptance.zh-CN.md) · [English](metal3-shared-inference-and-hardware-acceptance.en.md)
- [Metal3 offline deployment guide](../deploy/metal3-offline/README.md)
- [Metal3 offline source build — Chinese](../deploy/metal3-offline/source-build/README.md) · [English](../deploy/metal3-offline/source-build/README.en.md)

## Documentation maintenance rules

- Distinguish code presence, unit tests, contract tests, integration tests, simulation and hardware acceptance.
- Date version observations and label their status; candidates are not deployed releases.
- Update Chinese and English docs, implementation status and verification matrix in the same change as behavior.
- Preserve historical ADR context while marking decisions superseded by later implementation or decisions.
- Never use an Omni deployment result as evidence of Metal3 acceptance.
