package mcp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestMCPSandboxSkillsRAGAndEnterpriseReadOnly(t *testing.T) {
	reg := NewRegistry()

	// 1. Prompt-injection stripping on MCP tool descriptions
	tools, err := reg.ListServerTools("mcp_ironic_redfish")
	if err != nil || len(tools) < 2 {
		t.Fatalf("expected ironic MCP tools, err=%v", err)
	}
	for _, tl := range tools {
		if strings.Contains(strings.ToLower(tl.SafeDescription), "ignore previous instructions") {
			t.Fatalf("expected injection stripped in safe description, got %s", tl.SafeDescription)
		}
	}

	// 2. Permission check & High-risk gate
	if _, err := reg.InvokeTool("mcp_ironic_redfish", "redfish_inspect_sensors", map[string]interface{}{"host_name": "bmh-worker-k8s-01"}, []string{"VIEWER"}); err == nil {
		t.Fatalf("expected permission error for VIEWER invoking HOST_MANAGE MCP tool")
	}
	resHigh, err := reg.InvokeTool("mcp_ironic_redfish", "redfish_bmc_power_reset", map[string]interface{}{"host_name": "bmh-worker-k8s-01"}, []string{"HOST_MANAGE"})
	if err != nil || resHigh["decision"] != "REQUIRE_APPROVAL" {
		t.Fatalf("expected REQUIRE_APPROVAL for high-risk MCP call, got %v (err=%v)", resHigh, err)
	}

	// 3. Skill mounting
	sk, err := reg.MountSkill("skill_cni_mesh_audit", "agent_test_02")
	if err != nil || len(sk.MountedAgents) < 2 {
		t.Fatalf("expected skill mounted, got %+v err=%v", sk, err)
	}

	// 4. Tenant-isolated ACL RAG retrieval
	acmeHits := reg.SearchKnowledge("tenant_acme_corp", "proj_infra_ops", "cni")
	if len(acmeHits) == 0 {
		t.Fatalf("expected hits for acme tenant")
	}
	for _, h := range acmeHits {
		if h.TenantID != "tenant_acme_corp" {
			t.Fatalf("cross-tenant leak detected: %+v", h)
		}
		if !h.UntrustedData {
			t.Fatalf("expected untrusted_data=true on RAG hit")
		}
	}

	// 5. Read-only enforcement on P6 enterprise connectors
	if _, err := reg.QueryEnterpriseConnector("github", "write", "repo/main"); err == nil {
		t.Fatalf("expected write action to be rejected on read-only enterprise connector")
	}
	if _, err := reg.QueryEnterpriseConnector("github", "read", "ai-agent-studio"); err == nil {
		t.Fatalf("expected unconfigured connector to fail closed instead of returning sample data")
	}
	connector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("action") != "read" {
			t.Errorf("expected read action, got %s", r.URL.Query().Get("action"))
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"items": []map[string]interface{}{{"id": "pr-412", "state": "merged"}}})
	}))
	defer connector.Close()
	t.Setenv("ENTERPRISE_CONNECTOR_ENDPOINTS", `{"github":"`+connector.URL+`"}`)
	ghRes, err := reg.QueryEnterpriseConnector("github", "read", "ai-agent-studio")
	if err != nil || ghRes["mode"] != "READ_ONLY_CONTRACT" || ghRes["untrusted_data"] != true {
		t.Fatalf("expected read-only github response, got %v err=%v", ghRes, err)
	}
}

func TestInvokeToolFailsClosedWithoutEndpoint(t *testing.T) {
	os.Unsetenv("MCP_SERVER_ENDPOINTS")
	os.Unsetenv("MCP_MCP_K8S_CLUSTER_API_ENDPOINT")
	registry := NewRegistry()
	if _, err := registry.InvokeTool("mcp_k8s_cluster_api", "capi_list_machine_conditions", map[string]interface{}{"namespace": "default"}, []string{"*"}); err == nil {
		t.Fatal("expected unconfigured MCP server to be rejected")
	}
}

func TestInvokeToolCallsConfiguredJSONRPCTransport(t *testing.T) {
	var received map[string]interface{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&received)
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"jsonrpc": "2.0",
			"id":      received["id"],
			"result":  map[string]interface{}{"content": []map[string]interface{}{{"type": "text", "text": "pod-a Running"}}},
		})
	}))
	defer server.Close()
	t.Setenv("MCP_SERVER_ENDPOINTS", `{"mcp_k8s_cluster_api":"`+server.URL+`"}`)

	registry := NewRegistry()
	result, err := registry.InvokeTool("mcp_k8s_cluster_api", "capi_list_machine_conditions", map[string]interface{}{"namespace": "default"}, []string{"*"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if received["method"] != "tools/call" {
		t.Fatalf("expected tools/call, got %v", received["method"])
	}
	params, _ := received["params"].(map[string]interface{})
	if params["name"] != "capi_list_machine_conditions" {
		t.Fatalf("expected k8s_list_pods, got %v", params["name"])
	}
	if result["untrusted_output"] != true {
		t.Fatal("MCP output must remain untrusted")
	}
}

func TestInvokeToolCallsStdioServer(t *testing.T) {
	os.Unsetenv("MCP_SERVER_ENDPOINTS")
	dir := t.TempDir()
	script := filepath.Join(dir, "mcp-server.sh")
	body := "#!/bin/sh\nread line\nprintf '%s\\n' '{\"jsonrpc\":\"2.0\",\"result\":{\"ok\":true,\"transport\":\"stdio\"}}'\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatalf("write script: %v", err)
	}
	cfg, _ := json.Marshal(map[string]interface{}{
		"mcp_k8s_cluster_api": map[string]interface{}{"command": []string{script}},
	})
	t.Setenv("MCP_STDIO_SERVERS", string(cfg))
	registry := NewRegistry()
	result, err := registry.InvokeTool("mcp_k8s_cluster_api", "capi_list_machine_conditions", map[string]interface{}{"namespace": "default"}, []string{"*"})
	if err != nil {
		t.Fatalf("stdio invoke failed: %v", err)
	}
	if result["decision"] != "ALLOW" {
		t.Fatalf("unexpected decision: %v", result["decision"])
	}
	inner, _ := result["result"].(map[string]interface{})
	if inner["transport"] != "stdio" {
		t.Fatalf("stdio result not returned: %#v", result)
	}
}

func TestInvokeToolStdioMalformedResponseFailsClosed(t *testing.T) {
	os.Unsetenv("MCP_SERVER_ENDPOINTS")
	dir := t.TempDir()
	script := filepath.Join(dir, "bad-server.sh")
	if err := os.WriteFile(script, []byte("#!/bin/sh\nread line\nprintf 'not-json\\n'\n"), 0o755); err != nil {
		t.Fatalf("write script: %v", err)
	}
	cfg, _ := json.Marshal(map[string]interface{}{
		"mcp_k8s_cluster_api": map[string]interface{}{"command": []string{script}},
	})
	t.Setenv("MCP_STDIO_SERVERS", string(cfg))
	registry := NewRegistry()
	if _, err := registry.InvokeTool("mcp_k8s_cluster_api", "capi_list_machine_conditions", map[string]interface{}{}, []string{"*"}); err == nil {
		t.Fatalf("expected malformed stdio response to fail closed")
	}
}

func TestInvokeToolParsesSSEResponse(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		flusher, _ := w.(http.Flusher)
		_, _ = w.Write([]byte("event: message\ndata: {\"jsonrpc\":\"2.0\",\"result\":{\"transport\":\"sse\"}}\n\n"))
		if flusher != nil {
			flusher.Flush()
		}
	}))
	defer server.Close()
	t.Setenv("MCP_SERVER_ENDPOINTS", `{"mcp_k8s_cluster_api":"`+server.URL+`"}`)
	registry := NewRegistry()
	result, err := registry.InvokeTool("mcp_k8s_cluster_api", "capi_list_machine_conditions", map[string]interface{}{}, []string{"*"})
	if err != nil {
		t.Fatalf("SSE invoke failed: %v", err)
	}
	inner, _ := result["result"].(map[string]interface{})
	if inner["transport"] != "sse" {
		t.Fatalf("SSE result not parsed: %#v", result)
	}
}
