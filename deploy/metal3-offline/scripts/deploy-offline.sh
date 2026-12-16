#!/usr/bin/env bash
set -euo pipefail

# Air-Gapped Metal3 + EPH-Live OS Offline Installer
# 直接使用本仓库内置清单、源码构建产出的 OCI tar 包与本地 file:// clusterctl 仓库完成部署
# 全程禁止执行任何 github 拉取命令，不访问外网

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${BUNDLE_ROOT}/../.." && pwd)"
export KUBECONFIG="${KUBECONFIG:-/etc/kubernetes/admin.conf}"
RELEASE_BUNDLE_ROOT="${RELEASE_BUNDLE_ROOT:-${BUNDLE_ROOT}/staged-releases}"
RELEASE_LOCK_FILE="${RELEASE_LOCK_FILE:-${RELEASE_BUNDLE_ROOT}/release-lock.candidate.json}"
WITH_HYBRID_PLANES="${WITH_HYBRID_PLANES:-false}"
if [[ ! -f "${RELEASE_LOCK_FILE}" ]]; then
  echo "[ERROR] No staged candidate Release Lock found: ${RELEASE_LOCK_FILE}" >&2
  echo "The legacy v1.31.2 / CAPI v1.8.4 bundle is not accepted for new deployments." >&2
  echo "Run metal3_release_manager.py plan, stage, and verify, then build and attest all offline artifacts." >&2
  exit 1
fi
python3 - "${RELEASE_LOCK_FILE}" <<'PY'
import json
import sys
from pathlib import Path

lock = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
if lock.get("schema_version") != "metal3.release-lock-candidate/v1":
    raise SystemExit("[ERROR] Selected Release Lock is not a candidate lock.")
bundle = lock.get("offline_bundle", {})
required = ("manifests_staged", "oci_digests_pinned", "kubernetes_binaries_verified")
missing = [key for key in required if bundle.get(key) is not True]
if missing:
    raise SystemExit(
        "[ERROR] Candidate is not deployable; missing verified artifacts: "
        + ", ".join(missing)
    )
PY
readarray -t RELEASE_VALUES < <(python3 -c 'import json,sys; l=json.load(open(sys.argv[1], encoding="utf-8")); print(l["cluster_api_version"]); print(l["metal3_capm3_version"]); print(l.get("ipam_version", l["metal3_capm3_version"])); print(l.get("bmo_version", "")); print(l.get("ironic_version", "")); print(l.get("kubernetes_version", "v1.31.2"))' "${RELEASE_LOCK_FILE}")
CAPI_VERSION="${RELEASE_VALUES[0]}"
CAPM3_VERSION="${RELEASE_VALUES[1]}"
IPAM_VERSION="${RELEASE_VALUES[2]}"
BMO_VERSION="${RELEASE_VALUES[3]}"
IRONIC_VERSION="${RELEASE_VALUES[4]}"
KUBERNETES_VERSION="${RELEASE_VALUES[5]}"
export RELEASE_BUNDLE_ROOT RELEASE_LOCK_FILE

echo "================================================================="
echo "  Metal3 + EPH-Live OS 全离线部署程序 (Zero GitHub)"
echo "================================================================="

if [ -f "${BUNDLE_ROOT}/SHA256SUMS" ]; then
  echo "[1/5] Verifying SHA-256 integrity of offline manifests & artifacts..."
  (cd "${BUNDLE_ROOT}" && sha256sum -c SHA256SUMS)
fi

echo "[2/5] Initializing local air-gapped clusterctl provider repository (/opt/metal3/offline-repo)..."
if [ -x "${SCRIPT_DIR}/init-offline-clusterctl-repo.sh" ]; then
  RELEASE_BUNDLE_ROOT="${RELEASE_BUNDLE_ROOT}" \
    RELEASE_LOCK_FILE="${RELEASE_LOCK_FILE}" \
    bash "${SCRIPT_DIR}/init-offline-clusterctl-repo.sh"
fi

echo "[3/5] Loading pre-bundled & source-built OCI images into containerd (air-gapped)..."
if command -v ctr >/dev/null 2>&1 && [ -d "${BUNDLE_ROOT}/images" ]; then
  for img_tar in "${BUNDLE_ROOT}"/images/*.tar; do
    [ -e "${img_tar}" ] || continue
    echo "  -> importing $(basename "${img_tar}")"
    ctr -n k8s.io images import "${img_tar}"
  done
else
  echo "  -> skipping ctr import (no *.tar images staged or ctr unavailable in dry-run)"
fi

echo "[4/5] Initializing EPH-Live OS memory tmpfs layout, pre-baked kubeadm/kubelet check & Cluster API (file://)..."
if [ -x "${BUNDLE_ROOT}/eph-live-os/eph-live-init.sh" ] && [ "$(id -u)" -eq 0 ]; then
  bash "${BUNDLE_ROOT}/eph-live-os/eph-live-init.sh"
fi

echo "[5/5] Deploying Cluster API (Core/Kubeadm/Metal3/IPAM) & Ironic / Agent manifests onto EPH Node OS..."
if command -v kubectl >/dev/null 2>&1; then
  kubectl apply -f "${BUNDLE_ROOT}/manifests/00-namespaces-rbac.yaml"
  AGENT_CONTROL_URL="${AGENT_CONTROL_URL:-}" bash "${SCRIPT_DIR}/configure-agent-control-plane.sh"
  KUBECONFIG="${KUBECONFIG}" bash "${SCRIPT_DIR}/verify-agent-secrets.sh"
  command -v clusterctl >/dev/null 2>&1 || {
    echo "[ERROR] clusterctl is required; the EPH OS image must preinstall the selected clusterctl binary." >&2
    exit 1
  }
  if ! kubectl get crd clusters.cluster.x-k8s.io >/dev/null 2>&1; then
    clusterctl init \
      --kubeconfig="${KUBECONFIG}" \
      --config=/etc/cluster-api/clusterctl.yaml \
      --core "cluster-api:${CAPI_VERSION}" \
      --bootstrap "kubeadm:${CAPI_VERSION}" \
      --control-plane "kubeadm:${CAPI_VERSION}" \
      --infrastructure "metal3:${CAPM3_VERSION}" \
      --ipam "metal3:${IPAM_VERSION}"
  else
    echo "[metal3] Cluster API CRDs already exist; skipping duplicate clusterctl init."
  fi
  for deployment in capi-controller-manager capi-kubeadm-bootstrap-controller-manager capi-kubeadm-control-plane-controller-manager; do
    kubectl -n capi-system rollout status "deployment/${deployment}" --timeout=300s
  done
  RENDERED_MANIFEST_DIR="$(mktemp -d)"
  trap 'rm -rf "${RENDERED_MANIFEST_DIR}"' EXIT
  for version in "${IRONIC_VERSION}" "${BMO_VERSION}" "${CAPM3_VERSION}" "${IPAM_VERSION}" "${KUBERNETES_VERSION}"; do
    [[ "${version}" =~ ^[A-Za-z0-9][A-Za-z0-9_.+-]*$ ]] || { echo "[ERROR] Invalid component version in release lock: ${version}" >&2; exit 1; }
  done
  sed -e "s/__IRONIC_VERSION__/${IRONIC_VERSION}/g" \
    "${BUNDLE_ROOT}/manifests/01-ironic-stack-offline.yaml" \
    > "${RENDERED_MANIFEST_DIR}/01-ironic-stack-offline.yaml"
  sed -e "s/__BMO_VERSION__/${BMO_VERSION}/g" \
      -e "s/__CAPM3_VERSION__/${CAPM3_VERSION}/g" \
      -e "s/__IPAM_VERSION__/${IPAM_VERSION}/g" \
    "${BUNDLE_ROOT}/manifests/02-bmo-capm3-offline.yaml" \
    > "${RENDERED_MANIFEST_DIR}/02-bmo-capm3-offline.yaml"
  if grep -R -nE '__([A-Z0-9_]+)__|REPLACE_WITH_' "${RENDERED_MANIFEST_DIR}"; then
    echo "[ERROR] Unresolved version or endpoint placeholder in rendered Metal3 manifests." >&2
    exit 1
  fi
  kubectl apply -f "${RENDERED_MANIFEST_DIR}/01-ironic-stack-offline.yaml"
  kubectl apply -f "${RENDERED_MANIFEST_DIR}/02-bmo-capm3-offline.yaml"
  kubectl -n metal3-system rollout status deployment/metal3-ironic-offline --timeout=300s
  kubectl -n metal3-system rollout status deployment/baremetal-operator-controller-manager --timeout=300s
  kubectl -n capi-system rollout status deployment/capm3-controller-manager --timeout=300s
  kubectl -n capi-system rollout status deployment/ipam-controller-manager --timeout=300s
  for crd in baremetalhosts.metal3.io metal3clusters.infrastructure.cluster.x-k8s.io metal3machines.infrastructure.cluster.x-k8s.io; do
    kubectl wait --for=condition=Established "crd/${crd}" --timeout=180s
  done
  kubectl apply -f "${BUNDLE_ROOT}/manifests/03-eph-agent-inmem-pod.yaml"
  kubectl -n metal3-system wait --for=condition=Ready pod/metal3-eph-agent-inmem --timeout=180s
  kubectl apply -f "${BUNDLE_ROOT}/manifests/04-target-agent-offline-ds.yaml"
  kubectl -n capi-system rollout status daemonset/capm3-target-agent-offline --timeout=180s
  if [ "${WITH_HYBRID_PLANES}" = "true" ]; then
    sed -e "s/__KUBERNETES_VERSION__/${KUBERNETES_VERSION}/g" \
      "${BUNDLE_ROOT}/manifests/05-capi-hybrid-pools-cluster.yaml" \
      > "${RENDERED_MANIFEST_DIR}/05-capi-hybrid-pools-cluster.yaml"
    if grep -n "__KUBERNETES_VERSION__" "${RENDERED_MANIFEST_DIR}/05-capi-hybrid-pools-cluster.yaml"; then
      echo "[ERROR] Kubernetes version placeholder was not rendered." >&2
      exit 1
    fi
    kubectl apply -f "${RENDERED_MANIFEST_DIR}/05-capi-hybrid-pools-cluster.yaml"
    kubectl apply -f "${BUNDLE_ROOT}/manifests/06-kubevirt-kubeovn-rookceph-planes.yaml"
  fi
  echo "[DONE] Offline Cluster API + Metal3 & in-memory EPH AI Agent Pod deployed cleanly on EPH Node OS."
else
  echo "[DRY-RUN] kubectl not found; validated offline Cluster API repo & manifests cleanly at ${BUNDLE_ROOT}"
fi
