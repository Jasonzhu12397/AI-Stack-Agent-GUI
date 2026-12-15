package metal3

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"
)

type ImageScanResult struct {
	Target     string         `json:"target"`
	Engine     string         `json:"engine"`
	Critical   int            `json:"critical"`
	High       int            `json:"high"`
	Medium     int            `json:"medium"`
	Low        int            `json:"low"`
	Unknown    int            `json:"unknown"`
	Total      int            `json:"total"`
	ScannedAt  string         `json:"scanned_at"`
	DurationMs int64          `json:"duration_ms"`
	Details    []ScanArtifact `json:"details,omitempty"`
}

type ScanArtifact struct {
	Target          string `json:"target"`
	Class           string `json:"class"`
	Type            string `json:"type"`
	Vulnerabilities int    `json:"vulnerabilities"`
}

// ScanContainerImage runs a real Trivy scan. It never fabricates a clean result:
// when Trivy is unavailable the caller receives an explicit error.
func ScanContainerImage(target string) (*ImageScanResult, error) {
	target = normalizeScanTarget(target)
	if target == "" {
		return nil, fmt.Errorf("scan target is required (for example registry.local/app:tag)")
	}
	binary, err := resolveTrivyBinary()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	started := time.Now()
	cmd := exec.CommandContext(ctx, binary, "image", "--format", "json", "--no-progress", "--timeout", "15m", target)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() == context.DeadlineExceeded {
			return nil, fmt.Errorf("trivy scan timed out after 15 minutes")
		}
		message := strings.TrimSpace(stderr.String())
		if message == "" {
			message = err.Error()
		}
		return nil, fmt.Errorf("trivy scan failed: %s", message)
	}
	result, err := parseTrivyReport(stdout.Bytes())
	if err != nil {
		return nil, err
	}
	result.Target = target
	result.Engine = "Trivy (local binary)"
	result.DurationMs = time.Since(started).Milliseconds()
	result.ScannedAt = time.Now().UTC().Format(time.RFC3339)
	return result, nil
}

// normalizeScanTarget converts control-plane URI prefixes into the plain
// container reference that Trivy expects. A "docker://" prefix makes Trivy
// query a local Docker daemon instead of the remote registry.
func normalizeScanTarget(target string) string {
	value := strings.TrimSpace(target)
	for _, prefix := range []string{"docker://", "registry://"} {
		if strings.HasPrefix(value, prefix) {
			value = strings.TrimPrefix(value, prefix)
			break
		}
	}
	return strings.TrimSpace(value)
}

// resolveTrivyBinary prefers an explicit operator-provided path, then PATH,
// then the standard location used by the deployment workflow.
func resolveTrivyBinary() (string, error) {
	if configured := strings.TrimSpace(os.Getenv("TRIVY_BIN")); configured != "" {
		if info, err := os.Stat(configured); err == nil && !info.IsDir() {
			return configured, nil
		}
		return "", fmt.Errorf("TRIVY_BIN points to an unavailable file: %s", configured)
	}
	if binary, err := exec.LookPath("trivy"); err == nil {
		return binary, nil
	}
	for _, candidate := range []string{"/usr/local/bin/trivy", "/usr/bin/trivy"} {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("trivy is not installed on the control plane")
}

func parseTrivyReport(raw []byte) (*ImageScanResult, error) {
	var report struct {
		Results []struct {
			Target          string `json:"Target"`
			Class           string `json:"Class"`
			Type            string `json:"Type"`
			Vulnerabilities []struct {
				Severity string `json:"Severity"`
			} `json:"Vulnerabilities"`
		} `json:"Results"`
	}
	if err := json.Unmarshal(raw, &report); err != nil {
		return nil, fmt.Errorf("parse trivy JSON report: %w", err)
	}
	result := &ImageScanResult{}
	for _, artifact := range report.Results {
		detail := ScanArtifact{Target: artifact.Target, Class: artifact.Class, Type: artifact.Type, Vulnerabilities: len(artifact.Vulnerabilities)}
		result.Details = append(result.Details, detail)
		for _, vulnerability := range artifact.Vulnerabilities {
			switch strings.ToUpper(vulnerability.Severity) {
			case "CRITICAL":
				result.Critical++
			case "HIGH":
				result.High++
			case "MEDIUM":
				result.Medium++
			case "LOW":
				result.Low++
			default:
				result.Unknown++
			}
			result.Total++
		}
	}
	return result, nil
}
