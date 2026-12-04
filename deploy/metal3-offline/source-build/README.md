# Metal3 源码离线构建与部署解决方案 (Zero GitHub)

为彻底解决内网/无外网环境下 Metal3 (`baremetal-operator`、`cluster-api-provider-metal3`、`ip-address-manager`、`ironic-image`) 无法直接访问 `github.com` 拉取源码、Go 依赖和 Release YAML 的问题，本目录提供**双保险离线部署体系**：

## 1. 源码离线归档与编译方案 (`GOPROXY=off` + `-mod=vendor`)

1. **在有外网的跳板构建机执行一次源码与依赖封存**（将上游源码与 `vendor/` 目录打包为离线压缩包，拷贝入隔离网的 `vendor-src/metal3/`）：
   - `baremetal-operator` (`v0.7.1`) -> 执行 `go mod vendor`，打包为 `vendor-src/metal3/baremetal-operator.tar.gz`
   - `cluster-api-provider-metal3` (`v1.8.0`) -> 执行 `go mod vendor`，打包为 `vendor-src/metal3/cluster-api-provider-metal3.tar.gz`
   - `ip-address-manager` (`v1.8.0`) -> 执行 `go mod vendor`，打包为 `vendor-src/metal3/ip-address-manager.tar.gz`
   - `ironic-image` (`26.1.0`) -> 同步 RPM/Python wheelhouse 离线源，打包为 `vendor-src/metal3/ironic-image.tar.gz`
2. **在隔离网/离线构建机纯离线源码编译与出包**（全程 `--network=none` + `GOPROXY=off` + `GOFLAGS=-mod=vendor`）：
   ```bash
   ./deploy/metal3-offline/source-build/build-metal3-from-source.sh
   ```
   脚本会同时编译本仓库 `backend-go/` 内的 **EPH-Agent** 与 **Target-Agent**，自动收集 CRD bases YAML，打包所有 `.tar` 镜像并可选推送至本地私有镜像库 `registry.metal3.local:5000`。

## 2. 本地 `clusterctl` Provider 仓库与全离线部署链路

针对 `clusterctl init --infrastructure metal3` 默认访问 GitHub Release API 的问题：
- 使用 `deploy/metal3-offline/clusterctl-repo/clusterctl.yaml` 与 `scripts/init-offline-clusterctl-repo.sh` 将所有 Provider URL 重定向至 `file:///opt/metal3/offline-repo/cluster-api/...`，并将镜像全部重写为 `registry.metal3.local:5000`。
- 阶段一（EPH 引导节点）：运行 `deploy-offline.sh` 加载内存态 `EPH-Live OS` 与 `metal3-eph-agent-inmem` Static Pod，同步部署离线 Ironic（绑定 K8s Init 网络 `10.240.10.20`）和 BMO/CAPM3/IPAM。
- 阶段二（Target 集群移交与混合池落地）：运行 `scripts/pivot-to-target.sh` 完成 `clusterctl move`，下发 `05-capi-hybrid-pools-cluster.yaml`（Pool 1 KubeVirt VM 池 + Pool 2 CNF Pod 池 + `chronyd` 层级授时 + OS 内置 `kubeadm/kubelet`）与 `06-kubevirt-kubeovn-rookceph-planes.yaml`（Rook-Ceph Init `10.242.20.0/24` + External `10.241.10.0/24` + Kube-OVN VLAN 200）。
