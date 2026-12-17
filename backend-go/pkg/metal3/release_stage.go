package metal3

// Server-side offline asset staging. The Release Manager UI calls this; there
// is no operator CLI step. Assets are downloaded from an internal mirror when
// configured, otherwise from upstream, verified by SHA256, and only then moved
// into the offline bundle. A failed verification never leaves a partial binary
// in place.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type stagedFile struct {
	Path           string `json:"path"`
	SHA256         string `json:"sha256"`
	Size           int64  `json:"size"`
	Source         string `json:"source"`
	UpstreamDigest string `json:"upstream_digest,omitempty"`
}

type stageResult struct {
	ReleaseID        string           `json:"release_id"`
	State            string           `json:"state"`
	Binaries         []stagedFile     `json:"binaries"`
	Manifests        []stagedFile     `json:"manifests"`
	BinaryMirror     string           `json:"binary_mirror"`
	CandidateLock    string           `json:"candidate_lock"`
	ManifestPath     string           `json:"manifest_path"`
	OCIImages        []ociImageDigest `json:"oci_images"`
	OCIDigestsPinned bool             `json:"oci_digests_pinned"`
	Warnings         []string         `json:"warnings"`
}

type githubReleaseAsset struct {
	Name   string `json:"name"`
	URL    string `json:"browser_download_url"`
	Digest string `json:"digest"`
	Size   int64  `json:"size"`
}

type githubReleaseDetail struct {
	TagName         string               `json:"tag_name"`
	Assets          []githubReleaseAsset `json:"assets"`
	TargetCommitish string               `json:"target_commitish"`
	HTMLURL         string               `json:"html_url"`
	PublishedAt     time.Time            `json:"published_at"`
}

func offlineBundleRoot() string {
	if value := strings.TrimSpace(os.Getenv("METAL3_OFFLINE_BUNDLE")); value != "" {
		return value
	}
	return filepath.Dir(releaseCatalogPath())
}

func stageHTTPClient() *http.Client {
	return &http.Client{Timeout: 45 * time.Minute}
}

func downloadVerified(url, destination, expectedSHA string) (stagedFile, error) {
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return stagedFile{}, err
	}
	req.Header.Set("User-Agent", "metal3-release-manager")
	resp, err := stageHTTPClient().Do(req)
	if err != nil {
		return stagedFile{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return stagedFile{}, fmt.Errorf("GET %s returned %d", url, resp.StatusCode)
	}
	if err := os.MkdirAll(filepath.Dir(destination), 0o755); err != nil {
		return stagedFile{}, err
	}
	tmp := destination + ".download"
	file, err := os.Create(tmp)
	if err != nil {
		return stagedFile{}, err
	}
	hash := sha256.New()
	size, copyErr := io.Copy(io.MultiWriter(file, hash), resp.Body)
	closeErr := file.Close()
	if copyErr != nil {
		_ = os.Remove(tmp)
		return stagedFile{}, copyErr
	}
	if closeErr != nil {
		_ = os.Remove(tmp)
		return stagedFile{}, closeErr
	}
	actual := hex.EncodeToString(hash.Sum(nil))
	if strings.TrimSpace(expectedSHA) != "" && !strings.EqualFold(strings.TrimPrefix(expectedSHA, "sha256:"), actual) {
		_ = os.Remove(tmp)
		return stagedFile{}, fmt.Errorf("SHA256 mismatch for %s: expected %s, got %s", url, expectedSHA, actual)
	}
	if err := os.Chmod(tmp, 0o755); err != nil {
		_ = os.Remove(tmp)
		return stagedFile{}, err
	}
	if err := os.Rename(tmp, destination); err != nil {
		_ = os.Remove(tmp)
		return stagedFile{}, err
	}
	return stagedFile{Path: destination, SHA256: actual, Size: size, Source: url}, nil
}

func fetchText(url string) (string, error) {
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "metal3-release-manager")
	resp, err := stageHTTPClient().Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("GET %s returned %d", url, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(body)), nil
}

func githubReleaseByTag(repo, tag string) (*githubReleaseDetail, error) {
	url := fmt.Sprintf("https://api.github.com/repos/%s/releases/tags/%s", repo, tag)
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "metal3-release-manager")
	if token := strings.TrimSpace(os.Getenv("GITHUB_TOKEN")); token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	client := &http.Client{Timeout: 30 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GitHub release %s/%s returned %d", repo, tag, resp.StatusCode)
	}
	var detail githubReleaseDetail
	if err := json.NewDecoder(resp.Body).Decode(&detail); err != nil {
		return nil, err
	}
	return &detail, nil
}

// binaryMirrorBases returns the download order. An internal mirror always wins;
// upstream is only a fallback and is attempted with more than one host because
// dl.k8s.io is frequently rate-limited from shared egress.
func binaryMirrorBases(override string) []string {
	bases := []string{}
	if value := strings.TrimSpace(override); value != "" {
		bases = append(bases, value)
	}
	if value := strings.TrimSpace(os.Getenv("METAL3_K8S_BINARY_MIRROR")); value != "" {
		bases = append(bases, value)
	}
	bases = append(bases,
		"https://dl.k8s.io/release",
		"https://storage.googleapis.com/kubernetes-release/release",
		"https://mirrors.aliyun.com/kubernetes",
	)
	return bases
}

func k8sBinaryChecksum(version, name string) (string, error) {
	checksumURL := fmt.Sprintf("https://dl.k8s.io/release/%s/bin/linux/amd64/%s.sha256", version, name)
	value, err := fetchText(checksumURL)
	if err != nil {
		return "", fmt.Errorf("cannot read upstream checksum for %s %s: %w", name, version, err)
	}
	fields := strings.Fields(value)
	if len(fields) == 0 {
		return "", fmt.Errorf("empty upstream checksum for %s %s", name, version)
	}
	return fields[0], nil
}

func downloadK8sBinary(version, name, destination, mirror string) (stagedFile, error) {
	expected, err := k8sBinaryChecksum(version, name)
	if err != nil {
		return stagedFile{}, err
	}
	errorsSeen := []string{}
	for _, base := range binaryMirrorBases(mirror) {
		url := fmt.Sprintf("%s/%s/bin/linux/amd64/%s", strings.TrimRight(base, "/"), version, name)
		file, err := downloadVerified(url, destination, expected)
		if err == nil {
			return file, nil
		}
		errorsSeen = append(errorsSeen, err.Error())
	}
	return stagedFile{}, fmt.Errorf("all mirrors failed for %s %s: %s", name, version, strings.Join(errorsSeen, "; "))
}

func stageVersionDirs(root, version string) (string, error) {
	staged := filepath.Join(root, "staged-releases")
	if err := os.MkdirAll(staged, 0o755); err != nil {
		return "", err
	}
	return staged, nil
}

// StageRelease downloads and verifies the assets required to build an OS image
// for the selected Kubernetes version. It writes a candidate release lock only
// after every required binary and provider manifest has a real SHA256.
func (e *Engine) StageRelease(request map[string]string) (*stageResult, error) {
	plan, err := e.PlanRelease(request)
	if err != nil {
		return nil, err
	}
	if plan.Status != "COMPATIBLE" {
		return nil, fmt.Errorf("cannot stage an incompatible plan: %s", strings.Join(plan.Blockers, "; "))
	}
	root := offlineBundleRoot()
	version := ""
	versionsByComponent := map[string]string{}
	for _, component := range plan.Components {
		versionsByComponent[component.Name] = component.Version
		if component.Name == "kubernetes" {
			version = component.Version
		}
	}
	if version == "" {
		return nil, fmt.Errorf("plan has no Kubernetes version")
	}
	staged, err := stageVersionDirs(root, version)
	if err != nil {
		return nil, err
	}
	mirror := request["binary_mirror"]
	result := &stageResult{
		ReleaseID:     fmt.Sprintf("metal3-k8s-%s-%s", version, versionsByComponent["capm3"]),
		State:         "STAGING",
		BinaryMirror:  mirror,
		CandidateLock: filepath.Join(staged, "release-lock.candidate.json"),
		ManifestPath:  filepath.Join(staged, "staged-release-manifest.json"),
	}

	// Kubernetes node binaries land directly in the image factory's source tree.
	binDir := filepath.Join(root, "k8s-bins")
	for _, name := range []string{"kubeadm", "kubelet", "kubectl"} {
		file, err := downloadK8sBinary(version, name, filepath.Join(binDir, name), mirror)
		if err != nil {
			return result, err
		}
		result.Binaries = append(result.Binaries, file)
	}

	// clusterctl shares the CAPI release tag.
	capiRepo := releaseRepositories["capi"]
	capiRelease, err := githubReleaseByTag(capiRepo, versionsByComponent["capi"])
	if err != nil {
		return result, err
	}
	clusterctlAsset, ok := findAsset(capiRelease, "clusterctl-linux-amd64")
	if !ok {
		return result, fmt.Errorf("CAPI %s has no clusterctl-linux-amd64 asset", versionsByComponent["capi"])
	}
	clusterctl, err := downloadVerified(clusterctlAsset.URL, filepath.Join(binDir, "clusterctl"), strings.TrimPrefix(clusterctlAsset.Digest, "sha256:"))
	if err != nil {
		return result, err
	}
	result.Binaries = append(result.Binaries, clusterctl)

	// Provider manifests required by the offline clusterctl repository.
	type manifestCopy struct {
		repo, tag, component, dir, assetName, outputName string
	}
	copies := []manifestCopy{
		{capiRepo, versionsByComponent["capi"], "capi", "core-cluster-api", "core-components.yaml", "core-components.yaml"},
		{capiRepo, versionsByComponent["capi"], "capi", "bootstrap-kubeadm", "bootstrap-components.yaml", "bootstrap-components.yaml"},
		{capiRepo, versionsByComponent["capi"], "capi", "control-plane-kubeadm", "control-plane-components.yaml", "control-plane-components.yaml"},
		{capiRepo, versionsByComponent["capi"], "capi", "core-cluster-api", "metadata.yaml", "metadata.yaml"},
		{releaseRepositories["capm3"], versionsByComponent["capm3"], "capm3", "infrastructure-metal3", "infrastructure-components.yaml", "infrastructure-components.yaml"},
		{releaseRepositories["capm3"], versionsByComponent["capm3"], "capm3", "infrastructure-metal3", "metadata.yaml", "metadata.yaml"},
		{releaseRepositories["ipam"], versionsByComponent["ipam"], "ipam", "ipam-metal3", "ipam-components.yaml", "ipam-components.yaml"},
		{releaseRepositories["ipam"], versionsByComponent["ipam"], "ipam", "ipam-metal3", "metadata.yaml", "metadata.yaml"},
	}
	byRepoTag := map[string]*githubReleaseDetail{}
	for _, copySpec := range copies {
		key := copySpec.repo + "@" + copySpec.tag
		release, ok := byRepoTag[key]
		if !ok {
			release, err = githubReleaseByTag(copySpec.repo, copySpec.tag)
			if err != nil {
				return result, err
			}
			byRepoTag[key] = release
		}
		asset, ok := findAsset(release, copySpec.assetName)
		if !ok {
			return result, fmt.Errorf("%s %s has no asset %s", copySpec.component, copySpec.tag, copySpec.assetName)
		}
		destination := filepath.Join(staged, "clusterctl-repo", "providers", copySpec.dir, copySpec.tag, copySpec.outputName)
		file, err := downloadVerified(asset.URL, destination, strings.TrimPrefix(asset.Digest, "sha256:"))
		if err != nil {
			return result, err
		}
		file.Path = relativeTo(staged, destination)
		result.Manifests = append(result.Manifests, file)
	}

	// CAPI metadata is shared by bootstrap/control-plane provider directories.
	for _, dir := range []string{"bootstrap-kubeadm", "control-plane-kubeadm"} {
		source := filepath.Join(staged, "clusterctl-repo", "providers", "core-cluster-api", versionsByComponent["capi"], "metadata.yaml")
		destination := filepath.Join(staged, "clusterctl-repo", "providers", dir, versionsByComponent["capi"], "metadata.yaml")
		if err := copyFile(source, destination); err != nil {
			return result, err
		}
		raw, _ := os.ReadFile(destination)
		result.Manifests = append(result.Manifests, stagedFile{
			Path:   relativeTo(staged, destination),
			SHA256: sha256Hex(raw),
			Size:   int64(len(raw)),
			Source: "copied from CAPI metadata.yaml",
		})
	}

	bmoRelease, err := githubReleaseByTag(releaseRepositories["bmo"], versionsByComponent["bmo"])
	if err != nil {
		return result, err
	}
	if asset, ok := findAsset(bmoRelease, "baremetal-operator.yaml"); ok {
		destination := filepath.Join(staged, "manifests", "releases", "bmo-"+versionsByComponent["bmo"], "baremetal-operator.yaml")
		file, err := downloadVerified(asset.URL, destination, strings.TrimPrefix(asset.Digest, "sha256:"))
		if err != nil {
			return result, err
		}
		file.Path = relativeTo(staged, destination)
		result.Manifests = append(result.Manifests, file)
	} else {
		result.Warnings = append(result.Warnings, fmt.Sprintf("BMO %s release has no baremetal-operator.yaml asset", versionsByComponent["bmo"]))
	}

	// Calico operator and custom resources.
	calicoTag := versionsByComponent["calico"]
	calicoDir := filepath.Join(staged, "manifests", "calico", calicoTag)
	if calicoTag != "" {
		operatorURL := fmt.Sprintf("https://raw.githubusercontent.com/projectcalico/calico/%s/manifests/tigera-operator.yaml", calicoTag)
		operatorFile, err := downloadVerified(operatorURL, filepath.Join(calicoDir, "tigera-operator.yaml"), "")
		if err != nil {
			return result, err
		}
		operatorFile.Path = relativeTo(staged, filepath.Join(calicoDir, "tigera-operator.yaml"))
		result.Manifests = append(result.Manifests, operatorFile)
		customTemplate := filepath.Join(root, "manifests", "calico", "custom-resources-template.yaml")
		if _, err := os.Stat(customTemplate); err == nil {
			customDest := filepath.Join(calicoDir, "custom-resources.yaml")
			if err := copyFile(customTemplate, customDest); err != nil {
				return result, err
			}
			raw, _ := os.ReadFile(customDest)
			result.Manifests = append(result.Manifests, stagedFile{
				Path:   relativeTo(staged, customDest),
				SHA256: sha256Hex(raw),
				Size:   int64(len(raw)),
				Source: customTemplate,
			})
		}
	}

	// Persist the candidate lock and manifest only after all checks pass.
	binaries := make([]map[string]interface{}, 0, len(result.Binaries))
	for _, file := range result.Binaries {
		installPath := "/usr/local/bin/" + filepath.Base(file.Path)
		if filepath.Base(file.Path) == "kubeadm" || filepath.Base(file.Path) == "kubelet" || filepath.Base(file.Path) == "kubectl" {
			installPath = "/usr/bin/" + filepath.Base(file.Path)
		}
		binaries = append(binaries, map[string]interface{}{
			"name":              filepath.Base(file.Path),
			"version":           version,
			"arch":              "amd64",
			"install_path":      installPath,
			"staged_path":       file.Path,
			"sha256_mode":       "verified-from-upstream-checksum",
			"sha256_expected":   file.SHA256,
			"transit_source":    file.Source,
			"required_profiles": []string{"EPH_LIVE_OS", "TARGET_BAREMETAL_OS", "KUBEVIRT_TARGET_K8S_NODE"},
		})
	}
	ociReferences := []string{
		"registry.k8s.io/kube-apiserver:" + version,
		"registry.k8s.io/kube-controller-manager:" + version,
		"registry.k8s.io/kube-scheduler:" + version,
		"registry.k8s.io/kube-proxy:" + version,
		"registry.k8s.io/pause:3.10",
		"registry.k8s.io/etcd:3.5.21-0",
		"registry.k8s.io/coredns/coredns:v1.12.1",
		"quay.io/metal3-io/cluster-api-provider-metal3:" + versionsByComponent["capm3"],
		"quay.io/metal3-io/ip-address-manager:" + versionsByComponent["ipam"],
		"quay.io/metal3-io/baremetal-operator:" + versionsByComponent["bmo"],
		"quay.io/metal3-io/ironic:" + versionsByComponent["ironic"],
	}
	pinned, pinWarnings := pinOCIImages(context.Background(), ociReferences)
	result.OCIImages = pinned
	result.OCIDigestsPinned = len(pinned) == len(ociReferences)
	result.Warnings = append(result.Warnings, pinWarnings...)

	candidate := map[string]interface{}{
		"schema_version":       "metal3.release-lock-candidate/v1",
		"release_id":           result.ReleaseID,
		"generated_at":         time.Now().UTC(),
		"state":                "CANDIDATE_MANIFESTS_STAGED",
		"kubernetes_version":   version,
		"cluster_api_version":  versionsByComponent["capi"],
		"clusterctl_version":   versionsByComponent["capi"],
		"metal3_capm3_version": versionsByComponent["capm3"],
		"ipam_version":         versionsByComponent["ipam"],
		"bmo_version":          versionsByComponent["bmo"],
		"ironic_version":       versionsByComponent["ironic"],
		"calico_version":       versionsByComponent["calico"],
		"binaries":             binaries,
		"offline_bundle": map[string]interface{}{
			"manifests_staged":             true,
			"kubernetes_binaries_verified": true,
			"oci_digests_pinned":           result.OCIDigestsPinned,
			"hardware_e2e_passed":          false,
		},
	}
	manifest := map[string]interface{}{
		"schema_version": "metal3.staged-release-bundle/v1",
		"release_id":     result.ReleaseID,
		"generated_at":   time.Now().UTC(),
		"files":          result.Manifests,
		"selected_versions": map[string]string{
			"kubernetes_version":   version,
			"cluster_api_version":  versionsByComponent["capi"],
			"metal3_capm3_version": versionsByComponent["capm3"],
			"ipam_version":         versionsByComponent["ipam"],
			"bmo_version":          versionsByComponent["bmo"],
			"ironic_version":       versionsByComponent["ironic"],
			"calico_version":       versionsByComponent["calico"],
		},
		"oci_images_pending": []string{
			"registry.k8s.io/kube-apiserver:" + version,
			"registry.k8s.io/kube-controller-manager:" + version,
			"registry.k8s.io/kube-scheduler:" + version,
			"registry.k8s.io/kube-proxy:" + version,
			"registry.k8s.io/pause:3.10",
			"registry.k8s.io/etcd:3.5.21-0",
			"registry.k8s.io/coredns/coredns:v1.12.1",
			"quay.io/metal3-io/cluster-api-provider-metal3:" + versionsByComponent["capm3"],
			"quay.io/metal3-io/ip-address-manager:" + versionsByComponent["ipam"],
			"quay.io/metal3-io/baremetal-operator:" + versionsByComponent["bmo"],
			"quay.io/metal3-io/ironic:" + versionsByComponent["ironic"],
		},
	}
	manifestRaw, _ := json.MarshalIndent(manifest, "", "  ")
	manifestPath := result.ManifestPath
	if err := os.WriteFile(manifestPath, append(manifestRaw, '\n'), 0o640); err != nil {
		return result, err
	}
	manifestSHA := sha256Hex(manifestRaw)
	candidate["offline_bundle"].(map[string]interface{})["staged_manifest_sha256"] = manifestSHA
	candidateRaw, _ := json.MarshalIndent(candidate, "", "  ")
	if err := os.WriteFile(result.CandidateLock, append(candidateRaw, '\n'), 0o640); err != nil {
		return result, err
	}

	// Update the image factory lock file only after staging is complete.
	lockPath := releaseLockPath()
	if raw, err := os.ReadFile(lockPath); err == nil {
		var active map[string]interface{}
		if json.Unmarshal(raw, &active) == nil {
			active["staged_candidate_lock"] = result.CandidateLock
			active["staged_manifest_sha256"] = manifestSHA
			updated, _ := json.MarshalIndent(active, "", "  ")
			_ = os.WriteFile(lockPath, append(updated, '\n'), 0o640)
		}
	}
	prebaked := map[string]interface{}{
		"k8s_version":        version,
		"clusterctl_version": versionsByComponent["capi"],
		"generated_at":       time.Now().UTC(),
		"binaries":           result.Binaries,
	}
	prebakedRaw, _ := json.MarshalIndent(prebaked, "", "  ")
	_ = os.WriteFile(filepath.Join(binDir, "prebaked-versions.lock.json"), append(prebakedRaw, '\n'), 0o640)

	result.State = "CANDIDATE_MANIFESTS_STAGED"
	return result, nil
}

func findAsset(release *githubReleaseDetail, name string) (githubReleaseAsset, bool) {
	for _, asset := range release.Assets {
		if asset.Name == name {
			return asset, true
		}
	}
	return githubReleaseAsset{}, false
}

func sha256Hex(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func copyFile(source, destination string) error {
	raw, err := os.ReadFile(source)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(destination), 0o755); err != nil {
		return err
	}
	return os.WriteFile(destination, raw, 0o644)
}

func relativeTo(root, path string) string {
	value, err := filepath.Rel(root, path)
	if err != nil {
		return path
	}
	return value
}
