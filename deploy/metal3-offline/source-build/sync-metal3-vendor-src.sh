#!/usr/bin/env bash
set -euo pipefail

# Jump-Host Pre-Sync Utility (Run ONLY on internet-connected staging host before air-gapping)
# 在中转构建机预先冻结拉取指定版本 Metal3 源码并执行 go mod vendor，输出可离线摆渡的 vendor-src-metal3.tar.gz
# 注意：生产部署阶段与离线编译阶段严禁运行此脚本或连接公网 GitHub

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
LOCK_FILE="${SCRIPT_DIR}/metal3-sources-lock.json"
RELEASE_LOCK_FILE="${RELEASE_LOCK_FILE:-${REPO_ROOT}/deploy/metal3-offline/release-lock.json}"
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

readarray -t SOURCE_TAGS < <(python3 - "${RELEASE_LOCK_FILE}" "${LOCK_FILE}" <<'PY'
import json
import sys
from pathlib import Path

release = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
legacy = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
defaults = {item["name"]: item["pinned_tag"] for item in legacy["components"]}

def tag(component: str, field: str) -> str:
    upstream = release.get("upstream", {}).get(component, {})
    selected = upstream.get("tag") or release.get(field) or defaults[component]
    if component == "ironic":
        selected = selected.removesuffix("-offline")
    return selected

for component, field in (
    ("bmo", "bmo_version"),
    ("capm3", "metal3_capm3_version"),
    ("ipam", "ipam_version"),
    ("ironic", "ironic_version"),
):
    print(tag(component, field))
PY
)
BMO_TAG="${SOURCE_TAGS[0]}"
CAPM3_TAG="${SOURCE_TAGS[1]}"
IPAM_TAG="${SOURCE_TAGS[2]}"
IRONIC_TAG="${SOURCE_TAGS[3]}"

fetch_pinned_repo "baremetal-operator" "https://github.com/metal3-io/baremetal-operator.git" "${BMO_TAG}" "true"
fetch_pinned_repo "cluster-api-provider-metal3" "https://github.com/metal3-io/cluster-api-provider-metal3.git" "${CAPM3_TAG}" "true"
fetch_pinned_repo "ip-address-manager" "https://github.com/metal3-io/ip-address-manager.git" "${IPAM_TAG}" "true"
fetch_pinned_repo "ironic-image" "https://github.com/metal3-io/ironic-image.git" "${IRONIC_TAG}" "false"

python3 - "${STAGE_DIR}" "${BMO_TAG}" "${CAPM3_TAG}" "${IPAM_TAG}" "${IRONIC_TAG}" <<'PY'
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
names = ("baremetal-operator", "cluster-api-provider-metal3", "ip-address-manager", "ironic-image")
tags = dict(zip(names, sys.argv[2:], strict=True))
document = {
    "schema_version": "metal3-offline-source-lock/v2",
    "policy": "ZERO_GITHUB_AT_DEPLOY_AND_BUILD",
    "components": [
        {
            "name": name,
            "pinned_tag": tags[name],
            "pinned_commit_sha": (root / name / ".pinned-commit-sha").read_text().strip(),
        }
        for name in names
    ],
}
(root / "metal3-sources-lock.json").write_text(
    json.dumps(document, indent=2) + "\\n", encoding="utf-8"
)
PY
(cd "${STAGE_DIR}" && find . -type f ! -name 'SHA256SUMS' -exec sha256sum {} + | sort -k2 > SHA256SUMS)

tar -czf "${OUT_ARCHIVE}" -C "${REPO_ROOT}/vendor-src" "metal3"
sha256sum "${OUT_ARCHIVE}" > "${OUT_ARCHIVE}.sha256"

echo "[DONE] Vendored Metal3 source archive created: ${OUT_ARCHIVE}"
