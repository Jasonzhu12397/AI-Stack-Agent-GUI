package metal3

import (
	"bytes"
	"crypto/tls"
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
	Timeout     time.Duration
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
	insecure := true
	switch strings.ToLower(strings.TrimSpace(os.Getenv("METAL3_BMC_TLS_INSECURE"))) {
	case "0", "false", "no", "off":
		insecure = false
	}
	timeoutMs := 20000
	if raw := strings.TrimSpace(os.Getenv("METAL3_BMC_TIMEOUT_MS")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed >= 3000 && parsed <= 120000 {
			timeoutMs = parsed
		}
	}
	return &bmcCredentials{Username: username, Password: password, InsecureTLS: insecure, Timeout: time.Duration(timeoutMs) * time.Millisecond}, nil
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
		TLSClientConfig: &tls.Config{InsecureSkipVerify: credentials.InsecureTLS},
	}
	return &redfishClient{credentials: credentials, http: &http.Client{Timeout: credentials.Timeout, Transport: transport}}
}

func (c *redfishClient) request(method, target string, body interface{}) (int, map[string]interface{}, error) {
	var payload []byte
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		payload = encoded
	}
	req, err := http.NewRequest(method, target, bytes.NewReader(payload))
	if err != nil {
		return 0, nil, err
	}
	req.SetBasicAuth(c.credentials.Username, c.credentials.Password)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("Redfish transport error for %s: %w", target, err)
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
		return resp.StatusCode, parsed, fmt.Errorf("Redfish %s %s failed (%d): %s", method, target, resp.StatusCode, message)
	}
	return resp.StatusCode, parsed, nil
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
