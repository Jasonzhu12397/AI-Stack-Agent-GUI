package metal3

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"sync"
	"time"
)

// ImageScanJob keeps a long-running Trivy scan out of the HTTP request path.
// Scans download and refresh the vulnerability database, which routinely
// exceeds reverse-proxy response timeouts; returning a job id lets the UI poll
// for the real result instead of receiving a gateway reset.
type ImageScanJob struct {
	ID         string           `json:"id"`
	Target     string           `json:"target"`
	Status     string           `json:"status"`
	Result     *ImageScanResult `json:"result,omitempty"`
	Error      string           `json:"error,omitempty"`
	StartedAt  string           `json:"started_at"`
	FinishedAt string           `json:"finished_at,omitempty"`
}

type imageScanJobStore struct {
	mu    sync.Mutex
	items map[string]*ImageScanJob
}

var imageScanJobs = &imageScanJobStore{items: map[string]*ImageScanJob{}}

const maxRetainedImageScanJobs = 100

func newImageScanJobID() string {
	var suffix [4]byte
	if _, err := rand.Read(suffix[:]); err != nil {
		return fmt.Sprintf("scan_%d", time.Now().UnixNano())
	}
	return fmt.Sprintf("scan_%d_%s", time.Now().UnixNano(), hex.EncodeToString(suffix[:]))
}

func StartContainerImageScan(target string) *ImageScanJob {
	return startContainerImageScan(target, ScanContainerImage)
}

func startContainerImageScan(target string, scanner func(string) (*ImageScanResult, error)) *ImageScanJob {
	job := &ImageScanJob{
		ID:        newImageScanJobID(),
		Target:    target,
		Status:    "RUNNING",
		StartedAt: time.Now().UTC().Format(time.RFC3339),
	}
	imageScanJobs.mu.Lock()
	job.Status = "RUNNING"
	imageScanJobs.items[job.ID] = job
	pruneImageScanJobsLocked()
	imageScanJobs.mu.Unlock()

	go func() {
		result, err := scanner(target)
		imageScanJobs.mu.Lock()
		defer imageScanJobs.mu.Unlock()
		job.FinishedAt = time.Now().UTC().Format(time.RFC3339)
		if err != nil {
			job.Status = "FAILED"
			job.Error = err.Error()
			return
		}
		job.Status = "SUCCEEDED"
		job.Result = result
	}()
	return snapshotImageScanJob(job)
}

func GetImageScanJob(id string) (*ImageScanJob, bool) {
	imageScanJobs.mu.Lock()
	defer imageScanJobs.mu.Unlock()
	job, ok := imageScanJobs.items[id]
	if !ok {
		return nil, false
	}
	return snapshotImageScanJob(job), true
}

func snapshotImageScanJob(job *ImageScanJob) *ImageScanJob {
	copy := *job
	return &copy
}

func pruneImageScanJobsLocked() {
	if len(imageScanJobs.items) <= maxRetainedImageScanJobs {
		return
	}
	oldestID := ""
	var oldest time.Time
	for id, job := range imageScanJobs.items {
		if job.Status == "RUNNING" {
			continue
		}
		started, err := time.Parse(time.RFC3339, job.StartedAt)
		if err != nil {
			continue
		}
		if oldestID == "" || started.Before(oldest) {
			oldestID, oldest = id, started
		}
	}
	if oldestID != "" {
		delete(imageScanJobs.items, oldestID)
	}
}
