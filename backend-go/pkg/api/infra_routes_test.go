package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestMetal3InfraParitySurface(t *testing.T) {
	srv := newTestServer()
	admin := "usr_elena_admin"

	// OS image catalog create + list
	rr := doJSONReq(srv, "POST", "/api/v1/metal3/os-images", admin, map[string]interface{}{
		"name": "eph-live-os", "image_url": "https://mirror.example/eph.iso", "version": "v2.4.0", "profile": "eph-node",
	})
	if rr.Code != http.StatusCreated {
		t.Fatalf("create os image: %d %s", rr.Code, rr.Body.String())
	}
	var created struct {
		Data map[string]interface{} `json:"data"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &created)
	osID, _ := created.Data["id"].(string)
	if osID == "" {
		t.Fatal("os image id missing")
	}
	rr = doJSONReq(srv, "GET", "/api/v1/metal3/os-images", admin, nil)
	if rr.Code != http.StatusOK || !strings.Contains(rr.Body.String(), "eph-live-os") {
		t.Fatalf("list os images: %d %s", rr.Code, rr.Body.String())
	}

	// Node bundle registration
	rr = doJSONReq(srv, "POST", "/api/v1/metal3/node-bundles/register", admin, map[string]interface{}{
		"name": "target-agent-bundle", "digest": "sha256:abc123", "version": "v1.2.0",
	})
	if rr.Code != http.StatusCreated || !strings.Contains(rr.Body.String(), "target-agent-bundle") {
		t.Fatalf("register node bundle: %d %s", rr.Code, rr.Body.String())
	}

	// Agent node enrollment + command approval gate
	rr = doJSONReq(srv, "POST", "/api/v1/metal3/agent-nodes", admin, map[string]interface{}{
		"name": "target-agent-01", "node_type": "target-agent", "last_seen_ip": "10.0.0.21",
	})
	var node struct {
		Data map[string]interface{} `json:"data"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &node)
	nodeID, _ := node.Data["id"].(string)
	rr = doJSONReq(srv, "POST", "/api/v1/metal3/agent-nodes/"+nodeID+"/commands", admin, map[string]interface{}{
		"command_type": "target.os_image.build", "payload": map[string]interface{}{"profile": "target-node"},
	})
	var cmd struct {
		Data map[string]interface{} `json:"data"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &cmd)
	cmdID, _ := cmd.Data["id"].(string)
	rr = doJSONReq(srv, "POST", "/api/v1/metal3/agent-commands/"+cmdID+"/approve", admin, nil)
	if rr.Code != http.StatusOK || !strings.Contains(rr.Body.String(), "APPROVED") {
		t.Fatalf("approve command: %d %s", rr.Code, rr.Body.String())
	}

	// Infrastructure LLD import
	rr = doJSONReq(srv, "POST", "/api/v1/metal3/infrastructure-networks/lld", admin, map[string]interface{}{
		"networks": []map[string]interface{}{{"name": "storage-plane", "cidr": "10.20.0.0/24", "vlan": 120}},
	})
	if rr.Code != http.StatusCreated || !strings.Contains(rr.Body.String(), "storage-plane") {
		t.Fatalf("lld import: %d %s", rr.Code, rr.Body.String())
	}

	// Registry image scan/sign/promote lifecycle
	rr = doJSONReq(srv, "POST", "/api/v1/metal3/registry/images", admin, map[string]interface{}{
		"repository": "metal3/ironic", "tag": "v1.8.0", "digest": "sha256:def456",
	})
	var img struct {
		Data map[string]interface{} `json:"data"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &img)
	imgID, _ := img.Data["id"].(string)
	for _, action := range []string{"scan", "sign", "promote"} {
		rr = doJSONReq(srv, "POST", "/api/v1/metal3/registry/images/"+imgID+"/"+action, admin, nil)
		if rr.Code != http.StatusOK {
			t.Fatalf("registry %s: %d %s", action, rr.Code, rr.Body.String())
		}
	}
	rr = doJSONReq(srv, "GET", "/api/v1/metal3/registry/summary", admin, nil)
	if !strings.Contains(rr.Body.String(), "\"promoted\":1") || !strings.Contains(rr.Body.String(), "\"scanned_clean\":1") {
		t.Fatalf("registry summary: %s", rr.Body.String())
	}

	// Cluster deployment lifecycle
	rr = doJSONReq(srv, "POST", "/api/v1/metal3/cluster-deployments", admin, map[string]interface{}{
		"name": "cluster-parity-01", "os_image_id": osID,
	})
	var dep struct {
		Data map[string]interface{} `json:"data"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &dep)
	depID, _ := dep.Data["id"].(string)
	for _, path := range []string{
		"/api/v1/metal3/cluster-deployments/" + depID + "/bmh-inventory/sync",
		"/api/v1/metal3/cluster-deployments/" + depID + "/preflight/eph/sync",
		"/api/v1/metal3/cluster-deployments/" + depID + "/network/evidence/verify",
		"/api/v1/metal3/cluster-deployments/" + depID + "/etcd-backup/run",
	} {
		rr = doJSONReq(srv, "POST", path, admin, nil)
		if rr.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", path, rr.Code, rr.Body.String())
		}
	}

	// Fleet machine inventory + power contract
	rr = doJSONReq(srv, "GET", "/api/v1/metal3/fleet/machines/bmh-inventory", admin, nil)
	if rr.Code != http.StatusOK || !strings.Contains(rr.Body.String(), "inventory") {
		t.Fatalf("bmh inventory: %d %s", rr.Code, rr.Body.String())
	}
	rr = doJSONReq(srv, "POST", "/api/v1/metal3/fleet/network/collect", admin, map[string]interface{}{})
	if rr.Code != http.StatusOK || !strings.Contains(rr.Body.String(), "collection") {
		t.Fatalf("network collect: %d %s", rr.Code, rr.Body.String())
	}
}
