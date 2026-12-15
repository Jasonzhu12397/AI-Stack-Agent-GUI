package api

import (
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
		return true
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
