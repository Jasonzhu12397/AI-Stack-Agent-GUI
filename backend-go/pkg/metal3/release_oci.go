package metal3

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const ociManifestMediaTypes = "application/vnd.oci.image.index.v1+json,application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.docker.distribution.manifest.v2+json"

// ociImageDigest is the immutable result of resolving a tag against a registry.
// Staging records it in the candidate lock so activation cannot silently use a
// mutable tag that was re-pushed after the release was reviewed.
type ociImageDigest struct {
	Reference string `json:"reference"`
	Digest    string `json:"digest"`
	MediaType string `json:"media_type,omitempty"`
}

type ociRegistryClient struct {
	httpClient *http.Client
	scheme     string
}

func newOCIRegistryClient() *ociRegistryClient {
	return &ociRegistryClient{httpClient: &http.Client{Timeout: 20 * time.Second}, scheme: "https"}
}

func splitOCIImageReference(reference string) (registry, repository, tag string, err error) {
	reference = strings.TrimSpace(reference)
	if reference == "" || strings.Contains(reference, "@") {
		return "", "", "", fmt.Errorf("invalid OCI image reference %q", reference)
	}
	lastSlash := strings.LastIndex(reference, "/")
	lastColon := strings.LastIndex(reference, ":")
	if lastColon <= lastSlash {
		tag = "latest"
	} else {
		tag = reference[lastColon+1:]
		reference = reference[:lastColon]
	}
	parts := strings.SplitN(reference, "/", 2)
	if len(parts) != 2 {
		return "", "", "", fmt.Errorf("OCI image reference %q must include a registry", reference)
	}
	registry, repository = parts[0], parts[1]
	if registry == "docker.io" {
		registry = "registry-1.docker.io"
	}
	if registry == "" || repository == "" || tag == "" {
		return "", "", "", fmt.Errorf("invalid OCI image reference %q", reference)
	}
	return registry, repository, tag, nil
}

// resolveOCIDigest reads the manifest by tag and returns its canonical digest.
// It never downloads layers; only the manifest body is read.
func (c *ociRegistryClient) resolveOCIDigest(ctx context.Context, reference string) (ociImageDigest, error) {
	registry, repository, tag, err := splitOCIImageReference(reference)
	if err != nil {
		return ociImageDigest{}, err
	}
	manifestURL := c.scheme + "://" + registry + "/v2/" + repository + "/manifests/" + url.PathEscape(tag)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, manifestURL, nil)
	if err != nil {
		return ociImageDigest{}, err
	}
	req.Header.Set("Accept", ociManifestMediaTypes)
	resp, err := c.do(req, registry, repository)
	if err != nil {
		return ociImageDigest{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ociImageDigest{}, fmt.Errorf("resolve %s: registry returned HTTP %d", reference, resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return ociImageDigest{}, err
	}
	digest := strings.TrimSpace(resp.Header.Get("Docker-Content-Digest"))
	if digest == "" {
		sum := sha256.Sum256(raw)
		digest = "sha256:" + hex.EncodeToString(sum[:])
	}
	if !strings.HasPrefix(digest, "sha256:") || len(digest) != 71 {
		return ociImageDigest{}, fmt.Errorf("resolve %s: registry returned invalid digest %q", reference, digest)
	}
	mediaType := strings.TrimSpace(resp.Header.Get("Content-Type"))
	if mediaType == "" {
		var document struct {
			MediaType string `json:"mediaType"`
		}
		_ = json.Unmarshal(raw, &document)
		mediaType = document.MediaType
	}
	return ociImageDigest{Reference: reference, Digest: digest, MediaType: mediaType}, nil
}

func (c *ociRegistryClient) do(req *http.Request, registry, repository string) (*http.Response, error) {
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusUnauthorized {
		return resp, nil
	}
	challenge := resp.Header.Get("WWW-Authenticate")
	resp.Body.Close()
	token, err := c.bearerToken(req.Context(), challenge, repository)
	if err != nil {
		return nil, err
	}
	retry := req.Clone(req.Context())
	retry.Header.Set("Authorization", "Bearer "+token)
	return c.httpClient.Do(retry)
}

func (c *ociRegistryClient) bearerToken(ctx context.Context, challenge, repository string) (string, error) {
	if !strings.HasPrefix(strings.ToLower(challenge), "bearer ") {
		return "", fmt.Errorf("registry requires unsupported authentication")
	}
	values := map[string]string{}
	for _, part := range strings.Split(strings.TrimSpace(challenge[len("Bearer "):]), ",") {
		pair := strings.SplitN(strings.TrimSpace(part), "=", 2)
		if len(pair) == 2 {
			values[pair[0]] = strings.Trim(pair[1], `"`)
		}
	}
	realm := values["realm"]
	if realm == "" {
		return "", fmt.Errorf("registry bearer challenge has no realm")
	}
	query := url.Values{}
	if service := values["service"]; service != "" {
		query.Set("service", service)
	}
	scope := values["scope"]
	if scope == "" {
		scope = "repository:" + repository + ":pull"
	}
	query.Set("scope", scope)
	tokenURL := realm + "?" + query.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, tokenURL, nil)
	if err != nil {
		return "", err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("registry token endpoint returned HTTP %d", resp.StatusCode)
	}
	var body struct {
		Token       string `json:"token"`
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1024*1024)).Decode(&body); err != nil {
		return "", err
	}
	if body.Token != "" {
		return body.Token, nil
	}
	if body.AccessToken != "" {
		return body.AccessToken, nil
	}
	return "", fmt.Errorf("registry token response did not contain a token")
}

func pinOCIImages(ctx context.Context, references []string) ([]ociImageDigest, []string) {
	client := newOCIRegistryClient()
	type result struct {
		index  int
		digest ociImageDigest
		err    error
	}
	results := make(chan result, len(references))
	sem := make(chan struct{}, 4)
	for index, reference := range references {
		index, reference := index, reference
		go func() {
			sem <- struct{}{}
			defer func() { <-sem }()
			digest, err := client.resolveOCIDigest(ctx, reference)
			results <- result{index: index, digest: digest, err: err}
		}()
	}
	pinned := make([]ociImageDigest, 0, len(references))
	warnings := make([]string, 0)
	byIndex := make(map[int]ociImageDigest, len(references))
	for range references {
		item := <-results
		if item.err != nil {
			warnings = append(warnings, "OCI digest unresolved: "+item.err.Error())
			continue
		}
		byIndex[item.index] = item.digest
	}
	for index := range references {
		if digest, ok := byIndex[index]; ok {
			pinned = append(pinned, digest)
		}
	}
	return pinned, warnings
}
