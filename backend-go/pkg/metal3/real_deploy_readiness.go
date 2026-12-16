package metal3

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/models"
)

// ReadinessCheck is one verifiable precondition for a real bare-metal
// deployment. A FAIL always blocks StartClusterDeploy; a WARN is visible but
// does not block because the operator may have an intentional reason.
type ReadinessCheck struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	LabelEn string `json:"label_en"`
	Status  string `json:"status"`
	Detail  string `json:"detail"`
}

// ReadinessReport is returned to the GUI before a deployment is started. It
// intentionally inspects real endpoints and real files instead of reporting a
// synthetic "ready" state.
type ReadinessReport struct {
	Ready       bool             `json:"ready"`
	Checks      []ReadinessCheck `json:"checks"`
	Blockers    []string         `json:"blockers"`
	Warnings    []string         `json:"warnings"`
	GeneratedAt time.Time        `json:"generated_at"`
}

type stagedManifest struct {
	Binaries []struct {
		Path string `json:"path"`
	} `json:"binaries"`
}

func (r *ReadinessReport) add(id, label, labelEn, status, detail string) {
	check := ReadinessCheck{ID: id, Label: label, LabelEn: labelEn, Status: status, Detail: detail}
	r.Checks = append(r.Checks, check)
	switch status {
	case "FAIL":
		r.Blockers = append(r.Blockers, detail)
	case "WARN":
		r.Warnings = append(r.Warnings, detail)
	}
}

// CheckRealDeployReadiness validates the complete real-machine contract for a
// requested topology. It performs no writes and does not create a cluster.
func (e *Engine) CheckRealDeployReadiness(req *models.ClusterDeployRequest) *ReadinessReport {
	report := &ReadinessReport{Ready: true, Checks: []ReadinessCheck{}, Blockers: []string{}, Warnings: []string{}, GeneratedAt: time.Now()}
	if req == nil {
		report.add("request", "部署请求", "Deployment request", "FAIL", "deployment request is missing")
		report.Ready = false
		return report
	}

	if strings.TrimSpace(req.ImageURL) == "" {
		if latest := e.LatestPublishedImage(); latest != nil {
			req.ImageURL = latest.URL
			if strings.TrimSpace(req.ImageSHA256) == "" {
				req.ImageSHA256 = latest.SHA256
			}
		}
	}
	version := normalizeVersion(req.K8sVersion)
	if version == "" {
		version = e.ActiveKubernetesVersion()
	}
	if version == "" {
		report.add("release-lock", "Release Lock", "Release Lock", "FAIL", "no Kubernetes version was provided and no active release lock exists")
	} else {
		lock, err := e.ActiveReleaseLock()
		if err != nil {
			report.add("release-lock", "Release Lock", "Release Lock", "FAIL", err.Error())
		} else if exists, _ := lock["exists"].(bool); !exists {
			report.add("release-lock", "Release Lock", "Release Lock", "FAIL", "no active release lock; activate a compatible release in the Release Manager first")
		} else if lockVersion, _ := lock["kubernetes_version"].(string); normalizeVersion(lockVersion) != version {
			report.add("release-lock", "Release Lock", "Release Lock", "FAIL", fmt.Sprintf("requested Kubernetes %s does not match the active release lock %s", version, lockVersion))
		} else {
			report.add("release-lock", "Release Lock", "Release Lock", "PASS", "active release lock pins Kubernetes "+version)
		}
	}

	// Offline assets must exist as real files. The candidate manifest and the
	// binary paths are written by StageRelease, so a missing file means the OS
	// image factory cannot have consumed a verified payload.
	manifestPath := filepath.Join(offlineBundleRoot(), "staged-releases", "staged-release-manifest.json")
	if raw, err := os.ReadFile(manifestPath); err != nil {
		// Deployment must not require the build-time binary staging tree: the
		// published ISO already embeds kubeadm/kubelet/containerd. Staging is
		// only needed to build a new image, so its absence is a warning here.
		report.add("staged-assets", "离线资产", "Staged offline assets", "WARN", "staged release manifest is missing; image rebuilds are unavailable until Release Manager staging runs (deployment does not need it)")
	} else {
		var manifest stagedManifest
		if err := json.Unmarshal(raw, &manifest); err != nil {
			report.add("staged-assets", "离线资产", "Staged offline assets", "FAIL", "cannot parse staged release manifest: "+err.Error())
		} else if len(manifest.Binaries) == 0 {
			report.add("staged-assets", "离线资产", "Staged offline assets", "FAIL", "staged release manifest contains no binaries")
		} else {
			missing := make([]string, 0)
			for _, binary := range manifest.Binaries {
				path := strings.TrimSpace(binary.Path)
				if path == "" {
					continue
				}
				if !filepath.IsAbs(path) {
					path = filepath.Join(offlineBundleRoot(), path)
				}
				if info, err := os.Stat(path); err != nil || info.Size() == 0 {
					missing = append(missing, filepath.Base(path))
				}
			}
			if len(missing) > 0 {
				report.add("staged-assets", "离线资产", "Staged offline assets", "FAIL", "staged binaries are missing or empty: "+strings.Join(missing, ", "))
			} else {
				report.add("staged-assets", "离线资产", "Staged offline assets", "PASS", fmt.Sprintf("%d staged binaries exist on disk", len(manifest.Binaries)))
			}
		}
	}

	e.checkImageURL(req, report)
	e.checkIronic(version, report)
	e.checkHosts(req, report)

	for _, check := range report.Checks {
		if check.Status == "FAIL" {
			report.Ready = false
		}
	}
	return report
}

func (e *Engine) checkImageURL(req *models.ClusterDeployRequest, report *ReadinessReport) {
	imageURL := strings.TrimSpace(req.ImageURL)
	if imageURL == "" {
		imageURL = strings.TrimSpace(os.Getenv("METAL3_DEFAULT_IMAGE_URL"))
	}
	if imageURL == "" {
		report.add("os-image", "OS 镜像", "OS image", "FAIL", "no OS image URL configured; build an ISO in the image factory and set its published URL")
		return
	}
	sha := normalizeImageChecksum(req.ImageSHA256)
	if sha == "" {
		sha = normalizeImageChecksum(os.Getenv("METAL3_DEFAULT_IMAGE_SHA256"))
	}
	if sha == "" {
		report.add("os-image-sha", "镜像摘要", "OS image digest", "WARN", "no image SHA256 provided; Ironic will download the image without integrity verification")
	} else if len(sha) != 64 {
		report.add("os-image-sha", "镜像摘要", "OS image digest", "FAIL", "image SHA256 must be a 64-character hex digest")
	} else {
		report.add("os-image-sha", "镜像摘要", "OS image digest", "PASS", "image SHA256 is pinned for Ironic verification")
	}
	lower := strings.ToLower(imageURL)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		// Ironic downloads image_source from inside the conductor. A file on the
		// control-plane disk is not visible to that process or to the BMC.
		report.add("os-image", "OS 镜像", "OS image", "FAIL", "Ironic image_source must be an HTTP(S) URL; a local path cannot be fetched by the Ironic conductor")
		return
	}
	if _, err := url.ParseRequestURI(imageURL); err != nil {
		report.add("os-image", "OS 镜像", "OS image", "FAIL", "invalid OS image URL: "+err.Error())
		return
	}
	client := &http.Client{Timeout: 20 * time.Second}
	reqHead, err := http.NewRequest(http.MethodHead, imageURL, nil)
	if err != nil {
		report.add("os-image", "OS 镜像", "OS image", "FAIL", err.Error())
		return
	}
	resp, err := client.Do(reqHead)
	if err != nil {
		report.add("os-image", "OS 镜像", "OS image", "FAIL", "OS image URL is unreachable from the control plane: "+err.Error())
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusMethodNotAllowed || resp.StatusCode == http.StatusForbidden {
		reqRange, _ := http.NewRequest(http.MethodGet, imageURL, nil)
		reqRange.Header.Set("Range", "bytes=0-0")
		respRange, rangeErr := client.Do(reqRange)
		if rangeErr != nil {
			report.add("os-image", "OS 镜像", "OS image", "FAIL", "OS image URL is unreachable from the control plane: "+rangeErr.Error())
			return
		}
		defer respRange.Body.Close()
		_, _ = io.Copy(io.Discard, io.LimitReader(respRange.Body, 1024))
		if respRange.StatusCode != http.StatusOK && respRange.StatusCode != http.StatusPartialContent {
			report.add("os-image", "OS 镜像", "OS image", "FAIL", fmt.Sprintf("OS image URL returned HTTP %d", respRange.StatusCode))
			return
		}
		report.add("os-image", "OS 镜像", "OS image", "PASS", fmt.Sprintf("OS image URL is reachable (HTTP %d)", respRange.StatusCode))
		return
	}
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
		report.add("os-image", "OS 镜像", "OS image", "FAIL", fmt.Sprintf("OS image URL returned HTTP %d", resp.StatusCode))
		return
	}
	if strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "text/html") {
		report.add("os-image", "OS 镜像", "OS image", "FAIL", "OS image URL returned an HTML page, not an image artifact; use a direct download URL")
		return
	}
	if resp.ContentLength > 0 && resp.ContentLength < 50*1024*1024 {
		report.add("os-image", "OS 镜像", "OS image", "WARN", fmt.Sprintf("OS image is only %d bytes; verify it is a complete ISO", resp.ContentLength))
		return
	}
	report.add("os-image", "OS 镜像", "OS image", "PASS", fmt.Sprintf("OS image URL is reachable (HTTP %d, %d bytes)", resp.StatusCode, resp.ContentLength))
}

func (e *Engine) checkIronic(version string, report *ReadinessReport) {
	client, err := newIronicClient()
	if err != nil {
		report.add("ironic", "Ironic API", "Ironic API", "FAIL", err.Error())
		return
	}
	if _, _, err := client.request(http.MethodGet, "/nodes?limit=1", nil); err != nil {
		report.add("ironic", "Ironic API", "Ironic API", "FAIL", "Ironic conductor is unreachable: "+err.Error())
		return
	}
	report.add("ironic", "Ironic API", "Ironic API", "PASS", "Ironic conductor is reachable from the control plane")
	if strings.TrimSpace(os.Getenv("METAL3_BMC_USERNAME")) == "" || strings.TrimSpace(os.Getenv("METAL3_BMC_PASSWORD")) == "" {
		report.add("bmc-credentials", "BMC 凭据", "BMC credentials", "WARN", "global METAL3_BMC_USERNAME/METAL3_BMC_PASSWORD are not set; enrollment requires per-host credentials or these environment values")
	} else {
		report.add("bmc-credentials", "BMC 凭据", "BMC credentials", "PASS", "global BMC credentials are configured for Ironic enrollment")
	}
}

func (e *Engine) checkHosts(req *models.ClusterDeployRequest, report *ReadinessReport) {
	cp := req.ControlPlaneNodes
	if cp <= 0 {
		cp = 3
	}
	workers := req.WorkerNodes
	if workers < 0 {
		workers = 0
	}
	gpus := req.GPUNodes
	if gpus < 0 {
		gpus = 0
	}
	required := cp + workers + gpus
	hostNames, err := e.resolveClusterHosts(req.SelectedHostNames, required)
	if err != nil {
		report.add("host-topology", "主机拓扑", "Host topology", "FAIL", err.Error())
		return
	}
	report.add("host-topology", "主机拓扑", "Host topology", "PASS", fmt.Sprintf("%d BareMetalHosts selected for %d control-plane and %d worker/GPU nodes", len(hostNames), cp, workers+gpus))
	if cp == 2 {
		report.add("ha-topology", "HA 拓扑", "HA topology", "WARN", "two control-plane nodes provide no fault tolerance; use one for a lab or three for HA")
	}

	client, clientErr := newIronicClient()
	e.mu.RLock()
	defer e.mu.RUnlock()
	for _, name := range hostNames {
		host, ok := e.hosts[name]
		if !ok {
			report.add("host-"+name, "主机 "+name, "Host "+name, "FAIL", "BareMetalHost disappeared from inventory")
			continue
		}
		if strings.TrimSpace(host.BMCAddress) == "" {
			report.add("host-"+name, "主机 "+name, "Host "+name, "FAIL", "no BMC address; Ironic cannot power or boot this host")
			continue
		}
		if strings.TrimSpace(host.BootMACAddress) == "" {
			report.add("host-"+name, "主机 "+name, "Host "+name, "FAIL", "no boot MAC address; provisioning NIC is ambiguous")
			continue
		}
		if clientErr != nil || client == nil {
			continue
		}
		if _, err := client.findNode(name, host.BMCAddress); err != nil {
			report.add("host-"+name, "主机 "+name, "Host "+name, "FAIL", "host is not enrolled in Ironic: "+err.Error())
			continue
		}
		if strings.TrimSpace(host.IPAddresses["target_ip"]) == "" {
			report.add("host-"+name, "主机 "+name, "Host "+name, "WARN", "no target_ip recorded; kubeadm API endpoint cannot be derived before provisioning")
		} else {
			report.add("host-"+name, "主机 "+name, "Host "+name, "PASS", "BMC, boot MAC, target IP and Ironic enrollment are present")
		}
	}
}
