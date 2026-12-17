# Metal3 Release Management

## Decision

The Metal3 offline stack must not be pinned forever to a repository-era version. It must follow upstream release trains while preserving an explicit, reproducible, compatibility-checked release selection.

The release manager separates three concepts:

1. **Latest upstream stable**: newest non-draft, non-prerelease release from the upstream project.
2. **Latest supported stable**: latest stable release inside that project's published support window.
3. **Latest compatible stable combination**: latest set of individually supported releases that satisfy the CAPM3/IPAM/CAPI/BMO/Ironic/Kubernetes compatibility contracts.

The default for production candidates is the third category. Prereleases can be selected for lab evaluation, but they are never silently promoted.

## Upstream baseline observed on 2026-12-16

| Component | Recommended supported stable candidate (integration pending) | Upstream repository |
|---|---:|---|
| Kubernetes | v1.37.4 | kubernetes/kubernetes |
| Cluster API + clusterctl | v1.14.5 | kubernetes-sigs/cluster-api |
| CAPM3 | v1.14.3 | metal3-io/cluster-api-provider-metal3 |
| IPAM | v1.14.3 | metal3-io/ip-address-manager |
| BMO | v0.14.3 | metal3-io/baremetal-operator |
| Ironic | v39.0.1 | metal3-io/ironic-image |

CAPI v1.15.0 is a newer stable CAPI release, but the supported CAPM3 release train currently documented by Metal3 is v1.14/v1.13. The tested release plan therefore selects CAPI v1.14.x to match CAPM3/IPAM v1.14.x. A future CAPM3 v1.15 stable release can be selected once its release and compatibility status are published and validated.

Metal3's official support policy maintains the two most recent CAPM3/IPAM minor releases and two BMO minor releases. It currently lists CAPM3/IPAM v1.14 and v1.13, BMO v0.14 and v0.13, and Ironic v39/v38/v37 as supported. The selected Ironic release is inside the upstream supported window, but the exact BMO/Ironic integration combination remains an E2E promotion gate; the planner reports that integration status as pending.

Kubernetes v1.37 is supported by CAPI v1.14 from v1.14.1 onward. The candidate uses v1.14.5, the latest patch observed in the upstream CAPI release API at the time this baseline was recorded.

Sources:
- https://book.metal3.io/version_support.html
- https://cluster-api.sigs.k8s.io/reference/versions
- https://cluster-api.sigs.k8s.io/reference/releases/releases.html
- https://kubernetes.io/releases/

## Version discovery and selection

Use the release manager:

```bash
# Discover upstream stable and prerelease tags for all managed components.
python3 tools/metal3_release_manager.py discover

# Generate a candidate using the latest supported compatible stable combination.
python3 tools/metal3_release_manager.py plan

# Select exact versions independently; compatibility is checked before a candidate is written.
python3 tools/metal3_release_manager.py plan \
  --kubernetes v1.37.4 \
  --capi v1.14.5 \
  --capm3 v1.14.3 \
  --ipam v1.14.3 \
  --bmo v0.14.3 \
  --ironic v39.0.1

# Evaluate prereleases only in a lab; prereleases are rejected by default.
python3 tools/metal3_release_manager.py plan \
  --capm3 v1.15.0-rc.0 --ipam v1.15.0-rc.1 \
  --capi v1.15.0 --bmo v0.15.0-rc.1 --ironic v39.0.1 \
  --kubernetes v1.37.4 --allow-prerelease --allow-unsupported

# Download the actual upstream release assets into versioned directories and verify SHA256.
python3 tools/metal3_release_manager.py stage
python3 tools/metal3_release_manager.py verify
```

The exact versions are selectable. The planner rejects mismatched CAPM3/IPAM release minors, mismatched CAPI/CAPM3 release trains, mismatched BMO release lines, Ironic releases outside the published support window, and Kubernetes/CAPI combinations absent from the live upstream compatibility matrix. It does not claim that every supported BMO/Ironic pair has passed integration tests. Use `--allow-unsupported` only for explicit development experiments; it does not make an unsupported combination production-safe.

## Offline provider staging

The staged bundle contains actual upstream release assets:

- CAPI core, kubeadm bootstrap, kubeadm control-plane components, metadata, and clusterctl.
- CAPM3 infrastructure components and metadata.
- IPAM components and metadata.
- BMO's release manifest.
- Source release URLs and SHA256 checksums.

Install a verified candidate into the local file-based clusterctl repository:

```bash
RELEASE_BUNDLE_ROOT=deploy/metal3-offline/staged-releases \
RELEASE_LOCK_FILE=deploy/metal3-offline/staged-releases/release-lock.candidate.json \
STAGED_MANIFEST=deploy/metal3-offline/staged-releases/staged-release-manifest.json \
OFFLINE_REPO_ROOT=/opt/metal3/offline-repo/cluster-api \
CLUSTERCTL_CONF_DIR=/etc/cluster-api \
bash deploy/metal3-offline/scripts/init-offline-clusterctl-repo.sh
```

The installer uses the exact versions in the candidate lock and does not overwrite the active `deploy/metal3-offline/release-lock.json`. `deploy-offline.sh` now reads CAPI/CAPM3/IPAM versions from the selected lock instead of hard-coded v1.8.x flags. It refuses to deploy a candidate until the lock records verified provider manifests, OCI image digests, and Kubernetes binaries. The active `release-lock.json` is now Kubernetes v1.37.4 / CAPI v1.14.5 / CAPM3 v1.14.3 / IPAM v1.14.3 / BMO v0.14.3 / Ironic v39.0.1. It is a compatibility-planned lock, not an end-to-end hardware-accepted bundle; it becomes promotable only after the source commit, CRD, OCI digest and OS boot gates pass.

## Automation

The `.github/workflows/metal3-release-watch.yml` workflow:

- Runs weekly to discover upstream releases and publishes a release report artifact.
- Supports manual dispatch with exact version overrides for Kubernetes, CAPI, CAPM3, IPAM, BMO, and Ironic.
- Stages and checksum-verifies upstream release manifests for manually selected combinations.
- Does not automatically change the active release lock or deploy a new version.

## Promotion gates

A candidate is not a production release until all of these are complete:

1. All upstream release manifests and metadata are staged and SHA256 verified.
2. Kubernetes kubeadm, kubelet, kubectl, clusterctl, containerd, runc, CNI plugins, and crictl are downloaded at the exact selected versions and verified against official checksums.
3. All required OCI images are mirrored and pinned by immutable digest, not only mutable tags.
4. CRDs, API contracts, webhooks, conversion behavior, and clusterctl init/upgrade are validated.
5. CAPM3, BMO, IPAM, Ironic, and CAPI pass the Sushy-tools/metal3-dev-env integration suite.
6. EPH bootstrap, BMH lifecycle, CAPI cluster creation, EPH-to-Target pivot, and rollback/recovery tests pass.
7. Only then may the candidate be promoted into the active offline release lock.

A successful `plan` or `stage` command is not a successful hardware deployment. The release candidate remains non-production until these gates are evidenced.
