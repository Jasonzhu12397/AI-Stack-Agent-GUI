#!/usr/bin/env bash
set -euo pipefail

# Refresh SHA-256 Lock for audited /node_files
NODE_FILES_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${NODE_FILES_DIR}"
sha256sum 99-k8s-modules.conf 99-k8s-sysctl.conf preflight-net-ntp-diag.sh > SHA256SUMS
echo "[node_files] Updated ${NODE_FILES_DIR}/SHA256SUMS"
cat SHA256SUMS
