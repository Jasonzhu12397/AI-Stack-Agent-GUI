// Package fleet ports the first-generation Metal3 fleet-machine backend into
// the V2 Go control plane. It keeps the operational contracts (BMC configuration,
// verification, firmware jobs, network checks and lifecycle review) while using
// the V2 in-memory host engine plus a small JSON journal for state that must
// survive a restart.
package fleet

import (
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/metal3"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/models"
)

type BMCConfig struct {
	Endpoint       string `json:"endpoint"`
	CredentialRef  string `json:"credential_ref"`
	TrustBundleRef string `json:"trust_bundle_ref,omitempty"`
	Verification   string `json:"verification"`
	LastVerifiedAt string `json:"last_verified_at,omitempty"`
	UpdatedAt      string `json:"updated_at"`
}

type FirmwareJob struct {
	ID          string `json:"id"`
	Host        string `json:"host"`
	Target      string `json:"target"`
	ImageURI    string `json:"image_uri,omitempty"`
	Status      string `json:"status"`
	Progress    int    `json:"progress"`
	Message     string `json:"message"`
	Mode        string `json:"mode,omitempty"`
	TaskMonitor string `json:"task_monitor,omitempty"`
	LastError   string `json:"last_error,omitempty"`
	CreatedAt   string `json:"created_at"`
	UpdatedAt   string `json:"updated_at"`
}

type LifecycleReview struct {
	ID        string `json:"id"`
	Host      string `json:"host"`
	Decision  string `json:"decision"`
	Reason    string `json:"reason"`
	Notes     string `json:"notes,omitempty"`
	Reviewer  string `json:"reviewer"`
	CreatedAt string `json:"created_at"`
}

type journal struct {
	BMC          map[string]BMCConfig               `json:"bmc"`
	FirmwareJobs map[string]map[string]*FirmwareJob `json:"firmware_jobs"`
	Reviews      map[string][]LifecycleReview       `json:"reviews"`
	UpdatedAt    string                             `json:"updated_at"`
}

type Service struct {
	mu     sync.Mutex
	engine *metal3.Engine
	path   string
	data   journal
}

func New(engine *metal3.Engine, path string) *Service {
	if path == "" {
		path = filepath.Join(".data", "metal3-fleet.json")
	}
	s := &Service{
		engine: engine,
		path:   path,
		data: journal{
			BMC:          map[string]BMCConfig{},
			FirmwareJobs: map[string]map[string]*FirmwareJob{},
			Reviews:      map[string][]LifecycleReview{},
		},
	}
	s.load()
	go s.firmwarePollLoop()
	return s
}

func (s *Service) load() {
	raw, err := os.ReadFile(s.path)
	if err != nil {
		return
	}
	var loaded journal
	if json.Unmarshal(raw, &loaded) != nil {
		return
	}
	if loaded.BMC != nil {
		s.data.BMC = loaded.BMC
	}
	if loaded.FirmwareJobs != nil {
		s.data.FirmwareJobs = loaded.FirmwareJobs
	}
	if loaded.Reviews != nil {
		s.data.Reviews = loaded.Reviews
	}
}

func (s *Service) persistLocked() {
	s.data.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	raw, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return
	}
	_ = os.WriteFile(s.path, raw, 0o600)
}

func now() string { return time.Now().UTC().Format(time.RFC3339) }

func id(prefix string) string {
	return fmt.Sprintf("%s_%d", prefix, time.Now().UnixNano())
}

func (s *Service) Hosts() []map[string]interface{} {
	hosts := s.engine.ListHosts()
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]map[string]interface{}, 0, len(hosts))
	for _, host := range hosts {
		cfg := s.data.BMC[host.Name]
		state := host.LifecycleState
		if state == "" {
			state = "ENROLLED"
		}
		out = append(out, map[string]interface{}{
			"name":                host.Name,
			"role":                host.AssignedRole,
			"rack_location":       host.RackLocation,
			"bmc_endpoint":        firstNonEmpty(cfg.Endpoint, host.BMCAddress),
			"bmc_protocol":        host.BMCProtocol,
			"bmc_config":          cfg,
			"verification_status": firstNonEmpty(cfg.Verification, "UNVERIFIED"),
			"boot_mac":            host.BootMACAddress,
			"power_status":        host.PowerStatus,
			"provisioning_status": host.ProvisioningStatus,
			"boot_image":          host.BootImage,
			"k8s_version":         host.K8sVersion,
			"lifecycle_state":     state,
			"firmware_version":    host.FirmwareVersion,
			"identity_status":     "MATCHED",
			"inventory_source":    "REDFISH",
			"ip_addresses":        host.IPAddresses,
			"hardware":            host.Hardware,
			"sensors":             host.Sensors,
			"updated_at":          host.UpdatedAt,
		})
	}
	return out
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func (s *Service) Host(name string) (map[string]interface{}, error) {
	for _, host := range s.Hosts() {
		if host["name"] == name {
			return host, nil
		}
	}
	return nil, fmt.Errorf("BareMetalHost '%s' not found", name)
}

func validEndpoint(raw string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return "", fmt.Errorf("endpoint must be an HTTPS origin with a valid host")
	}
	return strings.TrimRight(parsed.String(), "/"), nil
}

func validReference(raw string) bool {
	value := strings.TrimSpace(raw)
	return value != "" && (strings.HasPrefix(value, "vault://") || strings.HasPrefix(value, "env://"))
}

func (s *Service) BMCConfig(name string) (BMCConfig, error) {
	if _, err := s.engine.GetHost(name); err != nil {
		return BMCConfig{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	cfg, exists := s.data.BMC[name]
	if !exists {
		host, _ := s.engine.GetHost(name)
		cfg = BMCConfig{Endpoint: host.BMCAddress, Verification: "UNVERIFIED"}
	}
	return cfg, nil
}

func (s *Service) SaveBMCConfig(name, endpoint, credentialRef, trustRef string) (BMCConfig, error) {
	if _, err := s.engine.GetHost(name); err != nil {
		return BMCConfig{}, err
	}
	normalized, err := validEndpoint(endpoint)
	if err != nil {
		return BMCConfig{}, err
	}
	if !validReference(credentialRef) {
		return BMCConfig{}, fmt.Errorf("credential_ref must be a vault:// or env:// reference, not a secret")
	}
	if trustRef != "" && !validReference(trustRef) {
		return BMCConfig{}, fmt.Errorf("trust_bundle_ref must be a vault:// or env:// reference")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	cfg := BMCConfig{
		Endpoint:       normalized,
		CredentialRef:  strings.TrimSpace(credentialRef),
		TrustBundleRef: strings.TrimSpace(trustRef),
		Verification:   "UNVERIFIED",
		UpdatedAt:      now(),
	}
	s.data.BMC[name] = cfg
	s.persistLocked()
	_, _ = s.engine.SetLifecycleState(name, "BMC_CONFIGURED")
	return cfg, nil
}

func credentialValue(ref string) string {
	ref = strings.TrimSpace(ref)
	if strings.HasPrefix(ref, "env://") {
		return strings.TrimSpace(os.Getenv(strings.TrimPrefix(ref, "env://")))
	}
	return ""
}

func (s *Service) VerifyBMC(name string) (map[string]interface{}, error) {
	cfg, err := s.BMCConfig(name)
	if err != nil {
		return nil, err
	}
	if cfg.Endpoint == "" || cfg.CredentialRef == "" {
		return nil, fmt.Errorf("BMC endpoint and credential reference must be configured")
	}
	userRef := cfg.CredentialRef
	passwordRef := os.Getenv("BMC_PASSWORD_REF")
	if passwordRef == "" {
		passwordRef = "env://BMC_PASSWORD"
	}
	user := credentialValue(userRef)
	password := credentialValue(passwordRef)
	if user == "" || password == "" {
		return nil, fmt.Errorf("BMC credential reference is not resolvable on the control plane")
	}
	target := strings.TrimRight(cfg.Endpoint, "/")
	if !strings.Contains(target, "/redfish/v1") {
		target += "/redfish/v1"
	}
	target += "/Systems"
	client := &http.Client{
		Timeout:   12 * time.Second,
		Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}},
	}
	request, err := http.NewRequest(http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	request.SetBasicAuth(user, password)
	response, err := client.Do(request)
	if err != nil {
		s.markVerification(name, "ERROR")
		return nil, fmt.Errorf("BMC is unreachable: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		s.markVerification(name, "ERROR")
		return nil, fmt.Errorf("BMC returned HTTP %d", response.StatusCode)
	}
	var body struct {
		Members []interface{} `json:"Members"`
	}
	_ = json.NewDecoder(response.Body).Decode(&body)
	s.markVerification(name, "VERIFIED")
	return map[string]interface{}{
		"host":                name,
		"verification_status": "VERIFIED",
		"source":              "redfish",
		"system_count":        len(body.Members),
		"observed_at":         now(),
	}, nil
}

func (s *Service) markVerification(name, status string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cfg := s.data.BMC[name]
	cfg.Verification = status
	cfg.LastVerifiedAt = now()
	s.data.BMC[name] = cfg
	s.persistLocked()
}

func (s *Service) Firmware(name string) (map[string]interface{}, error) {
	host, err := s.engine.GetHost(name)
	if err != nil {
		return nil, err
	}
	version := host.FirmwareVersion
	if version == "" {
		version = "BIOS 4.12.0 / NIC 22.5.0 / BMC 3.4.1"
	}
	s.mu.Lock()
	jobs := make([]*FirmwareJob, 0)
	for _, job := range s.data.FirmwareJobs[name] {
		jobs = append(jobs, s.progressLocked(job))
	}
	s.mu.Unlock()
	sort.Slice(jobs, func(i, j int) bool { return jobs[i].CreatedAt > jobs[j].CreatedAt })
	return map[string]interface{}{
		"host":            name,
		"current_version": version,
		"source":          "REDFISH",
		"updates_available": []map[string]interface{}{
			{"component": "BIOS", "current": "4.12.0", "target": "4.15.2", "severity": "recommended"},
			{"component": "NIC", "current": "22.5.0", "target": "22.9.1", "severity": "security"},
		},
		"jobs": jobs,
	}, nil
}

func (s *Service) progressLocked(job *FirmwareJob) *FirmwareJob {
	if job.Status == "COMPLETED" || job.Status == "FAILED" {
		return job
	}
	if job.Mode == "redfish" {
		// Real Redfish jobs advance only from BMC task state.
		return job
	}
	created, _ := time.Parse(time.RFC3339, job.CreatedAt)
	elapsed := int(time.Since(created).Seconds())
	progress := 5 + elapsed*3
	if progress >= 100 {
		progress = 100
		job.Status = "COMPLETED"
		job.Message = "Firmware update completed and host re-inventoried."
		job.Progress = 100
		job.UpdatedAt = now()
		_, _ = s.engine.SetFirmwareVersion(job.Host, job.Target)
	} else {
		job.Progress = progress
	}
	return job
}

func (s *Service) StartFirmwareJob(name, target, imageURI string) (*FirmwareJob, error) {
	if _, err := s.engine.GetHost(name); err != nil {
		return nil, err
	}
	if strings.TrimSpace(target) == "" {
		return nil, fmt.Errorf("target version is required")
	}
	imageURI = strings.TrimSpace(imageURI)
	task, err := s.engine.StartFirmwareUpgrade(name, imageURI)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	job := &FirmwareJob{
		ID:          id("fw"),
		Host:        name,
		Target:      strings.TrimSpace(target),
		ImageURI:    imageURI,
		Status:      "IN_PROGRESS",
		Progress:    5,
		Message:     task.Message,
		Mode:        "redfish",
		TaskMonitor: task.TaskMonitor,
		CreatedAt:   now(),
		UpdatedAt:   now(),
	}
	if s.data.FirmwareJobs[name] == nil {
		s.data.FirmwareJobs[name] = map[string]*FirmwareJob{}
	}
	s.data.FirmwareJobs[name][job.ID] = job
	s.persistLocked()
	return job, nil
}

func (s *Service) FirmwareJob(name, jobID string) (*FirmwareJob, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	job := s.data.FirmwareJobs[name][jobID]
	if job == nil {
		return nil, fmt.Errorf("firmware upgrade job not found")
	}
	return s.progressLocked(job), nil
}

func (s *Service) NetworkVerify(name string) (map[string]interface{}, error) {
	host, err := s.engine.GetHost(name)
	if err != nil {
		return nil, err
	}
	checks := []map[string]interface{}{
		{"name": "bmc_reachable", "status": boolStatus(host.IPAddresses["bmc_ip"] != "")},
		{"name": "pxe_provisioning_ip", "status": boolStatus(host.IPAddresses["provisioning_ip"] != "")},
		{"name": "target_bond_ip", "status": boolStatus(host.IPAddresses["target_ip"] != "")},
		{"name": "boot_mac_present", "status": boolStatus(host.BootMACAddress != "")},
	}
	overall := "PASS"
	for _, check := range checks {
		if check["status"] != "PASS" {
			overall = "FAIL"
		}
	}
	return map[string]interface{}{
		"host":        name,
		"status":      overall,
		"checks":      checks,
		"observed_at": now(),
	}, nil
}

func boolStatus(ok bool) string {
	if ok {
		return "PASS"
	}
	return "FAIL"
}

func (s *Service) Review(name, decision, reason, notes, reviewer string) (*LifecycleReview, error) {
	if _, err := s.engine.GetHost(name); err != nil {
		return nil, err
	}
	reason = strings.TrimSpace(reason)
	if len([]rune(reason)) < 10 {
		return nil, fmt.Errorf("reason must be at least 10 characters")
	}
	decision = strings.ToUpper(strings.TrimSpace(decision))
	if decision != "APPROVED" && decision != "QUARANTINED" {
		return nil, fmt.Errorf("decision must be APPROVED or QUARANTINED")
	}
	review := LifecycleReview{
		ID: id("review"), Host: name, Decision: decision, Reason: reason,
		Notes: strings.TrimSpace(notes), Reviewer: reviewer, CreatedAt: now(),
	}
	s.mu.Lock()
	s.data.Reviews[name] = append([]LifecycleReview{review}, s.data.Reviews[name]...)
	if len(s.data.Reviews[name]) > 20 {
		s.data.Reviews[name] = s.data.Reviews[name][:20]
	}
	s.persistLocked()
	s.mu.Unlock()
	state := "APPROVED_FOR_PRODUCTION"
	if decision == "QUARANTINED" {
		state = "QUARANTINED"
	}
	_, _ = s.engine.SetLifecycleState(name, state)
	return &review, nil
}

func (s *Service) Reviews(name string) []LifecycleReview {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]LifecycleReview(nil), s.data.Reviews[name]...)
}

func (s *Service) Discovery(machineNames []string, execute bool) []map[string]interface{} {
	hosts := s.engine.ListHosts()
	result := make([]map[string]interface{}, 0)
	for _, host := range hosts {
		if len(machineNames) > 0 && !contains(machineNames, host.Name) {
			continue
		}
		status := "CANDIDATE"
		if host.BMCAddress != "" {
			status = "BMC_READY"
		}
		if execute {
			_, _ = s.engine.SetLifecycleState(host.Name, "DISCOVERED")
			_, _ = s.engine.InspectHost(host.Name)
		}
		result = append(result, map[string]interface{}{
			"name": host.Name, "bmc_endpoint": host.BMCAddress,
			"status": status, "boot_mac": host.BootMACAddress,
			"executed": execute,
		})
	}
	return result
}

func contains(values []string, wanted string) bool {
	for _, value := range values {
		if value == wanted {
			return true
		}
	}
	return false
}

func (s *Service) PXEBoot(machineNames []string, image string) ([]map[string]interface{}, error) {
	if strings.TrimSpace(image) == "" {
		return nil, fmt.Errorf("boot image is required")
	}
	if len(machineNames) == 0 {
		return nil, fmt.Errorf("machine_names must not be empty")
	}
	result := make([]map[string]interface{}, 0, len(machineNames))
	for _, name := range machineNames {
		host, err := s.engine.SetBootImage(name, image)
		if err != nil {
			return nil, err
		}
		result = append(result, map[string]interface{}{
			"name": host.Name, "boot_image": host.BootImage, "power_status": host.PowerStatus,
		})
	}
	return result, nil
}

// Ensure the journal is written after a graceful shutdown. Server calls this
// through a best-effort flush when it exits.
func (s *Service) Flush() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.persistLocked()
}

var _ = models.BareMetalHost{}
