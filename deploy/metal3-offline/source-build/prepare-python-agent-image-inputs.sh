#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
BUNDLE_ROOT="${REPO_ROOT}/deploy/metal3-offline"
ASSET_ROOT="${REPO_ROOT}/deploy/offline/assets"
WHEELHOUSE="${ASSET_ROOT}/wheels"
BIN_DIR="${ASSET_ROOT}/bin"
PYTHON="${PYTHON:-python3}"

command -v "${PYTHON}" >/dev/null 2>&1 || {
  echo "[ERROR] Python 3.12 is required on the transit build host." >&2
  exit 1
}
"${PYTHON}" -c 'import sys; raise SystemExit(0 if sys.version_info[:2] == (3, 12) else 1)' || {
  echo "[ERROR] Python 3.12 is required to prepare the offline Agent wheelhouse." >&2
  exit 1
}
command -v sha256sum >/dev/null 2>&1 || {
  echo "[ERROR] sha256sum is required." >&2
  exit 1
}

mkdir -p "${WHEELHOUSE}" "${BIN_DIR}"
for binary in kubectl clusterctl; do
  source_path="${BUNDLE_ROOT}/k8s-bins/${binary}"
  [[ -x "${source_path}" ]] || {
    echo "[ERROR] Missing executable ${source_path}; stage the selected Release Lock binaries first." >&2
    exit 1
  }
  install -m 0755 "${source_path}" "${BIN_DIR}/${binary}"
done

echo "[Agent-Assets] Downloading binary-only wheels for Python 3.12..."
"${PYTHON}" -m pip download --only-binary=:all: --dest "${WHEELHOUSE}" \
  "httpx>=0.27,<1.0" \
  "pydantic>=2.8,<3.0" \
  "PyYAML>=6.0,<7.0" \
  "Jinja2>=3.1,<4.0" \
  "psycopg[binary]>=3.2,<4.0"

(
  cd "${ASSET_ROOT}"
  find wheels bin -type f -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
)
echo "[Agent-Assets] Offline Python Agent wheelhouse and Kubernetes CLI assets staged at ${ASSET_ROOT}"
