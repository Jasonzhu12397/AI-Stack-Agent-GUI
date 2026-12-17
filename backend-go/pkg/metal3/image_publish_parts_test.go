package metal3

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestServePublishedImageStreamsSplitParts(t *testing.T) {
	first := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("iso-head")) }))
	defer first.Close()
	second := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("-iso-tail")) }))
	defer second.Close()
	dir := t.TempDir()
	t.Setenv("METAL3_IMAGE_PUBLISH_DIR", dir)
	meta := PublishedImage{
		Name: "test.iso", SizeBytes: int64(len("iso-head")) + int64(len("-iso-tail")),
		Parts: []PublishedPart{{URL: first.URL, SizeBytes: int64(len("iso-head"))}, {URL: second.URL, SizeBytes: int64(len("-iso-tail"))}},
	}
	raw, _ := json.Marshal(meta)
	if err := os.WriteFile(filepath.Join(dir, "test.iso.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	ServePublishedImage(recorder, httptest.NewRequest(http.MethodGet, "/api/v1/metal3/os-artifacts/test.iso", nil), "test.iso")
	if recorder.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", recorder.Code, recorder.Body.String())
	}
	body, _ := io.ReadAll(recorder.Body)
	if string(body) != "iso-head-iso-tail" {
		t.Fatalf("streamed ISO does not match ordered parts: %q", body)
	}
}

func TestServePublishedImageRangeAcrossParts(t *testing.T) {
	first := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("iso-head")) }))
	defer first.Close()
	second := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("-iso-tail")) }))
	defer second.Close()
	dir := t.TempDir()
	t.Setenv("METAL3_IMAGE_PUBLISH_DIR", dir)
	meta := PublishedImage{
		Name: "test.iso", SizeBytes: int64(len("iso-head")) + int64(len("-iso-tail")),
		Parts: []PublishedPart{{URL: first.URL, SizeBytes: int64(len("iso-head"))}, {URL: second.URL, SizeBytes: int64(len("-iso-tail"))}},
	}
	raw, _ := json.Marshal(meta)
	if err := os.WriteFile(filepath.Join(dir, "test.iso.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodGet, "/api/v1/metal3/os-artifacts/test.iso", nil)
	request.Header.Set("Range", "bytes=6-12")
	recorder := httptest.NewRecorder()
	ServePublishedImage(recorder, request, "test.iso")
	if recorder.Code != http.StatusPartialContent {
		t.Fatalf("expected 206, got %d: %s", recorder.Code, recorder.Body.String())
	}
	if got := recorder.Header().Get("Content-Range"); got != "bytes 6-12/17" {
		t.Fatalf("unexpected Content-Range %q", got)
	}
	body, _ := io.ReadAll(recorder.Body)
	if string(body) != "ad-iso-" {
		t.Fatalf("range body mismatch: %q", body)
	}
}
