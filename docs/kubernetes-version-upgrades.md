# Metal3 Kubernetes Version Upgrades

## Selected target release

The selected target for the next OS image factory release is **Kubernetes v1.37.4** (latest stable upstream release identified on 2026-12-16). Do not select Kubernetes v1.38 release candidates as production defaults. The Metal3 provider versions are managed independently by `tools/metal3_release_manager.py`; see `docs/metal3-release-management.md` for current supported releases and exact-version selection.

The current repository does not yet have a consistent, production-ready v1.37.4 offline release bundle. In particular, the UI defaults, TypeScript release-lock model, offline release-lock JSON, pre-baked OS profiles, offline image manifest, and local CAPI/Metal3 provider repository are not aligned. The current image-factory path also advertises a simulation baseline. Therefore v1.37.4 is the selected target, not a claim that a v1.37.4 OS artifact has already been built or boot-tested.

## Required compatible component lock

Kubernetes v1.37 requires a compatible Cluster API release. The upstream CAPI compatibility matrix lists v1.14.1 or later for Kubernetes v1.37. The Metal3 provider stack must be refreshed together rather than retaining the repository's EOL v1.8-era local manifests.

The candidate provider baseline to validate is:

- Kubernetes: v1.37.4
- Cluster API core, kubeadm bootstrap, kubeadm control plane, and clusterctl: v1.14.5
- CAPM3: v1.14.3
- IP Address Manager: v1.14.3
- Bare Metal Operator: v0.14.3
- Ironic: v39.0.1

These are the latest compatible stable candidates observed from upstream release APIs on 2026-12-16. They are not yet staged into the active offline bundle and must not be represented as already installed or hardware-tested. Use the release manager to rediscover and select exact versions; do not hard-code these patch numbers into future build logic.

## Mandatory image build checks

The single authoritative release lock must drive all of the following:

1. EPH Live OS: kubeadm, kubelet, kubectl, containerd/CRI, runc, CNI plugins, crictl, clusterctl.
2. Target bare-metal OS: the same Kubernetes and runtime binary versions as EPH.
3. KubeVirt Target Kubernetes node OS: the same Kubernetes and runtime binary versions as EPH and Target bare metal.
4. Kubernetes control-plane OCI images and supporting addon images.
5. CAPI, CAPM3, IPAM, BMO, Ironic, and their CRDs, webhooks, certificates, and local clusterctl provider metadata.

The image build must inspect the staged kubeadm, kubelet, and kubectl versions and fail if they do not exactly match the release lock. It must verify downloaded binaries against the official upstream SHA256 sidecars before they enter the offline staging directory. A manifest must never claim v1.37.4 when the staged binaries are still v1.31.x or v1.35.x.

The offline provider repository must contain the real release manifests for the pinned CAPI and Metal3 versions. Replacing image tags in old v1.8 provider YAML is not a valid provider upgrade.

## Hardware acceptance status

**Hardware acceptance is blocked.** The current image factory is simulation-backed and the offline provider manifests still require a coordinated refresh. Do not use the current simulated build result as evidence of a bootable v1.37.4 ISO/QCOW2 or a successful physical Metal3 deployment.

Before hardware testing, require all of the following:

- The authoritative release lock and all UI/API/build defaults agree.
- EPH and Target images contain the exact same Kubernetes minor/patch binaries.
- The local offline CAPI/Metal3 provider repository is refreshed from upstream release artifacts.
- All required OCI images are mirrored into the local registry and their digests are verified.
- ISO/QCOW2 artifacts are actually built, inspected, and boot-tested.
- EPH bootstrap, Ironic/BMO/CAPM3/BMH lifecycle, CAPI provisioning, EPH-to-Target pivot, Target postflight, and failure recovery tests pass.

## Fleet upgrade behavior

The fleet upgrade workflow currently models a rolling upgrade with control-plane nodes first and worker nodes second. Its handlers are simulation implementations; they validate requests and update simulated cluster state and logs. They do not yet invoke real kubeadm, Cluster API, Metal3, Ironic, or bare-metal operations.
