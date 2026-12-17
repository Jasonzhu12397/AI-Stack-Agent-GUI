# Metal3 Offline Source Build and Deployment

This directory contains tooling for preparing and building Metal3 components without direct GitHub access from the isolated environment. Offline readiness is an artifact property that must be verified; it must not be inferred from a script name or a successful metadata-only workflow.

## 1. Release-lock-driven source preparation

Use the selected candidate Release Lock as the source of truth for Kubernetes and Metal3 component versions. Do not copy historical fixed versions from old examples into new builds.

On a connected staging host:

1. Discover and select a compatible Kubernetes/CAPI/CAPM3/IPAM/BMO/Ironic release set with the release manager.
2. Download exact upstream source archives and required build dependencies.
3. Record source URLs, immutable revisions and SHA256 checksums.
4. Vendor Go dependencies and prepare RPM/Python wheelhouse or other required package caches.
5. Package the verified inputs for transfer to the isolated build environment.

Transfer only verified archives into the expected `vendor-src/metal3/` layout. Confirm the actual archive names and expected paths from the current build script before transfer.

## 2. Offline build

On the isolated build host, after all required inputs are staged:

```bash
./deploy/metal3-offline/source-build/build-metal3-from-source.sh
```

`metal3-sources-lock.json` must be generated from the active `release-lock.json` and record an immutable 40-character commit SHA for BMO, CAPM3, IPAM and Ironic. The build runs `tools/verify_metal3_source_lock.py` before compiling and fails on any version, release-lock digest or source-commit mismatch; it never falls back to a stale static source version.

The build must run with network access disabled where supported and use vendored dependencies (for example `GOPROXY=off` and `-mod=vendor`). It must fail if a required source tree, dependency, image archive or checksum is missing. Do not use `|| true` for required artifacts.

Record the exact build mode, command output, generated files, SHA256 values, SBOM and provenance. Inspect generated images and binaries rather than relying only on a successful script exit.

## 3. Offline clusterctl provider repository

The local clusterctl repository must contain the actual release manifests and metadata for the versions in the candidate Release Lock. Provider URLs should resolve to the local file-based repository, and OCI images should be available in the local registry by immutable digest.

Do not assume that rewriting image tags in old manifests upgrades a provider. Validate CRDs, webhooks, metadata and `clusterctl init/upgrade` against the selected release set.

## 4. Two-stage Metal3 flow

1. **EPH bootstrap:** boot EPH, establish the bootstrap Kubernetes control plane, install Ironic/BMO/CAPM3/IPAM/CAPI and wait for controllers and CRDs to become Ready.
2. **Target provisioning and pivot:** provision the Target control plane and workers, obtain the CAPI-generated Target kubeconfig, perform guarded `clusterctl move`, reconcile BMH ownership and run postflight checks.
3. **EPH cleanup:** allowed only after Target control plane, workers, networking, NTP, storage and required KubeVirt checks pass.

Omni is a separate deployment mode and is not evidence of Metal3 completion.

## 5. Verification gates

- Verify every source archive and binary against recorded SHA256.
- Verify provider manifests and OCI image digests.
- Confirm the same approved Kubernetes/runtime versions in EPH, Target bare metal and KubeVirt Target node images.
- Confirm kubeadm/kubelet/kubectl/clusterctl are actually present and executable in the images.
- For KubeVirt, verify host KVM modules, CPU virtualization flags and `/dev/kvm`; guest-side utilities alone are insufficient.
- Run offline deployment with network egress blocked.
- Build actual ISO/QCOW2 artifacts, inspect their contents and boot-test them.
- Run CAPI/BMH lifecycle, pivot, retry, rollback and failure-recovery tests.

A metadata-only or simulated build is not a real image build. Physical BMC acceptance remains a separate gate.
