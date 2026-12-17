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
def tag(component: str, field: str) -> str:
    upstream = (release.get("upstream") or {}).get(component, {})
    selected = upstream.get("tag") or release.get(field)
    if not selected:
        raise SystemExit(f"release lock is missing {field}; refusing to fall back to a stale source tag")
    if component == "ironic":
        selected = selected.removesuffix("-offline")
    return selected

for component, field in (
    ("bmo", "bmo_version"),
    ("capm3", "metal3_capm3_version"),
    ("ipam", "metal3_ipam_version"),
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

python3 - "${STAGE_DIR}" "${RELEASE_LOCK_FILE}" "${BMO_TAG}" "${CAPM3_TAG}" "${IPAM_TAG}" "${IRONIC_TAG}" <<'PY'
import hashlib
import json
import sys
from pathlib import Path

stage = Path(sys.argv[1])
release_path = Path(sys.argv[2])
release = json.loads(release_path.read_text(encoding="utf-8"))
lock_path = Path(__file__).resolve().parent / "metal3-sources-lock.json"
lock = json.loads(lock_path.read_text(encoding="utf-8"))
names = (
    "baremetal-operator",
    "cluster-api-provider-metal3",
    "ip-address-manager",
    "ironic-image",
)
tags = dict(zip(names, sys.argv[3:], strict=True))
field = {
    "baremetal-operator": "bmo_version",
    "cluster-api-provider-metal3": "metal3_capm3_version",
    "ip-address-manager": "metal3_ipam_version",
    "ironic-image": "ironic_version",
}
for item in lock["components"]:
    name = item.get("name")
    if name not in tags:
        continue
    sha = (stage / name / ".pinned-commit-sha").read_text().strip()
    old_tag = item.get("pinned_tag")
    old_sha = item.get("pinned_commit_sha")
    if old_tag == tags[name] and old_sha and old_sha != sha:
        raise SystemExit(
            f"{name} tag {tags[name]} moved from {old_sha} to {sha}; refusing a mutable tag"
        )
    item["pinned_tag"] = tags[name]
    item["pinned_commit_sha"] = sha
    for key in ("target_image", "tarball"):
        if isinstance(item.get(key), str) and isinstance(old_tag, str):
            item[key] = item[key].replace(old_tag, tags[name])
lock["schema_version"] = "metal3-offline-source-lock/v2"
lock["release_lock_path"] = str(release_path.relative_to(release_path.parents[2]))
lock["release_lock_sha256"] = hashlib.sha256(release_path.read_bytes()).hexdigest()
lock["generated_from_release_lock"] = True
lock_path.write_text(json.dumps(lock, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
PY
python3 "${REPO_ROOT}/tools/verify_metal3_source_lock.py" \
  --release-lock "${RELEASE_LOCK_FILE}" \
  --source-lock "${LOCK_FILE}"
(cd "${STAGE_DIR}" && find . -type f ! -name 'SHA256SUMS' -exec sha256sum {} + | sort -k2 > SHA256SUMS)

tar -czf "${OUT_ARCHIVE}" -C "${REPO_ROOT}/vendor-src" "metal3"
sha256sum "${OUT_ARCHIVE}" > "${OUT_ARCHIVE}.sha256"

echo "[DONE] Vendored Metal3 source archive created: ${OUT_ARCHIVE}"
