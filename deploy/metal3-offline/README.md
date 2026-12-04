# Metal3 源码全离线编译与两阶段裸金属部署体系 (Zero GitHub)

本目录将 **Metal3 源码离线构建流水线 (`source-build/`)**、**零 GitHub `clusterctl` 本地 Provider 仓库 (`clusterctl-repo/`)**、**EPH-Live OS 纯内存 Live OS (`eph-live-os/`)**、**AI Agent Pod (`eph-agent` & `target-agent`)** 以及 **Phase 1 / Phase 2 裸金属编排清单 (`manifests/00..06`)** 完整集成在本仓库内。

> **核心承诺**：现场部署与离线构建全程禁止访问 `github.com` 或执行在线镜像拉取，所有工作负载锁定 `registry.metal3.local:5000` 与 `imagePullPolicy: Never`。

## 目录结构

```text
deploy/metal3-offline/
├── README.md
├── offline-images-manifest.json                 # 统一离线 OCI tar 清单 & 4 平面网段/NTP 契约
├── source-build/                                # Metal3 源码离线编译体系 (-mod=vendor / GOPROXY=off)
│   ├── metal3-sources-lock.json                 # BMO v0.7.1 / CAPM3 v1.8.0 / IPAM v1.8.0 / Ironic 26.1.0 锁定清单
│   ├── build-metal3-from-source.sh              # 纯离线编译打包脚本 (--network=none, 零联网拉包)
│   └── README.md                                # 源码预缓存与构建机离线编译手册
├── clusterctl-repo/
│   └── clusterctl.yaml                          # 指向 file:///opt/metal3/offline-repo/cluster-api/ 的零 GitHub 配置
├── manifests/
│   ├── 00-namespaces-rbac.yaml                  # 命名空间与零信任最小权限 RBAC
│   ├── 01-ironic-stack-offline.yaml             # 离线 Ironic Stack (K8s Init IP 10.240.10.20)
│   ├── 02-bmo-capm3-offline.yaml                # 自源码构建的 BMO + CAPM3 + IPAM 控制器
│   ├── 03-eph-agent-inmem-pod.yaml              # EPH-Live OS 内存态 AI Agent Static Pod (emptyDir: Memory)
│   ├── 04-target-agent-offline-ds.yaml          # 目标集群 Target-Agent AI Pod DaemonSet
│   ├── 05-capi-hybrid-pools-cluster.yaml        # CAPI 控制面 + Pool 1 (VNF VM) + Pool 2 (CNF Pod) + chronyd
│   └── 06-kubevirt-kubeovn-rookceph-planes.yaml # KubeVirt(Pool1) + Kube-OVN(VLAN 200) + Rook-Ceph(双存储网)
├── cloud-init/
│   ├── eph-node-cloud-init.yaml
│   ├── target-node-cloud-init.yaml
│   └── metal3data-cloudinit-template.yaml
├── eph-live-os/
│   ├── Dockerfile.eph-live-os                   # 构建 EPH-Live OS (SquashFS + chronyd + Go Agents)
│   ├── eph-live-init.sh                         # tmpfs 挂载 + 校验预置 kubeadm/kubelet + 启动 chronyd + 导入 tar
│   ├── boot-eph-live.ipxe                       # iPXE 无盘内存启动脚本 (toram rd.live.ram=1)
│   └── build-eph-live-iso.sh                    # 生成可启动 ISO 与 PXE vmlinuz/initrd 产物
└── scripts/
    ├── init-offline-clusterctl-repo.sh          # 初始化 /opt/metal3/offline-repo/cluster-api 与 clusterctl.yaml
    ├── package-offline-bundle.sh                # 打包全部离线构建脚本、清单、二进制与 OCI tar 为 tar.gz
    ├── deploy-offline.sh                        # Phase 1: EPH-Live OS + Ironic + BMO/CAPM3/IPAM 离线部署
    └── pivot-to-target.sh                       # Phase 2: clusterctl move 无损 Pivot + Pool1/Pool2 + Rook-Ceph
```

## 完整两阶段裸金属部署流程

1. **源码离线构建 Metal3 控制器与 Agent 镜像（构建机）**：
   ```bash
   ./deploy/metal3-offline/source-build/build-metal3-from-source.sh
   ./deploy/metal3-offline/eph-live-os/build-eph-live-iso.sh
   ./deploy/metal3-offline/scripts/package-offline-bundle.sh
   ```
2. **Phase 1 — 隔离现场 EPH-Live OS 引导（同步外部 NTP，禁止 GitHub）**：
   ```bash
   tar -xzf metal3-offline-bundle.tar.gz && cd metal3-offline-bundle
   ./scripts/deploy-offline.sh
   ```
3. **Phase 2 — `clusterctl move` 无损 Pivot 至目标集群并落地 4 平面**：
   ```bash
   TARGET_KUBECONFIG=/etc/kubernetes/target-admin.conf ./scripts/pivot-to-target.sh
   ```
   - **Master (`control-plane`)** 同步外部上游 NTP 并在 K8s Init 网 `10.240.10.20` 授时。
   - **Pool 1 / Pool 2 Worker** 强制同步 `10.240.10.20`，使用系统预置 `kubeadm` / `kubelet` 加入，分别隔离运行 **KubeVirt 3PP VNF VM** 与 **云原生 CNF Pod**，通过 **Kube-OVN VLAN 200** (`10.250.0.0/16`) 与 **Rook-Ceph 双网** (`clusterNet: 10.242.20.0/24`, `publicNet: 10.241.10.0/24`) 持久化。
