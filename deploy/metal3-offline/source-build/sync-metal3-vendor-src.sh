#!/usr/bin/env bash
set -euo pipefail

# Jump-Host Pre-Sync Utility (Run ONLY on internet-connected staging host before air-gapping)
# 在中转构建机预先冻结拉取指定版本 Metal3 源码并执行 go mod vendor，输出可离线摆渡的 vendor-src-metal3.tar.gz
# 注意：生产部署阶段与离线编译阶段严禁运行此脚本或连接公网 GitHub

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
LOCK_FILE="${SCRIPT_DIR}/metal3-sources-lock.json"
STAGE_DIR="${STAGE_DIR:-${REPO_ROOT}/vendor-src/metal3}"
OUT_ARCHIVE="${OUT_ARCHIVE:-${REPO_ROOT}/dist-offline/vendor-src-metal3.tar.gz}"

mkdir -p "${STAGE_DIR}" "$(dirname "${OUT_ARCHIVE}")"

fetch_pinned_repo() {
  local name="$1"
  local url="$2"
  local tag="$3"
  local do_vendor="$4"
  local dest="${STAGE_DIR}/${name}"

  echo "[JumpHost-Sync] Fetching pinned upstream ref ${name}@${tag} from ${url}..."
  rm -rf "${dest}"
  mkdir -p "${dest}"
  git -C "${dest}" init -q
  git -C "${dest}" remote add origin "${url}"
  git -C "${dest}" fetch --depth 1 origin "refs/tags/${tag}:refs/tags/${tag}" || git -C "${dest}" fetch --depth 1 origin "${tag}"
  git -C "${dest}" checkout -q FETCH_HEAD
  git -C "${dest}" rev-parse HEAD > "${dest}/.pinned-commit-sha"
  rm -rf "${dest}/.git"

  if [ "${do_vendor}" = "true" ] && [ -f "${dest}/go.mod" ]; then
    echo "[JumpHost-Sync] Running go mod vendor for ${name}..."
    (cd "${dest}" && go mod vendor && go mod verify)
  fi
}

echo "================================================================="
echo "  Metal3 中转构建机源码预同步与 Vendor 固化 (Jump Host Only)"
echo "================================================================="

if ! command -v git >/dev/null 2>&1 || ! command -v go >/dev/null 2>&1; then
  echo "[ERROR] Jump-host sync requires git and go toolchain >= 1.22." >&2
  exit 1
fi

fetch_pinned_repo "baremetal-operator" "https://github.com/metal3-io/baremetal-operator.git" "v0.7.1" "true"
fetch_pinned_repo "cluster-api-provider-metal3" "https://github.com/metal3-io/cluster-api-provider-metal3.git" "v1.8.0" "true"
fetch_pinned_repo "ip-address-manager" "https://github.com/metal3-io/ip-address-manager.git" "v1.8.0" "true"
fetch_pinned_repo "ironic-image" "https://github.com/metal3-io/ironic-image.git" "26.1.0" "false"

cp "${LOCK_FILE}" "${STAGE_DIR}/metal3-sources-lock.json"
(cd "${STAGE_DIR}" && find . -type f ! -name 'SHA256SUMS' -exec sha256sum {} + | sort -k2 > SHA256SUMS)

tar -czf "${OUT_ARCHIVE}" -C "${REPO_ROOT}/vendor-src" "metal3"
sha256sum "${OUT_ARCHIVE}" > "${OUT_ARCHIVE}.sha256"

echo "[DONE] Vendored Metal3 source archive created: ${OUT_ARCHIVE}"
