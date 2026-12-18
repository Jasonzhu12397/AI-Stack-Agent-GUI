package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func fabricRoutingPayload(underlay string) map[string]interface{} {
	return map[string]interface{}{
		"fabric_topology": map[string]interface{}{
			"enabled":       true,
			"underlay_cidr": underlay,
			"loopback_cidr": "10.255.0.0/16",
			"ibgp_mode":     "spine_route_reflector",
			"devices": []map[string]interface{}{
				{"id": "spine-1", "role": "spine", "loopback": "10.255.0.1/32"},
				{"id": "leaf-1", "role": "leaf", "loopback": "10.255.0.11/32"},
			},
			"links": []map[string]interface{}{
				{
					"id":   "spine-1-leaf-1",
					"cidr": "10.254.0.0/31",
					"endpoints": []map[string]interface{}{
						{"device_id": "spine-1", "ip": "10.254.0.0", "interface": "eth1"},
						{"device_id": "leaf-1", "ip": "10.254.0.1", "interface": "eth1"},
					},
				},
			},
		},
		"calico_bgp": map[string]interface{}{
			"local_asn":           64512,
			"mode":                "route_reflector",
			"expected_node_names": []string{"cp-1", "worker-1"},
			"nodes": []map[string]interface{}{
				{"name": "cp-1", "role": "control_plane", "router_id": "10.0.14.11", "transport_ip": "10.0.14.11"},
				{"name": "worker-1", "role": "worker", "router_id": "10.0.14.21", "transport_ip": "10.0.14.21"},
			},
			"route_reflectors": []string{"cp-1"},
		},
	}
}

func TestFabricRoutingValidationIsAdminOnlyAndReserved(t *testing.T) {
	srv := newTestServer()
	rr := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/routing/validate", "usr_elena_admin",
		fabricRoutingPayload("10.254.0.0/16"))
	if rr.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d body=%s", rr.Code, rr.Body.String())
	}
	var okBody struct {
		Success bool                   `json:"success"`
		Data    map[string]interface{} `json:"data"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &okBody); err != nil {
		t.Fatalf("decode: %v", err)
	}
	topology := okBody.Data["fabric_topology"].(map[string]interface{})
	reflectors := topology["route_reflectors"].([]interface{})
	if len(reflectors) != 1 || reflectors[0] != "spine-1" {
		t.Fatalf("expected spine-1 as the only reflector, got %v", reflectors)
	}

	rrBad := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/routing/validate", "usr_elena_admin",
		fabricRoutingPayload("10.250.0.0/16"))
	if rrBad.Code != http.StatusBadRequest ||
		!strings.Contains(rrBad.Body.String(), "NETWORK_FABRIC_UNDERLAY_CIDR_RESERVED") {
		t.Fatalf("expected reserved-range rejection, got %d body=%s", rrBad.Code, rrBad.Body.String())
	}

	rrDenied := doJSONReq(srv, "POST", "/api/v1/metal3/fabric/routing/validate", "usr_alex_dev",
		fabricRoutingPayload("10.254.0.0/16"))
	if rrDenied.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for APP_DEVELOPER, got %d body=%s", rrDenied.Code, rrDenied.Body.String())
	}
}
