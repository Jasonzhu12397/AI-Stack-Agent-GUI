# Metal3 Kubernetes Version Upgrades

## Target selection

The repository previously recorded Kubernetes **v1.37.4** as a candidate observed on 2026-12-16. This is a dated candidate, not a live latest-version assertion and not proof that a v1.37.4 image has been built, staged or boot-tested. Before every release, rediscover upstream stable versions and validate the Kubernetes/CAPI/Metal3 compatibility matrix.

Do not use a prerelease as a production default. Do not hard-code a patch version in build scripts or UI defaults.

## Compatibility and one release lock

Kubernetes, CAPI core, kubeadm bootstrap/control-plane, clusterctl, CAPM3, IPAM, BMO and Ironic must be selected as a compatible set. The release manager is the source of version discovery and candidate planning. Consult [Metal3 release management](metal3-release-management.md) for the command sequence and promotion policy.

The authoritative lock must drive all of these artifacts:

1. EPH Live OS: kubeadm, kubelet, kubectl, containerd/CRI, runc, CNI plugins, crictl and clusterctl.
2. Target bare-metal OS: matching Kubernetes/runtime binaries.
3. KubeVirt Target node OS: matching Kubernetes/runtime binaries plus KVM host prerequisites.
4. Kubernetes control-plane and addon OCI images.
5. CAPI/CAPM3/IPAM/BMO/Ironic manifests, CRDs, webhooks, certificates and local clusterctl metadata.

The image build must inspect actual staged binaries and fail on any mismatch with the lock. Verify official SHA256 sidecars before staging. A manifest must never advertise one version while the image contains another.

Provider upgrades require real release manifests and compatible metadata. Rewriting image tags in old provider YAML is not an upgrade.

## Build and validation sequence

1. Discover upstream stable releases.
2. Generate a compatible candidate and record source references.
3. Stage provider manifests and binary assets.
4. Verify checksums and immutable OCI digests.
5. Build EPH and Target OS artifacts from the same lock.
6. Inspect image contents and compare every binary version to the lock.
7. Run offline installation, CRD/webhook checks, CAPI provisioning, BMH lifecycle and pivot/recovery tests.
8. Promote the candidate only after all gates pass.

## Current acceptance status

**Hardware acceptance remains blocked until evidence is attached.** A simulated Image Factory result or successful metadata workflow is not evidence of a bootable ISO/QCOW2 image.

Required evidence includes:
- consistent UI/API/lock/build version selection;
- matching EPH and Target binaries;
- refreshed real upstream provider manifests;
- mirrored OCI images pinned by digest;
- actual ISO/QCOW2 build, inspection and boot test;
- EPH bootstrap, Ironic/BMO/CAPM3/BMH lifecycle, CAPI provisioning, EPH-to-Target pivot, Target postflight and recovery tests.

## Fleet upgrade limitation

The fleet upgrade workflow has been described as a rolling upgrade with control-plane nodes before workers. Its handlers have simulation behavior and must not be described as invoking real kubeadm, CAPI, Metal3, Ironic or bare-metal operations until that execution path is implemented and tested.
