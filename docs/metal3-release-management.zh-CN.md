# Metal3 Release 版本管理

## 决策与版本定义

Metal3 离线栈不能永久固定在仓库历史版本上。必须跟进上游发布，同时保持版本选择可复现并经过兼容性检查。Release Manager 区分：

1. **上游最新稳定版**：最新非 Draft、非 Pre-release 发布。
2. **上游最新受支持稳定版**：处于项目公开支持窗口内的最新稳定版。
3. **最新兼容稳定组合**：满足 Kubernetes/CAPI/CAPM3/IPAM/BMO/Ironic 兼容约束的最新受支持版本组合。

生产候选版本必须使用第三类。Pre-release 只能用于实验室评估，不能未经审批自动晋升。

## 有日期的候选基线

仓库记录了 2026-12-16 观察到的候选基线：

| 组件 | 当时的候选版本 | 上游仓库 |
|---|---:|---|
| Kubernetes | v1.37.4 | kubernetes/kubernetes |
| CAPI + clusterctl | v1.14.5 | kubernetes-sigs/cluster-api |
| CAPM3 | v1.14.3 | metal3-io/cluster-api-provider-metal3 |
| IPAM | v1.14.3 | metal3-io/ip-address-manager |
| BMO | v0.14.3 | metal3-io/baremetal-operator |
| Ironic | v39.0.1 | metal3-io/ironic-image |

**这些只是有日期的候选值，不代表当前实时最新版本，也不代表已经暂存、部署或通过硬件测试。** 创建新候选版本前必须重新发现上游版本并检查兼容矩阵。不得把这些补丁版本硬编码到构建逻辑中。

Metal3 官方支持政策和 CAPI 兼容矩阵是权威依据。单个组件受支持，不代表所有跨项目组合均已通过集成测试。BMO/Ironic/CAPM3 的准确组合仍需通过端到端晋升门禁。

参考：
- https://book.metal3.io/version_support.html
- https://cluster-api.sigs.k8s.io/reference/versions
- https://cluster-api.sigs.k8s.io/reference/releases/releases.html
- https://kubernetes.io/releases/

## 发现、计划、暂存和验证

```bash
# 发现上游稳定版和预发布标签
python3 tools/metal3_release_manager.py discover

# 生成最新受支持兼容稳定组合候选
python3 tools/metal3_release_manager.py plan

# 检查兼容矩阵后也可以逐项指定准确版本
python3 tools/metal3_release_manager.py plan \
  --kubernetes <version> --capi <version> --capm3 <version> \
  --ipam <version> --bmo <version> --ironic <version>

# 暂存真实上游制品并校验 SHA256
python3 tools/metal3_release_manager.py stage
python3 tools/metal3_release_manager.py verify
```

Pre-release 需要显式实验室参数。`--allow-unsupported` 只用于实验，不能使不受支持的组合变成生产安全组合。

Planner 必须拒绝 CAPM3/IPAM 次版本不一致、CAPI/CAPM3 发布列车不匹配、不受支持的 BMO/Ironic 版本线，以及上游兼容矩阵中不存在的 Kubernetes/CAPI 组合。Plan 成功不代表 Provider 集成测试通过。

## 离线 Provider 暂存

候选包必须包含真实上游制品：CAPI core、kubeadm bootstrap/control-plane、clusterctl 元数据、CAPM3、IPAM、BMO，以及来源 URL 和 SHA256。

安装到本地 file-based clusterctl 仓库的示例：

```bash
RELEASE_BUNDLE_ROOT=deploy/metal3-offline/staged-releases \
RELEASE_LOCK_FILE=deploy/metal3-offline/staged-releases/release-lock.candidate.json \
STAGED_MANIFEST=deploy/metal3-offline/staged-releases/staged-release-manifest.json \
OFFLINE_REPO_ROOT=/opt/metal3/offline-repo/cluster-api \
CLUSTERCTL_CONF_DIR=/etc/cluster-api \
bash deploy/metal3-offline/scripts/init-offline-clusterctl-repo.sh
```

安装器必须使用候选 Lock 中的准确版本，不能静默覆盖 Active Lock。旧版本 Active Lock 可以继续保留，直到新候选通过全部晋升门禁。不能因为 Plan 或 Stage 成功就称候选版本已经激活。

## 自动化

`.github/workflows/metal3-release-watch.yml` 设计为每周发现上游版本、发布报告，并支持手动指定版本和暂存。它不会自动晋升 Active Lock，也不会自动部署新版本。

## 晋升门禁

候选版本必须完成以下事项才能称为生产就绪：

1. 上游 manifests 和 metadata 已暂存并通过 SHA256 校验。
2. kubeadm、kubelet、kubectl、clusterctl、containerd、runc、CNI plugins、crictl 与所选版本一致，且通过官方校验和验证。
3. 所有 OCI 镜像已镜像到本地仓库，并以不可变 digest 固定。
4. CRD、API 契约、Webhook、转换行为和 clusterctl init/upgrade 验证通过。
5. CAPM3、BMO、IPAM、Ironic、CAPI 通过 Sushy-tools/metal3-dev-env 集成测试。
6. EPH Bootstrap、BMH 生命周期、CAPI 集群创建、EPH→Target Pivot 和回滚/恢复测试通过。
7. 候选晋升必须原子更新 Image Center 和部署流程共同消费的唯一 Active Lock。

Plan 或 Stage 成功不等于硬件部署成功。未解析哈希、占位 digest、可变 tag 或未验证镜像均阻止晋升。
