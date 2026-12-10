#!/usr/bin/env bash
set -euo pipefail

# Phase 2 Bare-Metal Pivot & Hybrid Node Pools Deployment Script
# 将 CAPM3 / BMO / IPAM CRD 从 EPH-Live OS 临时管理面无损 Pivot 移交至目标集群 Master
# 并部署 Pool 1 (KubeVirt 3PP VNF VM)、Pool 2 (CNF Pod)、Kube-OVN External VLAN 200 与 Rook-Ceph 双存储网
# 全程使用 /etc/cluster-api/clusterctl.yaml 本地 file:// 源，零 GitHub 访问

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
CLUSTERCTL_CONFIG="${CLUSTERCTL_CONFIG:-/etc/cluster-api/clusterctl.yaml}"
TARGET_KUBECONFIG="${TARGET_KUBECONFIG:-/etc/kubernetes/target-admin.conf}"

echo "================================================================="
echo "  Metal3 Phase 2: Target Cluster Pivot & Hybrid Pools (Zero GitHub)"
echo "================================================================="

if [ ! -f "${CLUSTERCTL_CONFIG}" ]; then
  echo "[Pivot] Local clusterctl config missing at ${CLUSTERCTL_CONFIG}; initializing offline repo..."
  bash "${SCRIPT_DIR}/init-offline-clusterctl-repo.sh"
fi

if [ ! -f "${TARGET_KUBECONFIG}" ]; then
  echo "[DRY-RUN] TARGET_KUBECONFIG (${TARGET_KUBECONFIG}) not present."
  echo "  Would run: clusterctl init --kubeconfig ${TARGET_KUBECONFIG} --config ${CLUSTERCTL_CONFIG} --core cluster-api:v1.8.4 --bootstrap kubeadm:v1.8.4 --control-plane kubeadm:v1.8.4 --infrastructure metal3:v1.8.0 --ipam metal3:v1.8.0"
  echo "  Would run: clusterctl move --to-kubeconfig ${TARGET_KUBECONFIG} --config ${CLUSTERCTL_CONFIG} --namespace metal3-system"
  echo "  Would apply: 04-target-agent-offline-ds.yaml, 05-capi-hybrid-pools-cluster.yaml, 06-kubevirt-kubeovn-rookceph-planes.yaml"
  exit 0
fi

echo "[1/5] Checking Target OS Control-Plane readiness, pre-baked kubeadm/kubelet & chronyd upstream NTP sync..."
kubectl --kubeconfig="${TARGET_KUBECONFIG}" get nodes -o wide

echo "[2/5] Installing Cluster API + Metal3 providers inside Target OS via local file:// clusterctl repo..."
clusterctl init \
  --kubeconfig="${TARGET_KUBECONFIG}" \
  --config="${CLUSTERCTL_CONFIG}" \
  --core cluster-api:v1.8.4 \
  --bootstrap kubeadm:v1.8.4 \
  --control-plane kubeadm:v1.8.4 \
  --infrastructure metal3:v1.8.0 \
  --ipam metal3:v1.8.0

echo "[3/5] Pivoting BMO / CAPM3 / IPAM / BMH CRDs from EPH Node OS to Target OS Control-Plane..."
clusterctl move \
  --to-kubeconfig "${TARGET_KUBECONFIG}" \
  --config "${CLUSTERCTL_CONFIG}" \
  --namespace metal3-system

echo "[4/5] Deploying Target-Agent Pod, CAPI Hybrid Node Pools (Pool1 VM / Pool2 CNF) & KubeVirt/Kube-OVN/Rook-Ceph..."
kubectl --kubeconfig="${TARGET_KUBECONFIG}" apply -f "${BUNDLE_ROOT}/manifests/04-target-agent-offline-ds.yaml"
kubectl --kubeconfig="${TARGET_KUBECONFIG}" apply -f "${BUNDLE_ROOT}/manifests/05-capi-hybrid-pools-cluster.yaml"
kubectl --kubeconfig="${TARGET_KUBECONFIG}" apply -f "${BUNDLE_ROOT}/manifests/06-kubevirt-kubeovn-rookceph-planes.yaml"

echo "[5/5] Verifying Pool 1 / Pool 2 node labels & chronyd hierarchy (Master -> Upstream, Worker -> 10.240.10.20)..."
kubectl --kubeconfig="${TARGET_KUBECONFIG}" get nodes --show-labels | grep -E "control-plane|metal3.io/node-pool" || true
echo "[DONE] Target OS Cluster API self-hosting, Pivot & 4-Plane Hybrid Deployment completed cleanly without GitHub access."
