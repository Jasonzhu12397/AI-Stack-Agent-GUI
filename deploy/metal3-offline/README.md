# Metal3 全离线部署与 EPH-Live OS 仓库内集成目录

本目录将 Metal3 (BMO + Ironic + CAPM3)、EPH-Live OS（纯内存 Live OS）以及运行在内存 Pod 中的 AI Agent（`eph-agent` & `target-agent`）的所有部署清单、构建脚本与镜像清单**直接内置于本代码仓库**中。

> **零 `git clone` · 全离线（Air-Gapped）交付**：现场实施无需联网拉取 GitHub 代码或 DockerHub/Quay 镜像。

## 目录结构

```text
deploy/metal3-offline/
├── README.md
├── offline-images-manifest.json          # 离线 OCI 镜像清单（imagePullPolicy: Never）
├── manifests/
│   ├── 00-namespaces-rbac.yaml           # 命名空间与零信任最小权限 RBAC
│   ├── 01-ironic-stack-offline.yaml      # 离线 Ironic / Inspector / Httpd / Dnsmasq
│   ├── 02-bmo-capm3-offline.yaml         # 仓库内置 BareMetal Operator 与 CAPM3 控制器
│   ├── 03-eph-agent-inmem-pod.yaml       # EPH-Live OS 内存态 AI Agent Static Pod (emptyDir: Memory)
│   └── 04-target-agent-offline-ds.yaml   # 目标集群 Target-Agent 离线 DaemonSet
├── eph-live-os/
│   ├── Dockerfile.eph-live-os            # 构建 EPH-Live OS (SquashFS + Static Go eph-agent)
│   ├── eph-live-init.sh                  # 内存 tmpfs + overlayfs 启动与导入离线 OCI 包
│   ├── boot-eph-live.ipxe                # iPXE 无盘内存启动脚本 (toram rd.live.ram=1)
│   └── build-eph-live-iso.sh             # 生成可启动 ISO 与 PXE vmlinuz/initrd 产物
└── scripts/
    ├── package-offline-bundle.sh         # 在有网构建机打包全部仓库部署代码 + OCI tar 包
    └── deploy-offline.sh                 # 在离线现场一键校验 SHA-256 并导入部署（无 git clone）
```

## 快速离线部署步骤

1. **在构建机制作离线包（直接读取当前仓库，不执行 `git clone`）**：
   ```bash
   ./deploy/metal3-offline/eph-live-os/build-eph-live-iso.sh
   ./deploy/metal3-offline/scripts/package-offline-bundle.sh
   ```
2. **拷贝 `dist-offline/metal3-offline-bundle.tar.gz` 到隔离环境运行**：
   ```bash
   tar -xzf metal3-offline-bundle.tar.gz
   cd metal3-offline-bundle
   ./scripts/deploy-offline.sh
   ```
3. **EPH-Live OS 无盘内存启动**：
   - 引导节点通过 `boot-eph-live.ipxe` 或 `eph-live-os-v2.4.0-amd64.iso` 全量加载至物理内存 (`tmpfs` + `overlayfs`)。
   - 引导节点的 AI Agent (`metal3-eph-agent-inmem`) 以 `Static Pod` 运行在内存 `emptyDir (medium: Memory)` 中，目标裸金属磁盘全程保持零写入，直到 Ironic 开始烧录目标集群镜像。
