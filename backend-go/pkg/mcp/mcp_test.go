package mcp

import (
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
	ghRes, err := reg.QueryEnterpriseConnector("github", "read", "ai-agent-studio")
	if err != nil || ghRes["mode"] != "READ_ONLY_CONTRACT" {
		t.Fatalf("expected read-only github response, got %v err=%v", ghRes, err)
	}
}
