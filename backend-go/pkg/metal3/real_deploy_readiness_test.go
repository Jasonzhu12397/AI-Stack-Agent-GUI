package metal3

import (
	"os"
	"testing"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/models"
)

// Unit tests mock Ironic and do not ship a staged offline bundle. Keeping the
// real-machine gate off here avoids weakening the production default.
func TestMain(m *testing.M) {
	if os.Getenv("METAL3_REAL_DEPLOY_GATE") == "" {
		_ = os.Setenv("METAL3_REAL_DEPLOY_GATE", "0")
	}
	os.Exit(m.Run())
}

func TestReadinessFailsWhenOfflineAssetsAreAbsent(t *testing.T) {
	t.Setenv("METAL3_RELEASE_LOCK_PATH", t.TempDir()+"/missing-lock.json")
	t.Setenv("METAL3_OFFLINE_BUNDLE_ROOT", t.TempDir())
	engine := NewEngine()
	report := engine.CheckRealDeployReadiness(&models.ClusterDeployRequest{Name: "readiness", K8sVersion: "v1.37.4"})
	if report.Ready {
		t.Fatalf("readiness must fail without a release lock and staged assets: %+v", report)
	}
	if len(report.Blockers) == 0 {
		t.Fatalf("readiness must report actionable blockers")
	}
}
