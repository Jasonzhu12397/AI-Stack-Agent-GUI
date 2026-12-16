#!/usr/bin/env bash
# Stage the OCI registry and regctl binaries that the air-gapped node needs to
# serve and import the image bundle. CI must run this before building the ISO;
# the binaries are intentionally not committed to git.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
OUT="${ROOT}/deploy/metal3-offline/k8s-bins"
REGISTRY_VERSION="2.8.3"
REGCTL_VERSION="0.8.3"
REGISTRY_SHA="8be11cd37a7d43b87e2a2ad11eb5d14dc64d15a040a37485e7e1cbb4c6c9dd37"
REGCTL_SHA="b4f352d3acbe5cd3d2255ebac618a0f8da80b72f16ec30182275cb891f5e6ee5"
mkdir -p "${OUT}" /tmp/metal3-registry-tools
fetch() {
  local url="$1" dest="$2" sha="$3"
  if [ -f "${dest}" ] && echo "${sha}  ${dest}" | sha256sum -c - >/dev/null 2>&1; then
    return 0
  fi
  curl -fsSL -o "${dest}" "${url}"
  echo "${sha}  ${dest}" | sha256sum -c -
}
if [ ! -x "${OUT}/registry" ]; then
  curl -fsSL -o /tmp/metal3-registry-tools/registry.tar.gz \
    "https://github.com/distribution/distribution/releases/download/v${REGISTRY_VERSION}/registry_${REGISTRY_VERSION}_linux_amd64.tar.gz"
  tar -xzf /tmp/metal3-registry-tools/registry.tar.gz -C /tmp/metal3-registry-tools registry
  echo "${REGISTRY_SHA}  /tmp/metal3-registry-tools/registry" | sha256sum -c -
  install -m 0755 /tmp/metal3-registry-tools/registry "${OUT}/registry"
fi
if [ ! -x "${OUT}/regctl" ]; then
  fetch "https://github.com/regclient/regclient/releases/download/v${REGCTL_VERSION}/regctl-linux-amd64" "${OUT}/regctl" "${REGCTL_SHA}"
  chmod 0755 "${OUT}/regctl"
fi

"${OUT}/regctl" version >/dev/null
"${OUT}/registry" --version
