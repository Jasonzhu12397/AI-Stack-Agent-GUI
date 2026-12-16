package metal3

import (
	"strings"
	"testing"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/models"
)

func TestTargetKubeAPIRejectsPlainHTTP(t *testing.T) {
	t.Setenv("OMNI_KUBE_API", "http://10.250.0.20:6443")
	t.Setenv("OMNI_KUBE_TOKEN", "test-bearer-token")
	t.Setenv("OMNI_KUBE_INSECURE", "")
	_, err := (&Engine{}).targetKubeAPI(models.OmniDeployRequest{}, nil)
	if err == nil || !strings.Contains(err.Error(), "HTTPS") {
		t.Fatalf("expected plain HTTP target API to be rejected, got %v", err)
	}
}

func TestTargetKubeAPIRejectsInsecureTLSOverride(t *testing.T) {
	t.Setenv("OMNI_KUBE_API", "https://10.250.0.20:6443")
	t.Setenv("OMNI_KUBE_TOKEN", "test-bearer-token")
	t.Setenv("OMNI_KUBE_INSECURE", "true")
	_, err := (&Engine{}).targetKubeAPI(models.OmniDeployRequest{}, nil)
	if err == nil || !strings.Contains(err.Error(), "OMNI_KUBE_CA_FILE") {
		t.Fatalf("expected insecure TLS override to be rejected, got %v", err)
	}
}
