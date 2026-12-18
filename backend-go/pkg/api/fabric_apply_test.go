package api

import (
	"net/http"
	"strings"
	"testing"
)

func TestFabricApplyDryRunRendersPerSwitchScripts(t *testing.T) {
	srv := newTestServer()
	rr := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/ibgp/apply", "usr_elena_admin", map[string]interface{}{
		"dry_run": true,
		"configs": map[string]string{
			"spine-1": "hostname spine-1\nrouter bgp 65001\n",
			"leaf-1":  "hostname leaf-1\nrouter bgp 65001\n",
		},
		"devices": []map[string]interface{}{
			{"id": "spine-1", "vendor": "arista"},
			{"id": "leaf-1", "vendor": "arista"},
		},
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("expected dry-run 200, got %d body=%s", rr.Code, rr.Body.String())
	}
	if !strings.Contains(rr.Body.String(), "DRY_RUN") || !strings.Contains(rr.Body.String(), "configure terminal") {
		t.Fatalf("dry-run did not render switch scripts: %s", rr.Body.String())
	}
}

func TestFabricApplyFailsClosedWhenCredentialsAreAbsent(t *testing.T) {
	srv := newTestServer()
	rr := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/ibgp/apply", "usr_elena_admin", map[string]interface{}{
		"configs": map[string]string{"spine-1": "hostname spine-1\n"},
		"devices": []map[string]interface{}{{"id": "spine-1", "host": "127.0.0.1", "vendor": "arista"}},
	})
	if rr.Code != http.StatusBadGateway {
		t.Fatalf("expected fail-closed 502, got %d body=%s", rr.Code, rr.Body.String())
	}
	if !strings.Contains(rr.Body.String(), "FAILED") {
		t.Fatalf("failure result missing: %s", rr.Body.String())
	}
}
