package api

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/metal3"
)

func TestPersistTargetKubeAccessStoresEncryptedCredential(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("METAL3_RUNTIME_CONFIG_PATH", filepath.Join(dir, "config.json"))
	t.Setenv("METAL3_RUNTIME_KEY_PATH", filepath.Join(dir, "config.key"))
	t.Setenv("METAL3_CONFIG_ENCRYPTION_KEY", "")
	persistTargetKubeAccess(map[string]interface{}{
		"target_kube_access": map[string]interface{}{
			"api":      "https://10.250.0.20:6443",
			"token":    "short-lived-target-token",
			"ca_pem":   "-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----\n",
			"insecure": false,
		},
	})
	snapshot := metal3.RuntimeConfigSnapshot()
	if snapshot["target_kube_configured"] != true {
		t.Fatalf("target credential was not persisted: %v", snapshot)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "config.json"))
	if err != nil {
		t.Fatalf("read config: %v", err)
	}
	if strings.Contains(string(raw), "short-lived-target-token") {
		t.Fatalf("target token leaked in plaintext: %s", raw)
	}
}
