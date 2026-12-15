package metal3

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// FirmwareUpgradeTask is the real Redfish firmware update handle returned by a
// BMC. TaskMonitor may be empty on BMCs that accept the update without exposing
// a task resource.
type FirmwareUpgradeTask struct {
	Host        string `json:"host"`
	ImageURI    string `json:"image_uri"`
	Status      string `json:"status"`
	TaskMonitor string `json:"task_monitor,omitempty"`
	Message     string `json:"message"`
	AcceptedAt  string `json:"accepted_at"`
}

func redfishOrigin(address string) (string, error) {
	origin, _, err := normalizeRedfishAddress(address)
	return origin, err
}

func resolveRedfishLink(origin, raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	if strings.HasPrefix(raw, "/") {
		return origin + raw, nil
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	if !strings.HasPrefix(parsed.String(), origin+"/") {
		return "", fmt.Errorf("task monitor URL is outside the BMC origin")
	}
	return parsed.String(), nil
}

// StartFirmwareUpgrade submits a Redfish UpdateService.SimpleUpdate request.
// It refuses to fabricate success when the BMC is not reachable or credentials
// are not configured.
func (e *Engine) StartFirmwareUpgrade(hostName, imageURI string) (*FirmwareUpgradeTask, error) {
	e.mu.RLock()
	host, exists := e.hosts[hostName]
	address := ""
	if exists {
		address = host.BMCAddress
	}
	e.mu.RUnlock()
	if !exists {
		return nil, fmt.Errorf("BareMetalHost '%s' not found", hostName)
	}
	if !bmcLiveMode() {
		return nil, fmt.Errorf("firmware upgrade requires live Redfish access. Set METAL3_BMC_EXECUTION=live and METAL3_BMC_USERNAME/METAL3_BMC_PASSWORD, or switch the host to a reachable Ironic-managed BMC")
	}
	imageURI = strings.TrimSpace(imageURI)
	if imageURI == "" {
		return nil, fmt.Errorf("firmware image URI is required for a real Redfish SimpleUpdate")
	}
	parsedImage, err := url.Parse(imageURI)
	if err != nil || (parsedImage.Scheme != "http" && parsedImage.Scheme != "https") {
		return nil, fmt.Errorf("firmware image URI must be an absolute http(s) URL")
	}
	credentials, err := bmcCredentialsFromEnv()
	if err != nil {
		return nil, err
	}
	client := newRedfishClient(credentials)
	origin, err := redfishOrigin(address)
	if err != nil {
		return nil, err
	}
	_, updateService, err := client.request(http.MethodGet, origin+"/redfish/v1/UpdateService", nil)
	if err != nil {
		return nil, err
	}
	actionTarget := origin + "/redfish/v1/UpdateService/Actions/UpdateService.SimpleUpdate"
	if actions, ok := updateService["Actions"].(map[string]interface{}); ok {
		if action, ok := actions["#UpdateService.SimpleUpdate"].(map[string]interface{}); ok {
			if target, ok := action["target"].(string); ok {
				if resolved, err := resolveRedfishLink(origin, target); err == nil && resolved != "" {
					actionTarget = resolved
				}
			}
		}
	}
	status, body, headers, err := client.do(http.MethodPost, actionTarget, map[string]string{
		"ImageURI":         imageURI,
		"TransferProtocol": strings.ToUpper(parsedImage.Scheme),
	})
	if err != nil {
		return nil, err
	}
	taskRef := headers.Get("Location")
	if taskRef == "" {
		if raw, ok := body["TaskMonitor"].(string); ok {
			taskRef = raw
		}
	}
	if taskRef == "" {
		if raw, ok := body["@odata.id"].(string); ok && strings.Contains(raw, "/Tasks/") {
			taskRef = raw
		}
	}
	taskMonitor, err := resolveRedfishLink(origin, taskRef)
	if err != nil {
		return nil, err
	}
	message := "BMC accepted the firmware image and started UpdateService.SimpleUpdate."
	if taskMonitor == "" {
		message = "BMC accepted the firmware image but did not return a task monitor. Track progress in the BMC UpdateService."
	}
	return &FirmwareUpgradeTask{
		Host:        hostName,
		ImageURI:    imageURI,
		Status:      "ACCEPTED",
		TaskMonitor: taskMonitor,
		Message:     fmt.Sprintf("%s HTTP %d.", message, status),
		AcceptedAt:  time.Now().UTC().Format(time.RFC3339),
	}, nil
}

// PollFirmwareUpgrade reads the live Redfish task state for an accepted update.
func (e *Engine) PollFirmwareUpgrade(hostName, taskMonitor string) (map[string]interface{}, error) {
	e.mu.RLock()
	host, exists := e.hosts[hostName]
	address := ""
	if exists {
		address = host.BMCAddress
	}
	e.mu.RUnlock()
	if !exists {
		return nil, fmt.Errorf("BareMetalHost '%s' not found", hostName)
	}
	if !bmcLiveMode() {
		return nil, fmt.Errorf("firmware task polling requires live Redfish access")
	}
	credentials, err := bmcCredentialsFromEnv()
	if err != nil {
		return nil, err
	}
	origin, err := redfishOrigin(address)
	if err != nil {
		return nil, err
	}
	target, err := resolveRedfishLink(origin, taskMonitor)
	if err != nil {
		return nil, err
	}
	if target == "" {
		return map[string]interface{}{"state": "UNKNOWN", "percent": 0, "message": "no Redfish task monitor"}, nil
	}
	_, task, err := newRedfishClient(credentials).request(http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	state, _ := task["TaskState"].(string)
	percent := 0
	if raw, ok := task["PercentComplete"].(float64); ok {
		percent = int(raw)
	}
	message := ""
	if messages, ok := task["Messages"].([]interface{}); ok && len(messages) > 0 {
		if first, ok := messages[0].(map[string]interface{}); ok {
			message, _ = first["Message"].(string)
		}
	}
	return map[string]interface{}{
		"state":        strings.ToUpper(state),
		"percent":      percent,
		"message":      message,
		"task_monitor": target,
		"observed_at":  time.Now().UTC().Format(time.RFC3339),
	}, nil
}
