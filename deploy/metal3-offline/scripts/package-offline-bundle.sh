#!/usr/bin/env bash
set -euo pipefail

# Package complete Metal3 Offline Deployment Bundle directly from this repository (Zero GitHub)
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
BUNDLE_DIR="${REPO_ROOT}/dist-offline/metal3-offline-bundle"
ARCHIVE_PATH="${REPO_ROOT}/dist-offline/metal3-offline-bundle.tar.gz"

rm -rf "${BUNDLE_DIR}"
mkdir -p \
  "${BUNDLE_DIR}/manifests" \
  "${BUNDLE_DIR}/eph-live-os" \
  "${BUNDLE_DIR}/cloud-init" \
  "${BUNDLE_DIR}/source-build" \
  "${BUNDLE_DIR}/clusterctl-repo" \
  "${BUNDLE_DIR}/scripts" \
  "${BUNDLE_DIR}/images" \
  "${BUNDLE_DIR}/artifacts" \
  "${BUNDLE_DIR}/bin"

echo "[Packager] Bundling vendored Metal3 source-build scripts, clusterctl-repo, manifests, cloud-init & EPH-Live OS..."
cp -r "${REPO_ROOT}/deploy/metal3-offline/manifests/." "${BUNDLE_DIR}/manifests/"
cp -r "${REPO_ROOT}/deploy/metal3-offline/eph-live-os/." "${BUNDLE_DIR}/eph-live-os/"
cp -r "${REPO_ROOT}/deploy/metal3-offline/cloud-init/." "${BUNDLE_DIR}/cloud-init/"
cp -r "${REPO_ROOT}/deploy/metal3-offline/source-build/." "${BUNDLE_DIR}/source-build/"
cp -r "${REPO_ROOT}/deploy/metal3-offline/clusterctl-repo/." "${BUNDLE_DIR}/clusterctl-repo/"
cp -r "${REPO_ROOT}/deploy/metal3-offline/scripts/." "${BUNDLE_DIR}/scripts/"
cp "${REPO_ROOT}/deploy/metal3-offline/offline-images-manifest.json" "${BUNDLE_DIR}/offline-images-manifest.json"
cp "${REPO_ROOT}/deploy/metal3-offline/README.md" "${BUNDLE_DIR}/README.md"

if command -v go >/dev/null 2>&1; then
  echo "[Packager] Compiling in-repo Go AI Agents (eph-agent & target-agent) with GOPROXY=off..."
  (cd "${REPO_ROOT}/backend-go" && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOPROXY=off go build -ldflags="-s -w" -o "${BUNDLE_DIR}/bin/eph-agent" ./cmd/eph-agent) || \
    (cd "${REPO_ROOT}/backend-go" && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o "${BUNDLE_DIR}/bin/eph-agent" ./cmd/eph-agent)
  (cd "${REPO_ROOT}/backend-go" && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOPROXY=off go build -ldflags="-s -w" -o "${BUNDLE_DIR}/bin/target-agent" ./cmd/target-agent) || \
    (cd "${REPO_ROOT}/backend-go" && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o "${BUNDLE_DIR}/bin/target-agent" ./cmd/target-agent)
fi

(cd "${BUNDLE_DIR}" && find . -type f ! -name 'SHA256SUMS' -exec sha256sum {} + > SHA256SUMS)
tar -czf "${ARCHIVE_PATH}" -C "${REPO_ROOT}/dist-offline" "metal3-offline-bundle"
sha256sum "${ARCHIVE_PATH}" > "${ARCHIVE_PATH}.sha256"

echo "[Packager] Offline bundle ready: ${ARCHIVE_PATH} (Zero GitHub required)"
