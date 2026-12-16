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
