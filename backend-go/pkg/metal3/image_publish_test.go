package metal3

import (
	"archive/zip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestExtractISOFromZipRejectsArtifactWithoutISO(t *testing.T) {
	path := filepath.Join(t.TempDir(), "artifact.zip")
	out, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	writer := zip.NewWriter(out)
	entry, err := writer.Create("dist-offline/eph-live-os/README.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := entry.Write([]byte("no image")); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := extractISOFromZip(path); err == nil || !strings.Contains(err.Error(), "no .iso") {
		t.Fatalf("expected a missing ISO error, got %v", err)
	}
}

func TestExtractISOFromZipRejectsTinyISO(t *testing.T) {
	path := filepath.Join(t.TempDir(), "artifact.zip")
	out, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	writer := zip.NewWriter(out)
	entry, err := writer.Create("dist-offline/eph-live-os/eph-live-os.iso")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := entry.Write([]byte("not a real iso")); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := extractISOFromZip(path); err == nil || !strings.Contains(err.Error(), "at least 50") {
		t.Fatalf("expected a tiny ISO rejection, got %v", err)
	}
}

func TestLatestPublishedImageUsesNewestMetadata(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("METAL3_IMAGE_PUBLISH_DIR", dir)
	for name, published := range map[string]string{
		"old.iso.json": `{"name":"old.iso","url":"https://example.test/old.iso","sha256":"a","published_at":"2026-01-01T00:00:00Z"}`,
		"new.iso.json": `{"name":"new.iso","url":"https://example.test/new.iso","sha256":"b","published_at":"2026-02-01T00:00:00Z"}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(published), 0o644); err != nil {
			t.Fatalf("write metadata: %v", err)
		}
	}
	latest := (&Engine{}).LatestPublishedImage()
	if latest == nil || latest.Name != "new.iso" || latest.SHA256 != "b" {
		t.Fatalf("latest published image = %+v", latest)
	}
}
