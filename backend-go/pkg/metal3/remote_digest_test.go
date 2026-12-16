package metal3

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestComputeRemoteSHA256StreamsRealBytes(t *testing.T) {
	payload := []byte("metal3-image-payload")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(payload)
	}))
	defer server.Close()
	result, err := ComputeRemoteSHA256(server.URL + "/ubuntu.qcow2")
	if err != nil {
		t.Fatalf("compute digest: %v", err)
	}
	sum := sha256.Sum256(payload)
	if result.SHA256 != hex.EncodeToString(sum[:]) || result.SizeBytes != int64(len(payload)) {
		t.Fatalf("unexpected digest result: %+v", result)
	}
}

func TestComputeRemoteSHA256RejectsNon200(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	}))
	defer server.Close()
	if _, err := ComputeRemoteSHA256(server.URL + "/missing.qcow2"); err == nil {
		t.Fatalf("expected HTTP 404 to fail")
	}
}


func TestComputeRemoteSHA256RejectsPrivateTargets(t *testing.T) {
	for _, target := range []string{
		"https://127.0.0.1/image.qcow2",
		"https://10.0.0.5/image.qcow2",
		"https://169.254.169.254/latest/meta-data",
		"https://[::1]/image.qcow2",
		"https://[fd00::1]/image.qcow2",
	} {
		if _, err := ComputeRemoteSHA256(target); err == nil {
			t.Fatalf("expected private target %q to be rejected", target)
		}
	}
}

func TestComputeRemoteSHA256DoesNotFollowRedirects(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://127.0.0.1:1/private", http.StatusFound)
	}))
	defer target.Close()
	if _, err := ComputeRemoteSHA256(target.URL + "/redirect"); err == nil {
		t.Fatal("expected redirects to be rejected")
	}
}
