#!/usr/bin/env bash
set -euo pipefail

# Install an explicitly selected and checksum-verified Metal3/CAPI release bundle.
# Discovery and staging are handled by tools/metal3_release_manager.py.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${BUNDLE_ROOT}/../.." && pwd)"
RELEASE_MANAGER="${REPO_ROOT}/tools/metal3_release_manager.py"
RELEASE_BUNDLE_ROOT="${RELEASE_BUNDLE_ROOT:-${BUNDLE_ROOT}/staged-releases}"
RELEASE_LOCK_FILE="${RELEASE_LOCK_FILE:-${RELEASE_BUNDLE_ROOT}/release-lock.candidate.json}"
STAGED_MANIFEST="${STAGED_MANIFEST:-${RELEASE_BUNDLE_ROOT}/staged-release-manifest.json}"
OFFLINE_REPO_ROOT="${OFFLINE_REPO_ROOT:-/opt/metal3/offline-repo/cluster-api}"
CLUSTERCTL_CONF_DIR="${CLUSTERCTL_CONF_DIR:-/etc/cluster-api}"
CLUSTERCTL_BIN_PATH="${CLUSTERCTL_BIN_PATH:-/usr/local/bin/clusterctl}"

if [[ ! -f "${RELEASE_LOCK_FILE}" ]] || ! python3 -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1], encoding="utf-8")).get("schema_version") == "metal3.release-lock-candidate/v1" else 1)' "${RELEASE_LOCK_FILE}"; then
  echo "[ERROR] A staged Metal3 candidate Release Lock is required. The legacy active bundle has no verified upstream CAPM3/IPAM provider manifests." >&2
  echo "Run: python3 tools/metal3_release_manager.py plan && python3 tools/metal3_release_manager.py stage && python3 tools/metal3_release_manager.py verify" >&2
  exit 1
fi

# Derive selected versions from the candidate lock; explicit env still wins.
if [[ -z "${CAPI_VERSION:-}" || -z "${CAPM3_VERSION:-}" || -z "${IPAM_VERSION:-}" || -z "${BMO_VERSION:-}" ]]; then
  LOCK_VERSIONS="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["cluster_api_version"], d["metal3_capm3_version"], d["ipam_version"], d["bmo_version"])' "${RELEASE_LOCK_FILE}")"
  read -r LOCK_CAPI LOCK_CAPM3 LOCK_IPAM LOCK_BMO <<< "${LOCK_VERSIONS}"
  CAPI_VERSION="${CAPI_VERSION:-${LOCK_CAPI}}"
  CAPM3_VERSION="${CAPM3_VERSION:-${LOCK_CAPM3}}"
  IPAM_VERSION="${IPAM_VERSION:-${LOCK_IPAM}}"
  BMO_VERSION="${BMO_VERSION:-${LOCK_BMO}}"
fi
STAGED_PROVIDERS="${STAGED_PROVIDERS:-${RELEASE_BUNDLE_ROOT}/clusterctl-repo/providers}"

CORE_SRC="${STAGED_PROVIDERS}/core-cluster-api/${CAPI_VERSION}"
BOOTSTRAP_SRC="${STAGED_PROVIDERS}/bootstrap-kubeadm/${CAPI_VERSION}"
CONTROL_PLANE_SRC="${STAGED_PROVIDERS}/control-plane-kubeadm/${CAPI_VERSION}"
CAPM3_SRC="${STAGED_PROVIDERS}/infrastructure-metal3/${CAPM3_VERSION}"
IPAM_SRC="${STAGED_PROVIDERS}/ipam-metal3/${IPAM_VERSION}"
BMO_SRC="${RELEASE_BUNDLE_ROOT}/manifests/releases/bmo-${BMO_VERSION}/baremetal-operator.yaml"
CLUSTERCTL_SRC="${CORE_SRC}/clusterctl-linux-amd64"

for required in \
  "${CORE_SRC}/core-components.yaml" "${CORE_SRC}/metadata.yaml" \
  "${BOOTSTRAP_SRC}/bootstrap-components.yaml" "${BOOTSTRAP_SRC}/metadata.yaml" \
  "${CONTROL_PLANE_SRC}/control-plane-components.yaml" "${CONTROL_PLANE_SRC}/metadata.yaml" \
  "${CAPM3_SRC}/infrastructure-components.yaml" "${CAPM3_SRC}/metadata.yaml" \
  "${IPAM_SRC}/ipam-components.yaml" "${IPAM_SRC}/metadata.yaml" \
  "${BMO_SRC}"; do
  if [[ ! -s "${required}" ]]; then
    echo "[ERROR] Missing selected upstream release asset: ${required}" >&2
    exit 1
  fi
done

mkdir -p \
  "${OFFLINE_REPO_ROOT}/core-cluster-api/${CAPI_VERSION}" \
  "${OFFLINE_REPO_ROOT}/bootstrap-kubeadm/${CAPI_VERSION}" \
  "${OFFLINE_REPO_ROOT}/control-plane-kubeadm/${CAPI_VERSION}" \
  "${OFFLINE_REPO_ROOT}/infrastructure-metal3/${CAPM3_VERSION}" \
  "${OFFLINE_REPO_ROOT}/ipam-metal3/${IPAM_VERSION}" \
  "${OFFLINE_REPO_ROOT}/baremetal-operator/${BMO_VERSION}" \
  "${CLUSTERCTL_CONF_DIR}"

cp "${CORE_SRC}/core-components.yaml" "${OFFLINE_REPO_ROOT}/core-cluster-api/${CAPI_VERSION}/"
cp "${CORE_SRC}/metadata.yaml" "${OFFLINE_REPO_ROOT}/core-cluster-api/${CAPI_VERSION}/"
cp "${BOOTSTRAP_SRC}/bootstrap-components.yaml" "${OFFLINE_REPO_ROOT}/bootstrap-kubeadm/${CAPI_VERSION}/"
cp "${BOOTSTRAP_SRC}/metadata.yaml" "${OFFLINE_REPO_ROOT}/bootstrap-kubeadm/${CAPI_VERSION}/"
cp "${CONTROL_PLANE_SRC}/control-plane-components.yaml" "${OFFLINE_REPO_ROOT}/control-plane-kubeadm/${CAPI_VERSION}/"
cp "${CONTROL_PLANE_SRC}/metadata.yaml" "${OFFLINE_REPO_ROOT}/control-plane-kubeadm/${CAPI_VERSION}/"
cp "${CAPM3_SRC}/infrastructure-components.yaml" "${OFFLINE_REPO_ROOT}/infrastructure-metal3/${CAPM3_VERSION}/"
cp "${CAPM3_SRC}/metadata.yaml" "${OFFLINE_REPO_ROOT}/infrastructure-metal3/${CAPM3_VERSION}/"
cp "${IPAM_SRC}/ipam-components.yaml" "${OFFLINE_REPO_ROOT}/ipam-metal3/${IPAM_VERSION}/"
cp "${IPAM_SRC}/metadata.yaml" "${OFFLINE_REPO_ROOT}/ipam-metal3/${IPAM_VERSION}/"
cp "${BMO_SRC}" "${OFFLINE_REPO_ROOT}/baremetal-operator/${BMO_VERSION}/"

cat > "${CLUSTERCTL_CONF_DIR}/clusterctl.yaml" <<EOF
providers:
  - name: "cluster-api"
    url: "file://${OFFLINE_REPO_ROOT}/core-cluster-api/${CAPI_VERSION}/core-components.yaml"
    type: "CoreProvider"
  - name: "kubeadm"
    url: "file://${OFFLINE_REPO_ROOT}/bootstrap-kubeadm/${CAPI_VERSION}/bootstrap-components.yaml"
    type: "BootstrapProvider"
  - name: "kubeadm"
    url: "file://${OFFLINE_REPO_ROOT}/control-plane-kubeadm/${CAPI_VERSION}/control-plane-components.yaml"
    type: "ControlPlaneProvider"
  - name: "metal3"
    url: "file://${OFFLINE_REPO_ROOT}/infrastructure-metal3/${CAPM3_VERSION}/infrastructure-components.yaml"
    type: "InfrastructureProvider"
  - name: "metal3"
    url: "file://${OFFLINE_REPO_ROOT}/ipam-metal3/${IPAM_VERSION}/ipam-components.yaml"
    type: "IPAMProvider"
images:
  all:
    repository: "registry.metal3.local:5000"
  cert-manager:
    repository: "registry.metal3.local:5000/cert-manager"
IRONIC_HOST: "10.240.10.20"
IRONIC_K8S_INIT_IP: "10.240.10.20"
GITHUB_ACCESS: "false"
OFFLINE_AIRGAP: "true"
EOF

echo "[clusterctl-offline] Installed CAPI ${CAPI_VERSION}, CAPM3 ${CAPM3_VERSION}, IPAM ${IPAM_VERSION}, BMO ${BMO_VERSION}."
echo "[clusterctl-offline] BMO manifest staged at ${OFFLINE_REPO_ROOT}/baremetal-operator/${BMO_VERSION}/."
echo "[clusterctl-offline] Ironic image version is pinned separately by the candidate release lock; OCI digest verification remains a required promotion gate."
