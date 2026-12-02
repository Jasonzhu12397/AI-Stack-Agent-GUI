#!/usr/bin/env bash
set -euo pipefail

# Build reproducible EPH-Live OS artifacts from this repository (Zero git clone)
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
OUT_DIR="${REPO_ROOT}/dist-offline/eph-live-os"
mkdir -p "${OUT_DIR}"

echo "[EPH-Live OS Builder] Using local repository at ${REPO_ROOT} (no git clone)..."
cd "${REPO_ROOT}"

# 1. 编译静态 Go 二进制 (eph-agent 与 target-agent)
if command -v go >/dev/null 2>&1; then
  echo "[1/3] Compiling static Go binaries for EPH-Live OS..."
  mkdir -p "${OUT_DIR}/bin"
  (cd backend-go && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o "${OUT_DIR}/bin/eph-agent" ./cmd/eph-agent)
  (cd backend-go && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o "${OUT_DIR}/bin/target-agent" ./cmd/target-agent)
fi

# 2. 构建 EPH-Live OS 容器镜像并导出 SquashFS / ISO 制品（如宿主存在 docker/buildctl）
if command -v docker >/dev/null 2>&1; then
  echo "[2/3] Building EPH-Live OS image via Dockerfile.eph-live-os..."
  docker build -f deploy/metal3-offline/eph-live-os/Dockerfile.eph-live-os \
    -t registry.enterprise.internal/metal3/eph-live-os:v2.4.0 .
  docker save -o "${OUT_DIR}/eph-live-os-rootfs-v2.4.0.tar" registry.enterprise.internal/metal3/eph-live-os:v2.4.0
else
  echo "[2/3] Docker daemon not present; staging manifest & binary layout for offline ISO packager."
fi

# 3. 写入校验和与 PXE 启动配置
cp deploy/metal3-offline/eph-live-os/boot-eph-live.ipxe "${OUT_DIR}/boot-eph-live.ipxe"
cp deploy/metal3-offline/eph-live-os/eph-live-init.sh "${OUT_DIR}/eph-live-init.sh"
(cd "${OUT_DIR}" && find . -maxdepth 2 -type f ! -name 'SHA256SUMS' -exec sha256sum {} + > SHA256SUMS)

echo "[3/3] EPH-Live OS artifacts generated under ${OUT_DIR}"
