# Metal3 Release Management

## Decision and version semantics

The offline Metal3 stack must follow upstream release trains without losing reproducibility or compatibility checks. The release manager distinguishes:

1. **Latest upstream stable** — newest non-draft, non-prerelease release.
2. **Latest supported stable** — newest stable release within the project's published support window.
3. **Latest compatible stable set** — the newest supported versions that satisfy Kubernetes/CAPI/CAPM3/IPAM/BMO/Ironic compatibility requirements.

Production candidates must use the third category. Prereleases are lab-only unless explicitly approved and must never be silently promoted.

## Dated candidate baseline

The repository records a candidate baseline observed on 2026-12-16:

| Component | Candidate at that review | Upstream repository |
|---|---:|---|
| Kubernetes | v1.37.4 | kubernetes/kubernetes |
| CAPI + clusterctl | v1.14.5 | kubernetes-sigs/cluster-api |
| CAPM3 | v1.14.3 | metal3-io/cluster-api-provider-metal3 |
| IPAM | v1.14.3 | metal3-io/ip-address-manager |
| BMO | v0.14.3 | metal3-io/baremetal-operator |
| Ironic | v39.0.1 | metal3-io/ironic-image |

**These are dated candidate values, not a live guarantee or a statement that the versions are staged, deployed, or hardware-tested.** Always rediscover upstream releases and compatibility before creating a new candidate. Do not hard-code these patch numbers into build logic.

The Metal3 support policy and CAPI compatibility matrix are authoritative. An individually supported version does not prove that every cross-project combination passed integration testing. The exact BMO/Ironic/CAPM3 combination remains an end-to-end promotion gate.

References:
- https://book.metal3.io/version_support.html
- https://cluster-api.sigs.k8s.io/reference/versions
- https://cluster-api.sigs.k8s.io/reference/releases/releases.html
- https://kubernetes.io/releases/

## Discover, plan, stage and verify

```bash
# Discover upstream stable and prerelease tags.
python3 tools/metal3_release_manager.py discover

# Create the latest supported compatible stable candidate.
python3 tools/metal3_release_manager.py plan

# Optionally select exact versions after checking the compatibility matrix.
python3 tools/metal3_release_manager.py plan \
  --kubernetes <version> --capi <version> --capm3 <version> \
  --ipam <version> --bmo <version> --ironic <version>

# Stage actual release assets and verify their SHA256 values.
python3 tools/metal3_release_manager.py stage
python3 tools/metal3_release_manager.py verify
```

Prereleases require explicit lab-only flags. `--allow-unsupported` is for experiments and does not make a combination production-safe.

The planner must reject incompatible CAPM3/IPAM minors, incompatible CAPI/CAPM3 trains, unsupported BMO/Ironic lines and Kubernetes/CAPI combinations missing from the upstream compatibility matrix. A successful plan is not proof that provider integration passed.

## Offline provider staging

The candidate bundle must contain actual upstream artifacts for CAPI core, kubeadm bootstrap/control-plane, clusterctl metadata, CAPM3, IPAM and BMO, with source URLs and SHA256 checksums.

Example installation into the local file-based clusterctl repository:

```bash
RELEASE_BUNDLE_ROOT=deploy/metal3-offline/staged-releases \
RELEASE_LOCK_FILE=deploy/metal3-offline/staged-releases/release-lock.candidate.json \
STAGED_MANIFEST=deploy/metal3-offline/staged-releases/staged-release-manifest.json \
OFFLINE_REPO_ROOT=/opt/metal3/offline-repo/cluster-api \
CLUSTERCTL_CONF_DIR=/etc/cluster-api \
bash deploy/metal3-offline/scripts/init-offline-clusterctl-repo.sh
```

The installer must consume the exact candidate lock and must not silently overwrite the active lock. The active lock may remain on an older legacy train until a new candidate passes every promotion gate. Never describe the candidate as active merely because it was planned or staged.

## Automation

The `.github/workflows/metal3-release-watch.yml` workflow is intended to discover upstream releases weekly, publish a report, and support manual exact-version overrides and staging. It does not automatically promote the active lock or deploy a release.

## Promotion gates

A candidate is not production-ready until:

1. Upstream manifests and metadata are staged and SHA256-verified.
2. kubeadm, kubelet, kubectl, clusterctl, containerd, runc, CNI plugins and crictl match the selected versions and official checksums.
3. Required OCI images are mirrored and pinned by immutable digest.
4. CRDs, API contracts, webhooks, conversion behavior and clusterctl init/upgrade are validated.
5. CAPM3, BMO, IPAM, Ironic and CAPI pass Sushy-tools/metal3-dev-env integration tests.
6. EPH bootstrap, BMH lifecycle, CAPI cluster creation, EPH-to-Target pivot and rollback/recovery tests pass.
7. Candidate promotion atomically updates the single active lock consumed by Image Center and deployment.

A successful `plan` or `stage` command is not a hardware deployment. Unresolved hashes, placeholder digests, mutable tags or unverified images block promotion.
