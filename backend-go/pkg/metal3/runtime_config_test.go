package metal3

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRuntimeConfigEncryptsSecretsAndAppliesEnvironment(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("METAL3_RUNTIME_CONFIG_PATH", filepath.Join(dir, "config.json"))
	t.Setenv("METAL3_RUNTIME_KEY_PATH", filepath.Join(dir, "config.key"))
	t.Setenv("METAL3_CONFIG_ENCRYPTION_KEY", "")
	t.Setenv("IRONIC_ENDPOINT", "")
	t.Setenv("IRONIC_USERNAME", "")
	t.Setenv("IRONIC_PASSWORD", "")
	t.Setenv("METAL3_BMC_USERNAME", "")
	t.Setenv("METAL3_BMC_PASSWORD", "")
	t.Setenv("METAL3_BMC_EXECUTION", "")

	snapshot, err := SaveRuntimeConfig(RuntimeConfigInput{
		ExecutionMode:      "auto",
		IronicEndpoint:     "http://10.240.10.20:6385/v1",
		IronicUsername:     "ironic",
		IronicPassword:     "ironic-secret",
		DefaultImageURL:    "https://images.metal3.local/ubuntu.qcow2",
		BMCUsername:        "bmc-admin",
		BMCPassword:        "bmc-secret",
		TargetKubeAPI:      "https://10.250.0.20:6443",
		TargetKubeToken:    "kube-secret-token",
		TargetKubeInsecure: false,
	})
	if err != nil {
		t.Fatalf("save runtime config: %v", err)
	}
	if snapshot["ironic_configured"] != true || snapshot["bmc_configured"] != true {
		t.Fatalf("unexpected snapshot: %v", snapshot)
	}
	if _, leaked := snapshot["bmc_password"]; leaked {
		t.Fatalf("password must never be echoed in the snapshot")
	}
	raw, err := os.ReadFile(filepath.Join(dir, "config.json"))
	if err != nil {
		t.Fatalf("read config: %v", err)
	}
	if strings.Contains(string(raw), "bmc-secret") || strings.Contains(string(raw), "ironic-secret") || strings.Contains(string(raw), "kube-secret-token") {
		t.Fatalf("runtime config file leaked plaintext secrets: %s", raw)
	}

	_ = os.Unsetenv("IRONIC_ENDPOINT")
	_ = os.Unsetenv("IRONIC_PASSWORD")
	if err := LoadRuntimeConfig(); err != nil {
		t.Fatalf("load runtime config: %v", err)
	}
	if os.Getenv("IRONIC_ENDPOINT") != "http://10.240.10.20:6385/v1" || os.Getenv("IRONIC_PASSWORD") != "ironic-secret" {
		t.Fatalf("runtime config was not applied to the environment")
	}
	if os.Getenv("OMNI_KUBE_API") != "https://10.250.0.20:6443" || os.Getenv("OMNI_KUBE_TOKEN") != "kube-secret-token" {
		t.Fatalf("target Kubernetes config was not applied to the environment")
	}

	if _, err := SaveRuntimeConfig(RuntimeConfigInput{
		ExecutionMode:          "simulation",
		IronicEndpoint:         "",
		ClearIronicCredentials: true,
		ClearBMCCredentials:    true,
	}); err != nil {
		t.Fatalf("clear runtime config: %v", err)
	}
	if os.Getenv("IRONIC_ENDPOINT") != "" || os.Getenv("IRONIC_PASSWORD") != "" {
		t.Fatalf("cleared credentials remain in the environment")
	}
}

func TestRuntimeConfigRejectsLiveModeWithoutAnyControlPlane(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("METAL3_RUNTIME_CONFIG_PATH", filepath.Join(dir, "config.json"))
	t.Setenv("METAL3_RUNTIME_KEY_PATH", filepath.Join(dir, "config.key"))
	_, err := SaveRuntimeConfig(RuntimeConfigInput{ExecutionMode: "live"})
	if err == nil || !strings.Contains(err.Error(), "live mode needs") {
		t.Fatalf("expected live mode without credentials to fail, got %v", err)
	}
}

func TestSaveTargetKubeAccessPreservesOtherRuntimeSettings(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("METAL3_RUNTIME_CONFIG_PATH", filepath.Join(dir, "config.json"))
	t.Setenv("METAL3_RUNTIME_KEY_PATH", filepath.Join(dir, "config.key"))
	t.Setenv("METAL3_CONFIG_ENCRYPTION_KEY", "")
	if _, err := SaveRuntimeConfig(RuntimeConfigInput{
		ExecutionMode:   "simulation",
		IronicEndpoint:  "http://10.240.10.20:6385/v1",
		DefaultImageURL: "https://images.metal3.local/ubuntu.qcow2",
	}); err != nil {
		t.Fatalf("seed runtime config: %v", err)
	}
	if err := SaveTargetKubeAccess("https://10.250.0.20:6443", "ephemeral-target-token", "-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----\n", false); err != nil {
		t.Fatalf("save target access: %v", err)
	}
	snapshot := RuntimeConfigSnapshot()
	if snapshot["target_kube_configured"] != true {
		t.Fatalf("target access was not persisted: %v", snapshot)
	}
	if snapshot["ironic_endpoint"] != "http://10.240.10.20:6385/v1" {
		t.Fatalf("target access update cleared Ironic settings: %v", snapshot)
	}
	caPath := filepath.Join(dir, "target-kube-ca.crt")
	if _, err := os.Stat(caPath); err != nil {
		t.Fatalf("target CA was not written: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "config.json"))
	if err != nil {
		t.Fatalf("read config: %v", err)
	}
	if strings.Contains(string(raw), "ephemeral-target-token") {
		t.Fatalf("target token leaked in plaintext: %s", raw)
	}
}


func TestRuntimeConfigRejectsInsecureTargetKubeTLS(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("METAL3_RUNTIME_CONFIG_PATH", filepath.Join(dir, "config.json"))
	t.Setenv("METAL3_RUNTIME_KEY_PATH", filepath.Join(dir, "config.key"))
	_, err := SaveRuntimeConfig(RuntimeConfigInput{
		ExecutionMode:      "simulation",
		TargetKubeAPI:      "https://10.250.0.20:6443",
		TargetKubeToken:    "test-token",
		TargetKubeInsecure: true,
	})
	if err == nil || !strings.Contains(err.Error(), "target_kube_ca_file") {
		t.Fatalf("expected insecure target TLS to be rejected, got %v", err)
	}
}

func TestSaveTargetKubeAccessRejectsInsecureTLS(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("METAL3_RUNTIME_CONFIG_PATH", filepath.Join(dir, "config.json"))
	t.Setenv("METAL3_RUNTIME_KEY_PATH", filepath.Join(dir, "config.key"))
	t.Setenv("METAL3_CONFIG_ENCRYPTION_KEY", "")
	err := SaveTargetKubeAccess("https://10.250.0.20:6443", "test-token", "", true)
	if err == nil || !strings.Contains(err.Error(), "CA certificate") {
		t.Fatalf("expected insecure target access to be rejected, got %v", err)
	}
}
