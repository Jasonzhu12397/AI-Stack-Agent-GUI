package api

import (
	"os"
	"testing"
)

func TestVerifyOfflineReleaseBundleMatchesActiveLock(t *testing.T) {
	original, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	if err := os.Chdir("../../.."); err != nil {
		t.Fatalf("chdir repo root: %v", err)
	}
	defer os.Chdir(original)

	report := verifyOfflineReleaseBundle()
	if report["verified"] != true {
		t.Fatalf("offline bundle must match the active Release Lock: %+v", report)
	}
}
