package metal3

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// Ironic provisioning is asynchronous. A POST to /states/<verb> only accepts the
// transition; the conductor then drives the node through several intermediate
// states. Deployment steps must wait for the externally visible state before they
// can be considered complete.

func ironicPollInterval() time.Duration {
	if raw := strings.TrimSpace(os.Getenv("METAL3_IRONIC_POLL_INTERVAL_MS")); raw != "" {
		if ms, err := strconv.Atoi(raw); err == nil && ms > 0 {
			return time.Duration(ms) * time.Millisecond
		}
	}
	return 5 * time.Second
}

func ironicStateTimeout(kind string) time.Duration {
	envKey := "METAL3_IRONIC_PROVISION_TIMEOUT_SEC"
	fallback := 45 * time.Minute
	if kind == "inspect" {
		envKey = "METAL3_IRONIC_INSPECT_TIMEOUT_SEC"
		fallback = 10 * time.Minute
	}
	if raw := strings.TrimSpace(os.Getenv(envKey)); raw != "" {
		if sec, err := strconv.Atoi(raw); err == nil && sec > 0 {
			return time.Duration(sec) * time.Second
		}
	}
	return fallback
}

func ironicLastError(node map[string]interface{}) string {
	if node == nil {
		return ""
	}
	if raw, ok := node["last_error"]; ok && raw != nil {
		return strings.TrimSpace(fmt.Sprint(raw))
	}
	return ""
}

func ironicNodeByUUID(client *ironicClient, uuid string) (map[string]interface{}, error) {
	_, node, err := client.request(http.MethodGet, "/nodes/"+url.PathEscape(uuid), nil)
	if err != nil {
		return nil, err
	}
	if node == nil {
		return nil, fmt.Errorf("Ironic returned an empty node for %s", uuid)
	}
	state, _ := node["provision_state"].(string)
	if state == "" {
		return nil, fmt.Errorf("Ironic node %s has no provision_state", uuid)
	}
	return node, nil
}

func waitIronicProvisionState(client *ironicClient, uuid string, desired []string, timeout time.Duration) (map[string]interface{}, error) {
	deadline := time.Now().Add(timeout)
	targets := make(map[string]bool, len(desired))
	for _, item := range desired {
		targets[strings.ToLower(strings.TrimSpace(item))] = true
	}
	lastState := ""
	for {
		node, err := ironicNodeByUUID(client, uuid)
		if err != nil {
			return nil, err
		}
		state := strings.ToLower(strings.TrimSpace(fmt.Sprint(node["provision_state"])))
		lastState = state
		if targets[state] {
			return node, nil
		}
		switch state {
		case "inspect failed", "deploy failed", "clean failed", "error", "deleting":
			return nil, fmt.Errorf("Ironic node %s entered terminal state %s: %s", uuid, state, ironicLastError(node))
		}
		if time.Now().After(deadline) {
			return nil, fmt.Errorf("timed out after %s waiting for Ironic node %s to reach %s (last state %s)", timeout, uuid, strings.Join(desired, "/"), lastState)
		}
		time.Sleep(ironicPollInterval())
	}
}

func ironicNodeUUID(node map[string]interface{}) (string, error) {
	uuid, _ := node["uuid"].(string)
	if strings.TrimSpace(uuid) == "" {
		return "", fmt.Errorf("Ironic node has no uuid")
	}
	return uuid, nil
}

func ironicInventorySummary(node map[string]interface{}) map[string]interface{} {
	out := map[string]interface{}{}
	props, _ := node["properties"].(map[string]interface{})
	for _, key := range []string{"cpus", "cpu_arch", "memory_mb", "local_gb", "root_device"} {
		if value, ok := props[key]; ok && value != nil {
			out[key] = value
		}
	}
	if state, ok := node["provision_state"]; ok {
		out["provision_state"] = state
	}
	if state, ok := node["power_state"]; ok {
		out["power_state"] = state
	}
	if value, ok := node["uuid"]; ok {
		out["uuid"] = value
	}
	return out
}

func numericInt(value interface{}) int {
	switch v := value.(type) {
	case int:
		return v
	case int64:
		return int(v)
	case float64:
		return int(v)
	case json.Number:
		i, _ := v.Int64()
		return int(i)
	case string:
		i, _ := strconv.Atoi(strings.TrimSpace(v))
		return i
	default:
		return 0
	}
}
