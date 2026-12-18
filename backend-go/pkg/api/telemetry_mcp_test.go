package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/connectors"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/metal3"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/store"
)

func TestTelemetryCollectorMetricsAndMCPHTTP(t *testing.T) {
	srv := NewServer(store.NewStore(), metal3.NewEngine(), connectors.NewRegistry())

	// 1. /api/v1/metrics embeds real-time cluster_health + forecast
	rrMetrics := doJSONReq(srv, "GET", "/api/v1/metrics?horizon=8", "usr_alex_dev", nil)
	if rrMetrics.Code != http.StatusOK {
		t.Fatalf("expected 200 for /metrics, got %d: %s", rrMetrics.Code, rrMetrics.Body.String())
	}
	var metricsResp map[string]interface{}
	if err := json.Unmarshal(rrMetrics.Body.Bytes(), &metricsResp); err != nil {
		t.Fatalf("unmarshal metrics failed: %v", err)
	}
	data := metricsResp["data"].(map[string]interface{})
	ch, ok := data["cluster_health"].(map[string]interface{})
	if !ok {
		t.Fatalf("expected cluster_health in /api/v1/metrics payload")
	}
	forecast := ch["forecast"].(map[string]interface{})
	if int(forecast["horizon_hours"].(float64)) != 8 {
		t.Fatalf("expected horizon_hours=8, got %v", forecast["horizon_hours"])
	}

	// 2. Zero-trust RBAC on POST /api/v1/telemetry/collect
	rrCollectDenied := doJSONReq(srv, "POST", "/api/v1/telemetry/collect", "usr_bob_viewer", nil)
	if rrCollectDenied.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer calling /telemetry/collect, got %d", rrCollectDenied.Code)
	}
	rrCollectOK := doJSONReq(srv, "POST", "/api/v1/telemetry/collect", "usr_elena_admin", nil)
	if rrCollectOK.Code != http.StatusOK {
		t.Fatalf("expected 200 for admin calling /telemetry/collect, got %d", rrCollectOK.Code)
	}

	// 3. MCP tool discovery & invocation + tenant-isolated RAG search
	rrTools := doJSONReq(srv, "GET", "/api/v1/mcp/servers/mcp_ironic_redfish/tools", "usr_alex_dev", nil)
	if rrTools.Code != http.StatusOK {
		t.Fatalf("expected 200 for MCP tools, got %d", rrTools.Code)
	}
	rrInvoke := doJSONReq(srv, "POST", "/api/v1/mcp/servers/mcp_ironic_redfish/invoke", "usr_elena_admin", map[string]interface{}{
		"tool_name": "redfish_inspect_sensors",
		"args":      map[string]interface{}{"host_name": "bmh-worker-k8s-01"},
	})
	if rrInvoke.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 fail-closed for unconfigured MCP transport, got %d: %s", rrInvoke.Code, rrInvoke.Body.String())
	}
	if !strings.Contains(rrInvoke.Body.String(), "MCP_SERVER_NOT_CONNECTED") {
		t.Fatalf("expected explicit MCP_SERVER_NOT_CONNECTED, got %s", rrInvoke.Body.String())
	}

	rrRAG := doJSONReq(srv, "POST", "/api/v1/knowledge/search", "usr_alex_dev", map[string]interface{}{
		"query": "sriov calico",
	})
	if rrRAG.Code != http.StatusOK {
		t.Fatalf("expected 200 for RAG search, got %d: %s", rrRAG.Code, rrRAG.Body.String())
	}
}
