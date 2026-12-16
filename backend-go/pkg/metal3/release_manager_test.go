package metal3

import (
	"os"
	"path/filepath"
	"testing"
)

func useRepoReleaseCatalog(t *testing.T) string {
	t.Helper()
	catalog := filepath.Join("..", "..", "deploy", "metal3-offline", "release-catalog.json")
	if _, err := os.Stat(catalog); err != nil {
		t.Skip("release catalog not present in this checkout")
	}
	t.Setenv("METAL3_RELEASE_CATALOG_PATH", catalog)
	dir := t.TempDir()
	lock := filepath.Join(dir, "release-lock.json")
	t.Setenv("METAL3_RELEASE_LOCK_PATH", lock)
	return lock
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
	}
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
