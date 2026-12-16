package metal3

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// bmcCredentials describes the out-of-band BMC login used for Redfish.
type bmcCredentials struct {
	Username    string
	Password    string
	InsecureTLS bool
	RootCAs     *x509.CertPool
	Timeout     time.Duration
}

func executionMode() string {
	if ironicEnabled() {
		return "ironic"
	}
	if bmcLiveMode() {
		return "live"
	}
	return "simulation"
}

func bmcLiveMode() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("METAL3_BMC_EXECUTION"))) {
	case "live":
		return true
	case "simulation":
		return false
	default:
		return strings.TrimSpace(os.Getenv("METAL3_BMC_USERNAME")) != "" && os.Getenv("METAL3_BMC_PASSWORD") != ""
	}
}

func bmcCredentialsFromEnv() (*bmcCredentials, error) {
	username := strings.TrimSpace(os.Getenv("METAL3_BMC_USERNAME"))
	password := os.Getenv("METAL3_BMC_PASSWORD")
	if username == "" || password == "" {
		return nil, fmt.Errorf("BMC credentials are not configured. Set METAL3_BMC_USERNAME and METAL3_BMC_PASSWORD, or switch METAL3_BMC_EXECUTION=simulation")
	}
	insecure := false
	switch strings.ToLower(strings.TrimSpace(os.Getenv("METAL3_BMC_TLS_INSECURE"))) {
	case "1", "true", "yes", "on":
		insecure = true
	}
	var rootCAs *x509.CertPool
	if caFile := strings.TrimSpace(os.Getenv("METAL3_BMC_CA_FILE")); caFile != "" {
		pem, err := os.ReadFile(caFile)
		if err != nil {
			return nil, fmt.Errorf("read METAL3_BMC_CA_FILE: %w", err)
		}
		rootCAs, err = x509.SystemCertPool()
		if err != nil || rootCAs == nil {
			rootCAs = x509.NewCertPool()
		}
		if !rootCAs.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("METAL3_BMC_CA_FILE contains no valid certificates")
		}
	}
	timeoutMs := 20000
	if raw := strings.TrimSpace(os.Getenv("METAL3_BMC_TIMEOUT_MS")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed >= 3000 && parsed <= 120000 {
			timeoutMs = parsed
		}
	}
	return &bmcCredentials{Username: username, Password: password, InsecureTLS: insecure, RootCAs: rootCAs, Timeout: time.Duration(timeoutMs) * time.Millisecond}, nil
}

func normalizeRedfishAddress(address string) (origin string, systemPath string, err error) {
	raw := strings.TrimSpace(address)
	if raw == "" {
		return "", "", fmt.Errorf("BMC address is empty")
	}
	for _, prefix := range []string{"redfish-virtualmedia+", "redfish+", "idrac+", "ilo5+", "ilo+", "ipmi+"} {
		if strings.HasPrefix(strings.ToLower(raw), prefix) {
			raw = raw[len(prefix):]
			break
		}
	}
	if !strings.HasPrefix(strings.ToLower(raw), "http://") && !strings.HasPrefix(strings.ToLower(raw), "https://") {
		raw = "https://" + raw
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return "", "", fmt.Errorf("invalid BMC address: %w", err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", "", fmt.Errorf("unsupported BMC protocol %q", parsed.Scheme)
	}
	if parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", "", fmt.Errorf("BMC address must not contain credentials, query parameters or fragments")
	}
	if parsed.Scheme == "http" && parsed.Hostname() != "localhost" && parsed.Hostname() != "127.0.0.1" && parsed.Hostname() != "::1" {
		return "", "", fmt.Errorf("plain HTTP is allowed only for loopback Redfish test endpoints")
	}
	if strings.Contains(strings.ToLower(parsed.Path), "/systems") {
		systemPath = strings.TrimRight(parsed.Path, "/")
	}
	return parsed.Scheme + "://" + parsed.Host, systemPath, nil
}

func resetTypeFor(action string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(action)) {
	case "on", "power-on":
		return "On", nil
	case "off", "power-off":
		return "ForceOff", nil
	case "reboot", "reset":
		return "ForceRestart", nil
	case "pxe-boot", "pxe":
		return "Pxe", nil
	default:
		return "", fmt.Errorf("unsupported Redfish power action %q", action)
	}
}

type redfishClient struct {
	credentials *bmcCredentials
	http        *http.Client
}

func newRedfishClient(credentials *bmcCredentials) *redfishClient {
	transport := &http.Transport{
		TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: credentials.InsecureTLS, RootCAs: credentials.RootCAs},
	}
	client := &http.Client{Timeout: credentials.Timeout, Transport: transport}
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) == 0 || !strings.EqualFold(req.URL.Scheme, via[0].URL.Scheme) || !strings.EqualFold(req.URL.Host, via[0].URL.Host) {
			return fmt.Errorf("Redfish redirect to a different origin is blocked")
		}
		if len(via) >= 5 {
			return fmt.Errorf("too many Redfish redirects")
		}
		return nil
	}
	return &redfishClient{credentials: credentials, http: client}
}

func (c *redfishClient) request(method, target string, body interface{}) (int, map[string]interface{}, error) {
	status, parsed, _, err := c.do(method, target, body)
	return status, parsed, err
}

func (c *redfishClient) do(method, target string, body interface{}) (int, map[string]interface{}, http.Header, error) {
	var payload []byte
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return 0, nil, nil, err
		}
		payload = encoded
	}
	req, err := http.NewRequest(method, target, bytes.NewReader(payload))
	if err != nil {
		return 0, nil, nil, err
	}
	req.SetBasicAuth(c.credentials.Username, c.credentials.Password)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return 0, nil, nil, fmt.Errorf("Redfish transport error for %s: %w", target, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	var parsed map[string]interface{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &parsed)
	}
	if resp.StatusCode >= 400 {
		message := ""
		if parsed != nil {
			if errObj, ok := parsed["error"].(map[string]interface{}); ok {
				message, _ = errObj["message"].(string)
			}
			if message == "" {
				if infos, ok := parsed["@Message.ExtendedInfo"].([]interface{}); ok && len(infos) > 0 {
					if first, ok := infos[0].(map[string]interface{}); ok {
						message, _ = first["Message"].(string)
					}
				}
			}
		}
		if message == "" {
			message = strings.TrimSpace(string(raw))
			if len(message) > 200 {
				message = message[:200]
			}
		}
		return resp.StatusCode, parsed, resp.Header, fmt.Errorf("Redfish %s %s failed (%d): %s", method, target, resp.StatusCode, message)
	}
	return resp.StatusCode, parsed, resp.Header, nil
}

func (c *redfishClient) systemPath(address string) (string, error) {
	origin, systemPath, err := normalizeRedfishAddress(address)
	if err != nil {
		return "", err
	}
	if systemPath != "" {
		return origin + systemPath, nil
	}
	_, collection, err := c.request(http.MethodGet, origin+"/redfish/v1/Systems", nil)
	if err != nil {
		return "", err
	}
	members, _ := collection["Members"].([]interface{})
	if len(members) == 0 {
		return "", fmt.Errorf("BMC did not expose a Redfish Systems collection")
	}
	first, _ := members[0].(map[string]interface{})
	id, _ := first["@odata.id"].(string)
	if !strings.HasPrefix(id, "/redfish/") {
		return "", fmt.Errorf("BMC returned an invalid Redfish system link")
	}
	return origin + strings.TrimRight(id, "/"), nil
}

func redfishSetPower(address, action string) (string, string, int, error) {
	credentials, err := bmcCredentialsFromEnv()
	if err != nil {
		return "", "", 0, err
	}
	resetType, err := resetTypeFor(action)
	if err != nil {
		return "", "", 0, err
	}
	client := newRedfishClient(credentials)
	systemURL, err := client.systemPath(address)
	if err != nil {
		return "", "", 0, err
	}
	_, summary, err := client.request(http.MethodGet, systemURL, nil)
	if err != nil {
		return "", "", 0, err
	}
	resetTarget := systemURL + "/Actions/ComputerSystem.Reset"
	if actions, ok := summary["Actions"].(map[string]interface{}); ok {
		if reset, ok := actions["#ComputerSystem.Reset"].(map[string]interface{}); ok {
			if target, ok := reset["target"].(string); ok && target != "" {
				if strings.HasPrefix(target, "http") {
					origin, _, _ := normalizeRedfishAddress(address)
					parsedTarget, parseErr := url.Parse(target)
					parsedOrigin, originErr := url.Parse(origin)
					if parseErr != nil || originErr != nil || !strings.EqualFold(parsedTarget.Scheme, parsedOrigin.Scheme) || !strings.EqualFold(parsedTarget.Host, parsedOrigin.Host) {
						return "", "", 0, fmt.Errorf("BMC returned a reset target outside its own origin")
					}
					resetTarget = target
				} else {
					origin, _, _ := normalizeRedfishAddress(address)
					resetTarget = origin + "/" + strings.TrimLeft(target, "/")
				}
			}
		}
	}
	status, _, err := client.request(http.MethodPost, resetTarget, map[string]string{"ResetType": resetType})
	if err != nil {
		return "", "", 0, err
	}
	return resetType, systemURL, status, nil
}

type redfishInventory struct {
	PowerState     string
	Manufacturer   string
	Model          string
	SerialNumber   string
	BIOSVersion    string
	Health         string
	ProcessorCount int
	CoreCount      int
	ProcessorModel string
	TotalMemoryGiB float64
	SystemPath     string
}

func redfishInspect(address string) (*redfishInventory, error) {
	credentials, err := bmcCredentialsFromEnv()
	if err != nil {
		return nil, err
	}
	client := newRedfishClient(credentials)
	systemURL, err := client.systemPath(address)
	if err != nil {
		return nil, err
	}
	_, summary, err := client.request(http.MethodGet, systemURL, nil)
	if err != nil {
		return nil, err
	}
	inventory := &redfishInventory{SystemPath: systemURL}
	inventory.PowerState, _ = summary["PowerState"].(string)
	inventory.Manufacturer, _ = summary["Manufacturer"].(string)
	inventory.Model, _ = summary["Model"].(string)
	inventory.SerialNumber, _ = summary["SerialNumber"].(string)
	inventory.BIOSVersion, _ = summary["BiosVersion"].(string)
	if status, ok := summary["Status"].(map[string]interface{}); ok {
		inventory.Health, _ = status["Health"].(string)
	}
	if processors, ok := summary["ProcessorSummary"].(map[string]interface{}); ok {
		inventory.ProcessorCount = int(numberValue(processors["Count"]))
		inventory.CoreCount = int(numberValue(processors["CoreCount"]))
		inventory.ProcessorModel, _ = processors["Model"].(string)
	}
	if memory, ok := summary["MemorySummary"].(map[string]interface{}); ok {
		inventory.TotalMemoryGiB = numberValue(memory["TotalSystemMemoryGiB"])
	}
	return inventory, nil
}

func numberValue(value interface{}) float64 {
	switch typed := value.(type) {
	case float64:
		return typed
	case int:
		return float64(typed)
	case string:
		parsed, _ := strconv.ParseFloat(typed, 64)
		return parsed
	default:
		return 0
	}
}

// redfishPxeBoot configures a one-shot PXE boot override and restarts the host.
func redfishPxeBoot(address string) (string, error) {
	credentials, err := bmcCredentialsFromEnv()
	if err != nil {
		return "", err
	}
	client := newRedfishClient(credentials)
	systemURL, err := client.systemPath(address)
	if err != nil {
		return "", err
	}
	_, _, err = client.request(http.MethodPatch, systemURL, map[string]interface{}{
		"Boot": map[string]string{
			"BootSourceOverrideTarget":  "Pxe",
			"BootSourceOverrideEnabled": "Once",
		},
	})
	if err != nil {
		return "", fmt.Errorf("Redfish PXE boot override failed: %w", err)
	}
	_, _, status, err := redfishSetPower(address, "pxe-boot")
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("PXE one-shot boot override applied and Pxe reset accepted (HTTP %d)", status), nil
}

// redfishTelemetry reads real thermal and power sensors from the BMC.
func redfishTelemetry(address string) (map[string]interface{}, error) {
	credentials, err := bmcCredentialsFromEnv()
	if err != nil {
		return nil, err
	}
	client := newRedfishClient(credentials)
	systemURL, err := client.systemPath(address)
	if err != nil {
		return nil, err
	}
	origin, _, _ := normalizeRedfishAddress(address)

	telemetry := map[string]interface{}{
		"mode":        "live",
		"system_path": systemURL,
		"updated_at":  time.Now().Format(time.RFC3339),
	}

	_, chassisCollection, err := client.request(http.MethodGet, origin+"/redfish/v1/Chassis", nil)
	if err != nil {
		return nil, err
	}
	chassisPath := ""
	if members, ok := chassisCollection["Members"].([]interface{}); ok && len(members) > 0 {
		if first, ok := members[0].(map[string]interface{}); ok {
			chassisPath, _ = first["@odata.id"].(string)
		}
	}
	if chassisPath == "" {
		chassisPath = "/redfish/v1/Chassis/1"
	}
	chassisURL := origin + strings.TrimRight(chassisPath, "/")

	thermalReadings := make([]map[string]interface{}, 0)
	inletTemp := 0.0
	cpuTemp := 0.0
	dimmTemp := 0.0
	fanRPM := 0.0
	if _, thermal, err := client.request(http.MethodGet, chassisURL+"/Thermal", nil); err == nil {
		if temps, ok := thermal["Temperatures"].([]interface{}); ok {
			for _, raw := range temps {
				reading, ok := raw.(map[string]interface{})
				if !ok {
					continue
				}
				name, _ := reading["Name"].(string)
				value := numberValue(reading["ReadingCelsius"])
				if value == 0 {
					continue
				}
				thermalReadings = append(thermalReadings, map[string]interface{}{
					"name":    name,
					"celsius": value,
					"health":  reading["Status"],
				})
				lower := strings.ToLower(name)
				switch {
				case strings.Contains(lower, "inlet") || strings.Contains(lower, "ambient") || strings.Contains(lower, "exhaust"):
					inletTemp = value
				case strings.Contains(lower, "dimm") || strings.Contains(lower, "memory"):
					dimmTemp = value
				case strings.Contains(lower, "cpu") || strings.Contains(lower, "processor") || strings.Contains(lower, "soc"):
					if value > cpuTemp {
						cpuTemp = value
					}
				}
			}
		}
		if fans, ok := thermal["Fans"].([]interface{}); ok {
			for _, raw := range fans {
				fan, ok := raw.(map[string]interface{})
				if !ok {
					continue
				}
				value := numberValue(fan["Reading"])
				if value > fanRPM {
					fanRPM = value
				}
			}
		}
	}

	powerWatts := 0.0
	powerSupplies := make([]map[string]interface{}, 0)
	if _, power, err := client.request(http.MethodGet, chassisURL+"/Power", nil); err == nil {
		if controls, ok := power["PowerControl"].([]interface{}); ok {
			for _, raw := range controls {
				control, ok := raw.(map[string]interface{})
				if !ok {
					continue
				}
				if value := numberValue(control["PowerConsumedWatts"]); value > powerWatts {
					powerWatts = value
				}
			}
		}
		if supplies, ok := power["PowerSupplies"].([]interface{}); ok {
			for _, raw := range supplies {
				psu, ok := raw.(map[string]interface{})
				if !ok {
					continue
				}
				powerSupplies = append(powerSupplies, map[string]interface{}{
					"name":   psu["Name"],
					"health": psu["Status"],
				})
			}
		}
	}

	telemetry["cpu_temp_c"] = cpuTemp
	telemetry["inlet_temp_c"] = inletTemp
	telemetry["dimm_temp_c"] = dimmTemp
	telemetry["fan_rpm"] = fanRPM
	telemetry["power_watt"] = powerWatts
	telemetry["temperatures"] = thermalReadings
	telemetry["power_supplies"] = powerSupplies
	return telemetry, nil
}
