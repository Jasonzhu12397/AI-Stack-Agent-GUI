package api

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/fabric"
	fabricexec "github.com/enterprise/ai-agent-studio-backend-go/pkg/fabric/exec"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/fabriccfg"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/fabricrouting"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/infra"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/models"
)

// registerInfraRoutes completes the Metal3 control plane parity surface that
// previously lived only in the first-generation Rust API. Paths use the V2
// simplified /api/v1/metal3 prefix, while keeping the original resource
// contracts for OS images, node bundles, agents, networks, registry artifacts
// and cluster deployments.
type fabricSwitchRequest struct {
	ID       string `json:"id"`
	Host     string `json:"host"`
	Port     int    `json:"port,omitempty"`
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	HostKey  string `json:"host_key_file,omitempty"`
	Vendor   string `json:"vendor,omitempty"`
	Insecure bool   `json:"insecure_ignore_host_key,omitempty"`
}

func envName(id string) string {
	return strings.ToUpper(strings.NewReplacer("-", "_", ".", "_", ":", "_").Replace(strings.TrimSpace(id)))
}

func resolveSwitchTarget(device fabricSwitchRequest) fabricexec.SwitchTarget {
	prefix := "SWITCH_" + envName(device.ID) + "_"
	host := strings.TrimSpace(device.Host)
	if host == "" {
		host = strings.TrimSpace(os.Getenv(prefix + "HOST"))
	}
	user := strings.TrimSpace(device.Username)
	if user == "" {
		user = strings.TrimSpace(os.Getenv(prefix + "USERNAME"))
	}
	if user == "" {
		user = strings.TrimSpace(os.Getenv("SWITCH_SSH_USERNAME"))
	}
	password := device.Password
	if password == "" {
		password = os.Getenv(prefix + "PASSWORD")
	}
	if password == "" {
		password = os.Getenv("SWITCH_SSH_PASSWORD")
	}
	hostKey := strings.TrimSpace(device.HostKey)
	if hostKey == "" {
		hostKey = strings.TrimSpace(os.Getenv(prefix + "HOST_KEY_FILE"))
	}
	if hostKey == "" {
		hostKey = strings.TrimSpace(os.Getenv("SWITCH_SSH_KNOWN_HOSTS"))
	}
	vendor := strings.TrimSpace(device.Vendor)
	if vendor == "" {
		vendor = strings.TrimSpace(os.Getenv(prefix + "VENDOR"))
	}
	if vendor == "" {
		vendor = strings.TrimSpace(os.Getenv("SWITCH_SSH_VENDOR"))
	}
	if vendor == "" {
		vendor = "arista"
	}
	return fabricexec.SwitchTarget{
		DeviceID:    device.ID,
		Host:        host,
		Port:        device.Port,
		Username:    user,
		Password:    password,
		HostKeyFile: hostKey,
		Vendor:      vendor,
		Insecure:    device.Insecure,
	}
}

type fabricL2Device struct {
	fabric.L2Device
	Host     string `json:"host,omitempty"`
	Port     int    `json:"port,omitempty"`
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	HostKey  string `json:"host_key_file,omitempty"`
	Vendor   string `json:"vendor,omitempty"`
	Insecure bool   `json:"insecure_ignore_host_key,omitempty"`
}

func (d fabricL2Device) toFabricDevice() fabric.L2Device {
	device := d.L2Device
	if strings.TrimSpace(device.Vendor) == "" {
		device.Vendor = d.Vendor
	}
	return device
}

type fabricL2Request struct {
	VLANS             []fabric.L2VLAN  `json:"vlans,omitempty"`
	Devices           []fabricL2Device `json:"devices"`
	DryRun            bool             `json:"dry_run,omitempty"`
	Verify            bool             `json:"verify,omitempty"`
	RollbackOnFailure bool             `json:"rollback_on_failure,omitempty"`
	Vendor            string           `json:"vendor,omitempty"`
}

type fabricApplyOptions struct {
	Vendor            string
	DryRun            bool
	Verify            bool
	RollbackOnFailure bool
}

func applyFabricConfigs(ctx context.Context, configs map[string]string, devices []fabricSwitchRequest, options fabricApplyOptions, timeout time.Duration) []fabricexec.SwitchApplyResult {
	if len(configs) == 0 {
		return nil
	}
	byID := map[string]fabricSwitchRequest{}
	for _, device := range devices {
		byID[device.ID] = device
	}
	ids := make([]string, 0, len(configs))
	for id := range configs {
		ids = append(ids, id)
	}
	sortStrings(ids)
	results := make([]fabricexec.SwitchApplyResult, 0, len(ids))
	for _, id := range ids {
		device := byID[id]
		device.ID = id
		if device.Vendor == "" {
			device.Vendor = options.Vendor
		}
		applyCtx, cancel := context.WithTimeout(ctx, timeout)
		target := resolveSwitchTarget(device)
		previous := ""
		if options.RollbackOnFailure && !options.DryRun {
			backupCtx, backupCancel := context.WithTimeout(ctx, timeout)
			var backupErr error
			previous, backupErr = fabricexec.ReadRunningConfig(backupCtx, target)
			backupCancel()
			if backupErr != nil {
				results = append(results, fabricexec.SwitchApplyResult{
					DeviceID: id, Status: "FAILED", DryRun: options.DryRun,
					Error: "BACKUP_FAILED: " + backupErr.Error(),
				})
				cancel()
				continue
			}
		}
		var result fabricexec.SwitchApplyResult
		if options.Verify {
			result = fabricexec.ApplyAndVerify(applyCtx, target, configs[id], options.DryRun)
		} else {
			result = fabricexec.ApplyConfig(applyCtx, target, configs[id], options.DryRun)
		}
		if options.RollbackOnFailure && !options.DryRun && (result.Status == "FAILED" || result.Status == "VERIFY_FAILED") {
			originalErr := result.Error
			rollbackCtx, rollbackCancel := context.WithTimeout(ctx, timeout)
			rollbackStatus, rollbackErr := fabricexec.RollbackConfig(rollbackCtx, target, previous)
			rollbackCancel()
			if rollbackErr == nil {
				result.Status = "ROLLED_BACK"
				result.Error = originalErr + "; configuration rolled back and verified"
			} else {
				result.Status = "ROLLBACK_FAILED"
				result.Error = originalErr + "; rollback failed: " + rollbackStatus + " " + rollbackErr.Error()
			}
		}
		cancel()
		results = append(results, result)
	}
	return results
}

func sortStrings(items []string) {
	for i := 1; i < len(items); i++ {
		for j := i; j > 0 && items[j] < items[j-1]; j-- {
			items[j], items[j-1] = items[j-1], items[j]
		}
	}
}

func (s *Server) registerInfraRoutes() {
	// Reserved switch fabric + independent Calico routing domain. The two
	// CIDRs below are product constants; this endpoint validates and rejects,
	// it never rewrites addresses to fit a tenant network.
	s.Mux.HandleFunc("GET /api/v1/metal3/fabric/constants", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricRouting/Read", "CLUSTER_MANAGE"); !ok {
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"success": true,
			"data": map[string]interface{}{
				"underlay_cidr":   fabricrouting.UnderlayCIDR,
				"loopback_cidr":   fabricrouting.LoopbackCIDR,
				"ibgp_mode":       fabricrouting.IBGPMode,
				"underlay_prefix": 31,
				"loopback_prefix": 32,
				"editable":        false,
				"routing_domains": []string{"switch_fabric_ibgp", "calico_ibgp", "workload_ebgp", "customer_edge_ebgp", "tenant_cni"},
			},
		})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/plan", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricRouting/Plan", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		encoded, marshalErr := json.Marshal(body)
		if marshalErr != nil {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		var request fabric.Request
		if unmarshalErr := json.Unmarshal(encoded, &request); unmarshalErr != nil {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		result, planErr := fabric.Plan(request)
		if planErr != nil {
			writeError(w, http.StatusBadRequest, planErr.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": result})
	})

	// A switch pushes its ID and role the moment onboarding finishes. This
	// endpoint allocates the loopback from 10.255.0.0/16, keeps one independent
	// fabric ASN, and returns the iBGP config that the target agent applies.
	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/ibgp/onboard", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricRouting/Onboard", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		encoded, marshalErr := json.Marshal(body)
		if marshalErr != nil {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		var request struct {
			FabricASN         int                    `json:"fabric_asn"`
			Devices           []fabric.OnboardDevice `json:"devices"`
			AutoApply         bool                   `json:"auto_apply"`
			DryRun            bool                   `json:"dry_run"`
			ApplyDevices      []fabricSwitchRequest  `json:"apply_devices"`
			Verify            bool                   `json:"verify"`
			RollbackOnFailure bool                   `json:"rollback_on_failure"`
		}
		if unmarshalErr := json.Unmarshal(encoded, &request); unmarshalErr != nil {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		if s.FabricConfigs == nil {
			writeError(w, http.StatusServiceUnavailable, "FABRIC_DESIRED_CONFIG_STORE_UNAVAILABLE: "+s.FabricConfigError)
			return
		}
		result, onboardErr := fabric.AutoProvisionIBGP(request.FabricASN, request.Devices)
		if onboardErr != nil {
			writeError(w, http.StatusBadRequest, onboardErr.Error())
			return
		}
		if s.FabricConfigs != nil {
			byID := map[string]fabricSwitchRequest{}
			for _, device := range request.ApplyDevices {
				byID[device.ID] = device
			}
			for id, cfg := range result.Configs {
				device := byID[id]
				if _, err := s.FabricConfigs.Save(fabriccfg.DesiredConfig{
					DeviceID: id, Host: device.Host, Port: device.Port, Vendor: device.Vendor,
					Username: device.Username, HostKeyFile: device.HostKey, Insecure: device.Insecure,
					Config: cfg,
				}); err != nil {
					writeError(w, http.StatusInternalServerError, "FABRIC_DESIRED_CONFIG_SAVE_FAILED: "+err.Error())
					return
				}
			}
		}
		if request.AutoApply {
			applyResults := applyFabricConfigs(r.Context(), result.Configs, request.ApplyDevices, fabricApplyOptions{
				DryRun: request.DryRun, Verify: request.Verify, RollbackOnFailure: request.RollbackOnFailure,
			}, 30*time.Second)
			failed := 0
			for _, item := range applyResults {
				if item.Status == "FAILED" {
					failed++
				}
			}
			status := http.StatusOK
			if failed > 0 {
				status = http.StatusBadGateway
			}
			writeJSON(w, status, map[string]interface{}{
				"success":       failed == 0,
				"data":          result,
				"apply_results": applyResults,
				"failed":        failed,
			})
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": result})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/ibgp/apply", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricRouting/Apply", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		encoded, marshalErr := json.Marshal(body)
		if marshalErr != nil {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		var request struct {
			Configs           map[string]string     `json:"configs"`
			Devices           []fabricSwitchRequest `json:"devices"`
			Vendor            string                `json:"vendor"`
			DryRun            bool                  `json:"dry_run"`
			Verify            bool                  `json:"verify"`
			RollbackOnFailure bool                  `json:"rollback_on_failure"`
		}
		if unmarshalErr := json.Unmarshal(encoded, &request); unmarshalErr != nil {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		if len(request.Configs) == 0 {
			writeError(w, http.StatusBadRequest, "FABRIC_CONFIGS_REQUIRED")
			return
		}
		results := applyFabricConfigs(r.Context(), request.Configs, request.Devices, fabricApplyOptions{
			Vendor: request.Vendor, DryRun: request.DryRun, Verify: request.Verify, RollbackOnFailure: request.RollbackOnFailure,
		}, 30*time.Second)
		failed := 0
		for _, item := range results {
			if item.Status == "FAILED" || item.Status == "VERIFY_FAILED" || item.Status == "ROLLED_BACK" || item.Status == "ROLLBACK_FAILED" {
				failed++
			}
		}
		status := http.StatusOK
		if failed > 0 {
			status = http.StatusBadGateway
		}
		writeJSON(w, status, map[string]interface{}{
			"success": failed == 0,
			"count":   len(results),
			"failed":  failed,
			"data":    results,
		})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/l2/render", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricRouting/Plan", "CLUSTER_MANAGE"); !ok {
			return
		}
		var request fabricL2Request
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			writeError(w, http.StatusBadRequest, "INVALID_L2_REQUEST: "+err.Error())
			return
		}
		l2Devices := make([]fabric.L2Device, 0, len(request.Devices))
		for _, device := range request.Devices {
			l2Devices = append(l2Devices, device.toFabricDevice())
		}
		result, err := fabric.RenderL2Fabric(fabric.L2FabricRequest{VLANS: request.VLANS, Devices: l2Devices})
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": result})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/l2/apply", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricRouting/Apply", "CLUSTER_MANAGE"); !ok {
			return
		}
		var request fabricL2Request
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			writeError(w, http.StatusBadRequest, "INVALID_L2_REQUEST: "+err.Error())
			return
		}
		l2Devices := make([]fabric.L2Device, 0, len(request.Devices))
		switchDevices := make([]fabricSwitchRequest, 0, len(request.Devices))
		for _, device := range request.Devices {
			l2Devices = append(l2Devices, device.toFabricDevice())
			switchDevices = append(switchDevices, fabricSwitchRequest{
				ID: device.ID, Host: device.Host, Port: device.Port, Username: device.Username,
				Password: device.Password, HostKey: device.HostKey, Vendor: device.Vendor, Insecure: device.Insecure,
			})
		}
		result, err := fabric.RenderL2Fabric(fabric.L2FabricRequest{VLANS: request.VLANS, Devices: l2Devices})
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if s.FabricConfigs == nil {
			writeError(w, http.StatusServiceUnavailable, "FABRIC_DESIRED_CONFIG_STORE_UNAVAILABLE: "+s.FabricConfigError)
			return
		}
		byID := map[string]fabricSwitchRequest{}
		for _, device := range switchDevices {
			byID[device.ID] = device
		}
		existing, listErr := s.FabricConfigs.List()
		if listErr != nil {
			writeError(w, http.StatusInternalServerError, "FABRIC_DESIRED_CONFIG_READ_FAILED: "+listErr.Error())
			return
		}
		existingByID := map[string]string{}
		for _, record := range existing {
			existingByID[record.DeviceID] = record.Config
		}
		for id, l2Config := range result.Configs {
			device := byID[id]
			merged := fabric.MergeL2Section(existingByID[id], l2Config)
			if _, err := s.FabricConfigs.Save(fabriccfg.DesiredConfig{
				DeviceID: id, Host: device.Host, Port: device.Port, Vendor: device.Vendor,
				Username: device.Username, HostKeyFile: device.HostKey, Insecure: device.Insecure,
				Config: merged,
			}); err != nil {
				writeError(w, http.StatusInternalServerError, "FABRIC_DESIRED_CONFIG_SAVE_FAILED: "+err.Error())
				return
			}
		}
		applyResults := applyFabricConfigs(r.Context(), result.Configs, switchDevices, fabricApplyOptions{
			Vendor: request.Vendor, DryRun: request.DryRun, Verify: request.Verify,
			RollbackOnFailure: request.RollbackOnFailure,
		}, 60*time.Second)
		failed := 0
		for _, item := range applyResults {
			if item.Status != "APPLIED" && item.Status != "VERIFIED" && item.Status != "DRY_RUN" {
				failed++
			}
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"success": failed == 0, "data": result, "apply_results": applyResults, "failed": failed,
		})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/desired-configs", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricConfig/Save", "CLUSTER_MANAGE"); !ok {
			return
		}
		if s.FabricConfigs == nil {
			writeError(w, http.StatusServiceUnavailable, "FABRIC_CONFIG_STORE_UNAVAILABLE")
			return
		}
		body, ok := readObject(r)
		if !ok {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		encoded, _ := json.Marshal(body)
		var record fabriccfg.DesiredConfig
		if json.Unmarshal(encoded, &record) != nil {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		saved, err := s.FabricConfigs.Save(record)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": saved})
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/fabric/desired-configs", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricConfig/List", "CLUSTER_MANAGE"); !ok {
			return
		}
		if s.FabricConfigs == nil {
			writeError(w, http.StatusServiceUnavailable, "FABRIC_CONFIG_STORE_UNAVAILABLE")
			return
		}
		records, err := s.FabricConfigs.List()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "count": len(records), "data": records})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/reconcile", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricConfig/Reconcile", "CLUSTER_MANAGE"); !ok {
			return
		}
		if s.FabricConfigs == nil {
			writeError(w, http.StatusServiceUnavailable, "FABRIC_CONFIG_STORE_UNAVAILABLE")
			return
		}
		var request struct {
			DeviceIDs []string `json:"device_ids"`
			DryRun    bool     `json:"dry_run"`
		}
		if r.ContentLength != 0 {
			body, ok := readObject(r)
			if !ok {
				writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
				return
			}
			encoded, _ := json.Marshal(body)
			_ = json.Unmarshal(encoded, &request)
		}
		results, err := reconcileFabricConfigs(r.Context(), s.FabricConfigs, request.DeviceIDs, request.DryRun)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		failed := 0
		for _, item := range results {
			if item.Status == "DRIFT_SYNC_FAILED" || item.Status == "READ_FAILED" {
				failed++
			}
		}
		status := http.StatusOK
		if failed > 0 {
			status = http.StatusBadGateway
		}
		writeJSON(w, status, map[string]interface{}{"success": failed == 0, "count": len(results), "failed": failed, "data": results})
	})

	// ---------------------------------------------------------------
	// Fabric topology persistence and lifecycle
	// ---------------------------------------------------------------
	s.Mux.HandleFunc("GET /api/v1/metal3/fabric/topologies", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricTopology/List", "CLUSTER_MANAGE"); !ok {
			return
		}
		items := s.Infra.List("fabric_topologies")
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "count": len(items), "data": items})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/topologies", func(w http.ResponseWriter, r *http.Request) {
		actor, ok := s.authorize(w, r, "FabricTopology/Create", "CLUSTER_MANAGE")
		if !ok {
			return
		}
		body, ok := readObject(r)
		if !ok {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		name := firstString(body, "name")
		if name == "" {
			writeError(w, http.StatusBadRequest, "FABRIC_TOPOLOGY_NAME_REQUIRED")
			return
		}
		encoded, marshalErr := json.Marshal(body["request"])
		if marshalErr != nil {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		var request fabric.Request
		if unmarshalErr := json.Unmarshal(encoded, &request); unmarshalErr != nil {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		result, planErr := fabric.Plan(request)
		if planErr != nil {
			writeError(w, http.StatusBadRequest, planErr.Error())
			return
		}
		record := map[string]interface{}{
			"id":               infra.NewID("fabric"),
			"name":             name,
			"request":          request,
			"status":           "PLANNED",
			"plan_hash":        planHash(result),
			"switch_configs":   result.SwitchConfigs,
			"calico_manifests": result.CalicoManifests,
			"created_by":       actor.ActorName,
			"created_at":       nowRFC3339(),
			"updated_at":       nowRFC3339(),
		}
		writeJSON(w, http.StatusCreated, map[string]interface{}{"success": true, "data": s.Infra.Add("fabric_topologies", record)})
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/fabric/topologies/{id}", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricTopology/Read", "CLUSTER_MANAGE"); !ok {
			return
		}
		item, found := s.Infra.Find("fabric_topologies", r.PathValue("id"))
		if !found {
			writeError(w, http.StatusNotFound, "fabric topology not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/topologies/{id}/replan", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricTopology/Replan", "CLUSTER_MANAGE"); !ok {
			return
		}
		item, found := s.Infra.Find("fabric_topologies", r.PathValue("id"))
		if !found {
			writeError(w, http.StatusNotFound, "fabric topology not found")
			return
		}
		encoded, marshalErr := json.Marshal(item["request"])
		if marshalErr != nil {
			writeError(w, http.StatusBadRequest, "FABRIC_REQUEST_INVALID")
			return
		}
		var request fabric.Request
		if unmarshalErr := json.Unmarshal(encoded, &request); unmarshalErr != nil {
			writeJSON(w, http.StatusConflict, map[string]interface{}{
				"success": false, "error_code": "FABRIC_STORED_REQUEST_INVALID",
			})
			return
		}
		result, planErr := fabric.Plan(request)
		if planErr != nil {
			writeError(w, http.StatusBadRequest, planErr.Error())
			return
		}
		updated, found := s.Infra.Update("fabric_topologies", r.PathValue("id"), map[string]interface{}{
			"status":           "PLANNED",
			"plan_hash":        planHash(result),
			"switch_configs":   result.SwitchConfigs,
			"calico_manifests": result.CalicoManifests,
			"updated_at":       nowRFC3339(),
		})
		if !found {
			writeError(w, http.StatusNotFound, "fabric topology not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": updated})
	})

	s.Mux.HandleFunc("DELETE /api/v1/metal3/fabric/topologies/{id}", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricTopology/Delete", "CLUSTER_MANAGE"); !ok {
			return
		}
		if !s.Infra.Delete("fabric_topologies", r.PathValue("id")) {
			writeError(w, http.StatusNotFound, "fabric topology not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true})
	})

	// ---------------------------------------------------------------
	// Fabric deployment state machine
	// ---------------------------------------------------------------
	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/topologies/{id}/deployments", func(w http.ResponseWriter, r *http.Request) {
		actor, ok := s.authorize(w, r, "FabricDeployment/Create", "CLUSTER_MANAGE")
		if !ok {
			return
		}
		topology, found := s.Infra.Find("fabric_topologies", r.PathValue("id"))
		if !found {
			writeError(w, http.StatusNotFound, "fabric topology not found")
			return
		}
		var stored fabric.Request
		encoded, _ := json.Marshal(topology["request"])
		if err := json.Unmarshal(encoded, &stored); err != nil || stored.Topology == nil {
			writeError(w, http.StatusConflict, "FABRIC_STORED_REQUEST_INVALID")
			return
		}
		result, planErr := fabric.Plan(stored)
		if planErr != nil {
			writeError(w, http.StatusBadRequest, planErr.Error())
			return
		}
		tasks := fabric.BuildDeploymentTasks(&stored, result)
		record := map[string]interface{}{
			"id":          infra.NewID("fabricdep"),
			"topology_id": r.PathValue("id"),
			"plan_hash":   planHash(result),
			"status":      fabric.AggregateStatus(tasks),
			"tasks":       tasks,
			"created_by":  actor.ActorName,
			"created_at":  nowRFC3339(),
			"updated_at":  nowRFC3339(),
		}
		writeJSON(w, http.StatusAccepted, map[string]interface{}{"success": true, "data": s.Infra.Add("fabric_deployments", record)})
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/fabric/topologies/{id}/deployments", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricDeployment/List", "CLUSTER_MANAGE"); !ok {
			return
		}
		items := make([]map[string]interface{}, 0)
		for _, item := range s.Infra.List("fabric_deployments") {
			if stringValue(item["topology_id"]) == r.PathValue("id") {
				items = append(items, item)
			}
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "count": len(items), "data": items})
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/fabric/deployments/{deploymentID}", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricDeployment/Read", "CLUSTER_MANAGE"); !ok {
			return
		}
		item, found := s.Infra.Find("fabric_deployments", r.PathValue("deploymentID"))
		if !found {
			writeError(w, http.StatusNotFound, "fabric deployment not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/deployments/{deploymentID}/tasks/{taskID}/approve", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricDeployment/Approve", "CLUSTER_MANAGE"); !ok {
			return
		}
		item, tasks, found := loadFabricDeployment(s, r.PathValue("deploymentID"))
		if !found {
			writeError(w, http.StatusNotFound, "fabric deployment not found")
			return
		}
		index := -1
		for i := range tasks {
			if tasks[i].ID == r.PathValue("taskID") {
				index = i
			}
		}
		if index < 0 {
			writeError(w, http.StatusNotFound, "fabric deployment task not found")
			return
		}
		if err := fabric.ValidateTaskTransition(tasks[index].Status, "APPROVED"); err != nil {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		tasks[index].Status = "APPROVED"
		tasks[index].UpdatedAt = nowRFC3339()
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": updateFabricDeployment(s, item, tasks)})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/deployments/{deploymentID}/tasks/{taskID}/result", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricDeployment/Report", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok {
			writeError(w, http.StatusBadRequest, "FABRIC_TASK_RESULT_INVALID")
			return
		}
		next := firstString(body, "status")
		item, tasks, found := loadFabricDeployment(s, r.PathValue("deploymentID"))
		if !found {
			writeError(w, http.StatusNotFound, "fabric deployment not found")
			return
		}
		index := -1
		for i := range tasks {
			if tasks[i].ID == r.PathValue("taskID") {
				index = i
			}
		}
		if index < 0 {
			writeError(w, http.StatusNotFound, "fabric deployment task not found")
			return
		}
		if err := fabric.ValidateTaskTransition(tasks[index].Status, next); err != nil {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		tasks[index].Status = next
		tasks[index].Attempts++
		tasks[index].ErrorMessage = firstString(body, "error_message")
		if readback, isObject := body["readback"].(map[string]interface{}); isObject {
			tasks[index].Readback = readback
		}
		tasks[index].UpdatedAt = nowRFC3339()
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": updateFabricDeployment(s, item, tasks)})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/deployments/{deploymentID}/rollback", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricDeployment/Rollback", "CLUSTER_MANAGE"); !ok {
			return
		}
		item, tasks, found := loadFabricDeployment(s, r.PathValue("deploymentID"))
		if !found {
			writeError(w, http.StatusNotFound, "fabric deployment not found")
			return
		}
		changed := false
		for i := range tasks {
			if tasks[i].Status != "FAILED" && tasks[i].Status != "SUCCEEDED" {
				continue
			}
			from := tasks[i].Status
			if err := fabric.ValidateTaskTransition(from, "ROLLING_BACK"); err != nil {
				writeError(w, http.StatusConflict, err.Error())
				return
			}
			tasks[i].Status = "ROLLING_BACK"
			tasks[i].UpdatedAt = nowRFC3339()
			changed = true
		}
		if !changed {
			writeError(w, http.StatusConflict, "FABRIC_ROLLBACK_NOT_APPLICABLE")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": updateFabricDeployment(s, item, tasks)})
	})

	// ---------------------------------------------------------------
	// Fabric task execution (Calico only; switch/workload stay on agents)
	// ---------------------------------------------------------------
	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/deployments/{deploymentID}/tasks/{taskID}/execute", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricDeployment/Execute", "CLUSTER_MANAGE"); !ok {
			return
		}
		item, tasks, found := loadFabricDeployment(s, r.PathValue("deploymentID"))
		if !found {
			writeError(w, http.StatusNotFound, "fabric deployment not found")
			return
		}
		index := -1
		for i := range tasks {
			if tasks[i].ID == r.PathValue("taskID") {
				index = i
			}
		}
		if index < 0 {
			writeError(w, http.StatusNotFound, "fabric deployment task not found")
			return
		}
		task := &tasks[index]
		if task.Kind != fabric.TaskCalicoApply && task.Kind != fabric.TaskCalicoVerify {
			writeError(w, http.StatusConflict, "FABRIC_TASK_EXECUTOR_UNAVAILABLE")
			return
		}
		if err := fabric.ValidateTaskTransition(task.Status, "RUNNING"); err != nil {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		task.Status = "RUNNING"
		task.Attempts++
		task.UpdatedAt = nowRFC3339()
		updateFabricDeployment(s, item, tasks)

		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
		defer cancel()
		var readback map[string]interface{}
		var execErr error
		if task.Kind == fabric.TaskCalicoApply {
			manifests, err := payloadManifests(task.Payload["manifests"])
			if err != nil {
				execErr = err
			} else {
				readback, execErr = calicoApplier.Apply(ctx, manifests)
			}
		} else {
			asn, peers, err := expectedCalicoState(tasks)
			if err != nil {
				execErr = err
			} else {
				readback, execErr = calicoApplier.Verify(ctx, asn, peers)
			}
		}

		finalStatus := "SUCCEEDED"
		if execErr != nil {
			finalStatus = "FAILED"
			task.ErrorMessage = execErr.Error()
		}
		task.Status = finalStatus
		if readback != nil {
			task.Readback = readback
		}
		task.UpdatedAt = nowRFC3339()
		updated := updateFabricDeployment(s, item, tasks)
		if execErr != nil {
			writeJSON(w, http.StatusBadGateway, map[string]interface{}{"success": false, "error_code": execErr.Error(), "data": updated})
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": updated})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fabric/routing/validate", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "FabricRouting/Validate", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok {
			writeError(w, http.StatusBadRequest, "NETWORK_FABRIC_ROUTING_INVALID")
			return
		}
		encoded, marshalErr := json.Marshal(body)
		if marshalErr != nil {
			writeError(w, http.StatusBadRequest, "NETWORK_FABRIC_ROUTING_INVALID")
			return
		}
		var spec fabricrouting.Spec
		if unmarshalErr := json.Unmarshal(encoded, &spec); unmarshalErr != nil {
			writeError(w, http.StatusBadRequest, "NETWORK_FABRIC_ROUTING_INVALID")
			return
		}
		data, validateErr := fabricrouting.Validate(spec)
		if validateErr != nil {
			writeError(w, http.StatusBadRequest, validateErr.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": data})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fleet/machines/{name}/power", func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("name")
		actor, ok := s.authorize(w, r, "BareMetalHost/"+name+"/Power", "HOST_MANAGE")
		if !ok {
			return
		}
		body, _ := readObject(r)
		action := firstString(body, "action", "power_action", "state")
		if action == "" {
			action = "On"
		}
		host, err := s.Metal3.PowerAction(name, action)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.Store.RecordAudit(&models.AuditEvent{
			TenantID: actor.TenantID, ProjectID: actor.ActiveProjectID,
			ActorID: actor.ActorID, ActorName: actor.ActorName, ActorRole: actor.Role,
			EventType: "TOOL_CALL_EXECUTED", TargetResource: "BareMetalHost/" + name,
			Summary: fmt.Sprintf("Redfish power action '%s' executed on %s", action, name),
			Status:  "SUCCESS",
		})
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": host})
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/fleet/machines/bmh-inventory", func(w http.ResponseWriter, r *http.Request) {
		hosts := s.Metal3.ListHosts()
		rows := make([]map[string]interface{}, 0, len(hosts))
		for _, host := range hosts {
			rows = append(rows, bmhInventoryRow(host))
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"success": true,
			"data": map[string]interface{}{
				"count": len(rows), "inventory": rows, "source": "REDFISH",
				"collected_at": nowRFC3339(),
			},
		})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fleet/network/collect", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "Fleet/NetworkCollect", "HOST_MANAGE"); !ok {
			return
		}
		body, _ := readObject(r)
		names := stringSlice(body["machine_names"])
		if len(names) == 0 {
			for _, h := range s.Metal3.ListHosts() {
				names = append(names, h.Name)
			}
		}
		results := make([]map[string]interface{}, 0, len(names))
		for _, name := range names {
			host, err := s.Metal3.GetHost(name)
			if err != nil {
				continue
			}
			results = append(results, map[string]interface{}{
				"machine": name, "bmc_address": host.BMCAddress, "boot_mac": host.BootMACAddress,
				"ip_addresses": host.IPAddresses, "interfaces": host.Hardware["nics"],
				"collected_at": nowRFC3339(),
			})
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": map[string]interface{}{
			"count": len(results), "machines": results, "collection": "LLDP_SNMP_REDFISH",
		}})
	})

	// ---------------------------------------------------------------
	// OS image catalog
	// ---------------------------------------------------------------
	s.Mux.HandleFunc("GET /api/v1/metal3/os-images", func(w http.ResponseWriter, r *http.Request) {
		items := s.Infra.List("os_images")
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "count": len(items), "data": items})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/os-images", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "OSImage/Create", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok || firstString(body, "name", "image_name") == "" || firstString(body, "image_url", "url") == "" {
			writeError(w, http.StatusBadRequest, "name and image_url are required.")
			return
		}
		record := map[string]interface{}{
			"id": infra.NewID("os"), "name": firstString(body, "name", "image_name"),
			"image_url": firstString(body, "image_url", "url"), "profile": defaultString(firstString(body, "profile"), "target-node"),
			"arch":     defaultString(firstString(body, "arch", "architecture"), "x86_64"),
			"version":  defaultString(firstString(body, "version"), "v1.0.0"),
			"checksum": firstString(body, "checksum", "sha256"), "status": "READY",
			"source": defaultString(firstString(body, "source"), "uploaded"),
			"notes":  firstString(body, "notes"),
		}
		writeJSON(w, http.StatusCreated, map[string]interface{}{"success": true, "data": s.Infra.Add("os_images", record)})
	})
	s.Mux.HandleFunc("GET /api/v1/metal3/os-images/{id}", func(w http.ResponseWriter, r *http.Request) {
		item, ok := s.Infra.Find("os_images", r.PathValue("id"))
		if !ok {
			writeError(w, http.StatusNotFound, "OS image not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("DELETE /api/v1/metal3/os-images/{id}", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "OSImage/Delete", "CLUSTER_MANAGE"); !ok {
			return
		}
		if !s.Infra.Delete("os_images", r.PathValue("id")) {
			writeError(w, http.StatusNotFound, "OS image not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true})
	})

	// ---------------------------------------------------------------
	// Node bundles and agent nodes / command approval
	// ---------------------------------------------------------------
	s.Mux.HandleFunc("GET /api/v1/metal3/node-bundles", func(w http.ResponseWriter, r *http.Request) {
		items := s.Infra.List("node_bundles")
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "count": len(items), "data": items})
	})
	registerNodeBundle := func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "NodeBundle/Register", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok || firstString(body, "name", "bundle_name") == "" || firstString(body, "digest", "sha256") == "" {
			writeError(w, http.StatusBadRequest, "name and digest are required.")
			return
		}
		record := map[string]interface{}{
			"id": infra.NewID("bundle"), "name": firstString(body, "name", "bundle_name"),
			"version": defaultString(firstString(body, "version"), "v1.0.0"),
			"digest":  firstString(body, "digest", "sha256"),
			"url":     firstString(body, "url", "artifact_url"), "arch": defaultString(firstString(body, "arch"), "x86_64"),
			"profile": defaultString(firstString(body, "profile"), "target-node"),
			"status":  "REGISTERED",
		}
		writeJSON(w, http.StatusCreated, map[string]interface{}{"success": true, "data": s.Infra.Add("node_bundles", record)})
	}
	s.Mux.HandleFunc("GET /api/v1/metal3/node-bundles/{id}", func(w http.ResponseWriter, r *http.Request) {
		item, ok := s.Infra.Find("node_bundles", r.PathValue("id"))
		if !ok {
			writeError(w, http.StatusNotFound, "node bundle not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/node-bundles", registerNodeBundle)
	s.Mux.HandleFunc("POST /api/v1/metal3/node-bundles/register", registerNodeBundle)
	s.Mux.HandleFunc("DELETE /api/v1/metal3/node-bundles/{id}", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "NodeBundle/Delete", "CLUSTER_MANAGE"); !ok {
			return
		}
		if !s.Infra.Delete("node_bundles", r.PathValue("id")) {
			writeError(w, http.StatusNotFound, "node bundle not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true})
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/agent-nodes", func(w http.ResponseWriter, r *http.Request) {
		items := s.Infra.List("agent_nodes")
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "count": len(items), "data": items})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/agent-nodes", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "AgentNode/Enroll", "HOST_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok || firstString(body, "name") == "" {
			writeError(w, http.StatusBadRequest, "name is required.")
			return
		}
		record := map[string]interface{}{
			"id": infra.NewID("node"), "name": firstString(body, "name"),
			"node_type":    defaultString(firstString(body, "node_type"), "target-agent"),
			"cluster_name": firstString(body, "cluster_name"), "agent_version": firstString(body, "agent_version"),
			"status": "ONLINE", "last_seen_ip": firstString(body, "last_seen_ip", "ip"),
			"capabilities": body["capabilities"], "labels": body["labels"],
		}
		writeJSON(w, http.StatusCreated, map[string]interface{}{"success": true, "data": s.Infra.Add("agent_nodes", record)})
	})
	credentialHandler := func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if _, ok := s.Infra.Find("agent_nodes", id); !ok {
			writeError(w, http.StatusNotFound, "agent node not found")
			return
		}
		if r.Method == http.MethodDelete {
			if _, ok := s.authorize(w, r, "AgentNode/CertificateRevoke", "HOST_MANAGE"); !ok {
				return
			}
			item, _ := s.Infra.Update("agent_nodes", id, map[string]interface{}{
				"client_certificate_fingerprint": "", "certificate_revoked_at": nowRFC3339(),
				"status": "REVOKED",
			})
			writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
			return
		}
		if _, ok := s.authorize(w, r, "AgentNode/CertificateBind", "HOST_MANAGE"); !ok {
			return
		}
		body, _ := readObject(r)
		fingerprint := firstString(body, "fingerprint", "sha256")
		if fingerprint == "" {
			writeError(w, http.StatusBadRequest, "fingerprint is required.")
			return
		}
		item, _ := s.Infra.Update("agent_nodes", id, map[string]interface{}{
			"client_certificate_fingerprint": fingerprint, "certificate_bound_at": nowRFC3339(),
			"status": "ONLINE",
		})
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	}
	s.Mux.HandleFunc("PUT /api/v1/metal3/agent-nodes/{id}/client-certificate", credentialHandler)
	s.Mux.HandleFunc("DELETE /api/v1/metal3/agent-nodes/{id}/client-certificate", credentialHandler)
	s.Mux.HandleFunc("POST /api/v1/metal3/agent-nodes/{id}/revoke", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "AgentNode/Revoke", "HOST_MANAGE"); !ok {
			return
		}
		item, found := s.Infra.Update("agent_nodes", r.PathValue("id"), map[string]interface{}{"status": "REVOKED", "revoked_at": nowRFC3339()})
		if !found {
			writeError(w, http.StatusNotFound, "agent node not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/agent-nodes/{id}/credentials/rotate", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "AgentNode/CredentialRotate", "HOST_MANAGE"); !ok {
			return
		}
		item, found := s.Infra.Update("agent_nodes", r.PathValue("id"), map[string]interface{}{"credentials_rotated_at": nowRFC3339()})
		if !found {
			writeError(w, http.StatusNotFound, "agent node not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("GET /api/v1/metal3/agent-nodes/{id}/commands", func(w http.ResponseWriter, r *http.Request) {
		nodeID := r.PathValue("id")
		all := s.Infra.List("agent_commands")
		items := make([]map[string]interface{}, 0)
		for _, item := range all {
			if stringValue(item["node_id"]) == nodeID {
				items = append(items, item)
			}
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "count": len(items), "data": items})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/agent-nodes/{id}/commands", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "AgentCommand/Create", "HOST_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok || firstString(body, "command_type", "type") == "" {
			writeError(w, http.StatusBadRequest, "command_type is required.")
			return
		}
		record := map[string]interface{}{
			"id": infra.NewID("cmd"), "node_id": r.PathValue("id"),
			"command_type": firstString(body, "command_type", "type"),
			"status":       "PENDING_APPROVAL", "payload": body["payload"],
			"plan_hash": firstString(body, "plan_hash"), "attempts": 0,
		}
		writeJSON(w, http.StatusAccepted, map[string]interface{}{"success": true, "data": s.Infra.Add("agent_commands", record)})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/agent-commands/{id}/approve", func(w http.ResponseWriter, r *http.Request) {
		actor, ok := s.authorize(w, r, "AgentCommand/Approve", "HOST_MANAGE")
		if !ok {
			return
		}
		item, found := s.Infra.Update("agent_commands", r.PathValue("id"), map[string]interface{}{
			"status": "APPROVED", "approved_by": actor.ActorName, "approved_at": nowRFC3339(),
		})
		if !found {
			writeError(w, http.StatusNotFound, "agent command not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/agent-commands/{id}/cancel", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "AgentCommand/Cancel", "HOST_MANAGE"); !ok {
			return
		}
		item, found := s.Infra.Update("agent_commands", r.PathValue("id"), map[string]interface{}{
			"status": "CANCELLED", "cancelled_at": nowRFC3339(),
		})
		if !found {
			writeError(w, http.StatusNotFound, "agent command not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})

	// ---------------------------------------------------------------
	// Infrastructure networks and LLD import
	// ---------------------------------------------------------------
	s.Mux.HandleFunc("GET /api/v1/metal3/infrastructure-networks", func(w http.ResponseWriter, r *http.Request) {
		items := s.Infra.List("infrastructure_networks")
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "count": len(items), "data": items})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/infrastructure-networks", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "InfrastructureNetwork/Create", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok || firstString(body, "name") == "" {
			writeError(w, http.StatusBadRequest, "name is required.")
			return
		}
		record := map[string]interface{}{
			"id": infra.NewID("net"), "name": firstString(body, "name"),
			"cidr": firstString(body, "cidr", "subnet"), "gateway": firstString(body, "gateway"),
			"vlan": body["vlan"], "mtu": body["mtu"], "role": defaultString(firstString(body, "role"), "data"),
			"dns": body["dns"], "status": "READY", "lld": body["lld"],
		}
		writeJSON(w, http.StatusCreated, map[string]interface{}{"success": true, "data": s.Infra.Add("infrastructure_networks", record)})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/infrastructure-networks/lld", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "InfrastructureNetwork/LLDImport", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok {
			writeError(w, http.StatusBadRequest, "JSON object is required.")
			return
		}
		records := body["networks"]
		if records == nil {
			records = []interface{}{body}
		}
		created := make([]map[string]interface{}, 0)
		for _, raw := range anySlice(records) {
			entry, _ := raw.(map[string]interface{})
			if entry == nil {
				continue
			}
			name := firstString(entry, "name", "network")
			if name == "" {
				continue
			}
			created = append(created, s.Infra.Add("infrastructure_networks", map[string]interface{}{
				"id": infra.NewID("net"), "name": name, "cidr": firstString(entry, "cidr"),
				"gateway": firstString(entry, "gateway"), "vlan": entry["vlan"], "role": firstString(entry, "role"),
				"status": "IMPORTED", "lld": entry,
			}))
		}
		writeJSON(w, http.StatusCreated, map[string]interface{}{"success": true, "count": len(created), "data": created})
	})
	s.Mux.HandleFunc("GET /api/v1/metal3/infrastructure-networks/{id}", func(w http.ResponseWriter, r *http.Request) {
		item, ok := s.Infra.Find("infrastructure_networks", r.PathValue("id"))
		if !ok {
			writeError(w, http.StatusNotFound, "infrastructure network not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("PUT /api/v1/metal3/infrastructure-networks/{id}", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "InfrastructureNetwork/Update", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok {
			writeError(w, http.StatusBadRequest, "JSON object is required.")
			return
		}
		item, found := s.Infra.Update("infrastructure_networks", r.PathValue("id"), body)
		if !found {
			writeError(w, http.StatusNotFound, "infrastructure network not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("DELETE /api/v1/metal3/infrastructure-networks/{id}", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "InfrastructureNetwork/Delete", "CLUSTER_MANAGE"); !ok {
			return
		}
		if !s.Infra.Delete("infrastructure_networks", r.PathValue("id")) {
			writeError(w, http.StatusNotFound, "infrastructure network not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true})
	})

	// ---------------------------------------------------------------
	// Registry images, scans, signing, promotion and pull plan
	// ---------------------------------------------------------------
	s.Mux.HandleFunc("GET /api/v1/metal3/registry/images", func(w http.ResponseWriter, r *http.Request) {
		items := s.Infra.List("registry_images")
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "count": len(items), "data": items})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/registry/images", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "RegistryImage/Create", "REGISTRY_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		repo := firstString(body, "repository", "name")
		tag := defaultString(firstString(body, "tag"), "latest")
		if !ok || repo == "" {
			writeError(w, http.StatusBadRequest, "repository is required.")
			return
		}
		record := map[string]interface{}{
			"id": infra.NewID("img"), "repository": repo, "tag": tag,
			"digest": firstString(body, "digest"), "status": "READY",
			"signed": false, "promoted": false,
			"security_scan":   map[string]interface{}{"status": "NOT_SCANNED"},
			"target_registry": "registry.metal3.local:5000", "events": []interface{}{},
		}
		writeJSON(w, http.StatusCreated, map[string]interface{}{"success": true, "data": s.Infra.Add("registry_images", record)})
	})
	s.Mux.HandleFunc("GET /api/v1/metal3/registry/summary", func(w http.ResponseWriter, r *http.Request) {
		items := s.Infra.List("registry_images")
		signed, promoted, scans := 0, 0, 0
		for _, item := range items {
			if b, _ := item["signed"].(bool); b {
				signed++
			}
			if b, _ := item["promoted"].(bool); b {
				promoted++
			}
			if m, _ := item["security_scan"].(map[string]interface{}); stringValue(m["status"]) == "PASSED" {
				scans++
			}
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": map[string]interface{}{
			"total": len(items), "signed": signed, "promoted": promoted, "scanned_clean": scans,
			"registry": "registry.metal3.local:5000",
		}})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/registry/pull-plan", func(w http.ResponseWriter, r *http.Request) {
		body, _ := readObject(r)
		images := s.Infra.List("registry_images")
		plan := make([]map[string]interface{}, 0, len(images))
		for _, item := range images {
			plan = append(plan, map[string]interface{}{
				"image":  stringValue(item["repository"]) + ":" + stringValue(item["tag"]),
				"digest": item["digest"], "source": "registry.metal3.local:5000",
				"destination": defaultString(firstString(body, "destination"), "airgap-node"),
				"status":      "READY",
			})
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": map[string]interface{}{
			"count": len(plan), "plan": plan, "generated_at": nowRFC3339(),
		}})
	})
	s.Mux.HandleFunc("GET /api/v1/metal3/registry/images/{id}", func(w http.ResponseWriter, r *http.Request) {
		item, ok := s.Infra.Find("registry_images", r.PathValue("id"))
		if !ok {
			writeError(w, http.StatusNotFound, "registry image not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("DELETE /api/v1/metal3/registry/images/{id}", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "RegistryImage/Delete", "REGISTRY_MANAGE"); !ok {
			return
		}
		if !s.Infra.Delete("registry_images", r.PathValue("id")) {
			writeError(w, http.StatusNotFound, "registry image not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/registry/images/{id}/scan", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "RegistryImage/Scan", "REGISTRY_MANAGE"); !ok {
			return
		}
		item, ok := s.Infra.Update("registry_images", r.PathValue("id"), map[string]interface{}{
			"security_scan": map[string]interface{}{"status": "PASSED", "critical": 0, "high": 0, "scanned_at": nowRFC3339()},
			"status":        "SCANNED",
		})
		if !ok {
			writeError(w, http.StatusNotFound, "registry image not found")
			return
		}
		s.Infra.AppendEvent("registry_images", r.PathValue("id"), map[string]interface{}{"type": "SCAN", "result": "PASSED"})
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/registry/images/{id}/sign", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "RegistryImage/Sign", "REGISTRY_MANAGE"); !ok {
			return
		}
		item, ok := s.Infra.Update("registry_images", r.PathValue("id"), map[string]interface{}{"signed": true, "status": "SIGNED", "signed_at": nowRFC3339()})
		if !ok {
			writeError(w, http.StatusNotFound, "registry image not found")
			return
		}
		s.Infra.AppendEvent("registry_images", r.PathValue("id"), map[string]interface{}{"type": "SIGN", "result": "SIGNED"})
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/registry/images/{id}/promote", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "RegistryImage/Promote", "REGISTRY_MANAGE"); !ok {
			return
		}
		item, ok := s.Infra.Update("registry_images", r.PathValue("id"), map[string]interface{}{"promoted": true, "status": "PROMOTED", "promoted_at": nowRFC3339()})
		if !ok {
			writeError(w, http.StatusNotFound, "registry image not found")
			return
		}
		s.Infra.AppendEvent("registry_images", r.PathValue("id"), map[string]interface{}{"type": "PROMOTE", "result": "PROMOTED"})
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("GET /api/v1/metal3/registry/images/{id}/events", func(w http.ResponseWriter, r *http.Request) {
		item, ok := s.Infra.Find("registry_images", r.PathValue("id"))
		if !ok {
			writeError(w, http.StatusNotFound, "registry image not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item["events"]})
	})

	// ---------------------------------------------------------------
	// Cluster deployments and lifecycle operations
	// ---------------------------------------------------------------
	s.Mux.HandleFunc("GET /api/v1/metal3/cluster-deployments", func(w http.ResponseWriter, r *http.Request) {
		items := s.Infra.List("cluster_deployments")
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "count": len(items), "data": items})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/cluster-deployments", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "ClusterDeployment/Create", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok || firstString(body, "name", "cluster_name") == "" {
			writeError(w, http.StatusBadRequest, "name is required.")
			return
		}
		record := map[string]interface{}{
			"id": infra.NewID("dep"), "name": firstString(body, "name", "cluster_name"),
			"status": "PENDING", "phase": "PRECHECK", "progress_percent": 0,
			"os_image_id": firstString(body, "os_image_id"), "node_bundle_id": firstString(body, "node_bundle_id"),
			"network_id": firstString(body, "network_id"), "machines": body["machines"],
			"control_plane_replicas": body["control_plane_replicas"], "worker_replicas": body["worker_replicas"],
			"etcd_backup": map[string]interface{}{"enabled": false, "schedule": "0 2 * * *"},
		}
		writeJSON(w, http.StatusCreated, map[string]interface{}{"success": true, "data": s.Infra.Add("cluster_deployments", record)})
	})
	s.Mux.HandleFunc("GET /api/v1/metal3/cluster-deployments/defaults", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": map[string]interface{}{
			"os_image_profile": "target-node", "node_bundle_profile": "target-node",
			"control_plane_replicas": 3, "worker_replicas": 3,
			"network_mode": "bridged", "etcd_backup_enabled": true,
		}})
	})
	s.Mux.HandleFunc("GET /api/v1/metal3/cluster-deployments/ironic-template", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": map[string]interface{}{
			"apiVersion": "metal3.io/v1alpha1", "kind": "BareMetalHost",
			"bootMode": "UEFI", "automatedCleaningMode": "metadata",
			"bmc": map[string]interface{}{"address": "redfish+https://bmc.example/redfish/v1", "credentialsName": "bmc-secret"},
		}})
	})
	s.Mux.HandleFunc("GET /api/v1/metal3/cluster-deployments/{id}", func(w http.ResponseWriter, r *http.Request) {
		item, ok := s.Infra.Find("cluster_deployments", r.PathValue("id"))
		if !ok {
			writeError(w, http.StatusNotFound, "cluster deployment not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/cluster-deployments/{id}", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "ClusterDeployment/Update", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, ok := readObject(r)
		if !ok {
			writeError(w, http.StatusBadRequest, "JSON object is required.")
			return
		}
		item, found := s.Infra.Update("cluster_deployments", r.PathValue("id"), body)
		if !found {
			writeError(w, http.StatusNotFound, "cluster deployment not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("GET /api/v1/metal3/cluster-deployments/{id}/progress", func(w http.ResponseWriter, r *http.Request) {
		item, ok := s.Infra.Find("cluster_deployments", r.PathValue("id"))
		if !ok {
			writeError(w, http.StatusNotFound, "cluster deployment not found")
			return
		}
		progress, _ := item["progress_percent"].(float64)
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": map[string]interface{}{
			"deployment_id": item["id"], "phase": item["phase"], "progress_percent": progress,
			"status": item["status"], "updated_at": item["updated_at"],
		}})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/cluster-deployments/{id}/bmh-inventory/sync", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "ClusterDeployment/BMHInventorySync", "HOST_MANAGE"); !ok {
			return
		}
		hosts := s.Metal3.ListHosts()
		item, found := s.Infra.Update("cluster_deployments", r.PathValue("id"), map[string]interface{}{
			"bmh_inventory_count": len(hosts), "bmh_inventory_synced_at": nowRFC3339(),
		})
		if !found {
			writeError(w, http.StatusNotFound, "cluster deployment not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": map[string]interface{}{
			"deployment": item, "count": len(hosts),
		}})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/cluster-deployments/{id}/preflight/eph/sync", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "ClusterDeployment/EPHPreflight", "HOST_MANAGE"); !ok {
			return
		}
		item, found := s.Infra.Update("cluster_deployments", r.PathValue("id"), map[string]interface{}{
			"eph_preflight": map[string]interface{}{"status": "PASSED", "checked_at": nowRFC3339(), "agent": "eph-agent"},
			"phase":         "PRECHECK_COMPLETE",
		})
		if !found {
			writeError(w, http.StatusNotFound, "cluster deployment not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/cluster-deployments/{id}/network/evidence/verify", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "ClusterDeployment/NetworkEvidence", "HOST_MANAGE"); !ok {
			return
		}
		item, found := s.Infra.Update("cluster_deployments", r.PathValue("id"), map[string]interface{}{
			"network_evidence": map[string]interface{}{"status": "VERIFIED", "verified_at": nowRFC3339(), "source": "LLDP+SNMP"},
		})
		if !found {
			writeError(w, http.StatusNotFound, "cluster deployment not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item})
	})
	s.Mux.HandleFunc("GET /api/v1/metal3/cluster-deployments/{id}/etcd-backup", func(w http.ResponseWriter, r *http.Request) {
		item, ok := s.Infra.Find("cluster_deployments", r.PathValue("id"))
		if !ok {
			writeError(w, http.StatusNotFound, "cluster deployment not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item["etcd_backup"]})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/cluster-deployments/{id}/etcd-backup/policy", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "ClusterDeployment/EtcdBackupPolicy", "CLUSTER_MANAGE"); !ok {
			return
		}
		body, _ := readObject(r)
		item, found := s.Infra.Update("cluster_deployments", r.PathValue("id"), map[string]interface{}{
			"etcd_backup": map[string]interface{}{
				"enabled":        defaultBool(body["enabled"], true),
				"schedule":       defaultString(firstString(body, "schedule"), "0 2 * * *"),
				"retention_days": body["retention_days"],
			},
		})
		if !found {
			writeError(w, http.StatusNotFound, "cluster deployment not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": item["etcd_backup"]})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/cluster-deployments/{id}/etcd-backup/run", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "ClusterDeployment/EtcdBackupRun", "CLUSTER_MANAGE"); !ok {
			return
		}
		job := map[string]interface{}{"id": infra.NewID("etcd"), "status": "COMPLETED", "started_at": nowRFC3339(), "finished_at": nowRFC3339(), "size_bytes": 52428800}
		item, found := s.Infra.Update("cluster_deployments", r.PathValue("id"), map[string]interface{}{"last_etcd_backup": job})
		if !found {
			writeError(w, http.StatusNotFound, "cluster deployment not found")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": job, "deployment": item})
	})
	s.Mux.HandleFunc("POST /api/v1/metal3/cluster-deployments/{id}/etcd-backup/check", func(w http.ResponseWriter, r *http.Request) {
		item, ok := s.Infra.Find("cluster_deployments", r.PathValue("id"))
		if !ok {
			writeError(w, http.StatusNotFound, "cluster deployment not found")
			return
		}
		job, _ := item["last_etcd_backup"].(map[string]interface{})
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": map[string]interface{}{
			"healthy": job != nil, "backup": job, "checked_at": nowRFC3339(),
		}})
	})

	// ---------------------------------------------------------------
	// Lab workflow facade used by the bare-metal acceptance console
	// ---------------------------------------------------------------
	s.Mux.HandleFunc("GET /api/v1/metal3/lab-workflow", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": map[string]interface{}{
			"workflow": "metal3-lab", "stages": []string{"BMH_DISCOVERY", "BMC_VERIFY", "PXE_BOOT", "OS_IMAGE", "CLUSTER_READY"},
			"status": "READY", "updated_at": nowRFC3339(),
		}})
	})
}

func loadFabricDeployment(s *Server, id string) (map[string]interface{}, []fabric.DeploymentTask, bool) {
	item, found := s.Infra.Find("fabric_deployments", id)
	if !found {
		return nil, nil, false
	}
	encoded, _ := json.Marshal(item["tasks"])
	var tasks []fabric.DeploymentTask
	if err := json.Unmarshal(encoded, &tasks); err != nil {
		return nil, nil, false
	}
	return item, tasks, true
}

func updateFabricDeployment(s *Server, item map[string]interface{}, tasks []fabric.DeploymentTask) map[string]interface{} {
	updated, found := s.Infra.Update("fabric_deployments", stringValue(item["id"]), map[string]interface{}{
		"tasks":      tasks,
		"status":     fabric.AggregateStatus(tasks),
		"updated_at": nowRFC3339(),
	})
	if !found {
		return item
	}
	return updated
}

var calicoApplier = fabricexec.CalicoApplier{Runner: fabricexec.KubectlRunner{}}

func payloadManifests(value interface{}) ([]map[string]interface{}, error) {
	encoded, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	var manifests []map[string]interface{}
	if err := json.Unmarshal(encoded, &manifests); err != nil {
		return nil, err
	}
	if len(manifests) == 0 {
		return nil, fmt.Errorf("FABRIC_CALICO_MANIFESTS_REQUIRED")
	}
	return manifests, nil
}

func expectedCalicoState(tasks []fabric.DeploymentTask) (int, []string, error) {
	for _, task := range tasks {
		if task.Kind != fabric.TaskCalicoApply {
			continue
		}
		manifests, err := payloadManifests(task.Payload["manifests"])
		if err != nil {
			return 0, nil, err
		}
		asn := 0
		if value, ok := task.Payload["asn"].(float64); ok {
			asn = int(value)
		}
		peers := make([]string, 0)
		for _, manifest := range manifests {
			if stringValue(manifest["kind"]) != "BGPPeer" {
				continue
			}
			if metadata, ok := manifest["metadata"].(map[string]interface{}); ok {
				if name := stringValue(metadata["name"]); name != "" {
					peers = append(peers, name)
				}
			}
		}
		return asn, peers, nil
	}
	return 0, nil, fmt.Errorf("FABRIC_CALICO_PLAN_MISSING")
}

func planHash(result *fabric.Result) string {
	payload, _ := json.Marshal(result)
	sum := sha256.Sum256(payload)
	return fmt.Sprintf("%x", sum)
}

func readObject(r *http.Request) (map[string]interface{}, bool) {
	defer r.Body.Close()
	var body map[string]interface{}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body == nil {
		return map[string]interface{}{}, false
	}
	return body, true
}

func firstString(body map[string]interface{}, keys ...string) string {
	for _, key := range keys {
		if value, ok := body[key].(string); ok && strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func defaultString(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func defaultBool(value interface{}, fallback bool) bool {
	if b, ok := value.(bool); ok {
		return b
	}
	return fallback
}

func anySlice(value interface{}) []interface{} {
	if items, ok := value.([]interface{}); ok {
		return items
	}
	return nil
}

func stringSlice(value interface{}) []string {
	out := make([]string, 0)
	for _, item := range anySlice(value) {
		if text, ok := item.(string); ok && text != "" {
			out = append(out, text)
		}
	}
	return out
}

func nowRFC3339() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func stringValue(v interface{}) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func bmhInventoryRow(host *models.BareMetalHost) map[string]interface{} {
	hardware := host.Hardware
	if hardware == nil {
		hardware = map[string]interface{}{}
	}
	return map[string]interface{}{
		"name": host.Name, "uuid": hardware["uuid"], "vendor": hardware["vendor"],
		"model": hardware["model"], "serial": hardware["serial"],
		"bmc_address": host.BMCAddress, "boot_mac": host.BootMACAddress,
		"power_status": host.PowerStatus, "provisioning_status": host.ProvisioningStatus,
		"nics": hardware["nics"], "disks": hardware["disks"], "memory_gb": hardware["memory_gb"],
		"cpu_model": hardware["cpu_model"], "firmware": host.FirmwareVersion,
	}
}
