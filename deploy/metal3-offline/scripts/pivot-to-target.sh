#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ACTIVE_RELEASE_LOCK="${BUNDLE_ROOT}/release-lock.json"
CANDIDATE_RELEASE_LOCK="${BUNDLE_ROOT}/staged-releases/release-lock.candidate.json"
RELEASE_LOCK_FILE="${RELEASE_LOCK_FILE:-${CANDIDATE_RELEASE_LOCK}}"
if [[ ! -f "${RELEASE_LOCK_FILE}" ]]; then
  RELEASE_LOCK_FILE="${ACTIVE_RELEASE_LOCK}"
fi

SOURCE_KUBECONFIG="${SOURCE_KUBECONFIG:-/etc/kubernetes/eph-admin.conf}"
TARGET_KUBECONFIG="${TARGET_KUBECONFIG:-/etc/kubernetes/target-admin.conf}"
CLUSTERCTL_CONFIG="${CLUSTERCTL_CONFIG:-/etc/cluster-api/clusterctl.yaml}"
ATTESTATION_DIR="${PIVOT_ATTESTATION_DIR:-/run/metal3/pivot}"
BACKUP_DIR="${PIVOT_BACKUP_DIR:-/run/metal3/pivot-backup}"
REQUIRED_TARGET_MASTERS="${REQUIRED_TARGET_MASTERS:-3}"
WAIT_TIMEOUT="${WAIT_TIMEOUT:-15m}"

fail() {
  echo "[PIVOT][ERROR] $*" >&2
  exit 1
}

command -v kubectl >/dev/null 2>&1 || fail "kubectl is required"
command -v clusterctl >/dev/null 2>&1 || fail "clusterctl is required"
command -v python3 >/dev/null 2>&1 || fail "python3 is required"
command -v sha256sum >/dev/null 2>&1 || fail "sha256sum is required"
[[ -s "${RELEASE_LOCK_FILE}" ]] || fail "Release lock is missing: ${RELEASE_LOCK_FILE}"
[[ -s "${SOURCE_KUBECONFIG}" ]] || fail "Source EPH kubeconfig is missing; refusing to run a simulated pivot"
[[ -s "${TARGET_KUBECONFIG}" ]] || fail "Target kubeconfig is missing; refusing to run a simulated pivot"
[[ -s "${CLUSTERCTL_CONFIG}" ]] || fail "Offline clusterctl config is missing: ${CLUSTERCTL_CONFIG}"

RELEASE_JSON="$(python3 - "${RELEASE_LOCK_FILE}" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as stream:
    lock = json.load(stream)

candidate = lock.get("schema_version") == "metal3.release-lock-candidate/v1"
if lock.get("simulation_baseline") is True:
    raise SystemExit("active release lock is marked simulation_baseline=true")
if candidate:
    bundle = lock.get("offline_bundle", {})
    required = ("manifests_staged", "oci_digests_pinned", "kubernetes_binaries_verified")
    if not all(bundle.get(key) is True for key in required):
        raise SystemExit("candidate lock has not passed offline bundle gates")
    if not bundle.get("staged_manifest_sha256"):
        raise SystemExit("candidate lock is not bound to a staged manifest checksum")

values = (
    lock.get("kubernetes_version"),
    lock.get("cluster_api_version"),
    lock.get("metal3_capm3_version"),
    lock.get("ipam_version", lock.get("metal3_capm3_version")),
    lock.get("bmo_version"),
    lock.get("ironic_version"),
)
if not all(isinstance(value, str) and value for value in values):
    raise SystemExit("release lock is missing required component versions")
for value in values:
    print(value)
PY
)" || fail "Release lock validation failed"
mapfile -t RELEASE_VALUES <<< "${RELEASE_JSON}"

KUBERNETES_VERSION="${RELEASE_VALUES[0]}"
CAPI_VERSION="${RELEASE_VALUES[1]}"
CAPM3_VERSION="${RELEASE_VALUES[2]}"
IPAM_VERSION="${RELEASE_VALUES[3]}"
BMO_VERSION="${RELEASE_VALUES[4]}"
IRONIC_VERSION="${RELEASE_VALUES[5]}"

export KUBECONFIG="${SOURCE_KUBECONFIG}"
export CLUSTERCTL_DISABLE_VERSIONCHECK=true

echo "[PIVOT] Selected release lock: ${RELEASE_LOCK_FILE}"
echo "[PIVOT] Kubernetes=${KUBERNETES_VERSION} CAPI=${CAPI_VERSION} CAPM3=${CAPM3_VERSION} IPAM=${IPAM_VERSION} BMO=${BMO_VERSION} Ironic=${IRONIC_VERSION}"
echo "[PIVOT] Checking both API endpoints and target control-plane quorum..."

kubectl --kubeconfig "${SOURCE_KUBECONFIG}" get --raw=/readyz >/dev/null \
  || fail "EPH source API is not ready"
kubectl --kubeconfig "${TARGET_KUBECONFIG}" get --raw=/readyz >/dev/null \
  || fail "Target API is not ready"

python3 - "${TARGET_KUBECONFIG}" "${REQUIRED_TARGET_MASTERS}" <<'PY'
import json
import subprocess
import sys

kubeconfig, required = sys.argv[1], int(sys.argv[2])
raw = subprocess.check_output(
    ["kubectl", "--kubeconfig", kubeconfig, "get", "nodes", "-o", "json"],
    text=True,
)
nodes = json.loads(raw).get("items", [])
ready_masters = 0
for node in nodes:
    metadata = node.get("metadata", {})
    labels = metadata.get("labels", {})
    conditions = node.get("status", {}).get("conditions", [])
    ready = any(c.get("type") == "Ready" and c.get("status") == "True" for c in conditions)
    master = "node-role.kubernetes.io/control-plane" in labels or "node-role.kubernetes.io/master" in labels
    if ready and master:
        ready_masters += 1
if ready_masters < required:
    raise SystemExit(
        f"TARGET_CONTROL_PLANE_QUORUM_NOT_READY: {ready_masters}/{required} ready masters"
    )
print(f"[PIVOT][OK] Target control plane: {ready_masters} Ready masters")
PY

echo "[PIVOT] Checking the EPH Metal3/CAPI control stack..."
kubectl --kubeconfig "${SOURCE_KUBECONFIG}" get crd clusters.cluster.x-k8s.io >/dev/null
kubectl --kubeconfig "${SOURCE_KUBECONFIG}" get crd baremetalhosts.metal3.io >/dev/null
kubectl --kubeconfig "${SOURCE_KUBECONFIG}" get deployments -A -o json | python3 -c '
import json,sys
items=json.load(sys.stdin).get("items",[])
names={item.get("metadata",{}).get("name") for item in items}
required={"capi-controller-manager","capi-kubeadm-bootstrap-controller-manager","capi-kubeadm-control-plane-controller-manager","capm3-controller-manager","baremetal-operator-controller-manager"}
missing=sorted(required-names)
if missing:
    raise SystemExit("EPH_CONTROL_STACK_DEPLOYMENTS_MISSING: "+", ".join(missing))
for item in items:
    if item.get("metadata",{}).get("name") in required:
        spec=item.get("spec",{}).get("replicas",1)
        status=item.get("status",{})
        if status.get("readyReplicas",0) < spec:
            raise SystemExit("EPH_CONTROL_STACK_NOT_READY: "+item["metadata"]["name"])
'

echo "[PIVOT] Capturing source inventory and protected recovery snapshot..."
install -d -m 0700 "${ATTESTATION_DIR}" "${BACKUP_DIR}"
SOURCE_CLUSTER_UID="$(kubectl --kubeconfig "${SOURCE_KUBECONFIG}" get namespace kube-system -o jsonpath='{.metadata.uid}')"
TARGET_CLUSTER_UID="$(kubectl --kubeconfig "${TARGET_KUBECONFIG}" get namespace kube-system -o jsonpath='{.metadata.uid}')"
[[ -n "${SOURCE_CLUSTER_UID}" && -n "${TARGET_CLUSTER_UID}" && "${SOURCE_CLUSTER_UID}" != "${TARGET_CLUSTER_UID}" ]] \
  || fail "Source and Target cluster identities are missing or not distinct"

kubectl --kubeconfig "${SOURCE_KUBECONFIG}" get clusters.cluster.x-k8s.io,machines.cluster.x-k8s.io,machinedeployments.cluster.x-k8s.io,machinesets.cluster.x-k8s.io,baremetalhosts.metal3.io,metal3machines.infrastructure.cluster.x-k8s.io,metal3clusters.infrastructure.cluster.x-k8s.io -A -o json \
  > "${BACKUP_DIR}/source-capi-metal3-inventory.json"
chmod 0600 "${BACKUP_DIR}/source-capi-metal3-inventory.json"
SOURCE_BMH_DIGEST="$(python3 - "${BACKUP_DIR}/source-capi-metal3-inventory.json" <<'PY'
import hashlib,json,sys
doc=json.load(open(sys.argv[1],encoding="utf-8"))
items=[]
for item in doc.get("items",[]):
    if item.get("kind") != "BareMetalHost":
        continue
    meta=item.get("metadata",{})
    spec=item.get("spec",{})
    status=item.get("status",{})
    hardware=status.get("hardware",{}) if isinstance(status,dict) else {}
    items.append({
        "namespace":meta.get("namespace","default"),
        "name":meta.get("name",""),
        "boot_mac":spec.get("bootMACAddress","").lower(),
        "serial":hardware.get("serialNumber",""),
        "vendor":hardware.get("systemVendor",{}).get("manufacturer","") if isinstance(hardware.get("systemVendor"),dict) else "",
        "product":hardware.get("systemVendor",{}).get("productName","") if isinstance(hardware.get("systemVendor"),dict) else "",
    })
items.sort(key=lambda x:(x["namespace"],x["name"]))
if not items or any(not x["name"] or not x["boot_mac"] for x in items):
    raise SystemExit("SOURCE_BMH_INVENTORY_INCOMPLETE")
print(hashlib.sha256(json.dumps(items,sort_keys=True,separators=(",",":")).encode()).hexdigest())
PY
)" || fail "Could not create a complete source BMH inventory digest"

echo "[PIVOT] Initializing Target CAPI providers from the versioned offline repository..."
clusterctl init \
  --kubeconfig "${TARGET_KUBECONFIG}" \
  --config "${CLUSTERCTL_CONFIG}" \
  --core "cluster-api:${CAPI_VERSION}" \
  --bootstrap "kubeadm:${CAPI_VERSION}" \
  --control-plane "kubeadm:${CAPI_VERSION}" \
  --infrastructure "metal3:${CAPM3_VERSION}" \
  --ipam "metal3:${IPAM_VERSION}"

echo "[PIVOT] Waiting for Target CAPI and Metal3 controllers..."
for deployment in capi-controller-manager capi-kubeadm-bootstrap-controller-manager capi-kubeadm-control-plane-controller-manager capm3-controller-manager; do
  namespace="$(kubectl --kubeconfig "${TARGET_KUBECONFIG}" get deployments -A -o json | python3 -c 'import json,sys; n=sys.argv[1]; print(next((x["metadata"]["namespace"] for x in json.load(sys.stdin).get("items",[]) if x["metadata"]["name"]==n),""))' "${deployment}")"
  [[ -n "${namespace}" ]] || fail "Target deployment missing after clusterctl init: ${deployment}"
  kubectl --kubeconfig "${TARGET_KUBECONFIG}" -n "${namespace}" rollout status "deployment/${deployment}" --timeout="${WAIT_TIMEOUT}"
done

echo "[PIVOT] Moving CAPI/Metal3 resources from EPH to Target. EPH is intentionally kept alive."
clusterctl move \
  --kubeconfig "${SOURCE_KUBECONFIG}" \
  --to-kubeconfig "${TARGET_KUBECONFIG}" \
  --config "${CLUSTERCTL_CONFIG}" \
  --v 4

echo "[PIVOT] Verifying Target CRDs and BMH inventory after move..."
kubectl --kubeconfig "${TARGET_KUBECONFIG}" get crd clusters.cluster.x-k8s.io >/dev/null
kubectl --kubeconfig "${TARGET_KUBECONFIG}" get crd baremetalhosts.metal3.io >/dev/null
kubectl --kubeconfig "${TARGET_KUBECONFIG}" get baremetalhosts.metal3.io -A -o json \
  > "${ATTESTATION_DIR}/target-bmh-inventory.json"
TARGET_BMH_DIGEST="$(python3 - "${ATTESTATION_DIR}/target-bmh-inventory.json" <<'PY'
import hashlib,json,sys
doc=json.load(open(sys.argv[1],encoding="utf-8"))
items=[]
for item in doc.get("items",[]):
    meta=item.get("metadata",{})
    spec=item.get("spec",{})
    status=item.get("status",{})
    hardware=status.get("hardware",{}) if isinstance(status,dict) else {}
    vendor=hardware.get("systemVendor",{}) if isinstance(hardware,dict) else {}
    items.append({
        "namespace":meta.get("namespace","default"),
        "name":meta.get("name",""),
        "boot_mac":spec.get("bootMACAddress","").lower(),
        "serial":hardware.get("serialNumber","") if isinstance(hardware,dict) else "",
        "vendor":vendor.get("manufacturer","") if isinstance(vendor,dict) else "",
        "product":vendor.get("productName","") if isinstance(vendor,dict) else "",
    })
items.sort(key=lambda x:(x["namespace"],x["name"]))
if not items or any(not x["name"] or not x["boot_mac"] for x in items):
    raise SystemExit("TARGET_BMH_INVENTORY_INCOMPLETE")
print(hashlib.sha256(json.dumps(items,sort_keys=True,separators=(",",":")).encode()).hexdigest())
PY
)" || fail "Could not create a complete Target BMH inventory digest"
[[ "${SOURCE_BMH_DIGEST}" == "${TARGET_BMH_DIGEST}" ]] \
  || fail "BMH inventory digest mismatch after move; EPH must remain online"

kubectl --kubeconfig "${TARGET_KUBECONFIG}" get deployments -A -o json | python3 -c '
import json,sys
items=json.load(sys.stdin).get("items",[])
names={item.get("metadata",{}).get("name") for item in items}
required={"capi-controller-manager","capi-kubeadm-bootstrap-controller-manager","capi-kubeadm-control-plane-controller-manager","capm3-controller-manager"}
missing=sorted(required-names)
if missing:
    raise SystemExit("TARGET_CONTROL_STACK_MISSING: "+", ".join(missing))
for item in items:
    if item.get("metadata",{}).get("name") in required:
        replicas=item.get("spec",{}).get("replicas",1)
        if item.get("status",{}).get("readyReplicas",0) < replicas:
            raise SystemExit("TARGET_CONTROL_STACK_NOT_READY: "+item["metadata"]["name"])
'

cat > "${ATTESTATION_DIR}/pivot-attestation.json" <<EOF
{
  "schema_version": "metal3.eph-target-pivot-attestation/v1",
  "status": "PIVOT_VERIFIED",
  "source_cluster_uid": "${SOURCE_CLUSTER_UID}",
  "target_cluster_uid": "${TARGET_CLUSTER_UID}",
  "source_bmh_digest": "${SOURCE_BMH_DIGEST}",
  "target_bmh_digest": "${TARGET_BMH_DIGEST}",
  "kubernetes_version": "${KUBERNETES_VERSION}",
  "capi_version": "${CAPI_VERSION}",
  "capm3_version": "${CAPM3_VERSION}",
  "ipam_version": "${IPAM_VERSION}",
  "bmo_version": "${BMO_VERSION}",
  "ironic_version": "${IRONIC_VERSION}",
  "verified_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "eph_cleanup_performed": false,
  "workers_provisioned": false
}
EOF
chmod 0600 "${ATTESTATION_DIR}/pivot-attestation.json"

echo "[PIVOT][VERIFIED] CAPI/Metal3 ownership transfer passed inventory and controller checks."
echo "[PIVOT][WAITING] EPH remains online. Target-Agent must attest ownership, provision workers, verify network/NTP/storage, and authorize EPH cleanup."
