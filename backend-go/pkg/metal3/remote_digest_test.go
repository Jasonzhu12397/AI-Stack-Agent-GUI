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
