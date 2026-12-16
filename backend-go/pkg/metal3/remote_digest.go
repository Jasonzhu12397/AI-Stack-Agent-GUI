package metal3

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"
)

const maxRemoteDigestBytes int64 = 32 << 30
const maxConcurrentRemoteDigests = 4

var remoteDigestSlots = make(chan struct{}, maxConcurrentRemoteDigests)

type RemoteDigestResult struct {
	URL        string `json:"url"`
	SHA256     string `json:"sha256"`
	SizeBytes  int64  `json:"size_bytes"`
	DurationMs int64  `json:"duration_ms"`
	FinalURL   string `json:"final_url"`
}

func remoteDigestAddresses(ctx context.Context, hostname string, allowLoopback bool) ([]netip.Addr, error) {
	if ip, err := netip.ParseAddr(strings.Trim(hostname, "[]")); err == nil {
		ip = ip.Unmap()
		if allowLoopback && ip.IsLoopback() {
			return []netip.Addr{ip}, nil
		}
		if !isPublicRemoteDigestIP(ip) {
			return nil, fmt.Errorf("remote image host resolves to a non-public address")
		}
		return []netip.Addr{ip}, nil
	}
	answers, err := net.DefaultResolver.LookupNetIP(ctx, "ip", hostname)
	if err != nil || len(answers) == 0 {
		return nil, fmt.Errorf("resolve remote image host: %w", err)
	}
	pinned := make([]netip.Addr, 0, len(answers))
	for _, answer := range answers {
		ip := answer.Unmap()
		if allowLoopback && ip.IsLoopback() {
			pinned = append(pinned, ip)
			continue
		}
		if !isPublicRemoteDigestIP(ip) {
			return nil, fmt.Errorf("remote image host resolves to a non-public address")
		}
		pinned = append(pinned, ip)
	}
	return pinned, nil
}

func isPublicRemoteDigestIP(ip netip.Addr) bool {
	return ip.IsValid() &&
		ip.IsGlobalUnicast() &&
		!ip.IsPrivate() &&
		!ip.IsLoopback() &&
		!ip.IsLinkLocalUnicast() &&
		!ip.IsLinkLocalMulticast() &&
		!ip.IsMulticast() &&
		!ip.IsUnspecified()
}

// ComputeRemoteSHA256 pins DNS answers for the lifetime of the request, refuses
// redirects, bounds concurrency and streams no more than 32 GiB into the digest.
func ComputeRemoteSHA256(rawURL string) (*RemoteDigestResult, error) {
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" {
		return nil, fmt.Errorf("image URL is required")
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || !parsed.IsAbs() || parsed.Hostname() == "" || parsed.User != nil || parsed.Fragment != "" {
		return nil, fmt.Errorf("image URL must be an absolute URL without userinfo or fragment")
	}
	if parsed.Scheme != "https" && parsed.Scheme != "http" {
		return nil, fmt.Errorf("image URL must use HTTPS")
	}
	allowLoopbackHTTP := parsed.Scheme == "http" && strings.EqualFold(parsed.Hostname(), "localhost")
	if parsed.Scheme == "http" && !allowLoopbackHTTP {
		if ip, parseErr := netip.ParseAddr(strings.Trim(parsed.Hostname(), "[]")); parseErr != nil || !ip.IsLoopback() {
			return nil, fmt.Errorf("plain HTTP is allowed only for loopback test endpoints")
		}
		allowLoopbackHTTP = true
	}

	select {
	case remoteDigestSlots <- struct{}{}:
		defer func() { <-remoteDigestSlots }()
	case <-time.After(5 * time.Second):
		return nil, fmt.Errorf("remote digest capacity is busy; retry later")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	addresses, err := remoteDigestAddresses(ctx, parsed.Hostname(), allowLoopbackHTTP)
	if err != nil {
		return nil, err
	}
	port := parsed.Port()
	if port == "" {
		if parsed.Scheme == "https" {
			port = "443"
		} else {
			port = "80"
		}
	}
	var dialMu sync.Mutex
	nextAddress := 0
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			dialMu.Lock()
			ip := addresses[nextAddress%len(addresses)]
			nextAddress++
			dialMu.Unlock()
			return (&net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}).DialContext(
				ctx, network, net.JoinHostPort(ip.String(), port),
			)
		},
		TLSHandshakeTimeout: 10 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Transport: transport,
		Timeout:   10 * time.Minute,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return nil, err
	}
	started := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("download image: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("download image returned HTTP %d; redirects are not followed", resp.StatusCode)
	}
	if resp.ContentLength > maxRemoteDigestBytes {
		return nil, fmt.Errorf("image exceeds the 32 GiB digest limit")
	}
	hasher := sha256.New()
	size, err := io.Copy(hasher, io.LimitReader(resp.Body, maxRemoteDigestBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read image stream: %w", err)
	}
	if size > maxRemoteDigestBytes {
		return nil, fmt.Errorf("image exceeds the 32 GiB digest limit")
	}
	return &RemoteDigestResult{
		URL: rawURL,
		SHA256: hex.EncodeToString(hasher.Sum(nil)),
		SizeBytes: size,
		DurationMs: time.Since(started).Milliseconds(),
		FinalURL: resp.Request.URL.String(),
	}, nil
}

