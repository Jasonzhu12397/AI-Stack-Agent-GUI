package api

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/fabriccfg"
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

func TestFabricDesiredConfigsArePersistedAsSourceOfTruth(t *testing.T) {
	srv := newTestServer()
	rr := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/desired-configs", "usr_elena_admin", map[string]interface{}{
		"device_id": "leaf-1",
		"host":      "10.0.0.11",
		"vendor":    "arista",
		"config":    "hostname leaf-1\nrouter bgp 65001\n",
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("save desired config failed: %d %s", rr.Code, rr.Body.String())
	}
	list := doJSONReq(srv, "GET", "/api/v1/metal3/fabric/desired-configs", "usr_elena_admin", nil)
	if list.Code != http.StatusOK || !strings.Contains(list.Body.String(), "leaf-1") {
		t.Fatalf("desired config was not listed: %d %s", list.Code, list.Body.String())
	}
}

func TestLeaseHeartbeatCancelsAfterLeaseLoss(t *testing.T) {
	t.Setenv("FABRIC_DATABASE_URL", "")
	t.Setenv("DATABASE_URL", "")
	store, err := fabriccfg.NewStore(filepath.Join(t.TempDir(), "desired.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	lease, ok, err := store.AcquireLease("leaf-heartbeat", 90*time.Millisecond)
	if err != nil || !ok {
		t.Fatalf("acquire: ok=%v err=%v", ok, err)
	}
	leaseCtx, stop := startLeaseHeartbeat(context.Background(), store, "leaf-heartbeat", lease, 90*time.Millisecond)
	defer stop()
	if err := store.ReleaseLease("leaf-heartbeat", lease); err != nil {
		t.Fatal(err)
	}
	select {
	case <-leaseCtx.Done():
	case <-time.After(300 * time.Millisecond):
		t.Fatal("heartbeat did not cancel the operation after losing its lease")
	}
}

func TestFabricL2RenderAndDryRunApplyPersistsMergedDesired(t *testing.T) {
	srv := newTestServer()
	body := map[string]interface{}{
		"vlans": []map[string]interface{}{
			{"id": 100, "name": "pxe", "vni": 10100, "flood_vteps": []string{"10.255.0.2", "10.255.0.3"}},
			{"id": 200, "name": "workload", "vni": 10200, "flood_vteps": []string{"10.255.0.2", "10.255.0.3"}},
		},
		"devices": []map[string]interface{}{
			{"id": "leaf-1", "role": "leaf", "loopback_ip": "10.255.0.2", "host": "127.0.0.1", "vendor": "arista", "ports": []map[string]interface{}{
				{"name": "Ethernet1", "mode": "access", "vlan": 100},
				{"name": "Ethernet2", "mode": "trunk", "vlans": []int{100, 200}},
			}},
		},
		"dry_run": true,
	}
	rr := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/l2/apply", "usr_elena_admin", body)
	if rr.Code != http.StatusOK {
		t.Fatalf("l2 apply status=%d body=%s", rr.Code, rr.Body.String())
	}
	var payload struct {
		Data struct {
			Configs map[string]string `json:"configs"`
			VLANS   []int             `json:"vlans"`
		} `json:"data"`
		Failed int `json:"failed"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Failed != 0 {
		t.Fatalf("dry-run reported %d failures: %s", payload.Failed, rr.Body.String())
	}
	if !strings.Contains(payload.Data.Configs["leaf-1"], "switchport trunk allowed vlan 100,200") {
		t.Fatalf("missing trunk config: %s", payload.Data.Configs["leaf-1"])
	}
	records, err := srv.FabricConfigs.List()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, record := range records {
		if record.DeviceID == "leaf-1" && strings.Contains(record.Config, "! nova:l2 begin") && strings.Contains(record.Config, "vxlan vlan 100 vni 10100") {
			found = true
		}
	}
	if !found {
		t.Fatalf("L2 desired state was not persisted for leaf-1: %+v", records)
	}
}

func TestFabricOnboardOnlyRendersL3ForBorderLeaf(t *testing.T) {
	srv := newTestServer()
	rr := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/ibgp/onboard", "usr_elena_admin", map[string]interface{}{
		"fabric_asn": 65000,
		"devices": []map[string]string{
			{"id": "spine-1", "role": "spine"},
			{"id": "leaf-1", "role": "leaf"},
			{"id": "border-1", "role": "border_leaf"},
		},
	})
	if rr.Code != http.StatusOK {
		t.Fatalf("onboard status=%d body=%s", rr.Code, rr.Body.String())
	}
	var payload struct {
		Data struct {
			Configs map[string]string `json:"configs"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if _, ok := payload.Data.Configs["spine-1"]; ok {
		t.Fatal("spine must not receive a BGP config")
	}
	if _, ok := payload.Data.Configs["leaf-1"]; ok {
		t.Fatal("leaf must not receive a BGP config")
	}
	if !strings.Contains(payload.Data.Configs["border-1"], "router bgp 65000") {
		t.Fatal("border leaf must receive BGP")
	}
}

func TestFabricL2RenderDomesticVendors(t *testing.T) {
	srv := newTestServer()
	body := map[string]interface{}{
		"vlans": []map[string]interface{}{{"id": 100, "name": "pxe"}},
		"devices": []map[string]interface{}{
			{"id": "hw-leaf", "vendor": "huawei", "ports": []map[string]interface{}{
				{"name": "Ethernet1", "mode": "access", "vlan": 100},
				{"name": "Ethernet2", "mode": "trunk", "vlans": []int{100}},
			}},
			{"id": "h3c-spine", "vendor": "h3c", "ports": []map[string]interface{}{
				{"name": "Ethernet1", "mode": "trunk", "vlans": []int{100}},
			}},
			{"id": "zte-leaf", "vendor": "zte", "ports": []map[string]interface{}{
				{"name": "Ethernet1", "mode": "access", "vlan": 100},
			}},
		},
	}
	rr := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/l2/render", "usr_elena_admin", body)
	if rr.Code != http.StatusOK {
		t.Fatalf("render status=%d body=%s", rr.Code, rr.Body.String())
	}
	var payload struct {
		Data struct {
			Configs map[string]string `json:"configs"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(payload.Data.Configs["hw-leaf"], "port link-type access") ||
		!strings.Contains(payload.Data.Configs["hw-leaf"], "port trunk allow-pass vlan 100") {
		t.Fatalf("huawei config invalid: %s", payload.Data.Configs["hw-leaf"])
	}
	if !strings.Contains(payload.Data.Configs["h3c-spine"], "port trunk permit vlan 100") {
		t.Fatalf("h3c config invalid: %s", payload.Data.Configs["h3c-spine"])
	}
	if !strings.Contains(payload.Data.Configs["zte-leaf"], "switchport access vlan 100") {
		t.Fatalf("zte config invalid: %s", payload.Data.Configs["zte-leaf"])
	}
}
