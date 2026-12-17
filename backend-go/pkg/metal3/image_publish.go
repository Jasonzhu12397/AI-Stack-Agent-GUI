package metal3

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Image publish closes the gap between a GitHub Actions artifact and an
// Ironic-consumable HTTP URL. The browser asks the backend to publish; the
// backend downloads the authenticated artifact, verifies it contains an ISO,
// stores it locally and serves it through the authenticated control plane.
type ImagePublishJob struct {
	ID          string    `json:"id"`
	Status      string    `json:"status"` // QUEUED | DOWNLOADING | EXTRACTING | READY | FAILED
	Progress    string    `json:"progress"`
	RunID       int64     `json:"run_id"`
	ArtifactID  int64     `json:"artifact_id"`
	Artifact    string    `json:"artifact,omitempty"`
	URL         string    `json:"url,omitempty"`
	SHA256      string    `json:"sha256,omitempty"`
	SizeBytes   int64     `json:"size_bytes,omitempty"`
	Error       string    `json:"error,omitempty"`
	StartedAt   time.Time `json:"started_at"`
	CompletedAt time.Time `json:"completed_at,omitempty"`
}

var (
	imagePublishMu   sync.Mutex
	imagePublishJobs = map[string]*ImagePublishJob{}
)

func imagePublishDir() string {
	if value := strings.TrimSpace(os.Getenv("METAL3_IMAGE_PUBLISH_DIR")); value != "" {
		return value
	}
	return filepath.Join(".data", "os-images")
}

func imagePublishBaseURL() string {
	// The public origin is deployment state, not a code constant. Operators may
	// move the control plane behind a different DNS name or reverse proxy, so a
	// baked-in tenant domain would produce unreachable Ironic image URLs.
	return strings.TrimRight(strings.TrimSpace(os.Getenv("METAL3_PUBLIC_BASE_URL")), "/")
}

func imagePublishPublicPath(name string) string {
	return imagePublishBaseURL() + "/api/v1/metal3/os-artifacts/" + name
}

// StartPublishImageArtifact starts an asynchronous publish job and returns its
// initial state immediately, so a slow 600 MB artifact download never blocks
// the GUI request.
func (e *Engine) StartPublishImageArtifact(runID, artifactID int64) (*ImagePublishJob, error) {
	if runID <= 0 {
		return nil, fmt.Errorf("run_id is required")
	}
	if imageFactoryToken() == "" {
		return nil, fmt.Errorf("image publishing requires METAL3_GITHUB_TOKEN in the service environment")
	}
	if imagePublishBaseURL() == "" {
		return nil, fmt.Errorf("image publishing requires METAL3_PUBLIC_BASE_URL so Ironic receives an absolute image URL")
	}
	job := &ImagePublishJob{
		ID:         fmt.Sprintf("publish-%d-%d-%d", runID, artifactID, time.Now().UnixNano()),
		Status:     "QUEUED",
		Progress:   "queued",
		RunID:      runID,
		ArtifactID: artifactID,
		StartedAt:  time.Now(),
	}
	imagePublishMu.Lock()
	imagePublishJobs[job.ID] = job
	imagePublishMu.Unlock()
	go runImagePublishJob(job)
	copy := *job
	return &copy, nil
}

// ImagePublishStatus returns a copy of a publish job for GUI polling.
func (e *Engine) ImagePublishStatus(id string) (*ImagePublishJob, bool) {
	imagePublishMu.Lock()
	defer imagePublishMu.Unlock()
	job, ok := imagePublishJobs[id]
	if !ok {
		return nil, false
	}
	copy := *job
	return &copy, true
}

func runImagePublishJob(job *ImagePublishJob) {
	update := func(status, progress, errText string) {
		imagePublishMu.Lock()
		job.Status = status
		job.Progress = progress
		if errText != "" {
			job.Error = errText
		}
		if status == "READY" || status == "FAILED" {
			job.CompletedAt = time.Now()
		}
		imagePublishMu.Unlock()
	}

	update("DOWNLOADING", "locating artifact", "")
	artifact, err := findImageFactoryArtifact(job.RunID, job.ArtifactID)
	if err != nil {
		update("FAILED", "artifact lookup failed", err.Error())
		return
	}
	job.Artifact = artifact.Name
	job.ArtifactID = artifact.ID

	update("DOWNLOADING", fmt.Sprintf("downloading %s (%d bytes)", artifact.Name, artifact.SizeInBytes), "")
	zipPath, err := downloadImageFactoryArtifact(artifact.ArchiveDownloadURL)
	if err != nil {
		update("FAILED", "artifact download failed", err.Error())
		return
	}
	defer os.Remove(zipPath)

	update("EXTRACTING", "extracting ISO from artifact", "")
	isoPath, sha, size, err := extractISOFromZip(zipPath)
	if err != nil {
		update("FAILED", "ISO extraction failed", err.Error())
		return
	}
	defer os.Remove(isoPath)

	publishDir := imagePublishDir()
	if err := os.MkdirAll(publishDir, 0o755); err != nil {
		update("FAILED", "cannot create image directory", err.Error())
		return
	}
	name := filepath.Base(isoPath)
	if !strings.HasSuffix(strings.ToLower(name), ".iso") {
		update("FAILED", "invalid ISO name", "artifact did not contain a .iso file")
		return
	}
	finalPath := filepath.Join(publishDir, name)
	if err := os.Rename(isoPath, finalPath); err != nil {
		// Cross-device rename falls back to a copy.
		if copyErr := copyPublishedFile(isoPath, finalPath); copyErr != nil {
			update("FAILED", "cannot publish ISO", copyErr.Error())
			return
		}
	}
	meta := map[string]interface{}{
		"name":         name,
		"url":          imagePublishPublicPath(name),
		"sha256":       sha,
		"size_bytes":   size,
		"run_id":       job.RunID,
		"artifact_id":  job.ArtifactID,
		"artifact":     artifact.Name,
		"published_at": time.Now().UTC().Format(time.RFC3339),
	}
	_ = writeJSONFile(finalPath+".json", meta)

	imagePublishMu.Lock()
	job.URL = imagePublishPublicPath(name)
	job.SHA256 = sha
	job.SizeBytes = size
	job.Status = "READY"
	job.Progress = "published"
	job.CompletedAt = time.Now()
	imagePublishMu.Unlock()
}

type githubArtifact struct {
	ID                 int64  `json:"id"`
	Name               string `json:"name"`
	SizeInBytes        int64  `json:"size_in_bytes"`
	ArchiveDownloadURL string `json:"archive_download_url"`
	Expired            bool   `json:"expired"`
}

func findImageFactoryArtifact(runID, artifactID int64) (*githubArtifact, error) {
	var response struct {
		Artifacts []githubArtifact `json:"artifacts"`
	}
	url := fmt.Sprintf("https://api.github.com/repos/%s/actions/runs/%d/artifacts", imageFactoryRepository(), runID)
	if err := githubJSON(http.MethodGet, url, imageFactoryToken(), nil, &response); err != nil {
		return nil, err
	}
	var fallback *githubArtifact
	for i := range response.Artifacts {
		item := &response.Artifacts[i]
		if item.Expired {
			continue
		}
		if artifactID > 0 && item.ID == artifactID {
			return item, nil
		}
		if item.Name == "offline-os-image-factory-release" {
			return item, nil
		}
		if fallback == nil || item.SizeInBytes > fallback.SizeInBytes {
			fallback = item
		}
	}
	if fallback == nil {
		return nil, fmt.Errorf("run %d has no unexpired artifacts", runID)
	}
	return fallback, nil
}

func downloadImageFactoryArtifact(downloadURL string) (string, error) {
	if !strings.HasPrefix(strings.ToLower(downloadURL), "https://") {
		return "", fmt.Errorf("artifact download URL must use HTTPS")
	}
	req, err := http.NewRequest(http.MethodGet, downloadURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("Authorization", "Bearer "+imageFactoryToken())
	req.Header.Set("User-Agent", "metal3-image-publisher")
	client := &http.Client{Timeout: 30 * time.Minute}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("artifact download returned HTTP %d", resp.StatusCode)
	}
	tmp, err := os.CreateTemp("", "metal3-image-*.zip")
	if err != nil {
		return "", err
	}
	defer tmp.Close()
	if _, err := io.Copy(tmp, io.LimitReader(resp.Body, 4<<30)); err != nil {
		os.Remove(tmp.Name())
		return "", err
	}
	return tmp.Name(), nil
}

// extractISOFromZip extracts the first ISO entry and returns a temporary path,
// its SHA256 and size. It refuses path traversal and unbounded expansion.
func extractISOFromZip(zipPath string) (string, string, int64, error) {
	reader, err := zip.OpenReader(zipPath)
	if err != nil {
		return "", "", 0, err
	}
	defer reader.Close()
	type candidate struct {
		path string
		sha  string
		size int64
		name string
	}
	var best *candidate
	temps := make([]string, 0)
	defer func() {
		for _, path := range temps {
			_ = os.Remove(path)
		}
	}()
	for _, file := range reader.File {
		if file.FileInfo().IsDir() {
			continue
		}
		if !strings.HasSuffix(strings.ToLower(file.Name), ".iso") {
			continue
		}
		if file.UncompressedSize64 > 4<<30 {
			continue
		}
		src, err := file.Open()
		if err != nil {
			return "", "", 0, err
		}
		tmp, err := os.CreateTemp("", "metal3-os-*.iso")
		if err != nil {
			src.Close()
			return "", "", 0, err
		}
		hasher := sha256.New()
		size, copyErr := io.Copy(io.MultiWriter(tmp, hasher), io.LimitReader(src, 4<<30))
		src.Close()
		tmp.Close()
		if copyErr != nil {
			os.Remove(tmp.Name())
			return "", "", 0, copyErr
		}
		if size < 50*1024*1024 {
			os.Remove(tmp.Name())
			continue
		}
		temps = append(temps, tmp.Name())
		item := &candidate{path: tmp.Name(), sha: hex.EncodeToString(hasher.Sum(nil)), size: size, name: filepath.Base(file.Name)}
		// Build artifacts may also contain small helper ISOs (for example a
		// cloud-init seed). Prefer the named EPH live image, otherwise the
		// largest real ISO.
		if best == nil || (strings.Contains(strings.ToLower(item.name), "eph-live-os") && !strings.Contains(strings.ToLower(best.name), "eph-live-os")) || (strings.Contains(strings.ToLower(item.name), "eph-live-os") == strings.Contains(strings.ToLower(best.name), "eph-live-os") && item.size > best.size) {
			best = item
		}
	}
	if best == nil {
		return "", "", 0, fmt.Errorf("artifact contains no .iso file of at least 50 MiB")
	}
	// Remove only the non-selected candidates; the selected file is returned.
	kept := best.path
	for _, path := range temps {
		if path != kept {
			_ = os.Remove(path)
		}
	}
	temps = nil
	return best.path, best.sha, best.size, nil
}

func copyPublishedFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	_, err = io.Copy(out, in)
	return err
}

func writeJSONFile(path string, value interface{}) error {
	raw, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, raw, 0o644)
}

// parsePartRange validates a single-range HTTP request and clamps the end
// offset to the logical ISO size. A missing header requests the whole ISO.
func parsePartRange(header string, size int64) (int64, int64, bool, error) {
	if strings.TrimSpace(header) == "" {
		return 0, size - 1, false, nil
	}
	if !strings.HasPrefix(header, "bytes=") || strings.Contains(header, ",") {
		return 0, 0, false, fmt.Errorf("unsupported range")
	}
	value := strings.TrimPrefix(header, "bytes=")
	bounds := strings.SplitN(value, "-", 2)
	if len(bounds) != 2 {
		return 0, 0, false, fmt.Errorf("malformed range")
	}
	var start, end int64
	var err error
	if bounds[0] == "" {
		length, parseErr := strconv.ParseInt(bounds[1], 10, 64)
		if parseErr != nil || length <= 0 {
			return 0, 0, false, fmt.Errorf("malformed suffix range")
		}
		start = size - length
		if start < 0 {
			start = 0
		}
		end = size - 1
	} else {
		start, err = strconv.ParseInt(bounds[0], 10, 64)
		if err != nil || start < 0 || start >= size {
			return 0, 0, false, fmt.Errorf("range start out of bounds")
		}
		end = size - 1
		if bounds[1] != "" {
			end, err = strconv.ParseInt(bounds[1], 10, 64)
			if err != nil || end < start {
				return 0, 0, false, fmt.Errorf("range end out of bounds")
			}
			if end >= size {
				end = size - 1
			}
		}
	}
	return start, end, true, nil
}

// ServePublishedImage streams a published ISO with Range support, which Ironic
// uses for large downloads. Only files directly inside the publish directory
// and ending in .iso are served.
func ServePublishedImage(w http.ResponseWriter, r *http.Request, name string) {
	name = filepath.Base(strings.TrimSpace(name))
	if name == "" || name == "." || !strings.HasSuffix(strings.ToLower(name), ".iso") {
		http.NotFound(w, r)
		return
	}
	path := filepath.Join(imagePublishDir(), name)
	if info, err := os.Stat(path); err == nil && !info.IsDir() {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, name))
		http.ServeFile(w, r, path)
		return
	}
	// Oversized ISO releases are split because GitHub caps a single asset at
	// 2 GiB. The control plane may not have enough disk to reassemble them, so
	// serve the logical ISO by streaming the ordered parts instead of caching
	// a second copy on disk.
	raw, err := os.ReadFile(filepath.Join(imagePublishDir(), name+".json"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	var meta PublishedImage
	if err := json.Unmarshal(raw, &meta); err != nil || len(meta.Parts) == 0 {
		http.NotFound(w, r)
		return
	}
	if meta.SizeBytes <= 0 {
		for _, part := range meta.Parts {
			meta.SizeBytes += part.SizeBytes
		}
	}
	start, end, partial, err := parsePartRange(r.Header.Get("Range"), meta.SizeBytes)
	if err != nil {
		http.Error(w, "invalid range", http.StatusRequestedRangeNotSatisfiable)
		return
	}
	total := end - start + 1
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, name))
	w.Header().Set("Content-Length", strconv.FormatInt(total, 10))
	w.Header().Set("Accept-Ranges", "bytes")
	if partial {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, meta.SizeBytes))
		w.WriteHeader(http.StatusPartialContent)
	}
	if r.Method == http.MethodHead {
		return
	}
	client := &http.Client{Timeout: 30 * time.Minute}
	var offset int64
	for _, part := range meta.Parts {
		partStart := offset
		partEnd := offset + part.SizeBytes - 1
		offset += part.SizeBytes
		if partEnd < start {
			continue
		}
		if partStart > end {
			break
		}
		localStart := int64(0)
		if start > partStart {
			localStart = start - partStart
		}
		localEnd := part.SizeBytes - 1
		if end < partEnd {
			localEnd = end - partStart
		}
		request, err := http.NewRequestWithContext(r.Context(), http.MethodGet, part.URL, nil)
		if err != nil {
			http.Error(w, "split ISO part request is invalid", http.StatusBadGateway)
			return
		}
		if partial || localStart != 0 || localEnd != part.SizeBytes-1 {
			request.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", localStart, localEnd))
		}
		response, err := client.Do(request)
		if err != nil {
			http.Error(w, "split ISO part is unreachable", http.StatusBadGateway)
			return
		}
		if response.StatusCode != http.StatusOK && response.StatusCode != http.StatusPartialContent {
			response.Body.Close()
			http.Error(w, "split ISO part returned "+response.Status, http.StatusBadGateway)
			return
		}
		// A proxy that ignores Range returns the whole part; discard the leading
		// bytes locally so the logical ISO offsets still line up.
		if response.StatusCode == http.StatusOK && localStart > 0 {
			if _, err := io.CopyN(io.Discard, response.Body, localStart); err != nil {
				http.Error(w, "split ISO part is truncated", http.StatusBadGateway)
				response.Body.Close()
				return
			}
		}
		expected := localEnd - localStart + 1
		written, copyErr := io.CopyN(w, response.Body, expected)
		response.Body.Close()
		if copyErr != nil || written != expected {
			return
		}
	}

}

type PublishedImage struct {
	Name           string          `json:"name"`
	URL            string          `json:"url"`
	SHA256         string          `json:"sha256"`
	SizeBytes      int64           `json:"size_bytes"`
	RunID          int64           `json:"run_id"`
	Artifact       string          `json:"artifact"`
	PublishedAt    string          `json:"published_at"`
	Parts          []PublishedPart `json:"parts,omitempty"`
	EmbeddedImages []string        `json:"embedded_images,omitempty"`
}

type PublishedPart struct {
	URL       string `json:"url"`
	SizeBytes int64  `json:"size_bytes"`
}

// PublishedImages lists ISO metadata written by either the GUI publish job or
// the image-factory CI publish step.
func (e *Engine) PublishedImages() []PublishedImage {
	matches, _ := filepath.Glob(filepath.Join(imagePublishDir(), "*.iso.json"))
	result := make([]PublishedImage, 0, len(matches))
	for _, path := range matches {
		raw, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var item PublishedImage
		if err := json.Unmarshal(raw, &item); err != nil || item.Name == "" {
			continue
		}
		result = append(result, item)
	}
	return result
}

// LatestPublishedImage returns the most recently registered deployable ISO.
func (e *Engine) LatestPublishedImage() *PublishedImage {
	images := e.PublishedImages()
	var latest *PublishedImage
	for i := range images {
		if latest == nil || images[i].PublishedAt > latest.PublishedAt {
			latest = &images[i]
		}
	}
	return latest
}
