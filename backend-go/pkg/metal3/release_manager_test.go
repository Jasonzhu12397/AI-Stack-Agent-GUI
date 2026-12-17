package metal3

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func useRepoReleaseCatalog(t *testing.T) string {
	t.Helper()
	catalog := filepath.Join("..", "..", "..", "deploy", "metal3-offline", "release-catalog.json")
	if _, err := os.Stat(catalog); err != nil {
		t.Skip("release catalog not present in this checkout")
	}
	t.Setenv("METAL3_RELEASE_CATALOG_PATH", catalog)
	dir := t.TempDir()
	lock := filepath.Join(dir, "release-lock.json")
	t.Setenv("METAL3_RELEASE_LOCK_PATH", lock)
	return lock
}

func writeVerifiedCandidate(t *testing.T, request map[string]string) {
	t.Helper()
	path := filepath.Join(filepath.Dir(os.Getenv("METAL3_RELEASE_LOCK_PATH")), "staged-releases", "release-lock.candidate.json")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	candidate := map[string]interface{}{
		"schema_version":       "metal3.release-lock-candidate/v1",
		"state":                "CANDIDATE_STAGED",
		"kubernetes_version":   request["kubernetes"],
		"cluster_api_version":  request["cluster_api"],
		"clusterctl_version":   request["cluster_api"],
		"metal3_capm3_version": request["capm3"],
		"ipam_version":         request["ipam"],
		"bmo_version":          request["bmo"],
		"ironic_version":       request["ironic"],
		"calico_version":       request["calico"],
		"binaries": []map[string]interface{}{
			{"name": "kubeadm", "sha256_expected": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
			{"name": "kubelet", "sha256_expected": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"},
			{"name": "kubectl", "sha256_expected": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"},
			{"name": "clusterctl", "sha256_expected": "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"},
			{"name": "containerd", "sha256_expected": "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"},
			{"name": "runc", "sha256_expected": "1111111111111111111111111111111111111111111111111111111111111111"},
			{"name": "cni-plugins", "sha256_expected": "2222222222222222222222222222222222222222222222222222222222222222"},
			{"name": "crictl", "sha256_expected": "3333333333333333333333333333333333333333333333333333333333333333"},
		},
		"oci_images": ociFixtureImages(),
		"offline_bundle": map[string]interface{}{
			"manifests_staged":             true,
			"kubernetes_binaries_verified": true,
			"oci_digests_pinned":           true,
			"staged_manifest_sha256":       "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
		},
	}
	raw, _ := json.Marshal(candidate)
	if err := os.WriteFile(path, raw, 0o640); err != nil {
		t.Fatal(err)
	}
	t.Setenv("METAL3_RELEASE_CANDIDATE_PATH", path)
}

func ociFixtureImages() []map[string]interface{} {
	images := make([]map[string]interface{}, 0, 11)
	for index := 0; index < 11; index++ {
		digest := strings.Repeat(string("0123456789abcdef"[index%16]), 64)
		images = append(images, map[string]interface{}{
			"reference": fmt.Sprintf("registry.example.com/image-%d:v1", index),
			"digest":    "sha256:" + digest,
		})
	}
	return images
}

func TestPlanReleaseRejectsMismatchedTrains(t *testing.T) {
	useRepoReleaseCatalog(t)
	engine := NewEngine()
	plan, err := engine.PlanRelease(map[string]string{
		"kubernetes":  "v1.37.4",
		"cluster_api": "v1.15.0",
		"capm3":       "v1.14.3",
		"ipam":        "v1.14.3",
		"bmo":         "v0.14.3",
		"ironic":      "v39.0.1",
	})
	if err != nil {
		t.Fatalf("plan release: %v", err)
	}
	if plan.Status != "INCOMPATIBLE" {
		t.Fatalf("expected incompatible CAPI/CAPM3 train mismatch, got %s", plan.Status)
	}
}

func TestPlanReleaseCompatibleBaselineAndActivateRollback(t *testing.T) {
	lockPath := useRepoReleaseCatalog(t)
	engine := NewEngine()
	request := map[string]string{
		"kubernetes":  "v1.37.4",
		"cluster_api": "v1.14.5",
		"capm3":       "v1.14.3",
		"ipam":        "v1.14.3",
		"bmo":         "v0.14.3",
		"ironic":      "v39.0.1",
		"calico":      "v3.33.0",
	}
	plan, err := engine.PlanRelease(request)
	if err != nil {
		t.Fatalf("plan release: %v", err)
	}
	if plan.Status != "COMPATIBLE" {
		t.Fatalf("expected compatible baseline, got %v: %v", plan.Status, plan.Blockers)
	}
	writeVerifiedCandidate(t, request)
	if _, err := engine.ActivateRelease(request); err != nil {
		t.Fatalf("activate release: %v", err)
	}
	if _, err := os.Stat(lockPath); err != nil {
		t.Fatalf("active lock was not written: %v", err)
	}
	active, err := engine.ActiveReleaseLock()
	if err != nil {
		t.Fatalf("read active lock: %v", err)
	}
	if active["kubernetes_version"] != "v1.37.4" {
		t.Fatalf("active lock has wrong Kubernetes version: %v", active["kubernetes_version"])
	}

	// Activating a second combination must preserve a rollback point.
	second := map[string]string{
		"kubernetes":  "v1.36.0",
		"cluster_api": "v1.14.5",
		"capm3":       "v1.14.3",
		"ipam":        "v1.14.3",
		"bmo":         "v0.14.3",
		"ironic":      "v39.0.1",
		"calico":      "v3.33.0",
	}
	writeVerifiedCandidate(t, second)
	if _, err := engine.ActivateRelease(second); err != nil {
		t.Fatalf("activate second release: %v", err)
	}
	result, err := engine.RollbackRelease()
	if err != nil {
		t.Fatalf("rollback: %v", err)
	}
	if result["rolled_back"] != true {
		t.Fatalf("rollback did not report success: %v", result)
	}
	active, _ = engine.ActiveReleaseLock()
	if active["kubernetes_version"] != "v1.37.4" {
		t.Fatalf("rollback did not restore the previous lock: %v", active["kubernetes_version"])
	}
}

func TestPlanReleaseAcceptsCapiAliasFromUI(t *testing.T) {
	useRepoReleaseCatalog(t)
	engine := NewEngine()
	base := map[string]string{
		"kubernetes": "v1.37.4",
		"capm3":      "v1.14.3",
		"ipam":       "v1.14.3",
		"bmo":        "v0.14.3",
		"ironic":     "v39.0.1",
		"calico":     "v3.33.0",
	}
	aliasRequest := map[string]string{}
	for key, value := range base {
		aliasRequest[key] = value
	}
	aliasRequest["capi"] = "v1.14.5"
	canonicalRequest := map[string]string{}
	for key, value := range base {
		canonicalRequest[key] = value
	}
	canonicalRequest["cluster_api"] = "v1.14.5"

	aliasPlan, err := engine.PlanRelease(aliasRequest)
	if err != nil {
		t.Fatalf("plan release with capi alias: %v", err)
	}
	canonicalPlan, err := engine.PlanRelease(canonicalRequest)
	if err != nil {
		t.Fatalf("plan release with cluster_api: %v", err)
	}
	if aliasPlan.Status != "COMPATIBLE" || canonicalPlan.Status != "COMPATIBLE" {
		t.Fatalf("expected compatible plans, got alias=%s canonical=%s", aliasPlan.Status, canonicalPlan.Status)
	}
	var aliasCAPI, canonicalCAPI string
	for _, component := range aliasPlan.Components {
		if component.Name == "capi" {
			aliasCAPI = component.Version
		}
	}
	for _, component := range canonicalPlan.Components {
		if component.Name == "capi" {
			canonicalCAPI = component.Version
		}
	}
	if aliasCAPI != "v1.14.5" || aliasCAPI != canonicalCAPI {
		t.Fatalf("UI capi alias did not reach the plan: alias=%q canonical=%q", aliasCAPI, canonicalCAPI)
	}
}

func TestActivateReleaseRejectsUnverifiedCandidate(t *testing.T) {
	useRepoReleaseCatalog(t)
	engine := NewEngine()
	request := map[string]string{
		"kubernetes":  "v1.37.4",
		"cluster_api": "v1.14.5",
		"capm3":       "v1.14.3",
		"ipam":        "v1.14.3",
		"bmo":         "v0.14.3",
		"ironic":      "v39.0.1",
		"calico":      "v3.33.0",
	}
	writeVerifiedCandidate(t, request)
	candidatePath := os.Getenv("METAL3_RELEASE_CANDIDATE_PATH")
	raw, err := os.ReadFile(candidatePath)
	if err != nil {
		t.Fatal(err)
	}
	var candidate map[string]interface{}
	if err := json.Unmarshal(raw, &candidate); err != nil {
		t.Fatal(err)
	}
	candidate["offline_bundle"].(map[string]interface{})["oci_digests_pinned"] = false
	updated, _ := json.Marshal(candidate)
	if err := os.WriteFile(candidatePath, updated, 0o640); err != nil {
		t.Fatal(err)
	}
	if _, err := engine.ActivateRelease(request); err == nil {
		t.Fatal("activation must fail when the candidate has not pinned OCI digests")
	}
}
