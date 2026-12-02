#!/usr/bin/env bash
set -euo pipefail

# Package complete Metal3 Offline Deployment Bundle directly from this repository (Zero git clone)
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
BUNDLE_DIR="${REPO_ROOT}/dist-offline/metal3-offline-bundle"
ARCHIVE_PATH="${REPO_ROOT}/dist-offline/metal3-offline-bundle.tar.gz"

rm -rf "${BUNDLE_DIR}"
mkdir -p "${BUNDLE_DIR}/manifests" "${BUNDLE_DIR}/eph-live-os" "${BUNDLE_DIR}/scripts" "${BUNDLE_DIR}/images" "${BUNDLE_DIR}/artifacts" "${BUNDLE_DIR}/bin"

echo "[Packager] Bundling vendored Metal3 manifests, EPH-Live OS & scripts from ${REPO_ROOT}..."
cp -r "${REPO_ROOT}/deploy/metal3-offline/manifests/." "${BUNDLE_DIR}/manifests/"
cp -r "${REPO_ROOT}/deploy/metal3-offline/eph-live-os/." "${BUNDLE_DIR}/eph-live-os/"
cp -r "${REPO_ROOT}/deploy/metal3-offline/scripts/." "${BUNDLE_DIR}/scripts/"
cp "${REPO_ROOT}/deploy/metal3-offline/offline-images-manifest.json" "${BUNDLE_DIR}/offline-images-manifest.json"
cp "${REPO_ROOT}/deploy/metal3-offline/README.md" "${BUNDLE_DIR}/README.md"

if command -v go >/dev/null 2>&1; then
  (cd "${REPO_ROOT}/backend-go" && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o "${BUNDLE_DIR}/bin/eph-agent" ./cmd/eph-agent)
  (cd "${REPO_ROOT}/backend-go" && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o "${BUNDLE_DIR}/bin/target-agent" ./cmd/target-agent)
fi

(cd "${BUNDLE_DIR}" && find . -type f ! -name 'SHA256SUMS' -exec sha256sum {} + > SHA256SUMS)
tar -czf "${ARCHIVE_PATH}" -C "${REPO_ROOT}/dist-offline" "metal3-offline-bundle"
sha256sum "${ARCHIVE_PATH}" > "${ARCHIVE_PATH}.sha256"

echo "[Packager] Offline bundle ready: ${ARCHIVE_PATH} (Zero git clone required)"
