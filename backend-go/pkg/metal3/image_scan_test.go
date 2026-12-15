package metal3

import (
	"os"
	"path/filepath"
	"testing"
)

func TestParseTrivyReportCountsSeverities(t *testing.T) {
	report := []byte(`{"Results":[{"Target":"app (ubuntu 24.04)","Class":"os-pkgs","Type":"ubuntu","Vulnerabilities":[{"Severity":"CRITICAL"},{"Severity":"HIGH"},{"Severity":"HIGH"},{"Severity":"LOW"},{"Severity":"UNKNOWN"}]}]}`)
	result, err := parseTrivyReport(report)
	if err != nil {
		t.Fatalf("parse report: %v", err)
	}
	if result.Critical != 1 || result.High != 2 || result.Low != 1 || result.Unknown != 1 || result.Total != 5 {
		t.Fatalf("unexpected severity counts: %+v", result)
	}
	if len(result.Details) != 1 || result.Details[0].Vulnerabilities != 5 {
		t.Fatalf("unexpected artifact details: %+v", result.Details)
	}
}

func TestParseTrivyReportRejectsInvalidJSON(t *testing.T) {
	if _, err := parseTrivyReport([]byte("not-json")); err == nil {
		t.Fatalf("expected invalid JSON to be rejected")
	}
}

func TestResolveTrivyBinaryHonoursExplicitPath(t *testing.T) {
	path := filepath.Join(t.TempDir(), "trivy")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatalf("write fake trivy: %v", err)
	}
	t.Setenv("TRIVY_BIN", path)
	got, err := resolveTrivyBinary()
	if err != nil {
		t.Fatalf("resolve explicit trivy: %v", err)
	}
	if got != path {
		t.Fatalf("expected %q, got %q", path, got)
	}
}

func TestResolveTrivyBinaryRejectsMissingExplicitPath(t *testing.T) {
	t.Setenv("TRIVY_BIN", filepath.Join(t.TempDir(), "missing-trivy"))
	if _, err := resolveTrivyBinary(); err == nil {
		t.Fatalf("expected missing TRIVY_BIN to fail instead of falling back silently")
	}
}
