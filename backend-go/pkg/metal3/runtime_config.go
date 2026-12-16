package metal3

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const runtimeConfigFile = ".data/metal3-runtime-config.json"
const runtimeKeyFile = ".data/metal3-runtime-config.key"

type runtimeConfigDisk struct {
	UpdatedAt          string `json:"updated_at"`
	ExecutionMode      string `json:"execution_mode"`
	BMCUsername        string `json:"bmc_username"`
	BMCPasswordEnc     string `json:"bmc_password_enc,omitempty"`
	IronicEndpoint     string `json:"ironic_endpoint"`
	IronicUsername     string `json:"ironic_username"`
	IronicPasswordEnc  string `json:"ironic_password_enc,omitempty"`
	DefaultImageURL    string `json:"default_image_url"`
	TargetKubeAPI      string `json:"target_kube_api"`
	TargetKubeTokenEnc string `json:"target_kube_token_enc,omitempty"`
	TargetKubeCAFile   string `json:"target_kube_ca_file"`
	TargetKubeInsecure bool   `json:"target_kube_insecure"`
}

type RuntimeConfigInput struct {
	ExecutionMode          string `json:"execution_mode"`
	BMCUsername            string `json:"bmc_username"`
	BMCPassword            string `json:"bmc_password"`
	IronicEndpoint         string `json:"ironic_endpoint"`
	IronicUsername         string `json:"ironic_username"`
	IronicPassword         string `json:"ironic_password"`
	DefaultImageURL        string `json:"default_image_url"`
	TargetKubeAPI          string `json:"target_kube_api"`
	TargetKubeToken        string `json:"target_kube_token"`
	TargetKubeCAFile       string `json:"target_kube_ca_file"`
	TargetKubeInsecure     bool   `json:"target_kube_insecure"`
	ClearBMCCredentials    bool   `json:"clear_bmc_credentials"`
	ClearIronicCredentials bool   `json:"clear_ironic_credentials"`
	ClearTargetKubeToken   bool   `json:"clear_target_kube_token"`
}

var runtimeConfigMu sync.Mutex

func runtimeConfigPath() string {
	if custom := strings.TrimSpace(os.Getenv("METAL3_RUNTIME_CONFIG_PATH")); custom != "" {
		return custom
	}
	return runtimeConfigFile
}

func runtimeKeyPath() string {
	if custom := strings.TrimSpace(os.Getenv("METAL3_RUNTIME_KEY_PATH")); custom != "" {
		return custom
	}
	return runtimeKeyFile
}

func loadOrCreateConfigKey() ([]byte, error) {
	if raw := strings.TrimSpace(os.Getenv("METAL3_CONFIG_ENCRYPTION_KEY")); len(raw) >= 32 {
		decoded, err := base64.StdEncoding.DecodeString(raw)
		if err == nil && len(decoded) == 32 {
			return decoded, nil
		}
		if len(raw) >= 32 {
			return []byte(raw[:32]), nil
		}
	}
	path := runtimeKeyPath()
	if raw, err := os.ReadFile(path); err == nil && len(raw) >= 32 {
		return raw[:32], nil
	}
	key := make([]byte, 32)
	if _, err := io.ReadFull(rand.Reader, key); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	if err := os.WriteFile(path, key, 0o600); err != nil {
		return nil, err
	}
	return key, nil
}

func encryptSecret(plain string) (string, error) {
	if plain == "" {
		return "", nil
	}
	key, err := loadOrCreateConfigKey()
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nonce, nonce, []byte(plain), nil)
	return "v1:" + base64.StdEncoding.EncodeToString(sealed), nil
}

func decryptSecret(encoded string) (string, error) {
	if encoded == "" {
		return "", nil
	}
	if !strings.HasPrefix(encoded, "v1:") {
		return "", fmt.Errorf("unsupported secret envelope")
	}
	key, err := loadOrCreateConfigKey()
	if err != nil {
		return "", err
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(encoded, "v1:"))
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(raw) < gcm.NonceSize() {
		return "", fmt.Errorf("secret envelope is truncated")
	}
	nonce, payload := raw[:gcm.NonceSize()], raw[gcm.NonceSize():]
	plain, err := gcm.Open(nil, nonce, payload, nil)
	if err != nil {
		return "", fmt.Errorf("secret envelope authentication failed")
	}
	return string(plain), nil
}

func readRuntimeConfig() (*runtimeConfigDisk, error) {
	raw, err := os.ReadFile(runtimeConfigPath())
	if err != nil {
		if os.IsNotExist(err) {
			return &runtimeConfigDisk{ExecutionMode: "auto"}, nil
		}
		return nil, err
	}
	var cfg runtimeConfigDisk
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, err
	}
	if cfg.ExecutionMode == "" {
		cfg.ExecutionMode = "auto"
	}
	cfg.TargetKubeInsecure = false
	return &cfg, nil
}

func applyRuntimeEnvironment(cfg *runtimeConfigDisk) error {
	if cfg == nil {
		return nil
	}
	bmcPassword, err := decryptSecret(cfg.BMCPasswordEnc)
	if err != nil {
		return err
	}
	ironicPassword, err := decryptSecret(cfg.IronicPasswordEnc)
	if err != nil {
		return err
	}
	kubeToken, err := decryptSecret(cfg.TargetKubeTokenEnc)
	if err != nil {
		return err
	}
	switch strings.ToLower(strings.TrimSpace(cfg.ExecutionMode)) {
	case "live":
		_ = os.Setenv("METAL3_BMC_EXECUTION", "live")
	case "simulation":
		_ = os.Setenv("METAL3_BMC_EXECUTION", "simulation")
	default:
		_ = os.Unsetenv("METAL3_BMC_EXECUTION")
	}
	setOrUnset("METAL3_BMC_USERNAME", cfg.BMCUsername)
	setOrUnset("METAL3_BMC_PASSWORD", bmcPassword)
	setOrUnset("IRONIC_ENDPOINT", cfg.IronicEndpoint)
	setOrUnset("IRONIC_USERNAME", cfg.IronicUsername)
	setOrUnset("IRONIC_PASSWORD", ironicPassword)
	setOrUnset("METAL3_DEFAULT_IMAGE_URL", cfg.DefaultImageURL)
	setOrUnset("OMNI_KUBE_API", cfg.TargetKubeAPI)
	setOrUnset("OMNI_KUBE_TOKEN", kubeToken)
	setOrUnset("OMNI_KUBE_CA_FILE", cfg.TargetKubeCAFile)
	_ = os.Unsetenv("OMNI_KUBE_INSECURE")
	return nil
}

func setOrUnset(key, value string) {
	if strings.TrimSpace(value) == "" {
		_ = os.Unsetenv(key)
		return
	}
	_ = os.Setenv(key, value)
}

// LoadRuntimeConfig applies the encrypted runtime configuration persisted by
// the admin UI. Shell environment variables remain a valid bootstrap source
// when no UI configuration has been saved yet.
func LoadRuntimeConfig() error {
	runtimeConfigMu.Lock()
	defer runtimeConfigMu.Unlock()
	cfg, err := readRuntimeConfig()
	if err != nil {
		return err
	}
	return applyRuntimeEnvironment(cfg)
}

func maskIdentity(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	if len(value) <= 2 {
		return "*" + value[len(value)-1:]
	}
	return value[:1] + strings.Repeat("*", len(value)-2) + value[len(value)-1:]
}

func RuntimeConfigSnapshot() map[string]interface{} {
	cfg, err := readRuntimeConfig()
	if err != nil {
		return map[string]interface{}{"error": err.Error()}
	}
	bmcConfigured := cfg.BMCUsername != "" && cfg.BMCPasswordEnc != ""
	ironicConfigured := strings.TrimSpace(cfg.IronicEndpoint) != ""
	return map[string]interface{}{
		"execution_mode":         cfg.ExecutionMode,
		"effective_mode":         executionMode(),
		"bmc_configured":         bmcConfigured,
		"bmc_username":           maskIdentity(cfg.BMCUsername),
		"ironic_configured":      ironicConfigured,
		"ironic_endpoint":        cfg.IronicEndpoint,
		"ironic_username":        maskIdentity(cfg.IronicUsername),
		"default_image_url":      cfg.DefaultImageURL,
		"target_kube_api":        cfg.TargetKubeAPI,
		"target_kube_configured": strings.TrimSpace(cfg.TargetKubeAPI) != "" && cfg.TargetKubeTokenEnc != "",
		"target_kube_ca_file":    cfg.TargetKubeCAFile,
		"target_kube_insecure":   cfg.TargetKubeInsecure,
		"secrets_storage":        "AES-256-GCM SERVER_VAULT",
		"updated_at":             cfg.UpdatedAt,
	}
}

func validateTargetKubeAPIEndpoint(raw string) string {
	validated := validateEndpoint(raw)
	if validated == "" {
		return ""
	}
	parsed, err := url.Parse(validated)
	if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil || parsed.Fragment != "" {
		return ""
	}
	return validated
}

func validateEndpoint(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	parsed, err := url.Parse(raw)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return ""
	}
	return strings.TrimRight(raw, "/")
}

func SaveRuntimeConfig(input RuntimeConfigInput) (map[string]interface{}, error) {
	runtimeConfigMu.Lock()
	defer runtimeConfigMu.Unlock()
	cfg, err := readRuntimeConfig()
	if err != nil {
		return nil, err
	}
	mode := strings.ToLower(strings.TrimSpace(input.ExecutionMode))
	if mode == "" {
		mode = cfg.ExecutionMode
	}
	if mode != "auto" && mode != "live" && mode != "simulation" {
		return nil, fmt.Errorf("execution_mode must be auto, live, or simulation")
	}
	endpoint := validateEndpoint(input.IronicEndpoint)
	if strings.TrimSpace(input.IronicEndpoint) != "" && endpoint == "" {
		return nil, fmt.Errorf("Ironic endpoint must be a valid http(s) URL")
	}
	imageURL := strings.TrimSpace(input.DefaultImageURL)
	if imageURL != "" && !strings.HasPrefix(imageURL, "http://") && !strings.HasPrefix(imageURL, "https://") && !strings.HasPrefix(imageURL, "registry://") {
		return nil, fmt.Errorf("default_image_url must be an http(s) or registry URL")
	}
	targetKubeAPI := validateTargetKubeAPIEndpoint(input.TargetKubeAPI)
	if strings.TrimSpace(input.TargetKubeAPI) != "" && targetKubeAPI == "" {
		return nil, fmt.Errorf("target_kube_api must be an absolute HTTPS URL")
	}
	if input.TargetKubeInsecure {
		return nil, fmt.Errorf("target_kube_insecure is no longer supported; configure target_kube_ca_file instead")
	}
	cfg.ExecutionMode = mode
	cfg.IronicEndpoint = endpoint
	cfg.IronicUsername = strings.TrimSpace(input.IronicUsername)
	cfg.DefaultImageURL = imageURL
	cfg.TargetKubeAPI = targetKubeAPI
	cfg.TargetKubeCAFile = strings.TrimSpace(input.TargetKubeCAFile)
	cfg.TargetKubeInsecure = false
	if input.ClearTargetKubeToken {
		cfg.TargetKubeTokenEnc = ""
	} else if input.TargetKubeToken != "" {
		encrypted, err := encryptSecret(input.TargetKubeToken)
		if err != nil {
			return nil, err
		}
		cfg.TargetKubeTokenEnc = encrypted
	}
	if input.ClearBMCCredentials {
		cfg.BMCUsername = ""
		cfg.BMCPasswordEnc = ""
	} else {
		if strings.TrimSpace(input.BMCUsername) != "" {
			cfg.BMCUsername = strings.TrimSpace(input.BMCUsername)
		}
		if input.BMCPassword != "" {
			encrypted, err := encryptSecret(input.BMCPassword)
			if err != nil {
				return nil, err
			}
			cfg.BMCPasswordEnc = encrypted
		}
	}
	if input.ClearIronicCredentials {
		cfg.IronicUsername = ""
		cfg.IronicPasswordEnc = ""
	} else {
		if strings.TrimSpace(input.IronicUsername) != "" {
			cfg.IronicUsername = strings.TrimSpace(input.IronicUsername)
		}
		if input.IronicPassword != "" {
			encrypted, err := encryptSecret(input.IronicPassword)
			if err != nil {
				return nil, err
			}
			cfg.IronicPasswordEnc = encrypted
		}
	}
	if mode == "live" && cfg.IronicEndpoint == "" && (cfg.BMCUsername == "" || cfg.BMCPasswordEnc == "") {
		return nil, fmt.Errorf("live mode needs either an Ironic endpoint or BMC credentials")
	}
	cfg.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return nil, err
	}
	path := runtimeConfigPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		return nil, err
	}
	if err := applyRuntimeEnvironment(cfg); err != nil {
		return nil, err
	}
	return RuntimeConfigSnapshot(), nil
}

type DiscoveryResult struct {
	Endpoint      string `json:"endpoint"`
	Reachable     bool   `json:"reachable"`
	Authenticated bool   `json:"authenticated"`
	NodeCount     int    `json:"node_count"`
	State         string `json:"state"`
	Detail        string `json:"detail,omitempty"`
}

func discoverCandidate(raw string) DiscoveryResult {
	result := DiscoveryResult{Endpoint: raw, State: "unreachable"}
	client, err := newIronicClientForEndpointWithTimeout(raw, 3*time.Second)
	if err != nil {
		result.Detail = err.Error()
		return result
	}
	result.Reachable = true
	status, payload, err := client.request(http.MethodGet, "/nodes?detail=true", nil)
	if err != nil {
		if status == http.StatusUnauthorized || status == http.StatusForbidden {
			result.State = "auth_required"
			result.Detail = "Ironic is reachable but rejected the configured credentials"
			return result
		}
		result.State = "error"
		result.Detail = err.Error()
		return result
	}
	result.Authenticated = true
	if nodes, ok := payload["nodes"].([]interface{}); ok {
		result.NodeCount = len(nodes)
	}
	result.State = "ready"
	result.Detail = fmt.Sprintf("%d Ironic nodes discovered", result.NodeCount)
	return result
}

func DiscoverIronic() map[string]interface{} {
	return DiscoverIronicWithCandidates(nil)
}

func DiscoverIronicWithCandidates(extra []string) map[string]interface{} {
	candidates := []string{
		strings.TrimSpace(os.Getenv("IRONIC_ENDPOINT")),
		"http://10.240.10.20:6385/v1",
		"http://127.0.0.1:6385/v1",
		"http://ironic-api:6385/v1",
		"http://ironic:6385/v1",
	}
	candidates = append(candidates, extra...)
	seen := map[string]bool{}
	unique := make([]string, 0, len(candidates))
	for _, candidate := range candidates {
		normalized := validateEndpoint(candidate)
		if normalized == "" || seen[normalized] {
			continue
		}
		seen[normalized] = true
		unique = append(unique, normalized)
	}
	results := make([]DiscoveryResult, len(unique))
	var wg sync.WaitGroup
	for index, candidate := range unique {
		wg.Add(1)
		go func(index int, endpoint string) {
			defer wg.Done()
			results[index] = discoverCandidate(endpoint)
		}(index, candidate)
	}
	wg.Wait()
	return map[string]interface{}{
		"candidates": results,
		"scanned_at": time.Now().UTC().Format(time.RFC3339),
	}
}

// SaveTargetKubeAccess persists a target-cluster credential discovered by the
// Target Agent without touching Ironic, BMC, or image settings. The token is
// encrypted at rest with the same key used by SaveRuntimeConfig.
func SaveTargetKubeAccess(api, token, caPEM string, insecure bool) error {
	api = validateTargetKubeAPIEndpoint(api)
	token = strings.TrimSpace(token)
	if api == "" {
		return fmt.Errorf("target_kube_api must be an absolute HTTPS URL")
	}
	if insecure {
		return fmt.Errorf("target Kubernetes insecure TLS is not supported; provide the cluster CA certificate")
	}
	if token == "" {
		return fmt.Errorf("target_kube_token must not be empty")
	}
	runtimeConfigMu.Lock()
	defer runtimeConfigMu.Unlock()
	cfg, err := readRuntimeConfig()
	if err != nil {
		return err
	}
	encrypted, err := encryptSecret(token)
	if err != nil {
		return err
	}
	cfg.TargetKubeAPI = api
	cfg.TargetKubeTokenEnc = encrypted
	cfg.TargetKubeInsecure = false
	if strings.TrimSpace(caPEM) != "" {
		caPath := filepath.Join(filepath.Dir(runtimeConfigPath()), "target-kube-ca.crt")
		if err := os.MkdirAll(filepath.Dir(caPath), 0o700); err != nil {
			return err
		}
		if err := os.WriteFile(caPath, []byte(caPEM), 0o600); err != nil {
			return err
		}
		cfg.TargetKubeCAFile = caPath
	} else {
		cfg.TargetKubeCAFile = ""
	}
	cfg.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	path := runtimeConfigPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		return err
	}
	return applyRuntimeEnvironment(cfg)
}
