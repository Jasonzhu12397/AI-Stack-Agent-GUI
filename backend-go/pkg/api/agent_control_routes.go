package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/agentcontrol"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/metal3"
)

var agentControlProcessStartedAt = time.Now().UTC().Format(time.RFC3339)

func (s *Server) registerAgentControlRoutes() {
	s.Mux.HandleFunc("/readyz", s.handleAgentControlReadyz)
	s.Mux.HandleFunc("/api/v1/agent-control/agents", s.handleAgentRegister)
	s.Mux.HandleFunc("/api/v1/agent-control/heartbeats", s.handleAgentHeartbeat)
	s.Mux.HandleFunc("/api/v1/agent-control/commands/claim", s.handleAgentClaim)
	s.Mux.HandleFunc("/api/v1/agent-control/commands/lease/renew", s.handleAgentLeaseRenew)
	s.Mux.HandleFunc("/api/v1/agent-control/commands/results", s.handleAgentResult)
	s.Mux.HandleFunc("/api/v1/agent-control/commands/inspect", s.handlePlatformCommandInspect)
	s.Mux.HandleFunc("/api/v1/agent-control/deployments/checkpoints", s.handleAgentCheckpoint)
	s.Mux.HandleFunc("/api/v1/agent-control/snapshot", s.handleAgentControlSnapshot)
	s.Mux.HandleFunc("/api/v1/control/deployments", s.handlePlatformDeployment)
	s.Mux.HandleFunc("/api/v1/control/commands", s.handlePlatformCommand)
	s.Mux.HandleFunc("/api/v1/control/commands/", s.handlePlatformCommandStatus)
}

func (s *Server) handleAgentControlReadyz(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "GET required")
		return
	}
	if s.AgentControl == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{"status": "unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ready", "service": "cloud-control-agent", "process_started_at": agentControlProcessStartedAt})
}

func (s *Server) agentControlReady(w http.ResponseWriter) bool {
	if s.AgentControl == nil {
		writeAPIError(w, http.StatusServiceUnavailable, "AGENT_CONTROL_UNAVAILABLE", "Cloud Control Agent store is not initialized")
		return false
	}
	return true
}

func (s *Server) requirePlatformKey(w http.ResponseWriter, r *http.Request) bool {
	expected := strings.TrimSpace(os.Getenv("AGENT_CONTROL_PLATFORM_KEY"))
	if expected == "" {
		writeAPIError(
			w,
			http.StatusServiceUnavailable,
			"PLATFORM_KEY_NOT_CONFIGURED",
			"AGENT_CONTROL_PLATFORM_KEY must be configured before platform commands can be accepted",
		)
		return false
	}
	if strings.TrimSpace(r.Header.Get("X-Platform-API-Key")) != expected {
		writeAPIError(w, http.StatusForbidden, "PLATFORM_KEY_INVALID", "X-Platform-API-Key is missing or invalid")
		return false
	}
	return true
}

type agentIdentityPayload struct {
	AgentID        string   `json:"agent_id"`
	Role           string   `json:"role"`
	InstallationID string   `json:"installation_id"`
	ClusterID      string   `json:"cluster_id"`
	InstanceID     string   `json:"instance_id"`
	Sequence       int64    `json:"sequence"`
	Readiness      string   `json:"readiness"`
	Capabilities   []string `json:"capabilities"`
}

func identityFrom(input agentIdentityPayload) agentcontrol.Agent {
	return agentcontrol.Agent{
		ID: input.AgentID, Role: input.Role, InstallationID: input.InstallationID,
		ClusterID: input.ClusterID, InstanceID: input.InstanceID,
	}
}

func (s *Server) handleAgentRegister(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "POST required")
		return
	}
	if !s.agentControlReady(w) {
		return
	}
	var input agentIdentityPayload
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_JSON", "Agent identity is not valid JSON")
		return
	}
	agent, err := s.AgentControl.RegisterAgent(identityFrom(input))
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, "AGENT_REGISTRATION_REJECTED", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]interface{}{"registered": true, "agent": agent})
}

func (s *Server) handleAgentHeartbeat(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "POST required")
		return
	}
	if !s.agentControlReady(w) {
		return
	}
	var input struct {
		Identity     agentIdentityPayload `json:"identity"`
		Sequence     int64                `json:"sequence"`
		Readiness    string               `json:"readiness"`
		Capabilities []string             `json:"capabilities"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_JSON", "Heartbeat is not valid JSON")
		return
	}
	identity := input.Identity
	identity.Sequence = input.Sequence
	if input.Readiness != "" {
		identity.Readiness = input.Readiness
	}
	identity.Capabilities = input.Capabilities
	if identity.AgentID == "" || identity.Role == "" {
		writeAPIError(w, http.StatusBadRequest, "IDENTITY_REQUIRED", "identity.agent_id and identity.role are required")
		return
	}
	if _, err := s.AgentControl.Heartbeat(identityFrom(identity), identity.Sequence, identity.Readiness, identity.Capabilities); err != nil {
		status := http.StatusBadRequest
		if err == agentcontrol.ErrUnauthorized {
			status = http.StatusForbidden
		}
		writeAPIError(w, status, "HEARTBEAT_REJECTED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"acknowledged": true, "server_time": time.Now().UTC().Format(time.RFC3339Nano)})
}

func (s *Server) handleAgentClaim(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "POST required")
		return
	}
	if !s.agentControlReady(w) {
		return
	}
	var input agentIdentityPayload
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_JSON", "Claim request is not valid JSON")
		return
	}
	cmd, err := s.AgentControl.Claim(identityFrom(input))
	if err != nil {
		status := http.StatusBadRequest
		if err == agentcontrol.ErrUnauthorized {
			status = http.StatusForbidden
		}
		writeAPIError(w, status, "CLAIM_REJECTED", err.Error())
		return
	}
	if cmd == nil {
		writeJSON(w, http.StatusOK, map[string]interface{}{"command": nil, "schema_version": "v1"})
		return
	}
	response := s.AgentControl.ClaimResponse(cmd, cmd.Lease.PlainToken)
	response["schema_version"] = "v1"
	writeJSON(w, http.StatusOK, response)
}

func (s *Server) handleAgentLeaseRenew(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "POST required")
		return
	}
	if !s.agentControlReady(w) {
		return
	}
	var input struct {
		agentIdentityPayload
		CommandID  string `json:"command_id"`
		LeaseID    string `json:"lease_id"`
		LeaseToken string `json:"lease_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_JSON", "Lease renewal is not valid JSON")
		return
	}
	expiresAt, err := s.AgentControl.Renew(identityFrom(input.agentIdentityPayload), input.CommandID, input.LeaseID, input.LeaseToken)
	if err != nil {
		status := http.StatusConflict
		if err == agentcontrol.ErrUnauthorized {
			status = http.StatusForbidden
		}
		writeAPIError(w, status, "LEASE_RENEWAL_REJECTED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"renewed": true, "lease_expires_at": expiresAt})
}

func (s *Server) handleAgentResult(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "POST required")
		return
	}
	if !s.agentControlReady(w) {
		return
	}
	var input struct {
		agentIdentityPayload
		CommandID  string                 `json:"command_id"`
		LeaseID    string                 `json:"lease_id"`
		LeaseToken string                 `json:"lease_token"`
		Status     string                 `json:"status"`
		ErrorCode  string                 `json:"error_code"`
		Output     map[string]interface{} `json:"output"`
		Result     map[string]interface{} `json:"result"`
		Retryable  bool                   `json:"retryable"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_JSON", "Result is not valid JSON")
		return
	}
	result := input.Result
	if result == nil {
		result = input.Output
	}
	accepted, err := s.AgentControl.Result(identityFrom(input.agentIdentityPayload), input.CommandID, input.LeaseID, input.LeaseToken, input.Status, input.ErrorCode, result, input.Retryable)
	if err != nil {
		status := http.StatusConflict
		if err == agentcontrol.ErrUnauthorized {
			status = http.StatusForbidden
		}
		writeAPIError(w, status, "RESULT_REJECTED", err.Error())
		return
	}
	if accepted {
		persistTargetKubeAccess(result)
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"accepted": accepted})
}

// persistTargetKubeAccess turns the Target Agent's scoped credential report
// into an encrypted runtime configuration entry. Credentials are never echoed
// back through the snapshot API.
func persistTargetKubeAccess(result map[string]interface{}) {
	access, ok := result["target_kube_access"].(map[string]interface{})
	if !ok {
		return
	}
	api, _ := access["api"].(string)
	token, _ := access["token"].(string)
	caPEM, _ := access["ca_pem"].(string)
	insecure, _ := access["insecure"].(bool)
	if strings.TrimSpace(api) == "" || strings.TrimSpace(token) == "" {
		return
	}
	_ = metal3.SaveTargetKubeAccess(api, token, caPEM, insecure)
}

func (s *Server) handlePlatformCommandInspect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "POST required")
		return
	}
	if !s.requirePlatformKey(w, r) {
		return
	}
	if !s.agentControlReady(w) {
		return
	}
	var input struct {
		CommandID string `json:"command_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil || strings.TrimSpace(input.CommandID) == "" {
		writeAPIError(w, http.StatusBadRequest, "INVALID_JSON", "command_id is required")
		return
	}
	command, err := s.AgentControl.InspectCommand(input.CommandID)
	if err != nil {
		writeAPIError(w, http.StatusNotFound, "COMMAND_NOT_FOUND", "Command was not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"command": command})
}

func (s *Server) handleAgentCheckpoint(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "POST required")
		return
	}
	if !s.agentControlReady(w) {
		return
	}
	var input struct {
		agentIdentityPayload
		DeploymentID     string                 `json:"deployment_id"`
		CommandID        string                 `json:"command_id"`
		LeaseID          string                 `json:"lease_id"`
		LeaseToken       string                 `json:"lease_token"`
		ExpectedPhase    string                 `json:"expected_phase"`
		ExpectedSequence int                    `json:"expected_sequence"`
		Phase            string                 `json:"phase"`
		StateDigest      string                 `json:"state_digest"`
		Evidence         map[string]interface{} `json:"evidence"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_JSON", "Checkpoint is not valid JSON")
		return
	}
	deployment, err := s.AgentControl.PersistCheckpoint(identityFrom(input.agentIdentityPayload), input.DeploymentID, input.CommandID, input.LeaseID, input.LeaseToken, input.ExpectedPhase, input.ExpectedSequence, input.Phase, input.Evidence, input.StateDigest)
	if err != nil {
		status := http.StatusConflict
		if err == agentcontrol.ErrUnauthorized {
			status = http.StatusForbidden
		}
		writeAPIError(w, status, "CHECKPOINT_REJECTED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"persisted": true,
		"deployment": map[string]interface{}{
			"deployment_id": deployment.ID, "phase": deployment.Phase,
			"sequence": deployment.Sequence, "state_digest": deployment.StateDigest,
		},
	})
}

func (s *Server) handleAgentControlSnapshot(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "GET required")
		return
	}
	if !s.agentControlReady(w) {
		return
	}
	writeJSON(w, http.StatusOK, s.AgentControl.Snapshot())
}

func (s *Server) handlePlatformDeployment(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "POST required")
		return
	}
	if !s.agentControlReady(w) || !s.requirePlatformKey(w, r) {
		return
	}
	var input struct {
		DeploymentID  string                 `json:"deployment_id"`
		ClusterID     string                 `json:"cluster_id"`
		EphAgentID    string                 `json:"eph_agent_id"`
		TargetAgentID string                 `json:"target_agent_id"`
		Spec          map[string]interface{} `json:"spec"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_JSON", "Deployment is not valid JSON")
		return
	}
	deployment, err := s.AgentControl.CreateDeployment(input.DeploymentID, input.ClusterID, input.EphAgentID, input.TargetAgentID)
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, "DEPLOYMENT_REJECTED", err.Error())
		return
	}
	if input.Spec != nil {
		deployment, err = s.AgentControl.SetSpec(input.DeploymentID, input.Spec)
		if err != nil {
			writeAPIError(w, http.StatusInternalServerError, "DEPLOYMENT_SPEC_FAILED", err.Error())
			return
		}
	}
	writeJSON(w, http.StatusAccepted, map[string]interface{}{"deployment": deployment})
}

func (s *Server) handlePlatformCommandStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "GET required")
		return
	}
	if !s.requirePlatformKey(w, r) || !s.agentControlReady(w) {
		return
	}
	commandID := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/control/commands/"), "/")
	if commandID == "" || strings.Contains(commandID, "/") {
		writeAPIError(w, http.StatusNotFound, "COMMAND_NOT_FOUND", "Command not found")
		return
	}
	command, ok := s.AgentControl.CommandStatus(commandID)
	if !ok || command.Action != "target.network.host.reconcile" {
		writeAPIError(w, http.StatusNotFound, "COMMAND_NOT_FOUND", "Command not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"command_id": command.ID,
		"deployment_id": command.DeploymentID,
		"target_agent_id": command.TargetAgentID,
		"action": command.Action,
		"status": command.Status,
		"result": command.Result,
		"last_error": command.LastError,
		"completed_at": command.CompletedAt,
	})
}

func (s *Server) handlePlatformCommand(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAPIError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "POST required")
		return
	}
	if !s.agentControlReady(w) || !s.requirePlatformKey(w, r) {
		return
	}
	var input struct {
		DeploymentID   string                 `json:"deployment_id"`
		TargetAgentID  string                 `json:"target_agent_id"`
		RequiredRole   string                 `json:"required_role"`
		Action         string                 `json:"action"`
		IdempotencyKey string                 `json:"idempotency_key"`
		Payload        map[string]interface{} `json:"payload"`
		ApprovalDigest string                 `json:"approval_digest"`
		TTLSeconds     int                    `json:"ttl_seconds"`
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_JSON", "Command is not valid JSON")
		return
	}
	if len(input.ApprovalDigest) != 64 {
		writeAPIError(w, http.StatusBadRequest, "APPROVAL_DIGEST_INVALID", "approval_digest must be a 64-character SHA-256 digest")
		return
	}
	ttl := time.Duration(input.TTLSeconds) * time.Second
	command, err := s.AgentControl.Enqueue(input.DeploymentID, input.TargetAgentID, input.RequiredRole, input.Action, input.IdempotencyKey, input.Payload, input.ApprovalDigest, ttl)
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, "COMMAND_REJECTED", fmt.Sprintf("%s", err))
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]interface{}{"command_id": command.ID, "status": command.Status, "deployment_id": command.DeploymentID})
}

func (s *Server) agentSnapshotParts() ([]*agentcontrol.Agent, []*agentcontrol.Command) {
	if s.AgentControl == nil {
		return nil, nil
	}
	snapshot := s.AgentControl.Snapshot()
	agents, _ := snapshot["agents"].([]*agentcontrol.Agent)
	commands, _ := snapshot["commands"].([]*agentcontrol.Command)
	return agents, commands
}

func (s *Server) liveDualAgentStatus() map[string]interface{} {
	agents, commands := s.agentSnapshotParts()
	describe := func(role, label string) map[string]interface{} {
		var agent *agentcontrol.Agent
		for _, candidate := range agents {
			if strings.EqualFold(candidate.Role, role) {
				agent = candidate
				break
			}
		}
		if agent == nil {
			return map[string]interface{}{
				"id": "", "name": label, "role": strings.ToUpper(role), "location": "",
				"status": "OFFLINE", "version": "", "pod_name": "", "namespace": "",
				"heartbeat": "", "active_tasks": []string{}, "registered": false,
				"metrics": map[string]interface{}{"heartbeat_age_seconds": nil, "commands_total": 0, "commands_failed": 0},
			}
		}
		ready := strings.EqualFold(agent.Readiness, "ready")
		total, failed := 0, 0
		active := make([]string, 0)
		for _, command := range commands {
			if command.TargetAgentID != agent.ID && !strings.EqualFold(command.RequiredRole, role) {
				continue
			}
			total++
			switch strings.ToLower(command.Status) {
			case "failed", "expired", "cancelled":
				failed++
			case "leased", "running":
				active = append(active, command.Action)
			}
		}
		status := "STALE"
		if ready {
			status = "ONLINE"
		}
		return map[string]interface{}{
			"id": agent.ID, "name": label, "role": strings.ToUpper(agent.Role),
			"location": agent.InstanceID, "status": status, "version": "",
			"pod_name": agent.InstanceID, "namespace": agent.ClusterID,
			"heartbeat": agent.LastHeartbeatAt, "active_tasks": active, "registered": true,
			"metrics": map[string]interface{}{
				"readiness": agent.Readiness, "commands_total": total, "commands_failed": failed,
				"capabilities": agent.Capabilities, "ironic_state": "UNKNOWN",
				"dhcp_leases_active": nil, "cpu_usage_percent": nil, "mem_rss_mb": nil,
			},
		}
	}
	return map[string]interface{}{
		"bootstrap_agent":     describe("eph", "EPH Bootstrap Agent"),
		"target_agent":        describe("target", "Target Cluster Agent"),
		"source":              "agent-control-snapshot",
		"simulation_baseline": false,
	}
}

func (s *Server) liveAgentStatus() map[string]interface{} {
	dual := s.liveDualAgentStatus()
	eph := dual["bootstrap_agent"].(map[string]interface{})
	metrics := eph["metrics"].(map[string]interface{})
	return map[string]interface{}{
		"name": eph["name"], "version": eph["version"], "status": eph["status"],
		"last_heartbeat": eph["heartbeat"], "mtls_state": "UNKNOWN",
		"cpu_usage_percent": nil, "memory_used_mb": nil,
		"autonomous_decisions_count": metrics["commands_total"],
		"active_reconciliations":     eph["active_tasks"], "registered": eph["registered"],
		"source": "agent-control-snapshot",
	}
}

func (s *Server) livePodDaemons() map[string]interface{} {
	dual := s.liveDualAgentStatus()
	convert := func(value interface{}) map[string]interface{} {
		agent := value.(map[string]interface{})
		metrics := agent["metrics"].(map[string]interface{})
		return map[string]interface{}{
			"agent_id": agent["id"], "pod_name": agent["pod_name"], "namespace": agent["namespace"],
			"node_name": agent["location"], "role": agent["role"], "status": agent["status"],
			"current_phase": func() string {
				tasks, _ := agent["active_tasks"].([]string)
				if len(tasks) == 0 {
					return "IDLE"
				}
				return tasks[0]
			}(),
			"is_pivot_completed": nil, "agent_kind": "AGENT_CONTROL_REGISTERED",
			"pod_execution_mode": "UNKNOWN", "capabilities": metrics["capabilities"],
			"last_heartbeat": agent["heartbeat"], "registered": agent["registered"],
			"source": "agent-control-snapshot",
		}
	}
	return map[string]interface{}{
		"agent_1_eph_node": convert(dual["bootstrap_agent"]),
		"agent_2_target":   convert(dual["target_agent"]),
		"source":           "agent-control-snapshot",
	}
}

func manualActionsFor(input string) (string, bool) {
	command := strings.ToLower(input)
	switch {
	case strings.Contains(command, "controlstack"):
		return "eph.controlstack.apply", true
	case strings.Contains(command, "capi"):
		return "eph.capi.cluster.apply", true
	case strings.Contains(command, "bmh") || strings.Contains(command, "host") || strings.Contains(command, "ironic"):
		return "metal3.host.inspect", true
	case strings.Contains(command, "preflight") || strings.Contains(command, "网络"):
		return "eph.preflight", true
	default:
		return "", false
	}
}

func (s *Server) queueManualAgentCommand(input string) (map[string]interface{}, int, error) {
	action, ok := manualActionsFor(input)
	if !ok {
		return nil, http.StatusBadRequest, fmt.Errorf("unsupported command: only preflight, controlstack, capi and bmh inspection map to registered agent actions")
	}
	if s.AgentControl == nil {
		return nil, http.StatusServiceUnavailable, fmt.Errorf("agent control store is unavailable")
	}
	agents, _ := s.agentSnapshotParts()
	var agent *agentcontrol.Agent
	for _, candidate := range agents {
		if candidate.Role == "eph" && candidate.Readiness == "ready" {
			agent = candidate
			break
		}
	}
	if agent == nil {
		return nil, http.StatusConflict, fmt.Errorf("no ready EPH agent is registered; the command was not queued")
	}
	payload := map[string]interface{}{"command": input, "source": "gui-console"}
	body, _ := json.Marshal(payload)
	digest := sha256.Sum256(body)
	deploymentID := fmt.Sprintf("manual-%s-%d", agent.ID, time.Now().UTC().UnixNano())
	if _, err := s.AgentControl.CreateDeployment(deploymentID, agent.ClusterID, agent.ID, ""); err != nil {
		return nil, http.StatusBadRequest, err
	}
	if _, err := s.AgentControl.SetSpec(deploymentID, map[string]interface{}{"cluster_id": agent.ClusterID, "console_command": input}); err != nil {
		return nil, http.StatusBadRequest, err
	}
	payload["deployment_id"] = deploymentID
	command, err := s.AgentControl.Enqueue(deploymentID, agent.ID, "eph", action, "gui-console:"+deploymentID, payload, hex.EncodeToString(digest[:]), 10*time.Minute)
	if err != nil {
		return nil, http.StatusBadRequest, err
	}
	return map[string]interface{}{
		"decision":        fmt.Sprintf("Queued %s to EPH agent %s as command %s", action, agent.ID, command.ID),
		"actions_taken":   []string{action},
		"command_id":      command.ID,
		"status":          command.Status,
		"execution_state": "QUEUED",
		"agent_id":        agent.ID,
		"deployment_id":   deploymentID,
	}, http.StatusOK, nil
}
