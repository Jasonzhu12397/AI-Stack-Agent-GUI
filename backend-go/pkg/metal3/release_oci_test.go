package metal3

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestResolveOCIDigestUsesRegistryManifestDigest(t *testing.T) {
	body := []byte(`{"schemaVersion":2,"mediaType":"application/vnd.oci.image.manifest.v1+json"}`)
	sum := sha256.Sum256(body)
	digest := "sha256:" + hex.EncodeToString(sum[:])
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v2/example/app/manifests/v1" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/vnd.oci.image.manifest.v1+json")
		w.Header().Set("Docker-Content-Digest", digest)
		_, _ = w.Write(body)
	}))
	defer server.Close()
	client := &ociRegistryClient{httpClient: server.Client(), scheme: "https"}
	reference := strings.TrimPrefix(server.URL, "https://") + "/example/app:v1"
	got, err := client.resolveOCIDigest(context.Background(), reference)
	if err != nil {
		t.Fatal(err)
	}
	if got.Digest != digest {
		t.Fatalf("digest = %q, want %q", got.Digest, digest)
	}
	if got.MediaType != "application/vnd.oci.image.manifest.v1+json" {
		t.Fatalf("media type = %q", got.MediaType)
	}
}

func TestSplitOCIImageReferenceRejectsMutableShortNames(t *testing.T) {
	if _, _, _, err := splitOCIImageReference("pause:3.10"); err == nil {
		t.Fatal("reference without a registry must be rejected")
	}
	if _, _, _, err := splitOCIImageReference("registry.k8s.io/pause@sha256:abc"); err == nil {
		t.Fatal("digest references must be rejected at staging")
	}
}
