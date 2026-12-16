#!/usr/bin/env bash
set -euo pipefail

BUNDLE_ROOT="${BUNDLE_ROOT:-/opt/metal3-offline}"
RELEASE_LOCK="${RELEASE_LOCK:-${BUNDLE_ROOT}/release-lock.json}"
CNI_MANIFEST="${EPH_CNI_MANIFEST:-${BUNDLE_ROOT}/manifests/eph-cni.yaml}"
CRI_SOCKET="${CRI_SOCKET:-unix:///run/containerd/containerd.sock}"
POD_CIDR="${EPH_POD_CIDR:-10.244.0.0/16}"
SERVICE_CIDR="${EPH_SERVICE_CIDR:-10.96.0.0/12}"
IMAGE_REPOSITORY="${KUBEADM_IMAGE_REPOSITORY:-registry.metal3.local:5000/k8s}"

for binary in /usr/bin/kubeadm /usr/bin/kubelet /usr/bin/kubectl /usr/local/bin/containerd /usr/local/bin/crictl /usr/local/sbin/runc; do
  [[ -x "${binary}" ]] || { echo "[ERROR] Required pre-baked binary is missing: ${binary}" >&2; exit 1; }
done
[[ -s "${RELEASE_LOCK}" ]] || { echo "[ERROR] Candidate Release Lock is missing: ${RELEASE_LOCK}" >&2; exit 1; }
[[ -s "${CNI_MANIFEST}" ]] || {
  echo "[ERROR] Offline EPH CNI manifest is missing: ${CNI_MANIFEST}" >&2
  echo "A kubeadm control plane without its offline CNI cannot host CAPI, BMO, or CAPM3 controllers." >&2
  exit 1
}

KUBERNETES_VERSION="$(python3 - "${RELEASE_LOCK}" <<'PY'
import json
import sys
lock = json.load(open(sys.argv[1], encoding="utf-8"))
print(lock["kubernetes_version"])
PY
)"
if [[ ! "${KUBERNETES_VERSION}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "[ERROR] Invalid Kubernetes version in candidate lock: ${KUBERNETES_VERSION}" >&2
  exit 1
fi

if [[ -z "${EPH_CONTROL_PLANE_IP:-}" ]]; then
  mapfile -t NODE_IPS < <(ip -o -4 addr show scope global | awk '{split($4, a, "/"); print a[1]}' | sort -u)
  if [[ "${#NODE_IPS[@]}" -ne 1 ]]; then
    echo "[ERROR] Set EPH_CONTROL_PLANE_IP when the EPH node has zero or multiple global IPv4 addresses." >&2
    exit 1
  fi
  EPH_CONTROL_PLANE_IP="${NODE_IPS[0]}"
fi
python3 - "${EPH_CONTROL_PLANE_IP}" <<'PY'
import ipaddress
import sys
try:
    address = ipaddress.ip_address(sys.argv[1])
except ValueError as exc:
    raise SystemExit("[ERROR] EPH_CONTROL_PLANE_IP must be a valid IP address.") from exc
if address.version != 4 or address.is_unspecified or address.is_loopback:
    raise SystemExit("[ERROR] EPH_CONTROL_PLANE_IP must be a routable IPv4 address.")
PY

mkdir -p /etc/containerd /etc/kubernetes /run/eph-bootstrap
if [[ ! -s /etc/containerd/config.toml ]]; then
  containerd config default > /etc/containerd/config.toml
fi
if grep -q 'SystemdCgroup = false' /etc/containerd/config.toml; then
  sed -i 's/SystemdCgroup = false/SystemdCgroup = true/' /etc/containerd/config.toml
fi
systemctl enable --now containerd
systemctl enable kubelet
for attempt in $(seq 1 60); do
  if crictl --runtime-endpoint "${CRI_SOCKET}" info >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
crictl --runtime-endpoint "${CRI_SOCKET}" info >/dev/null

shopt -s nullglob
image_archives=("${BUNDLE_ROOT}"/images/*.tar)
if [[ "${#image_archives[@]}" -eq 0 ]]; then
  echo "[ERROR] No offline OCI image archives are staged in ${BUNDLE_ROOT}/images." >&2
  exit 1
fi
for archive in "${image_archives[@]}"; do
  echo "[EPH bootstrap] Importing pre-baked image archive: ${archive##*/}"
  ctr -n k8s.io images import "${archive}"
done

if [[ -s /etc/kubernetes/admin.conf ]]; then
  CURRENT_VERSION="$(kubectl --kubeconfig=/etc/kubernetes/admin.conf version -o json | python3 -c 'import json,sys; print(json.load(sys.stdin)["serverVersion"]["gitVersion"])')"
  if [[ "${CURRENT_VERSION}" != "${KUBERNETES_VERSION}" ]]; then
    echo "[ERROR] Existing EPH control plane ${CURRENT_VERSION} does not match selected ${KUBERNETES_VERSION}; refusing an in-place version change." >&2
    exit 1
  fi
  echo "[EPH bootstrap] Existing Kubernetes control plane matches ${KUBERNETES_VERSION}; skipping kubeadm init."
else
  cat > /run/eph-bootstrap/kubeadm-config.yaml <<EOF
apiVersion: kubeadm.k8s.io/v1beta4
kind: InitConfiguration
localAPIEndpoint:
  advertiseAddress: ${EPH_CONTROL_PLANE_IP}
  bindPort: 6443
nodeRegistration:
  criSocket: ${CRI_SOCKET}
  taints: []
  kubeletExtraArgs:
    - name: node-ip
      value: ${EPH_CONTROL_PLANE_IP}
---
apiVersion: kubeadm.k8s.io/v1beta4
kind: ClusterConfiguration
kubernetesVersion: ${KUBERNETES_VERSION}
controlPlaneEndpoint: ${EPH_CONTROL_PLANE_IP}:6443
imageRepository: ${IMAGE_REPOSITORY}
networking:
  podSubnet: ${POD_CIDR}
  serviceSubnet: ${SERVICE_CIDR}
apiServer:
  certSANs:
    - ${EPH_CONTROL_PLANE_IP}
EOF
  kubeadm config validate --config /run/eph-bootstrap/kubeadm-config.yaml
  kubeadm config images list --config /run/eph-bootstrap/kubeadm-config.yaml > /run/eph-bootstrap/required-control-plane-images.txt
  while IFS= read -r image; do
    [[ -n "${image}" ]] || continue
    crictl --runtime-endpoint "${CRI_SOCKET}" images | grep -Fq "${image}" || {
      echo "[ERROR] Required EPH control-plane image is not preloaded: ${image}" >&2
      exit 1
    }
  done < /run/eph-bootstrap/required-control-plane-images.txt
  kubeadm init --config /run/eph-bootstrap/kubeadm-config.yaml
fi

install -m 0600 /etc/kubernetes/admin.conf /etc/kubernetes/eph-admin.conf
export KUBECONFIG=/etc/kubernetes/admin.conf
kubectl apply -f "${CNI_MANIFEST}"
NODE_NAME="$(hostname)"
kubectl wait --for=condition=Ready "node/${NODE_NAME}" --timeout=300s
kubectl taint nodes "${NODE_NAME}" node-role.kubernetes.io/control-plane- 2>/dev/null || true
kubectl label node "${NODE_NAME}" node-role.kubernetes.io/bootstrap=true --overwrite
kubectl get nodes -o wide

echo "[EPH bootstrap][READY] Single-node EPH Kubernetes ${KUBERNETES_VERSION} is Ready with the selected offline CNI."
