package metal3

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type RemoteDigestResult struct {
	URL        string `json:"url"`
	SHA256     string `json:"sha256"`
	SizeBytes  int64  `json:"size_bytes"`
	DurationMs int64  `json:"duration_ms"`
	FinalURL   string `json:"final_url"`
}

// ComputeRemoteSHA256 streams a remote artifact and computes its real digest.
// It deliberately downloads the bytes instead of trusting a checksum header.
func ComputeRemoteSHA256(rawURL string) (*RemoteDigestResult, error) {
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" {
		return nil, fmt.Errorf("image URL is required")
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return nil, fmt.Errorf("image URL must be an absolute http(s) URL")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	started := time.Now()
	resp, err := (&http.Client{Timeout: 10 * time.Minute}).Do(req)
	if err != nil {
		return nil, fmt.Errorf("download image: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("download image returned HTTP %d", resp.StatusCode)
	}
	hasher := sha256.New()
	size, err := io.Copy(hasher, io.LimitReader(resp.Body, 32<<30))
	if err != nil {
		return nil, fmt.Errorf("read image stream: %w", err)
	}
	if size >= 32<<30 {
		return nil, fmt.Errorf("image exceeds the 32 GiB digest limit")
	}
	return &RemoteDigestResult{
		URL:        rawURL,
		SHA256:     hex.EncodeToString(hasher.Sum(nil)),
		SizeBytes:  size,
		DurationMs: time.Since(started).Milliseconds(),
		FinalURL:   resp.Request.URL.String(),
	}, nil
}
