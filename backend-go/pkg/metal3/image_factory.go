package metal3

// GUI-driven image factory control. The browser asks the backend to dispatch
// the Versioned OS image workflow and to read its real run/artifact state. No
// operator terminal command is involved; the backend talks to the GitHub
// Actions API with a deployment-scoped token.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

const defaultImageFactoryRepository = "Jasonzhu12397/AI-Stack-Agent-GUI"
const imageFactoryWorkflow = "offline-os-image-factory.yml"

type ImageFactoryArtifact struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	SizeBytes int64  `json:"size_bytes"`
	URL       string `json:"url"`
	Expired   bool   `json:"expired"`
}

type ImageFactoryRun struct {
	ID            int64                  `json:"id"`
	Status        string                 `json:"status"`
	Conclusion    string                 `json:"conclusion"`
	HeadSHA       string                 `json:"head_sha"`
	CreatedAt     string                 `json:"created_at"`
	UpdatedAt     string                 `json:"updated_at"`
	HTMLURL       string                 `json:"html_url"`
	Event         string                 `json:"event"`
	Artifacts     []ImageFactoryArtifact `json:"artifacts"`
	ArtifactsNote string                 `json:"artifacts_note,omitempty"`
}

type ImageFactoryState struct {
	Repository   string            `json:"repository"`
	Workflow     string            `json:"workflow"`
	TokenReady   bool              `json:"token_ready"`
	Dispatchable bool              `json:"dispatchable"`
	Runs         []ImageFactoryRun `json:"runs"`
	Note         string            `json:"note"`
}

func imageFactoryRepository() string {
	if value := strings.TrimSpace(os.Getenv("METAL3_GITHUB_REPOSITORY")); value != "" {
		return value
	}
	return defaultImageFactoryRepository
}

func imageFactoryToken() string {
	for _, key := range []string{"METAL3_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"} {
		if value := strings.TrimSpace(os.Getenv(key)); value != "" {
			return value
		}
	}
	return ""
}

func githubJSON(method, url, token string, payload interface{}, destination interface{}) error {
	var body io.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, url, body)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("User-Agent", "metal3-image-factory")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := &http.Client{Timeout: 45 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("GitHub API %s returned %d: %s", url, resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	if destination == nil || len(raw) == 0 {
		return nil
	}
	return json.Unmarshal(raw, destination)
}

// ImageFactoryStatus returns recent real workflow runs and their artifacts.
func (e *Engine) ImageFactoryStatus() (*ImageFactoryState, error) {
	repository := imageFactoryRepository()
	token := imageFactoryToken()
	state := &ImageFactoryState{
		Repository:   repository,
		Workflow:     imageFactoryWorkflow,
		TokenReady:   token != "",
		Dispatchable: token != "",
	}
	if token == "" {
		state.Note = "Set METAL3_GITHUB_TOKEN (or GITHUB_TOKEN) in the service environment to dispatch builds from the GUI. Status is still readable for a public repository."
	}
	var response struct {
		WorkflowRuns []struct {
			ID         int64  `json:"id"`
			Status     string `json:"status"`
			Conclusion string `json:"conclusion"`
			HeadSHA    string `json:"head_sha"`
			CreatedAt  string `json:"created_at"`
			UpdatedAt  string `json:"updated_at"`
			HTMLURL    string `json:"html_url"`
			Event      string `json:"event"`
		} `json:"workflow_runs"`
	}
	url := fmt.Sprintf("https://api.github.com/repos/%s/actions/workflows/%s/runs?per_page=5", repository, imageFactoryWorkflow)
	if err := githubJSON(http.MethodGet, url, token, nil, &response); err != nil {
		return state, err
	}
	for _, run := range response.WorkflowRuns {
		item := ImageFactoryRun{
			ID:         run.ID,
			Status:     run.Status,
			Conclusion: run.Conclusion,
			HeadSHA:    run.HeadSHA,
			CreatedAt:  run.CreatedAt,
			UpdatedAt:  run.UpdatedAt,
			HTMLURL:    run.HTMLURL,
			Event:      run.Event,
		}
		if run.Status == "completed" {
			var artifacts struct {
				Artifacts []struct {
					ID                 int64  `json:"id"`
					Name               string `json:"name"`
					SizeInBytes        int64  `json:"size_in_bytes"`
					ArchiveDownloadURL string `json:"archive_download_url"`
					Expired            bool   `json:"expired"`
				} `json:"artifacts"`
			}
			artifactURL := fmt.Sprintf("https://api.github.com/repos/%s/actions/runs/%d/artifacts", repository, run.ID)
			if err := githubJSON(http.MethodGet, artifactURL, token, nil, &artifacts); err != nil {
				item.ArtifactsNote = err.Error()
			} else {
				for _, artifact := range artifacts.Artifacts {
					item.Artifacts = append(item.Artifacts, ImageFactoryArtifact{
						ID:        artifact.ID,
						Name:      artifact.Name,
						SizeBytes: artifact.SizeInBytes,
						URL:       artifact.ArchiveDownloadURL,
						Expired:   artifact.Expired,
					})
				}
			}
		}
		state.Runs = append(state.Runs, item)
	}
	return state, nil
}

// DispatchImageFactory triggers a real OS image build from the GUI.
func (e *Engine) DispatchImageFactory() (*ImageFactoryState, error) {
	repository := imageFactoryRepository()
	token := imageFactoryToken()
	if token == "" {
		return nil, fmt.Errorf("image factory dispatch is not configured: set METAL3_GITHUB_TOKEN in /etc/aiagent-v2.env")
	}
	payload := map[string]interface{}{
		"ref": "main",
		"inputs": map[string]string{
			"execute_real_disk_build": "true",
		},
	}
	url := fmt.Sprintf("https://api.github.com/repos/%s/actions/workflows/%s/dispatches", repository, imageFactoryWorkflow)
	if err := githubJSON(http.MethodPost, url, token, payload, nil); err != nil {
		return nil, err
	}
	// Give GitHub a moment to register the queued run before reading it.
	time.Sleep(2 * time.Second)
	return e.ImageFactoryStatus()
}
