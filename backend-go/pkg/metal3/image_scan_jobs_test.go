package metal3

import (
	"fmt"
	"testing"
	"time"
)

func TestStartContainerImageScanReportsRealResult(t *testing.T) {
	job := startContainerImageScan("docker://alpine:3.19", func(target string) (*ImageScanResult, error) {
		return &ImageScanResult{Target: target, Engine: "fake", Critical: 1, Total: 1}, nil
	})
	if job.Status != "RUNNING" {
		t.Fatalf("expected RUNNING, got %s", job.Status)
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		current, ok := GetImageScanJob(job.ID)
		if !ok {
			t.Fatalf("scan job %s disappeared", job.ID)
		}
		if current.Status == "SUCCEEDED" {
			if current.Result == nil || current.Result.Critical != 1 || current.Result.Target != "docker://alpine:3.19" {
				t.Fatalf("unexpected result: %+v", current.Result)
			}
			return
		}
		if current.Status == "FAILED" {
			t.Fatalf("scan failed unexpectedly: %s", current.Error)
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("scan job did not finish")
}

func TestStartContainerImageScanReportsScannerFailure(t *testing.T) {
	job := startContainerImageScan("docker://bad:tag", func(target string) (*ImageScanResult, error) {
		return nil, fmt.Errorf("registry unavailable")
	})
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		current, _ := GetImageScanJob(job.ID)
		if current.Status == "FAILED" {
			if current.Error != "registry unavailable" {
				t.Fatalf("unexpected error: %s", current.Error)
			}
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("scan failure was not reported")
}
