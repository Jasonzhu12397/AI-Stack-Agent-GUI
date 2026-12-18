# 文档中心

[简体中文](README.md) | [English](README.en.md)

本文档索引对应 `AI-Stack-Agent-GUI` 当前仓库。历史设计、目标架构和当前实现状态分开管理。

## 项目入口与状态

- [项目 README（中文）](../README.zh-CN.md) · [English](../README.en.md)
- [当前实现状态（中文）](current-implementation-status.zh-CN.md) · [English](current-implementation-status.en.md)
- [验证矩阵](verification-matrix.md)
- [能力清单](capability-status.md)

## 架构与开发

- [架构基线](architecture-baseline.md)
- [架构设计 V2](architecture-v2.md)
- [ADR 0001：历史技术选型（中文）](adr/0001-technology-stack-and-executable-skeleton.zh-CN.md) · [English](adr/0001-technology-stack-and-executable-skeleton.en.md)
- [工程开发手册（中文）](vibe-coding.md) · [English](vibe-coding.en.md)

## 网络与 Data Fabric

- [Data Fabric 与网络总体设计（中文）](network-fabric.zh-CN.md) · [English](network-fabric.md)

## 安全与集成

- [威胁模型（中文）](threat-model.zh-CN.md) · [English](threat-model.en.md)
- [OAuth 配置（中文）](integrations/oauth-setup.zh-CN.md) · [English](integrations/oauth-setup.en.md)

## Metal3 / Kubernetes

- [Release 管理（中文）](metal3-release-management.zh-CN.md) · [English](metal3-release-management.en.md)
- [Kubernetes 版本升级（中文）](kubernetes-version-upgrades.zh-CN.md) · [English](kubernetes-version-upgrades.en.md)
- [共享推理与硬件验收（中文）](metal3-shared-inference-and-hardware-acceptance.zh-CN.md) · [English](metal3-shared-inference-and-hardware-acceptance.en.md)
- [Metal3 离线部署指南](../deploy/metal3-offline/README.md)
- [Metal3 源码离线构建（中文）](../deploy/metal3-offline/source-build/README.md) · [English](../deploy/metal3-offline/source-build/README.en.md)

## 文档维护规则

- 功能状态必须区分代码存在、单元测试、契约测试、集成测试、模拟和硬件验收。
- 版本号必须标注发现日期和状态；候选版本不能写成已部署版本。
- 行为变化时，同一变更更新中英文文档、当前实现状态和验证矩阵。
- 历史 ADR 保留决策背景，但必须标注是否已被后续实现或决策取代。
- 不得把 Omni 部署结果当作 Metal3 验收证据。
