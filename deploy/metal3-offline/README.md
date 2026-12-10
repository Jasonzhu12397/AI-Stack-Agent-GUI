# Metal3 源码全离线编译与两阶段裸金属部署体系 (Zero GitHub)

本目录将 **Metal3 源码离线构建流水线 (`source-build/`)**、**零 GitHub `clusterctl` 本地 5 大 Provider 仓库 (`clusterctl-repo/`)**、**EPH-Live OS 纯内存 Live OS (`eph-live-os/`)**、**AI Agent Pod (`eph-agent` & `target-agent`)** 以及 **Phase 1 / Phase 2 裸金属编排清单 (`manifests/00..06`)** 完整集成在本仓库内。

> **核心承诺**：现场部署与离线构建全程禁止访问 `github.com` 或执行在线镜像拉取，所有工作负载锁定 `registry.metal3.local:5000` 与 `imagePullPolicy: Never`。当前集成控制台默认运行在 `simulation_baseline: true` 模拟验证基线；实际物理编译前需在中转构建机预同步 `vendor-src/metal3`，物理落盘前需接入真实 BMC / KVM / Ceph 实验室联调。

## 目录结构

```text
deploy/metal3-offline/
├── README.md
├── offline-images-manifest.json                 # 统一离线 OCI tar 清单 & 4 平面网段/NTP 契约
├── source-build/                                # Metal3 源码离线编译体系 (-mod=vendor / GOPROXY=off / --network=none)
│   ├── metal3-sources-lock.json                 # BMO v0.7.1 / CAPM3 v1.8.0 / IPAM v1.8.0 / Ironic 26.1.0 锁定清单
│   ├── sync-metal3-vendor-src.sh                # 中转构建机源码预同步与 go mod vendor 固化脚本 (输出 vendor-src-metal3.tar.gz)
│   ├── build-metal3-from-source.sh              # 纯离线编译打包脚本 (GOPROXY=off / -mod=vendor / --network=none)
│   ├── Dockerfile.eph-agent                     # 零外部拉取 (scratch) 打包 eph-agent 静态二进制 OCI 镜像
│   ├── Dockerfile.target-agent                  # 零外部拉取 (scratch) 打包 target-agent 静态二进制 OCI 镜像
│   └── README.md                                # 源码预缓存与构建机离线编译手册
├── clusterctl-repo/
│   ├── clusterctl.yaml                          # 指向 file:///opt/metal3/offline-repo/cluster-api/ 的零 GitHub 配置
│   └── providers/                               # 全量 5 大 Provider 离线组件清单
│       ├── core-cluster-api/v1.8.4/core-components.yaml
│       ├── bootstrap-kubeadm/v1.8.4/bootstrap-components.yaml
│       ├── control-plane-kubeadm/v1.8.4/control-plane-components.yaml
│       └── ipam-metal3/v1.8.0/ipam-components.yaml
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
│   ├── Dockerfile.eph-live-os                   # 构建 EPH-Live OS (预置 kubeadm/kubelet/clusterctl + chronyd + Go Agents)
│   ├── eph-live-init.sh                         # tmpfs 挂载 + 校验预置 kubeadm/kubelet + clusterctl init + 导入 tar
│   ├── boot-eph-live.ipxe                       # iPXE 无盘内存启动脚本 (toram rd.live.ram=1)
│   └── build-eph-live-iso.sh                    # 生成可启动 ISO 与 PXE vmlinuz/initrd 产物
├── target-node-os/
│   ├── prepare-prebaked-k8s-binaries.sh         # 中转构建机预准备 kubeadm/kubelet/kubectl/clusterctl/crictl 离线二进制
│   ├── Dockerfile.target-node-os                # 构建 Target OS (control-plane / pool1 / pool2 预置 kubeadm/kubelet + CAPI 仓库)
│   └── build-target-node-os.sh                  # 离线构建 3 类角色目标裸机 OS RootFS/QCOW2 镜像与校验清单
└── scripts/
    ├── init-offline-clusterctl-repo.sh          # 初始化 /opt/metal3/offline-repo/cluster-api 与 clusterctl.yaml 并校验 5 大 Provider
    ├── verify-offline-bundle.sh                 # 一键校验离线仓库完整性、EPH/Target OS 预置 kubeadm/kubelet、NTP 与 4 平面配置
    ├── package-offline-bundle.sh                # 打包全部离线构建脚本、清单、二进制与 OCI tar 为 tar.gz
    ├── deploy-offline.sh                        # Phase 1: EPH-Live OS + clusterctl init (EPH) + Ironic + BMO/CAPM3/IPAM 离线部署
    └── pivot-to-target.sh                       # Phase 2: Target OS clusterctl init + clusterctl move 无损 Pivot + Pool1/Pool2 + Rook-Ceph
```

## 完整两阶段裸金属部署流程

1. **中转构建机源码与二进制预同步（联网中转机仅执行一次，禁止上生产网）**：
   ```bash
   ./deploy/metal3-offline/source-build/sync-metal3-vendor-src.sh
   ./deploy/metal3-offline/target-node-os/prepare-prebaked-k8s-binaries.sh
   ```
2. **源码离线编译与 OS 镜像构建（离线构建机）**：
   ```bash
   ./deploy/metal3-offline/source-build/build-metal3-from-source.sh
   ./deploy/metal3-offline/target-node-os/build-target-node-os.sh all
   ./deploy/metal3-offline/scripts/verify-offline-bundle.sh
   ./deploy/metal3-offline/eph-live-os/build-eph-live-iso.sh
   ./deploy/metal3-offline/scripts/package-offline-bundle.sh
   ```
3. **Phase 1 — 隔离现场 EPH-Live OS 引导（在 EPH Node OS 安装 Cluster API，禁止 GitHub）**：
   ```bash
   tar -xzf metal3-offline-bundle.tar.gz && cd metal3-offline-bundle
   ./scripts/deploy-offline.sh
   ```
4. **Phase 2 — 目标 OS Control-Plane 初始化 Cluster API 并执行 `clusterctl move` 无损 Pivot**：
   ```bash
   TARGET_KUBECONFIG=/etc/kubernetes/target-admin.conf ./scripts/pivot-to-target.sh
   ```
   - **EPH-Live OS & Target OS 均已预置 `/usr/bin/kubeadm`、`/usr/bin/kubelet`、`/usr/bin/kubectl`、`/usr/local/bin/clusterctl`** 及 `/opt/metal3/offline-repo/cluster-api`，零现场下载。
   - **Master (`control-plane`)** 同步外部上游 NTP 并在 K8s Init 网 `10.240.10.20` 授时。
   - **Pool 1 / Pool 2 Worker** 强制同步 `10.240.10.20`，使用系统预置 `kubeadm` / `kubelet` 加入，分别隔离运行 **KubeVirt 3PP VNF VM** 与 **云原生 CNF Pod**，通过 **Kube-OVN VLAN 200** (`10.250.0.0/16`) 与 **Rook-Ceph 双网** (`clusterNet: 10.242.20.0/24`, `publicNet: 10.241.10.0/24`) 持久化。
