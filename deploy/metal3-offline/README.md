# Metal3 Fully Offline Build and Two-Stage Bare-Metal Deployment

**Status: implementation and acceptance are not equivalent.** This directory contains offline build/deployment tooling and manifests, but the repository must not be treated as hardware-accepted until the gates in [current implementation status](../../docs/current-implementation-status.md) pass.

## Deployment modes

Metal3 and Omni are separate deployment modes. This guide covers only the Metal3 path:

`EPH bootstrap → Ironic/BMO/CAPM3/IPAM → CAPI Target cluster → CAPI pivot → BMH ownership reconciliation → Target worker provisioning → Target postflight → EPH cleanup`.

Do not use an Omni deployment result as evidence that the Metal3 workflow is complete.

## Safety and prerequisites

Before running any destructive operation:

- Confirm BMC endpoints, credentials, boot order and target host inventory.
- Confirm the selected Release Lock and all provider manifests/OCI digests are staged and verified.
- Confirm the EPH and Target kubeconfigs refer to the intended clusters.
- Back up cluster state and BMH inventory before pivot or ownership changes.
- Ensure the Target control plane and required controllers are healthy before EPH cleanup.
- Use a test lab first. Do not point these scripts at production BMCs without an approved change plan.

The offline environment must have all required binaries, OCI archives, provider manifests, checksums, certificates and OS artifacts pre-staged. A claim of “offline” is valid only when the actual deployment path has been tested with network egress blocked.

## Repository areas

| Path | Purpose |
|---|---|
| `source-build/` | Metal3 source synchronization and offline build scripts |
| `clusterctl-repo/` | Local clusterctl provider repository and provider metadata |
| `manifests/` | Namespaces, RBAC, Ironic, BMO/CAPM3/IPAM, Agent and cluster manifests |
| `eph-live-os/` | EPH live OS build and boot assets |
| `target-node-os/` | Target OS binary staging and image build scripts |
| `scripts/deploy-offline.sh` | EPH-side offline installation entrypoint |
| `scripts/pivot-to-target.sh` | Target pivot entrypoint |
| `scripts/verify-offline-bundle.sh` | Offline bundle verification |
| `scripts/package-offline-bundle.sh` | Bundle packaging |

The actual contents and supported flags of each script are authoritative. Do not rely on stale version numbers or filenames in historical examples; inspect the selected Release Lock and script help before execution.

## Suggested build workflow

Run on a controlled connected staging host, then transfer the verified bundle to the disconnected build/deployment environment:

```bash
./deploy/metal3-offline/source-build/sync-metal3-vendor-src.sh
./deploy/metal3-offline/target-node-os/prepare-prebaked-k8s-binaries.sh
```

On the offline build host, after confirming all source archives and binary inputs are present:

```bash
./deploy/metal3-offline/source-build/build-metal3-from-source.sh
./deploy/metal3-offline/target-node-os/build-target-node-os.sh all
./deploy/metal3-offline/scripts/verify-offline-bundle.sh
./deploy/metal3-offline/eph-live-os/build-eph-live-iso.sh
./deploy/metal3-offline/scripts/package-offline-bundle.sh
```

These commands are workflow entrypoints, not a guarantee that a real ISO/QCOW2 artifact will be produced. Record the exact command output, build mode, artifact path, SHA256, SBOM and provenance. Inspect the resulting filesystem and verify the actual kubeadm/kubelet/kubectl/clusterctl versions against the same Release Lock.

## Network planes and bridge policy

The physical Metal3 path does not use a `pxe-br` bridge on either the EPH or a Target host. A bridge is a host-side L2 switch; a bare-metal Target has no OS yet when firmware PXE runs, so it cannot own one. The reference planes are:

| Plane | VLAN | CIDR | Where the interface lives |
|---|---|---|---|
| BMC OOB (Redfish/IPMI) | 100 | 192.168.100.0/24 | EPH management NIC `eth1.100` only if EPH calls BMCs; BMC ports on the OOB switch |
| Ironic PXE/provisioning | 101 | 172.22.0.0/24 | EPH provisioning NIC `eth0.101`; Target firmware PXE on its physical NIC/VLAN 101 |
| Control plane (K8s Init) | 102 | 10.240.10.0/24 | EPH control NIC and Target control-plane NIC on `bond0.102` or the declared VLAN |
| Data / storage / SR-IOV | 300/301 and profile-defined | profile-defined | Target data bond, never the EPH unless it joins that fabric |

For a physical deployment the provisioning path is `physical NIC -> VLAN 101 sub-interface -> DHCP/TFTP/HTTP on EPH`. The Target boots from firmware PXE using its physical NIC; after provisioning, its OS builds `eth0.101` (or the declared bond/VLAN) from Metal3 `networkData`. Do not pre-create a bridge on the Target, and do not require one on the EPH. A bridge belongs only to a virtualized lab where the EPH is a hypervisor and Target nodes are VMs attached to that bridge.

## Two-stage deployment sequence

### Phase 1 — EPH bootstrap

```bash
./scripts/deploy-offline.sh
```

Verify EPH Kubernetes readiness, Ironic API/inspector, BMO/CAPM3/IPAM controllers, CRDs/webhooks, certificates, image serving and BMH reconciliation. Do not continue solely because the installer process exited with code zero.

### Phase 2 — Target pivot

```bash
TARGET_KUBECONFIG=/etc/kubernetes/target-admin.conf ./scripts/pivot-to-target.sh
```

Verify the Target kubeconfig is the CAPI-generated Target credential, not the EPH source credential. Validate resource inventory and ownership before and after `clusterctl move`. The pivot must be restart-safe and have a documented recovery/rollback procedure.

### Worker provisioning and EPH cleanup

Provision Target workers and validate Kubernetes readiness, NTP, networking, storage and KubeVirt host prerequisites. EPH cleanup is the final operation and must be blocked until Target control-plane health, controller readiness, BMH ownership and worker postflight evidence are accepted.

## Release/version integrity

The release process must pin compatible versions for Kubernetes, CAPI core/bootstrap/control-plane, CAPM3, IPAM, BMO and Ironic. The selected versions must resolve to real provider manifests, immutable OCI digests, official binary SHA256 values and the exact OS image contents. Placeholder hashes, unresolved values, mutable tags or UI-only version changes are not acceptable for promotion.

See [Metal3 release management](../../docs/metal3-release-management.md) and [Kubernetes version upgrades](../../docs/kubernetes-version-upgrades.md).

## Required acceptance evidence

- Actual EPH ISO and Target QCOW2/rootfs artifacts, inspected and boot-tested.
- Exact binary versions and official SHA256 verification.
- All provider manifests and OCI images staged in the offline registry and digest-verified.
- EPH bootstrap and full Ironic/BMH provisioning/deprovisioning lifecycle.
- CAPI Target cluster creation and worker provisioning.
- CAPI pivot, BMH ownership reconciliation and restart/recovery behavior.
- Target postflight for NTP, Multus/OVS, SR-IOV/DPDK, storage and KubeVirt.
- EPH cleanup only after all Target gates pass.
- Sushy-tools integration evidence followed by physical BMC-managed server evidence.

Until these are attached to the release record, report the workflow as **PARTIAL / NOT HARDWARE VERIFIED**, not production-ready.
