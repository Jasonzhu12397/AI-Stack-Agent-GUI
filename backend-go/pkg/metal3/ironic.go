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
	"strings"
	"time"
)

const ironicRequestTimeout = 25 * time.Second

func ironicEnabled() bool {
	return strings.TrimSpace(os.Getenv("IRONIC_ENDPOINT")) != ""
}

type ironicClient struct {
	endpoint   string
	username   string
	password   string
	httpClient *http.Client
}

func newIronicClient() (*ironicClient, error) {
	raw := strings.TrimSpace(os.Getenv("IRONIC_ENDPOINT"))
	if raw == "" {
		return nil, fmt.Errorf("Ironic endpoint is not configured. Open Metal3 automation settings to connect Ironic")
	}
	return newIronicClientForEndpoint(raw)
}

func newIronicClientForEndpoint(raw string) (*ironicClient, error) {
	return newIronicClientForEndpointWithTimeout(raw, ironicRequestTimeout)
}

func newIronicClientForEndpointWithTimeout(raw string, timeout time.Duration) (*ironicClient, error) {
	endpoint := strings.TrimRight(strings.TrimSpace(raw), "/")
	if endpoint == "" {
		return nil, fmt.Errorf("Ironic endpoint is empty")
	}
	parsed, err := url.Parse(endpoint)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return nil, fmt.Errorf("invalid Ironic endpoint %q", endpoint)
	}
	requireTLS := strings.TrimSpace(os.Getenv("IRONIC_REQUIRE_TLS"))
	if requireTLS == "" && strings.EqualFold(strings.TrimSpace(os.Getenv("METAL3_ENV")), "production") {
		requireTLS = "true"
	}
	if parsed.Scheme == "http" && strings.EqualFold(requireTLS, "true") {
		return nil, fmt.Errorf("Ironic endpoint must use HTTPS when IRONIC_REQUIRE_TLS=true")
	}
	if !strings.HasSuffix(endpoint, "/v1") {
		endpoint += "/v1"
	}
	transport, err := ironicHTTPTransport(parsed.Hostname())
	if err != nil {
		return nil, err
	}
	return &ironicClient{
		endpoint: endpoint,
		username: strings.TrimSpace(os.Getenv("IRONIC_USERNAME")),
		password: os.Getenv("IRONIC_PASSWORD"),
		httpClient: &http.Client{
			Timeout:   timeout,
			Transport: transport,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

// ironicHTTPTransport verifies Ironic's TLS certificate by default. Private
// deployments can trust an internal CA through IRONIC_TLS_CA_FILE. Redirects
// are never followed because the Ironic API controls physical power state.
func ironicHTTPTransport(hostname string) (*http.Transport, error) {
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12, ServerName: hostname}
	if caFile := strings.TrimSpace(os.Getenv("IRONIC_TLS_CA_FILE")); caFile != "" {
		pem, err := os.ReadFile(caFile)
		if err != nil {
			return nil, fmt.Errorf("read IRONIC_TLS_CA_FILE: %w", err)
		}
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("IRONIC_TLS_CA_FILE contains no valid CA certificate")
		}
		tlsConfig.RootCAs = pool
	}
	if strings.EqualFold(strings.TrimSpace(os.Getenv("IRONIC_TLS_INSECURE_SKIP_VERIFY")), "true") {
		tlsConfig.InsecureSkipVerify = true
	}
	return &http.Transport{
		TLSClientConfig: tlsConfig,
		Proxy:           http.ProxyFromEnvironment,
	}, nil
}

func (c *ironicClient) request(method, path string, body interface{}) (int, map[string]interface{}, error) {
	var payload []byte
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		payload = encoded
	}
	target := c.endpoint + path
	req, err := http.NewRequest(method, target, bytes.NewReader(payload))
	if err != nil {
		return 0, nil, err
	}
	if c.username != "" {
		req.SetBasicAuth(c.username, c.password)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-OpenStack-Ironic-API-Version", "1.80")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("Ironic request %s %s failed: %w", method, path, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	var parsed map[string]interface{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &parsed)
	}
	if resp.StatusCode >= 400 {
		message := ""
		if parsed != nil {
			message, _ = parsed["error_message"].(string)
			if message == "" {
				message, _ = parsed["faultstring"].(string)
			}
			if message == "" {
				message = strings.TrimSpace(string(raw))
				if len(message) > 200 {
					message = message[:200]
				}
			}
		}
		return resp.StatusCode, parsed, fmt.Errorf("Ironic %s %s failed (%d): %s", method, path, resp.StatusCode, message)
	}
	return resp.StatusCode, parsed, nil
}

func (c *ironicClient) findNode(hostName, bmcAddress string) (map[string]interface{}, error) {
	_, payload, err := c.request(http.MethodGet, "/nodes?detail=true", nil)
	if err != nil {
		return nil, err
	}
	nodes, _ := payload["nodes"].([]interface{})
	bmcIP := ""
	if origin, _, err := normalizeRedfishAddress(bmcAddress); err == nil {
		if parsed, err := url.Parse(origin); err == nil {
			bmcIP = parsed.Hostname()
		}
	}
	for _, raw := range nodes {
		node, ok := raw.(map[string]interface{})
		if !ok {
			continue
		}
		name, _ := node["name"].(string)
		uuidValue, _ := node["uuid"].(string)
		if strings.EqualFold(strings.TrimSpace(name), hostName) || (uuidValue != "" && uuidValue == hostName) {
			return node, nil
		}
		if driverInfo, ok := node["driver_info"].(map[string]interface{}); ok && bmcIP != "" {
			address, _ := driverInfo["address"].(string)
			ipmiAddress, _ := driverInfo["ipmi_address"].(string)
			if strings.Contains(address, bmcIP) || strings.Contains(ipmiAddress, bmcIP) {
				return node, nil
			}
		}
	}
	return nil, fmt.Errorf("Ironic node for BareMetalHost '%s' (BMC %s) was not found", hostName, bmcIP)
}

func ironicInspectHost(hostName, bmcAddress string) (string, map[string]interface{}, error) {
	client, err := newIronicClient()
	if err != nil {
		return "", nil, err
	}
	node, err := client.findNode(hostName, bmcAddress)
	if err != nil {
		return "", nil, err
	}
	uuidValue, err := ironicNodeUUID(node)
	if err != nil {
		return "", nil, err
	}
	state := strings.ToLower(strings.TrimSpace(fmt.Sprint(node["provision_state"])))
	if state == "active" {
		return "", nil, fmt.Errorf("Ironic node %s is already active; retire or reprovision it before inspect", uuidValue)
	}
	if state == "enroll" || state == "verifying" {
		if _, _, err := client.request(http.MethodPost, "/nodes/"+url.PathEscape(uuidValue)+"/states/manage", nil); err != nil {
			return "", nil, fmt.Errorf("Ironic manage transition failed: %w", err)
		}
		node, err = waitIronicProvisionState(client, uuidValue, []string{"manageable"}, ironicStateTimeout("inspect"))
		if err != nil {
			return "", nil, err
		}
		state = "manageable"
	}
	if state != "manageable" && state != "inspect wait" && state != "inspecting" {
		return "", nil, fmt.Errorf("Ironic node %s is %s; inspect requires manageable", uuidValue, state)
	}
	if state == "manageable" {
		if _, _, err := client.request(http.MethodPost, "/nodes/"+url.PathEscape(uuidValue)+"/states/inspect", nil); err != nil {
			return "", nil, fmt.Errorf("Ironic inspect transition failed: %w", err)
		}
	}
	node, err = waitIronicProvisionState(client, uuidValue, []string{"manageable"}, ironicStateTimeout("inspect"))
	if err != nil {
		return "", nil, err
	}
	summary := ironicInventorySummary(node)
	return fmt.Sprintf("Ironic node %s (%s) inspection completed; provision_state=manageable, inventory=%v", uuidValue, hostName, summary), summary, nil
}

func ironicProvisionHost(hostName, bmcAddress, imageURL, imageSHA256, configDrive string) (string, error) {
	if strings.TrimSpace(imageURL) == "" {
		return "", fmt.Errorf("no OS image URL is configured. Set METAL3_DEFAULT_IMAGE_URL or pass image_url")
	}
	client, err := newIronicClient()
	if err != nil {
		return "", err
	}
	node, err := client.findNode(hostName, bmcAddress)
	if err != nil {
		return "", err
	}
	uuidValue, err := ironicNodeUUID(node)
	if err != nil {
		return "", err
	}
	state := strings.ToLower(strings.TrimSpace(fmt.Sprint(node["provision_state"])))
	if state == "active" {
		instanceInfo, _ := node["instance_info"].(map[string]interface{})
		activeImage, _ := instanceInfo["image_source"].(string)
		if strings.TrimSpace(activeImage) != "" && activeImage != imageURL {
			return "", fmt.Errorf("Ironic node %s is already active with a different image (%s); retire it before reprovisioning", uuidValue, activeImage)
		}
		return fmt.Sprintf("Ironic node %s (%s) is already active with the requested image; no transition issued", uuidValue, hostName), nil
	}
	if state == "enroll" || state == "verifying" {
		if _, _, err := client.request(http.MethodPost, "/nodes/"+url.PathEscape(uuidValue)+"/states/manage", nil); err != nil {
			return "", fmt.Errorf("Ironic manage transition failed: %w", err)
		}
		node, err = waitIronicProvisionState(client, uuidValue, []string{"manageable"}, ironicStateTimeout("inspect"))
		if err != nil {
			return "", err
		}
		state = "manageable"
	}
	if state == "manageable" {
		if _, _, err := client.request(http.MethodPost, "/nodes/"+url.PathEscape(uuidValue)+"/states/provide", nil); err != nil {
			return "", fmt.Errorf("Ironic provide transition failed: %w", err)
		}
		node, err = waitIronicProvisionState(client, uuidValue, []string{"available"}, ironicStateTimeout("inspect"))
		if err != nil {
			return "", err
		}
		state = "available"
	}
	if state != "available" {
		return "", fmt.Errorf("Ironic node %s is %s; provision requires available", uuidValue, state)
	}

	instanceInfo, nodePatch := ironicImageContract(imageURL)
	if checksum := normalizeImageChecksum(imageSHA256); checksum != "" {
		instanceInfo["image_checksum"] = checksum
	}
	nodePatch["instance_info"] = instanceInfo
	if _, _, err := client.request(http.MethodPatch, "/nodes/"+url.PathEscape(uuidValue), nodePatch); err != nil {
		return "", fmt.Errorf("Ironic instance_info update failed: %w", err)
	}
	provisionBody := map[string]interface{}{"instance_info": instanceInfo}
	if strings.TrimSpace(configDrive) != "" {
		// Ironic attaches an OpenStack config drive to the instance when the
		// deploy interface supports it. The payload carries cloud-init user-data
		// that performs kubeadm init/join on first boot.
		provisionBody["configdrive"] = configDrive
	}
	if _, _, err := client.request(http.MethodPost, "/nodes/"+url.PathEscape(uuidValue)+"/states/provision", provisionBody); err != nil {
		return "", fmt.Errorf("Ironic provision failed: %w", err)
	}
	node, err = waitIronicProvisionState(client, uuidValue, []string{"active"}, ironicStateTimeout("provision"))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("Ironic node %s (%s) is active with image %s (power_state=%v)", uuidValue, hostName, imageURL, node["power_state"]), nil
}

// ironicImageContract derives the Ironic instance_info and node interfaces from
// the real image artifact. The OS image factory publishes a bootable ISO, which
// cannot be treated as a qcow2 disk image; hardcoding qcow2 would make every
// real ISO provisioning attempt fail after the image was built successfully.
func ironicImageContract(imageURL string) (map[string]interface{}, map[string]interface{}) {
	instanceInfo := map[string]interface{}{"image_source": imageURL}
	nodePatch := map[string]interface{}{}
	ext := strings.ToLower(imageURL)
	if idx := strings.IndexAny(ext, "?#"); idx >= 0 {
		ext = ext[:idx]
	}
	switch {
	case strings.HasSuffix(ext, ".iso"):
		// A live ISO is attached through virtual media; it is not written to a
		// disk by the deploy ramdisk. Selecting the matching boot/deploy
		// interfaces is part of the hardware contract, not a UI preference.
		nodePatch["boot_interface"] = "redfish-virtualmedia"
		nodePatch["deploy_interface"] = "ramdisk"
	case strings.HasSuffix(ext, ".img"), strings.HasSuffix(ext, ".raw"):
		instanceInfo["image_disk_format"] = "raw"
	default:
		instanceInfo["image_disk_format"] = "qcow2"
	}
	return instanceInfo, nodePatch
}

// ironicPowerAction executes out-of-band power through Ironic, so deployments
// that already manage nodes with VBMC or vendor BMC drivers need no direct
// Redfish credentials in this control plane.
func ironicPowerAction(hostName, bmcAddress, action string) (string, error) {
	target := ""
	switch strings.ToLower(strings.TrimSpace(action)) {
	case "on", "power-on", "power_on":
		target = "power on"
	case "off", "power-off", "power_off", "force-off", "force_off":
		target = "power off"
	case "reboot", "restart", "force-restart", "force_restart", "power-cycle", "power_cycle":
		target = "power cycle"
	default:
		return "", fmt.Errorf("Unsupported Ironic power action %q. Use on, off, or reboot", action)
	}
	client, err := newIronicClient()
	if err != nil {
		return "", err
	}
	node, err := client.findNode(hostName, bmcAddress)
	if err != nil {
		return "", err
	}
	uuidValue, _ := node["uuid"].(string)
	if uuidValue == "" {
		return "", fmt.Errorf("Ironic node for '%s' has no uuid", hostName)
	}
	if _, _, err := client.request(http.MethodPost, "/nodes/"+url.PathEscape(uuidValue)+"/states/power", map[string]interface{}{"target": target}); err != nil {
		return "", fmt.Errorf("Ironic power transition failed: %w", err)
	}
	return fmt.Sprintf("Ironic node %s (%s) accepted power target %q", uuidValue, hostName, target), nil
}

// ironicNodeSummary returns the minimal live node state used when direct
// Redfish telemetry is not available on the Ironic-managed deployment.
func ironicNodeSummary(hostName, bmcAddress string) (map[string]interface{}, error) {
	client, err := newIronicClient()
	if err != nil {
		return nil, err
	}
	node, err := client.findNode(hostName, bmcAddress)
	if err != nil {
		return nil, err
	}
	return map[string]interface{}{
		"mode":            "ironic",
		"host_name":       hostName,
		"uuid":            node["uuid"],
		"power_state":     node["power_state"],
		"provision_state": node["provision_state"],
		"maintenance":     node["maintenance"],
		"last_error":      node["last_error"],
		"console_enabled": node["console_enabled"],
		"driver":          node["driver"],
		"properties":      node["properties"],
	}, nil
}

func mapIronicPowerState(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "power on", "on":
		return "ON"
	case "power off", "off":
		return "OFF"
	case "rebooting", "powering on", "powering off":
		return "REBOOTING"
	default:
		return "UNKNOWN"
	}
}

func mapIronicProvisionState(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "active":
		return "ActiveInCluster"
	case "deploying", "deploy wait", "deploying to disk":
		return "Provisioning"
	case "error", "deploy failed", "clean failed":
		return "Error"
	default:
		return "Available"
	}
}

func ironicConsole(hostName, bmcAddress string, enabled *bool) (map[string]interface{}, error) {
	client, err := newIronicClient()
	if err != nil {
		return nil, err
	}
	node, err := client.findNode(hostName, bmcAddress)
	if err != nil {
		return nil, err
	}
	uuidValue, _ := node["uuid"].(string)
	if uuidValue == "" {
		return nil, fmt.Errorf("Ironic node for '%s' has no uuid", hostName)
	}
	path := "/nodes/" + url.PathEscape(uuidValue) + "/console"
	if enabled != nil {
		if _, _, err := client.request(http.MethodPut, path, map[string]interface{}{"enabled": *enabled}); err != nil {
			return nil, fmt.Errorf("Ironic console transition failed: %w", err)
		}
	}
	_, payload, err := client.request(http.MethodGet, path, nil)
	if err != nil {
		return nil, fmt.Errorf("Ironic console state query failed: %w", err)
	}
	payload["uuid"] = uuidValue
	payload["node_name"] = hostName
	return payload, nil
}
