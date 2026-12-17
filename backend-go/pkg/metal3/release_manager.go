package metal3

// Metal3 Release Manager.
//
// This is the server-side implementation of the release manager. Every action
// is exposed through HTTP so the UI can discover upstream releases, plan a
// compatible combination, activate it, compare versions, and roll back. No
// shell task or CLI invocation is required to operate it.
//
// Sources of truth:
//   - deploy/metal3-offline/release-catalog.json (compatibility windows)
//   - GitHub Releases API (latest upstream tags, fetched at request time)
//   - deploy/metal3-offline/release-lock.json (currently active lock)
//
// The manager never invents digests or commits. Values that have not been
// resolved are reported as NOT_RESOLVED and block activation when a policy
// requires verifiable artifacts.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var releaseRepositories = map[string]string{
	"capi":       "kubernetes-sigs/cluster-api",
	"capm3":      "metal3-io/cluster-api-provider-metal3",
	"ipam":       "metal3-io/ip-address-manager",
	"bmo":        "metal3-io/baremetal-operator",
	"ironic":     "metal3-io/ironic-image",
	"calico":     "projectcalico/calico",
	"clusterctl": "kubernetes-sigs/cluster-api",
}

// ReleaseCatalog mirrors the partial fields used by the manager. Unknown
// fields are preserved so future catalog additions do not break parsing.
type ReleaseCatalog struct {
	SchemaVersion    string                 `json:"schema_version"`
	VerifiedAt       string                 `json:"verified_at"`
	SelectionPolicy  map[string]interface{} `json:"selection_policy"`
	Recommended      map[string]string      `json:"recommended_stable_baseline"`
	SupportedWindows map[string]interface{} `json:"supported_minor_windows"`
	Rules            map[string]interface{} `json:"compatibility_rules"`
	UpstreamRepos    map[string]interface{} `json:"upstream_repositories"`
}

// ReleaseComponent is one independently versioned component.
type ReleaseComponent struct {
	Name       string `json:"name"`
	Version    string `json:"version"`
	Minor      string `json:"minor"`
	Repository string `json:"repository"`
	GitCommit  string `json:"git_commit"`
	Image      string `json:"image"`
	Digest     string `json:"digest"`
	SHA256     string `json:"sha256"`
	Source     string `json:"source"`
}

// ReleasePlan is the compatibility decision for a requested combination.
type ReleasePlan struct {
	Status      string                 `json:"status"` // COMPATIBLE | INCOMPATIBLE
	Channel     string                 `json:"channel"`
	Components  []ReleaseComponent     `json:"components"`
	Blockers    []string               `json:"blockers"`
	Warnings    []string               `json:"warnings"`
	GeneratedAt time.Time              `json:"generated_at"`
	CatalogAge  string                 `json:"catalog_verified_at"`
	Lock        map[string]interface{} `json:"lock"`
}

// ReleaseLock is the persisted, reproducible lock.
type ReleaseLock struct {
	SchemaVersion string             `json:"schema_version"`
	GeneratedAt   time.Time          `json:"generated_at"`
	Channel       string             `json:"channel"`
	Kubernetes    string             `json:"kubernetes_version"`
	Components    []ReleaseComponent `json:"components"`
	Previous      string             `json:"previous_lock,omitempty"`
	Catalog       string             `json:"catalog_verified_at"`
	Verified      bool               `json:"verified"`
}

type upstreamRelease struct {
	Tag         string    `json:"tag_name"`
	Prerelease  bool      `json:"prerelease"`
	Draft       bool      `json:"draft"`
	PublishedAt time.Time `json:"published_at"`
	HTMLURL     string    `json:"html_url"`
}

type discoveryCache struct {
	mu        sync.RWMutex
	updatedAt time.Time
	latest    map[string][]upstreamRelease
	err       string
}

var releaseDiscovery = &discoveryCache{}

func releaseCatalogPath() string {
	if value := strings.TrimSpace(os.Getenv("METAL3_RELEASE_CATALOG_PATH")); value != "" {
		return value
	}
	candidates := []string{
		"/opt/aiagent-v2/deploy/metal3-offline/release-catalog.json",
		"deploy/metal3-offline/release-catalog.json",
		"../deploy/metal3-offline/release-catalog.json",
	}
	for _, candidate := range candidates {
		if _, err := os.Stat(candidate); err == nil {
			return candidate
		}
	}
	return candidates[len(candidates)-1]
}

func releaseLockPath() string {
	if value := strings.TrimSpace(os.Getenv("METAL3_RELEASE_LOCK_PATH")); value != "" {
		return value
	}
	catalog := releaseCatalogPath()
	return filepath.Join(filepath.Dir(catalog), "release-lock.json")
}

func releaseCandidatePath() string {
	if value := strings.TrimSpace(os.Getenv("METAL3_RELEASE_CANDIDATE_PATH")); value != "" {
		return value
	}
	return filepath.Join(filepath.Dir(releaseLockPath()), "staged-releases", "release-lock.candidate.json")
}

// validateCandidateLock proves the candidate was fully staged and verified
// before the active lock may be promoted. Compatibility alone is not enough:
// a plan without verified binaries, provider manifests and pinned OCI digests
// must never become the lock consumed by deployment.
func validateCandidateLock(plan *ReleasePlan) (map[string]interface{}, error) {
	raw, err := os.ReadFile(releaseCandidatePath())
	if err != nil {
		return nil, fmt.Errorf("candidate release lock is missing; stage and verify offline assets before activation: %w", err)
	}
	var candidate map[string]interface{}
	if err := json.Unmarshal(raw, &candidate); err != nil {
		return nil, fmt.Errorf("candidate release lock is invalid: %w", err)
	}
	expected := map[string]string{
		"kubernetes_version":   plan.VersionByComponent("kubernetes"),
		"cluster_api_version":  plan.VersionByComponent("capi"),
		"clusterctl_version":   plan.VersionByComponent("clusterctl"),
		"metal3_capm3_version": plan.VersionByComponent("capm3"),
		"ipam_version":         plan.VersionByComponent("ipam"),
		"bmo_version":          plan.VersionByComponent("bmo"),
		"ironic_version":       plan.VersionByComponent("ironic"),
		"calico_version":       plan.VersionByComponent("calico"),
	}
	for field, version := range expected {
		if normalizeVersion(fmt.Sprint(candidate[field])) != normalizeVersion(version) {
			return nil, fmt.Errorf("candidate release lock %s is %v but the plan requires %s", field, candidate[field], version)
		}
	}
	bundle, _ := candidate["offline_bundle"].(map[string]interface{})
	for _, flag := range []string{"manifests_staged", "kubernetes_binaries_verified", "oci_digests_pinned"} {
		value, _ := bundle[flag].(bool)
		if !value {
			return nil, fmt.Errorf("candidate release lock is not fully verified: offline_bundle.%s is false", flag)
		}
	}
	if strings.TrimSpace(fmt.Sprint(bundle["staged_manifest_sha256"])) == "" || strings.TrimSpace(fmt.Sprint(bundle["staged_manifest_sha256"])) == "nil" {
		return nil, fmt.Errorf("candidate release lock has no staged manifest digest")
	}
	binaries, _ := candidate["binaries"].([]interface{})
	seen := map[string]bool{}
	for _, item := range binaries {
		entry, _ := item.(map[string]interface{})
		name := strings.TrimSpace(fmt.Sprint(entry["name"]))
		sha := strings.TrimSpace(fmt.Sprint(entry["sha256_expected"]))
		if name == "" || len(sha) != 64 || !isLowerHex(sha) {
			return nil, fmt.Errorf("candidate binary %q has no verified SHA256", name)
		}
		seen[name] = true
	}
	for _, required := range []string{"kubeadm", "kubelet", "kubectl", "clusterctl", "containerd", "runc", "cni-plugins", "crictl"} {
		if !seen[required] {
			return nil, fmt.Errorf("candidate release lock is missing verified binary %s", required)
		}
	}
	images, _ := candidate["oci_images"].([]interface{})
	if len(images) < 11 {
		return nil, fmt.Errorf("candidate release lock has %d pinned OCI images, want at least 11", len(images))
	}
	for _, item := range images {
		entry, _ := item.(map[string]interface{})
		digest := strings.TrimSpace(fmt.Sprint(entry["digest"]))
		if len(digest) != 71 || !strings.HasPrefix(digest, "sha256:") || !isLowerHex(digest[7:]) {
			return nil, fmt.Errorf("candidate OCI image %v has no valid immovable digest", entry["reference"])
		}
	}
	return candidate, nil
}

func isLowerHex(value string) bool {
	for _, character := range value {
		if (character < '0' || character > '9') && (character < 'a' || character > 'f') {
			return false
		}
	}
	return true
}

func loadReleaseCatalog() (*ReleaseCatalog, error) {
	raw, err := os.ReadFile(releaseCatalogPath())
	if err != nil {
		return nil, fmt.Errorf("read release catalog: %w", err)
	}
	var catalog ReleaseCatalog
	if err := json.Unmarshal(raw, &catalog); err != nil {
		return nil, fmt.Errorf("parse release catalog: %w", err)
	}
	if catalog.Recommended == nil {
		return nil, fmt.Errorf("release catalog has no recommended_stable_baseline")
	}
	return &catalog, nil
}

func normalizeVersion(value string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" || trimmed == "NOT_RESOLVED" {
		return trimmed
	}
	if !strings.HasPrefix(trimmed, "v") {
		return "v" + trimmed
	}
	return trimmed
}

func versionParts(value string) (int, int, int, bool) {
	trimmed := strings.TrimPrefix(normalizeVersion(value), "v")
	trimmed = strings.SplitN(trimmed, "-", 2)[0]
	parts := strings.Split(trimmed, ".")
	if len(parts) < 2 {
		return 0, 0, 0, false
	}
	major, err1 := strconv.Atoi(parts[0])
	minor, err2 := strconv.Atoi(parts[1])
	patch := 0
	if len(parts) > 2 {
		patch, _ = strconv.Atoi(parts[2])
	}
	return major, minor, patch, err1 == nil && err2 == nil
}

func minorOf(value string) string {
	major, minor, _, ok := versionParts(value)
	if !ok {
		return ""
	}
	return fmt.Sprintf("%d.%d", major, minor)
}

// githubReleases fetches recent stable releases for a repository. It is called
// from an HTTP handler, never from a shell script.
func githubReleases(repo string) ([]upstreamRelease, error) {
	url := "https://api.github.com/repos/" + repo + "/releases?per_page=30"
	req, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "metal3-release-manager")
	if token := strings.TrimSpace(os.Getenv("GITHUB_TOKEN")); token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GitHub releases API for %s returned %d", repo, resp.StatusCode)
	}
	var releases []upstreamRelease
	if err := json.NewDecoder(resp.Body).Decode(&releases); err != nil {
		return nil, err
	}
	filtered := make([]upstreamRelease, 0, len(releases))
	for _, release := range releases {
		if release.Draft || release.Prerelease || release.Tag == "" {
			continue
		}
		filtered = append(filtered, release)
	}
	sort.Slice(filtered, func(i, j int) bool {
		_, _, pi, oki := versionParts(filtered[i].Tag)
		_, _, pj, okj := versionParts(filtered[j].Tag)
		if !oki || !okj {
			return filtered[i].Tag > filtered[j].Tag
		}
		ai, bi, _, _ := versionParts(filtered[i].Tag)
		aj, bj, _, _ := versionParts(filtered[j].Tag)
		if ai != aj {
			return ai > aj
		}
		if bi != bj {
			return bi > bj
		}
		return pi > pj
	})
	return filtered, nil
}

func (e *Engine) DiscoverUpstreamReleases(force bool) (map[string]interface{}, error) {
	releaseDiscovery.mu.RLock()
	if !force && time.Since(releaseDiscovery.updatedAt) < 15*time.Minute && len(releaseDiscovery.latest) > 0 {
		snapshot := map[string]interface{}{
			"updated_at": releaseDiscovery.updatedAt,
			"releases":   releaseDiscovery.latest,
			"cached":     true,
			"error":      releaseDiscovery.err,
		}
		releaseDiscovery.mu.RUnlock()
		return snapshot, nil
	}
	releaseDiscovery.mu.RUnlock()

	result := make(map[string][]upstreamRelease)
	errorsSeen := []string{}
	for component, repo := range releaseRepositories {
		if component == "clusterctl" {
			continue // same repository as capi
		}
		releases, err := githubReleases(repo)
		if err != nil {
			errorsSeen = append(errorsSeen, fmt.Sprintf("%s: %v", component, err))
			continue
		}
		if len(releases) > 8 {
			releases = releases[:8]
		}
		result[component] = releases
	}

	releaseDiscovery.mu.Lock()
	releaseDiscovery.updatedAt = time.Now()
	releaseDiscovery.latest = result
	releaseDiscovery.err = strings.Join(errorsSeen, "; ")
	releaseDiscovery.mu.Unlock()

	snapshot := map[string]interface{}{
		"updated_at": time.Now(),
		"releases":   result,
		"cached":     false,
		"error":      strings.Join(errorsSeen, "; "),
	}
	if len(result) == 0 {
		return snapshot, fmt.Errorf("no upstream release could be resolved: %s", strings.Join(errorsSeen, "; "))
	}
	return snapshot, nil
}

func latestDiscoverVersion(component, fallback string) string {
	releaseDiscovery.mu.RLock()
	defer releaseDiscovery.mu.RUnlock()
	releases := releaseDiscovery.latest[component]
	if len(releases) > 0 {
		return releases[0].Tag
	}
	return fallback
}

func commitForVersion(component, version string) string {
	releaseDiscovery.mu.RLock()
	defer releaseDiscovery.mu.RUnlock()
	for _, release := range releaseDiscovery.latest[component] {
		if release.Tag == version {
			return release.HTMLURL
		}
	}
	return "NOT_RESOLVED"
}

// PlanRelease validates a requested component set. Kubernetes and CAPM3 are
// independent inputs; compatibility is decided here rather than implied by a
// single pinned version.
func (e *Engine) PlanRelease(request map[string]string) (*ReleasePlan, error) {
	catalog, err := loadReleaseCatalog()
	if err != nil {
		return nil, err
	}
	recommended := catalog.Recommended
	pick := func(key string) string {
		aliases := []string{key}
		if key == "cluster_api" {
			aliases = append(aliases, "capi")
		}
		for _, alias := range aliases {
			if value := normalizeVersion(request[alias]); value != "" {
				return value
			}
		}
		if value := normalizeVersion(recommended[key]); value != "" {
			return value
		}
		return latestDiscoverVersion(key, "NOT_RESOLVED")
	}
	k8s := pick("kubernetes")
	capi := pick("cluster_api")
	if value := normalizeVersion(request["clusterctl"]); value != "" {
		capi = value
	}
	capm3 := pick("capm3")
	ipam := pick("ipam")
	bmo := pick("bmo")
	ironic := pick("ironic")
	calico := pick("calico")

	blockers := []string{}
	warnings := []string{}

	capm3Minor := minorOf(capm3)
	ipamMinor := minorOf(ipam)
	capiMinor := minorOf(capi)
	bmoMinor := minorOf(bmo)
	k8sMinor := minorOf(k8s)
	ironicMajor, _, _, ironicOK := versionParts(ironic)

	if capm3Minor == "" || ipamMinor == "" || capiMinor == "" || bmoMinor == "" {
		blockers = append(blockers, "one or more component versions are not valid semantic versions")
	}
	if capm3Minor != "" && ipamMinor != "" && capm3Minor != ipamMinor {
		blockers = append(blockers, fmt.Sprintf("CAPM3 %s and IPAM %s must share the same release minor", capm3, ipam))
	}
	if capm3Minor != "" && capiMinor != "" && capm3Minor != capiMinor {
		blockers = append(blockers, fmt.Sprintf("CAPI %s and CAPM3 %s are different release trains; Metal3 only validates matching minors", capi, capm3))
	}
	if capm3Minor != "" && bmoMinor != "" {
		_, capm3MinorNum, _, _ := versionParts(capm3)
		bmoMajor, bmoMinorNum, _, _ := versionParts(bmo)
		if bmoMajor != 0 || bmoMinorNum != capm3MinorNum {
			blockers = append(blockers, fmt.Sprintf("BMO %s must stay on the 0.%d line for CAPM3 %s", bmo, capm3MinorNum, capm3))
		}
	}

	if k8sMinor != "" {
		if rule, ok := catalog.Rules["kubernetes_"+k8sMinor].(map[string]interface{}); ok {
			if minimumByCAPI, ok := rule["minimum_capi"].(map[string]interface{}); ok {
				if minimumRaw, ok := minimumByCAPI[capiMinor].(string); ok {
					minMajor, minMinor, minPatch, _ := versionParts(minimumRaw)
					major, minor, patch, _ := versionParts(capi)
					if major < minMajor || (major == minMajor && (minor < minMinor || (minor == minMinor && patch < minPatch))) {
						blockers = append(blockers, fmt.Sprintf("Kubernetes %s requires CAPI >= %s; requested %s", k8s, minimumRaw, capi))
					}
				}
			}
		}
	}

	if windows, ok := catalog.SupportedWindows["capm3"].([]interface{}); ok {
		allowed := false
		for _, item := range windows {
			if fmt.Sprint(item) == capm3Minor {
				allowed = true
				break
			}
		}
		if !allowed && capm3Minor != "" {
			warnings = append(warnings, fmt.Sprintf("CAPM3 minor %s is outside the catalog's supported window", capm3Minor))
		}
	}
	if ironicOK && ironicMajor > 0 {
		if ironicByBMO, ok := catalog.SupportedWindows["ironic_by_bmo_minor"].(map[string]interface{}); ok {
			if allowedRaw, ok := ironicByBMO[bmoMinor].([]interface{}); ok {
				allowed := false
				for _, item := range allowedRaw {
					if fmt.Sprint(item) == fmt.Sprint(ironicMajor) {
						allowed = true
						break
					}
				}
				if !allowed {
					blockers = append(blockers, fmt.Sprintf("Ironic %s is not in the supported window for BMO %s", ironic, bmo))
				}
			}
		}
	}

	if strings.Contains(catalog.Recommended["status"], "NOT_STAGED") {
		warnings = append(warnings, "catalog baseline is a compatibility plan only; artifacts are not staged and no end-to-end test has been recorded")
	}

	components := []ReleaseComponent{
		{Name: "kubernetes", Version: k8s, Minor: k8sMinor, Repository: "kubernetes/kubernetes", Source: "catalog+github"},
		{Name: "capi", Version: capi, Minor: capiMinor, Repository: releaseRepositories["capi"], Source: "catalog+github"},
		{Name: "clusterctl", Version: capi, Minor: capiMinor, Repository: releaseRepositories["capi"], Source: "same release train as capi"},
		{Name: "capm3", Version: capm3, Minor: capm3Minor, Repository: releaseRepositories["capm3"], Source: "catalog+github"},
		{Name: "ipam", Version: ipam, Minor: ipamMinor, Repository: releaseRepositories["ipam"], Source: "catalog+github"},
		{Name: "bmo", Version: bmo, Minor: bmoMinor, Repository: releaseRepositories["bmo"], Source: "catalog+github"},
		{Name: "ironic", Version: ironic, Minor: fmt.Sprint(ironicMajor), Repository: releaseRepositories["ironic"], Source: "catalog+github"},
		{Name: "calico", Version: calico, Minor: minorOf(calico), Repository: releaseRepositories["calico"], Source: "catalog+github"},
	}
	for index := range components {
		components[index].GitCommit = commitForVersion(components[index].Name, components[index].Version)
		components[index].Digest = "NOT_RESOLVED"
		components[index].SHA256 = "NOT_RESOLVED"
	}

	status := "COMPATIBLE"
	if len(blockers) > 0 {
		status = "INCOMPATIBLE"
	}
	plan := &ReleasePlan{
		Status:      status,
		Channel:     "latest-compatible-stable",
		Components:  components,
		Blockers:    blockers,
		Warnings:    warnings,
		GeneratedAt: time.Now(),
		CatalogAge:  catalog.VerifiedAt,
	}
	plan.Lock = map[string]interface{}{
		"schema_version":      "metal3.release-lock/v2",
		"kubernetes_version":  k8s,
		"components":          components,
		"catalog_verified_at": catalog.VerifiedAt,
		"verified":            false,
		"selection_channel":   plan.Channel,
	}
	return plan, nil
}

func (e *Engine) ActiveReleaseLock() (map[string]interface{}, error) {
	raw, err := os.ReadFile(releaseLockPath())
	if err != nil {
		if os.IsNotExist(err) {
			return map[string]interface{}{"exists": false}, nil
		}
		return nil, err
	}
	var lock map[string]interface{}
	if err := json.Unmarshal(raw, &lock); err != nil {
		return nil, fmt.Errorf("parse active release lock: %w", err)
	}
	lock["exists"] = true
	lock["path"] = releaseLockPath()
	return lock, nil
}

// ActivateRelease persists the plan as the active lock. It refuses to activate
// an incompatible plan and always keeps the previous lock for rollback.
func (plan *ReleasePlan) VersionByComponent(name string) string {
	for _, component := range plan.Components {
		if component.Name == name {
			return component.Version
		}
	}
	return ""
}

func (e *Engine) ActivateRelease(request map[string]string) (map[string]interface{}, error) {
	plan, err := e.PlanRelease(request)
	if err != nil {
		return nil, err
	}
	if plan.Status != "COMPATIBLE" {
		return map[string]interface{}{"activated": false, "plan": plan}, fmt.Errorf("release plan is incompatible: %s", strings.Join(plan.Blockers, "; "))
	}
	candidate, err := validateCandidateLock(plan)
	if err != nil {
		return map[string]interface{}{"activated": false, "plan": plan}, err
	}
	lockPath := releaseLockPath()
	previous := ""
	if raw, err := os.ReadFile(lockPath); err == nil {
		backup := lockPath + ".previous.json"
		if err := os.WriteFile(backup, raw, 0o640); err != nil {
			return nil, fmt.Errorf("backup previous release lock: %w", err)
		}
		previous = backup
	}
	lock := ReleaseLock{
		SchemaVersion: "metal3.release-lock/v2",
		GeneratedAt:   time.Now(),
		Channel:       plan.Channel,
		Kubernetes:    "",
		Components:    plan.Components,
		Previous:      previous,
		Catalog:       plan.CatalogAge,
		Verified:      true,
	}
	for _, component := range plan.Components {
		if component.Name == "kubernetes" {
			lock.Kubernetes = component.Version
			break
		}
	}
	raw, err := json.MarshalIndent(lock, "", "  ")
	if err != nil {
		return nil, err
	}
	tmp := lockPath + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o640); err != nil {
		return nil, fmt.Errorf("write release lock: %w", err)
	}
	if err := os.Rename(tmp, lockPath); err != nil {
		return nil, fmt.Errorf("activate release lock: %w", err)
	}
	return map[string]interface{}{"activated": true, "lock": lock, "previous_backup": previous, "candidate": candidate}, nil
}

// RollbackRelease restores release-lock.json.previous.json atomically.
func (e *Engine) RollbackRelease() (map[string]interface{}, error) {
	lockPath := releaseLockPath()
	backup := lockPath + ".previous.json"
	raw, err := os.ReadFile(backup)
	if err != nil {
		return nil, fmt.Errorf("no previous release lock is available for rollback: %w", err)
	}
	currentRaw, _ := os.ReadFile(lockPath)
	tmp := lockPath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o640); err != nil {
		return nil, err
	}
	if err := os.Rename(tmp, lockPath); err != nil {
		return nil, err
	}
	if len(currentRaw) > 0 {
		_ = os.WriteFile(lockPath+".rollback.json", currentRaw, 0o640)
	}
	var restored map[string]interface{}
	_ = json.Unmarshal(raw, &restored)
	return map[string]interface{}{"rolled_back": true, "active": restored}, nil
}

// ReleaseDiff compares the active lock with a planned combination.
func (e *Engine) ReleaseDiff(request map[string]string) (map[string]interface{}, error) {
	plan, err := e.PlanRelease(request)
	if err != nil {
		return nil, err
	}
	activeRaw, err := e.ActiveReleaseLock()
	if err != nil {
		return nil, err
	}
	activeVersions := map[string]string{}
	if components, ok := activeRaw["components"].([]interface{}); ok {
		for _, item := range components {
			entry, _ := item.(map[string]interface{})
			name, _ := entry["name"].(string)
			version, _ := entry["version"].(string)
			if name != "" {
				activeVersions[name] = version
			}
		}
	}
	changes := []map[string]string{}
	for _, component := range plan.Components {
		before := activeVersions[component.Name]
		if before != component.Version {
			changes = append(changes, map[string]string{
				"component": component.Name,
				"before":    before,
				"after":     component.Version,
			})
		}
	}
	return map[string]interface{}{"plan": plan, "changes": changes, "active": activeRaw}, nil
}

// LoadReleaseCatalogPublic exposes the catalog to the API layer.
func LoadReleaseCatalogPublic() (*ReleaseCatalog, error) {
	return loadReleaseCatalog()
}

// ActiveKubernetesVersion returns the Kubernetes version from the active
// release lock, falling back to the catalog baseline. It is the only default
// used by deployment paths; no call site hardcodes a Kubernetes version.
func (e *Engine) ActiveKubernetesVersion() string {
	if lock, err := e.ActiveReleaseLock(); err == nil {
		if value, ok := lock["kubernetes_version"].(string); ok && strings.TrimSpace(value) != "" {
			return normalizeVersion(value)
		}
		if components, ok := lock["components"].([]interface{}); ok {
			for _, item := range components {
				entry, _ := item.(map[string]interface{})
				if name, _ := entry["name"].(string); name == "kubernetes" {
					if version, _ := entry["version"].(string); version != "" {
						return normalizeVersion(version)
					}
				}
			}
		}
	}
	if catalog, err := loadReleaseCatalog(); err == nil {
		if value := normalizeVersion(catalog.Recommended["kubernetes"]); value != "" {
			return value
		}
	}
	return ""
}
