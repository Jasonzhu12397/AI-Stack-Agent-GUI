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
  # Keep the currently committed offline bundle verifiable until a new candidate is staged.
  ACTIVE_LOCK="${BUNDLE_ROOT}/release-lock.json"
  if [[ ! -f "${ACTIVE_LOCK}" ]]; then
    echo "[ERROR] Neither candidate nor active release lock is available." >&2
    exit 1
  fi
  readarray -t ACTIVE_VERSIONS < <(python3 - "${ACTIVE_LOCK}" <<'PY'
import json
import sys
lock = json.load(open(sys.argv[1], encoding="utf-8"))
for key in ("cluster_api_version", "metal3_capm3_version", "bmo_version"):
    print(lock[key])
PY
)
  CAPI_VERSION="${ACTIVE_VERSIONS[0]}"
  CAPM3_VERSION="${ACTIVE_VERSIONS[1]}"
  BMO_VERSION="${ACTIVE_VERSIONS[2]}"
  LEGACY_PROVIDERS="${BUNDLE_ROOT}/clusterctl-repo/providers"
  mkdir -p "${OFFLINE_REPO_ROOT}/core-cluster-api/${CAPI_VERSION}" \
    "${OFFLINE_REPO_ROOT}/bootstrap-kubeadm/${CAPI_VERSION}" \
    "${OFFLINE_REPO_ROOT}/control-plane-kubeadm/${CAPI_VERSION}" \
    "${OFFLINE_REPO_ROOT}/infrastructure-metal3/${CAPM3_VERSION}" \
    "${OFFLINE_REPO_ROOT}/ipam-metal3/${CAPM3_VERSION}" \
    "${CLUSTERCTL_CONF_DIR}"
  cp "${LEGACY_PROVIDERS}/core-cluster-api/${CAPI_VERSION}/core-components.yaml" \
    "${OFFLINE_REPO_ROOT}/core-cluster-api/${CAPI_VERSION}/"
  cp "${LEGACY_PROVIDERS}/bootstrap-kubeadm/${CAPI_VERSION}/bootstrap-components.yaml" \
    "${OFFLINE_REPO_ROOT}/bootstrap-kubeadm/${CAPI_VERSION}/"
  cp "${LEGACY_PROVIDERS}/control-plane-kubeadm/${CAPI_VERSION}/control-plane-components.yaml" \
    "${OFFLINE_REPO_ROOT}/control-plane-kubeadm/${CAPI_VERSION}/"
  cp "${BUNDLE_ROOT}/manifests/02-bmo-capm3-offline.yaml" \
    "${OFFLINE_REPO_ROOT}/infrastructure-metal3/${CAPM3_VERSION}/infrastructure-components.yaml"
  cp "${LEGACY_PROVIDERS}/ipam-metal3/${CAPM3_VERSION}/ipam-components.yaml" \
    "${OFFLINE_REPO_ROOT}/ipam-metal3/${CAPM3_VERSION}/"
  for provider_dir in \
    "${OFFLINE_REPO_ROOT}/core-cluster-api/${CAPI_VERSION}" \
    "${OFFLINE_REPO_ROOT}/bootstrap-kubeadm/${CAPI_VERSION}" \
    "${OFFLINE_REPO_ROOT}/control-plane-kubeadm/${CAPI_VERSION}" \
    "${OFFLINE_REPO_ROOT}/infrastructure-metal3/${CAPM3_VERSION}" \
    "${OFFLINE_REPO_ROOT}/ipam-metal3/${CAPM3_VERSION}"; do
    cat > "${provider_dir}/metadata.yaml" <<'EOF'
apiVersion: clusterctl.cluster.x-k8s.io/v1alpha3
kind: Metadata
releaseSeries:
  - major: 1
    minor: 8
    contract: v1beta1
EOF
  done
  sed "s|file:///opt/metal3/offline-repo/cluster-api|file://${OFFLINE_REPO_ROOT}|g" \
    "${BUNDLE_ROOT}/clusterctl-repo/clusterctl.yaml" > "${CLUSTERCTL_CONF_DIR}/clusterctl.yaml"
  echo "[clusterctl-offline] Verified legacy active release lock; candidate release remains separate."
  exit 0
fi
if [[ ! -f "${STAGED_MANIFEST}" ]]; then
  echo "[ERROR] Staged release manifest not found: ${STAGED_MANIFEST}" >&2
  echo "Run: python3 tools/metal3_release_manager.py stage" >&2
  exit 1
fi
if [[ "${OFFLINE_REPO_ROOT}" == *" "* ]]; then
  echo "[ERROR] OFFLINE_REPO_ROOT must not contain spaces for clusterctl file:// URLs" >&2
  exit 1
fi

python3 "${RELEASE_MANAGER}" verify --manifest "${STAGED_MANIFEST}"

readarray -t RELEASE_VALUES < <(python3 - "${RELEASE_LOCK_FILE}" "${STAGED_MANIFEST}" <<'PY'
import json
import sys

lock = json.load(open(sys.argv[1], encoding="utf-8"))
manifest = json.load(open(sys.argv[2], encoding="utf-8"))
expected = {
    "kubernetes_version": lock["kubernetes_version"],
    "cluster_api_version": lock["cluster_api_version"],
    "metal3_capm3_version": lock["metal3_capm3_version"],
    "ipam_version": lock["ipam_version"],
    "bmo_version": lock["bmo_version"],
    "ironic_version": lock["ironic_version"],
}
if manifest.get("selected_versions") != expected:
    raise SystemExit("staged bundle versions do not match candidate release lock")
for key in ("cluster_api_version", "metal3_capm3_version", "ipam_version", "bmo_version"):
    print(lock[key])
PY
)

CAPI_VERSION="${RELEASE_VALUES[0]}"
CAPM3_VERSION="${RELEASE_VALUES[1]}"
IPAM_VERSION="${RELEASE_VALUES[2]}"
BMO_VERSION="${RELEASE_VALUES[3]}"

STAGED_PROVIDERS="${RELEASE_BUNDLE_ROOT}/clusterctl-repo/providers"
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
