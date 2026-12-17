# Metal3 源码离线构建与部署

本目录提供在隔离环境中准备和构建 Metal3 组件的工具。离线能力必须通过实际制品验证，不能根据脚本名称或仅生成元数据的工作流成功就推断已完成。

## 1. 由 Release Lock 驱动源码准备

使用选定的 Candidate Release Lock 作为 Kubernetes 和 Metal3 组件版本的唯一依据。不要把历史示例中的固定旧版本复制到新构建流程。

在可联网的制品准备机上：

1. 使用 Release Manager 发现并选择兼容的 Kubernetes/CAPI/CAPM3/IPAM/BMO/Ironic 版本组合。
2. 下载准确的上游源码归档和构建依赖。
3. 记录源码 URL、不可变 revision 和 SHA256。
4. Vendor Go 依赖，并准备 RPM/Python wheelhouse 或其他必需软件包缓存。
5. 将验证后的输入制品打包，传入隔离构建环境。

只将验证过的归档放入预期的 `vendor-src/metal3/` 目录。传输前必须根据当前构建脚本确认实际归档名称和路径。

## 2. 离线构建

`metal3-sources-lock.json` 必须由当前 `release-lock.json` 生成，并为 BMO/CAPM3/IPAM/Ironic 记录不可变 40 位 commit SHA。构建脚本会在编译前执行 `tools/verify_metal3_source_lock.py`，版本、Release Lock 摘要或源码 commit 任一不一致都会失败；禁止回退到旧静态源码版本。

隔离构建机确认所有依赖已经暂存后执行：

```bash
./deploy/metal3-offline/source-build/build-metal3-from-source.sh
```

在支持的情况下必须禁用网络，并使用 Vendor 依赖（例如 `GOPROXY=off`、`-mod=vendor`）。缺少必需源码树、依赖、镜像归档或校验和时必须失败。必需制品不得使用 `|| true` 忽略错误。

记录准确构建模式、命令输出、生成文件、SHA256、SBOM 和来源证明。必须检查生成的镜像和二进制，不能只看脚本退出码。

## 3. 离线 clusterctl Provider 仓库

本地 clusterctl 仓库必须包含 Candidate Release Lock 所选版本的真实 Release Manifest 和元数据。Provider URL 应指向本地 file-based 仓库，OCI 镜像必须按不可变 digest 存在于本地 Registry。

只修改旧 Manifest 中的镜像 tag 不代表 Provider 已升级。必须针对所选版本验证 CRD、Webhook、Metadata 和 `clusterctl init/upgrade`。

## 4. Metal3 两阶段流程

1. **EPH Bootstrap：** 启动 EPH，建立 Bootstrap Kubernetes 控制面，安装 Ironic/BMO/CAPM3/IPAM/CAPI，并等待 Controller 和 CRD Ready。
2. **Target Provisioning 与 Pivot：** 创建 Target 控制面和 Worker，获取 CAPI 生成的 Target kubeconfig，执行受保护的 `clusterctl move`，协调 BMH 所有权并运行 postflight。
3. **EPH 清理：** 只有 Target 控制面、Worker、网络、NTP、存储和 KubeVirt 必需检查通过后才允许清理。

Omni 是独立部署模式，不能作为 Metal3 已完成的证据。

## 5. 验证门禁

- 每个源码归档和二进制都必须通过记录的 SHA256 校验。
- 验证 Provider Manifest 和 OCI 镜像 digest。
- EPH、Target 裸金属和 KubeVirt Target Node 镜像必须使用同一批准的 Kubernetes/runtime 版本。
- 检查 kubeadm/kubelet/kubectl/clusterctl 确实存在于镜像中且可执行。
- KubeVirt 必须验证 Host KVM 模块、CPU 虚拟化标志和 `/dev/kvm`；仅有 Guest 工具不够。
- 在阻断网络出口的情况下执行离线部署。
- 构建真实 ISO/QCOW2，检查内容并完成启动测试。
- 执行 CAPI/BMH 生命周期、Pivot、重试、回滚和故障恢复测试。

仅生成元数据或模拟构建不是真实镜像构建。物理 BMC 验收仍是独立门禁。
