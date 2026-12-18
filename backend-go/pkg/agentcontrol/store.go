package agentcontrol

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	statusQueued    = "queued"
	statusLeased    = "leased"
	statusCompleted = "completed"
	statusFailed    = "failed"

	defaultLeaseSeconds = 60
	defaultCommandTTL   = 30 * time.Minute
)

var (
	ErrUnauthorized    = errors.New("agent identity is not authorized for this operation")
	ErrLease           = errors.New("command lease is missing, expired or owned by another agent")
	ErrCheckpoint      = errors.New("deployment checkpoint does not match the active phase and sequence")
	ErrCommandNotFound = errors.New("command was not found")
)

type Agent struct {
	ID              string   `json:"agent_id"`
	Role            string   `json:"role"`
	InstallationID  string   `json:"installation_id"`
	ClusterID       string   `json:"cluster_id,omitempty"`
	InstanceID      string   `json:"instance_id,omitempty"`
	Readiness       string   `json:"readiness"`
	Capabilities    []string `json:"capabilities"`
	LastSequence    int64    `json:"last_sequence"`
	LastHeartbeatAt string   `json:"last_heartbeat_at"`
}

type Deployment struct {
	ID              string                 `json:"deployment_id"`
	ClusterID       string                 `json:"cluster_id,omitempty"`
	Phase           string                 `json:"phase"`
	Sequence        int                    `json:"sequence"`
	State           map[string]interface{} `json:"state"`
	StateDigest     string                 `json:"state_digest,omitempty"`
	EphAgentID      string                 `json:"eph_agent_id,omitempty"`
	TargetAgentID   string                 `json:"target_agent_id,omitempty"`
	CreatedAt       string                 `json:"created_at"`
	UpdatedAt       string                 `json:"updated_at"`
	LastError       string                 `json:"last_error,omitempty"`
	LastCheckpoint  string                 `json:"last_checkpoint_at,omitempty"`
	CompletedPhases []string               `json:"completed_phases"`
}

type Lease struct {
	ID         string `json:"lease_id"`
	TokenHash  string `json:"-"`
	PlainToken string `json:"-"`
	ExpiresAt  string `json:"expires_at"`
	AgentID    string `json:"agent_id"`
	Instance   string `json:"instance_id,omitempty"`
}

type Command struct {
	ID                 string                 `json:"command_id"`
	DeploymentID       string                 `json:"deployment_id"`
	TargetAgentID      string                 `json:"target_agent_id,omitempty"`
	RequiredRole       string                 `json:"required_role"`
	Action             string                 `json:"action"`
	IdempotencyKey     string                 `json:"idempotency_key"`
	Payload            map[string]interface{} `json:"payload"`
	ApprovalDigest     string                 `json:"approval_digest,omitempty"`
	Status             string                 `json:"status"`
	Lease              *Lease                 `json:"lease,omitempty"`
	DeadlineAt         string                 `json:"deadline_at"`
	CreatedAt          string                 `json:"created_at"`
	UpdatedAt          string                 `json:"updated_at"`
	CompletedAt        string                 `json:"completed_at,omitempty"`
	Attempts           int                    `json:"attempts"`
	Result             map[string]interface{} `json:"result,omitempty"`
	LastError          string                 `json:"last_error,omitempty"`
	DeploymentPhase    string                 `json:"deployment_phase,omitempty"`
	DeploymentSequence int                    `json:"deployment_sequence"`
}

type persistedState struct {
	SchemaVersion int                    `json:"schema_version"`
	Agents        map[string]*Agent      `json:"agents"`
	Deployments   map[string]*Deployment `json:"deployments"`
	Commands      map[string]*Command    `json:"commands"`
}

type Service struct {
	mu          sync.Mutex
	path        string
	agents      map[string]*Agent
	deployments map[string]*Deployment
	commands    map[string]*Command
	idempotent  map[string]string
}

func New(path string) (*Service, error) {
	if strings.TrimSpace(path) == "" {
		path = filepath.Join(".data", "agent-control.json")
	}
	s := &Service{
		path:        path,
		agents:      map[string]*Agent{},
		deployments: map[string]*Deployment{},
		commands:    map[string]*Command{},
		idempotent:  map[string]string{},
	}
	if err := s.load(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Service) load() error {
	raw, err := os.ReadFile(s.path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	var state persistedState
	if err := json.Unmarshal(raw, &state); err != nil {
		return fmt.Errorf("decode %s: %w", s.path, err)
	}
	if state.Agents != nil {
		s.agents = state.Agents
	}
	if state.Deployments != nil {
		s.deployments = state.Deployments
	}
	if state.Commands != nil {
		s.commands = state.Commands
	}
	for id, cmd := range s.commands {
		if cmd.IdempotencyKey != "" {
			s.idempotent[cmd.IdempotencyKey] = id
		}
		if cmd.Lease != nil && cmd.Status == statusLeased && leaseExpired(cmd.Lease, time.Now().UTC()) {
			cmd.Status = statusQueued
			cmd.Lease = nil
		}
	}
	return nil
}

func (s *Service) saveLocked() error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	state := persistedState{SchemaVersion: 1, Agents: s.agents, Deployments: s.deployments, Commands: s.commands}
	raw, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func nowISO() string { return time.Now().UTC().Format(time.RFC3339Nano) }

func parseTime(value string) time.Time {
	t, _ := time.Parse(time.RFC3339Nano, value)
	return t
}

func leaseExpired(lease *Lease, now time.Time) bool {
	if lease == nil {
		return true
	}
	return !parseTime(lease.ExpiresAt).After(now)
}

func randomToken() (string, string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", err
	}
	token := hex.EncodeToString(buf)
	sum := sha256.Sum256([]byte(token))
	return token, hex.EncodeToString(sum[:]), nil
}

func tokenDigest(token string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(token)))
	return hex.EncodeToString(sum[:])
}

func newUUID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	buf[6] = (buf[6] & 0x0f) | 0x40
	buf[8] = (buf[8] & 0x3f) | 0x80
	return fmt.Sprintf("%s-%s-%s-%s-%s", hex.EncodeToString(buf[0:4]), hex.EncodeToString(buf[4:6]), hex.EncodeToString(buf[6:8]), hex.EncodeToString(buf[8:10]), hex.EncodeToString(buf[10:16]))
}

func roleForAction(action string) (string, bool) {
	switch {
	case strings.HasPrefix(action, "eph."), strings.HasPrefix(action, "metal3.host."):
		return "eph", true
	case strings.HasPrefix(action, "target."), strings.HasPrefix(action, "cluster."):
		return "target", true
	default:
		return "", false
	}
}

func actionAllowed(role, action string) bool {
	owner, ok := roleForAction(action)
	return ok && owner == role
}

var phaseOrder = []string{
	"not_started",
	"eph_single_node_ready",
	"control_stack_ready",
	"bmh_registered",
	"bmh_ready",
	"target_control_plane_applied",
	"target_control_plane_ready",
	"target_agent_ready",
	"capi_pivot_verified",
	"bmh_registry_migrated",
	"eph_cleanup_verified",
	"worker_provisioning",
	"workers_ready",
	"network_ready",
	"completed",
}

func phaseIndex(phase string) int {
	for i, p := range phaseOrder {
		if p == phase {
			return i
		}
	}
	return -1
}

type dispatchStep struct {
	Role   string
	Action string
	Next   string
}

var dispatchTable = map[string]dispatchStep{
	"not_started":                  {"eph", "eph.preflight", "eph_single_node_ready"},
	"eph_single_node_ready":        {"eph", "eph.controlstack.apply", "control_stack_ready"},
	"control_stack_ready":          {"eph", "eph.metal3.bmh.apply", "bmh_registered"},
	"bmh_registered":               {"eph", "eph.metal3.bmh.wait_ready", "bmh_ready"},
	"bmh_ready":                    {"eph", "eph.capi.cluster.apply", "target_control_plane_applied"},
	"target_control_plane_applied": {"eph", "eph.capi.cluster.wait_ready", "target_control_plane_ready"},
	"target_control_plane_ready":   {"eph", "eph.target.agent.bootstrap", "target_agent_ready"},
	"target_agent_ready":           {"target", "target.capi.pivot", "capi_pivot_verified"},
	"capi_pivot_verified":          {"target", "target.metal3.verify_ownership", "bmh_registry_migrated"},
	"bmh_registry_migrated":        {"target", "target.eph.cleanup", "eph_cleanup_verified"},
	"eph_cleanup_verified":         {"target", "target.worker.provision", "worker_provisioning"},
	"worker_provisioning":          {"target", "target.handoff.evaluate", "workers_ready"},
	"workers_ready":                {"target", "target.network.apply", "network_ready"},
	"network_ready":                {"target", "target.handoff.evaluate", "completed"},
}

func (s *Service) RegisterAgent(input Agent) (*Agent, error) {
	id := strings.TrimSpace(input.ID)
	role := strings.ToLower(strings.TrimSpace(input.Role))
	if id == "" || (role != "eph" && role != "target") {
		return nil, fmt.Errorf("agent_id and role eph|target are required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	agent, ok := s.agents[id]
	if ok && agent.Role != role {
		return nil, fmt.Errorf("agent %s is already registered as %s", id, agent.Role)
	}
	if !ok {
		agent = &Agent{ID: id, Role: role}
		s.agents[id] = agent
	}
	agent.InstallationID = strings.TrimSpace(input.InstallationID)
	agent.ClusterID = strings.TrimSpace(input.ClusterID)
	agent.InstanceID = strings.TrimSpace(input.InstanceID)
	if agent.Readiness == "" {
		agent.Readiness = "unknown"
	}
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	copy := *agent
	return &copy, nil
}

func (s *Service) Heartbeat(input Agent, sequence int64, readiness string, capabilities []string) (*Agent, error) {
	id := strings.TrimSpace(input.ID)
	role := strings.ToLower(strings.TrimSpace(input.Role))
	if id == "" || (role != "eph" && role != "target") {
		return nil, fmt.Errorf("agent_id and role are required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	agent, ok := s.agents[id]
	if !ok {
		// Heartbeats are not a registration mechanism: an unknown agent must
		// be explicitly registered first, otherwise anyone could mint an
		// identity by sending a heartbeat with an arbitrary id.
		return nil, ErrUnauthorized
	}
	if agent.Role != role {
		return nil, ErrUnauthorized
	}
	if input.InstallationID != "" {
		agent.InstallationID = input.InstallationID
	}
	if input.ClusterID != "" {
		agent.ClusterID = input.ClusterID
	}
	if input.InstanceID != "" {
		agent.InstanceID = input.InstanceID
	}
	agent.LastSequence = sequence
	agent.Readiness = readiness
	agent.Capabilities = append([]string(nil), capabilities...)
	agent.LastHeartbeatAt = nowISO()
	s.tryDispatchLocked("")
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	copy := *agent
	return &copy, nil
}

func (s *Service) CreateDeployment(deploymentID, clusterID, ephAgentID, targetAgentID string) (*Deployment, error) {
	deploymentID = strings.TrimSpace(deploymentID)
	if deploymentID == "" {
		return nil, fmt.Errorf("deployment_id is required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	dep, ok := s.deployments[deploymentID]
	if !ok {
		dep = &Deployment{
			ID: deploymentID, ClusterID: strings.TrimSpace(clusterID), Phase: "not_started",
			Sequence: 0, State: map[string]interface{}{}, CreatedAt: nowISO(), UpdatedAt: nowISO(),
			CompletedPhases: []string{},
		}
		s.deployments[deploymentID] = dep
	}
	if ephAgentID != "" {
		dep.EphAgentID = ephAgentID
	}
	if targetAgentID != "" {
		dep.TargetAgentID = targetAgentID
	}
	if dep.State == nil {
		dep.State = map[string]interface{}{}
	}
	dep.UpdatedAt = nowISO()
	s.tryDispatchLocked(deploymentID)
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	copy := *dep
	return &copy, nil
}

func (s *Service) Enqueue(deploymentID, targetAgentID, role, action, idempotencyKey string, payload map[string]interface{}, approvalDigest string, ttl time.Duration) (*Command, error) {
	deploymentID = strings.TrimSpace(deploymentID)
	role = strings.ToLower(strings.TrimSpace(role))
	action = strings.TrimSpace(action)
	if deploymentID == "" || role == "" || action == "" {
		return nil, fmt.Errorf("deployment_id, required_role and action are required")
	}
	if !actionAllowed(role, action) {
		return nil, fmt.Errorf("action %q is not owned by role %q", action, role)
	}
	if idempotencyKey == "" {
		idempotencyKey = deploymentID + ":" + role + ":" + action + ":" + fmt.Sprint(time.Now().UnixNano())
	}
	if ttl <= 0 {
		ttl = defaultCommandTTL
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	dep, ok := s.deployments[deploymentID]
	if !ok {
		dep = &Deployment{ID: deploymentID, Phase: "not_started", Sequence: 0, State: map[string]interface{}{}, CreatedAt: nowISO(), UpdatedAt: nowISO()}
		s.deployments[deploymentID] = dep
	}
	if role == "eph" && dep.EphAgentID == "" {
		dep.EphAgentID = targetAgentID
	}
	if role == "target" && dep.TargetAgentID == "" {
		dep.TargetAgentID = targetAgentID
	}
	if existingID, exists := s.idempotent[idempotencyKey]; exists {
		if cmd, found := s.commands[existingID]; found && cmd.Status != statusFailed {
			return cmd, nil
		}
	}
	now := time.Now().UTC()
	cmd := &Command{
		ID: newUUID(), DeploymentID: deploymentID, TargetAgentID: strings.TrimSpace(targetAgentID),
		RequiredRole: role, Action: action, IdempotencyKey: idempotencyKey,
		Payload: payload, ApprovalDigest: approvalDigest, Status: statusQueued,
		DeadlineAt: now.Add(ttl).Format(time.RFC3339Nano), CreatedAt: now.Format(time.RFC3339Nano),
		UpdatedAt: now.Format(time.RFC3339Nano), DeploymentPhase: dep.Phase, DeploymentSequence: dep.Sequence,
	}
	s.commands[cmd.ID] = cmd
	s.idempotent[idempotencyKey] = cmd.ID
	dep.UpdatedAt = now.Format(time.RFC3339Nano)
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	copy := *cmd
	return &copy, nil
}

func (s *Service) Claim(agent Agent) (*Command, error) {
	id := strings.TrimSpace(agent.ID)
	role := strings.ToLower(strings.TrimSpace(agent.Role))
	if id == "" || (role != "eph" && role != "target") {
		return nil, fmt.Errorf("agent identity is required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	registered, ok := s.agents[id]
	if !ok || registered.Role != role {
		return nil, ErrUnauthorized
	}
	now := time.Now().UTC()
	for _, cmd := range s.commands {
		if cmd.Status == statusLeased && leaseExpired(cmd.Lease, now) {
			cmd.Status = statusQueued
			cmd.Lease = nil
			cmd.UpdatedAt = now.Format(time.RFC3339Nano)
		}
	}
	var candidates []*Command
	for _, cmd := range s.commands {
		if cmd.Status != statusQueued || cmd.RequiredRole != role {
			continue
		}
		if cmd.TargetAgentID != "" && cmd.TargetAgentID != id {
			continue
		}
		dep, exists := s.deployments[cmd.DeploymentID]
		if !exists || dep.Phase == "completed" {
			continue
		}
		if role == "target" && registered.ClusterID != "" && dep.ClusterID != "" && dep.ClusterID != registered.ClusterID {
			continue
		}
		candidates = append(candidates, cmd)
	}
	if len(candidates) == 0 {
		return nil, nil
	}
	sort.Slice(candidates, func(i, j int) bool { return candidates[i].CreatedAt < candidates[j].CreatedAt })
	cmd := candidates[0]
	dep := s.deployments[cmd.DeploymentID]
	token, digest, err := randomToken()
	if err != nil {
		return nil, err
	}
	leaseSeconds := defaultLeaseSeconds
	expiry := now.Add(time.Duration(leaseSeconds) * time.Second)
	if deadline := parseTime(cmd.DeadlineAt); !deadline.IsZero() && expiry.After(deadline) {
		expiry = deadline
	}
	if !expiry.After(now) {
		cmd.Status = statusFailed
		cmd.LastError = "command deadline exceeded before dispatch"
		cmd.UpdatedAt = now.Format(time.RFC3339Nano)
		_ = s.saveLocked()
		return nil, fmt.Errorf("command deadline exceeded")
	}
	cmd.Status = statusLeased
	cmd.Attempts++
	cmd.UpdatedAt = now.Format(time.RFC3339Nano)
	cmd.DeploymentPhase = dep.Phase
	cmd.DeploymentSequence = dep.Sequence
	cmd.Lease = &Lease{ID: newUUID(), TokenHash: digest, PlainToken: token, ExpiresAt: expiry.Format(time.RFC3339Nano), AgentID: id, Instance: agent.InstanceID}
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	copy := *cmd
	copy.Payload = cloneMap(cmd.Payload)
	lease := *cmd.Lease
	lease.TokenHash = ""
	copy.Lease = &lease
	return &copy, nil
}

func (s *Service) ClaimResponse(cmd *Command, token string) map[string]interface{} {
	deployment := s.Deployment(cmd.DeploymentID)
	response := map[string]interface{}{
		"command": map[string]interface{}{
			"command_id":      cmd.ID,
			"deployment_id":   cmd.DeploymentID,
			"action":          cmd.Action,
			"payload":         cmd.Payload,
			"approval_digest": cmd.ApprovalDigest,
			"lease": map[string]interface{}{
				"lease_id":   cmd.Lease.ID,
				"token":      token,
				"expires_at": cmd.Lease.ExpiresAt,
			},
			"deployment_checkpoint": map[string]interface{}{
				"phase":    cmd.DeploymentPhase,
				"sequence": cmd.DeploymentSequence,
			},
			"deadline_at": cmd.DeadlineAt,
		},
	}
	if deployment != nil {
		response["deployment"] = map[string]interface{}{
			"deployment_id": deployment.ID,
			"phase":         deployment.Phase,
			"sequence":      deployment.Sequence,
		}
	}
	return response
}

func (s *Service) Renew(agent Agent, commandID, leaseID, token string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cmd, ok := s.commands[commandID]
	if !ok || cmd.Lease == nil || cmd.Lease.ID != leaseID || cmd.Lease.AgentID != strings.TrimSpace(agent.ID) {
		return "", ErrLease
	}
	if cmd.Status != statusLeased || tokenDigest(token) != cmd.Lease.TokenHash {
		return "", ErrLease
	}
	now := time.Now().UTC()
	if leaseExpired(cmd.Lease, now) {
		cmd.Status = statusQueued
		cmd.Lease = nil
		_ = s.saveLocked()
		return "", ErrLease
	}
	expiry := now.Add(defaultLeaseSeconds * time.Second)
	if deadline := parseTime(cmd.DeadlineAt); !deadline.IsZero() && expiry.After(deadline) {
		expiry = deadline
	}
	if !expiry.After(now) {
		return "", fmt.Errorf("command deadline exceeded")
	}
	cmd.Lease.ExpiresAt = expiry.Format(time.RFC3339Nano)
	cmd.UpdatedAt = now.Format(time.RFC3339Nano)
	if err := s.saveLocked(); err != nil {
		return "", err
	}
	return cmd.Lease.ExpiresAt, nil
}

func (s *Service) Result(agent Agent, commandID, leaseID, token, status, errorCode string, result map[string]interface{}, retryable bool) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cmd, ok := s.commands[commandID]
	if !ok || cmd.Lease == nil || cmd.Lease.ID != leaseID || cmd.Lease.AgentID != strings.TrimSpace(agent.ID) {
		return false, ErrLease
	}
	if tokenDigest(token) != cmd.Lease.TokenHash {
		return false, ErrLease
	}
	now := time.Now().UTC()
	if cmd.Status == statusCompleted || cmd.Status == statusFailed {
		return true, nil
	}
	if leaseExpired(cmd.Lease, now) {
		return false, ErrLease
	}
	cmd.Result = cloneMap(result)
	cmd.LastError = errorCode
	cmd.UpdatedAt = now.Format(time.RFC3339Nano)
	cmd.Lease = nil
	if status == "succeeded" || status == "success" {
		cmd.Status = statusCompleted
		cmd.CompletedAt = cmd.UpdatedAt
	} else if retryable && cmd.Attempts < 3 {
		cmd.Status = statusQueued
		if errorCode != "" {
			cmd.LastError = errorCode
		}
	} else {
		cmd.Status = statusFailed
		cmd.CompletedAt = cmd.UpdatedAt
		if dep, found := s.deployments[cmd.DeploymentID]; found {
			dep.LastError = errorCode
			dep.UpdatedAt = cmd.UpdatedAt
		}
	}
	s.tryDispatchLocked(cmd.DeploymentID)
	if err := s.saveLocked(); err != nil {
		return false, err
	}
	return true, nil
}

func (s *Service) PersistCheckpoint(agent Agent, deploymentID, commandID, leaseID, token, expectedPhase string, expectedSequence int, phase string, evidence map[string]interface{}, digest string) (*Deployment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cmd, ok := s.commands[commandID]
	if !ok || cmd.DeploymentID != deploymentID || cmd.Lease == nil || cmd.Lease.ID != leaseID || cmd.Lease.AgentID != strings.TrimSpace(agent.ID) {
		return nil, ErrLease
	}
	if cmd.Status != statusLeased || tokenDigest(token) != cmd.Lease.TokenHash || leaseExpired(cmd.Lease, time.Now().UTC()) {
		return nil, ErrLease
	}
	dep, ok := s.deployments[deploymentID]
	if !ok || dep.Phase != expectedPhase || dep.Sequence != expectedSequence {
		return nil, ErrCheckpoint
	}
	nextIndex, currentIndex := phaseIndex(phase), phaseIndex(dep.Phase)
	if nextIndex < 0 || currentIndex < 0 || nextIndex != currentIndex+1 {
		return nil, fmt.Errorf("phase %q cannot follow %q", phase, dep.Phase)
	}
	if evidence == nil {
		evidence = map[string]interface{}{}
	}
	dep.Phase = phase
	dep.Sequence++
	dep.StateDigest = digest
	dep.LastCheckpoint = nowISO()
	dep.UpdatedAt = dep.LastCheckpoint
	dep.State[phase] = cloneMap(evidence)
	dep.CompletedPhases = append(dep.CompletedPhases, phase)
	dep.LastError = ""
	cmd.DeploymentPhase = dep.Phase
	cmd.DeploymentSequence = dep.Sequence
	s.tryDispatchLocked(deploymentID)
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	copy := *dep
	copy.State = cloneMap(dep.State)
	return &copy, nil
}

func (s *Service) tryDispatchLocked(onlyDeployment string) {
	for id, dep := range s.deployments {
		if onlyDeployment != "" && id != onlyDeployment {
			continue
		}
		if dep.Phase == "completed" || strings.HasPrefix(dep.ID, "pod-build-") {
			continue
		}
		skip := false
		for _, cmd := range s.commands {
			if cmd.DeploymentID == id && (cmd.Status == statusQueued || cmd.Status == statusLeased) {
				skip = true
				break
			}
		}
		if skip {
			continue
		}
		step, ok := dispatchTable[dep.Phase]
		if !ok {
			continue
		}
		agentID := ""
		if step.Role == "eph" {
			agentID = dep.EphAgentID
		} else {
			agentID = dep.TargetAgentID
		}
		if agentID == "" {
			agentID = s.selectAgentLocked(step.Role, dep.ClusterID)
		}
		if agentID == "" {
			continue
		}
		action := step.Action
		idempotency := "ai-agent-stack:" + dep.ID + ":" + action + ":" + step.Next
		if _, exists := s.idempotent[idempotency]; exists {
			continue
		}
		payload := s.dispatchPayloadLocked(dep)
		now := time.Now().UTC()
		cmd := &Command{
			ID: newUUID(), DeploymentID: dep.ID, TargetAgentID: agentID, RequiredRole: step.Role,
			Action: action, IdempotencyKey: idempotency, Payload: payload, Status: statusQueued,
			DeadlineAt: now.Add(defaultCommandTTL).Format(time.RFC3339Nano), CreatedAt: now.Format(time.RFC3339Nano),
			UpdatedAt: now.Format(time.RFC3339Nano), DeploymentPhase: dep.Phase, DeploymentSequence: dep.Sequence,
		}
		s.commands[cmd.ID] = cmd
		s.idempotent[idempotency] = cmd.ID
		if step.Role == "eph" {
			dep.EphAgentID = agentID
		} else {
			dep.TargetAgentID = agentID
		}
		dep.UpdatedAt = cmd.CreatedAt
	}
}

func (s *Service) selectAgentLocked(role, clusterID string) string {
	bestID, bestTime := "", ""
	for id, agent := range s.agents {
		if agent.Role != role || agent.Readiness != "ready" {
			continue
		}
		if role == "target" && clusterID != "" && agent.ClusterID != "" && agent.ClusterID != clusterID {
			continue
		}
		if agent.LastHeartbeatAt > bestTime {
			bestID, bestTime = id, agent.LastHeartbeatAt
		}
	}
	return bestID
}

func (s *Service) dispatchPayloadLocked(dep *Deployment) map[string]interface{} {
	payload := map[string]interface{}{"deployment_id": dep.ID}
	for k, v := range dep.State {
		if k == "spec" {
			if spec, ok := v.(map[string]interface{}); ok {
				for key, value := range spec {
					payload[key] = value
				}
			}
		}
	}
	return payload
}

func (s *Service) SetSpec(deploymentID string, spec map[string]interface{}) (*Deployment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	dep, ok := s.deployments[deploymentID]
	if !ok {
		return nil, fmt.Errorf("deployment %s does not exist", deploymentID)
	}
	if spec == nil {
		spec = map[string]interface{}{}
	}
	spec["deployment_id"] = deploymentID
	dep.State["spec"] = cloneMap(spec)
	dep.UpdatedAt = nowISO()
	for _, cmd := range s.commands {
		if cmd.DeploymentID != deploymentID || cmd.Status != statusQueued {
			continue
		}
		if cmd.Action == "eph.preflight" {
			cmd.Payload = s.dispatchPayloadLocked(dep)
		}
	}
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	copy := *dep
	copy.State = cloneMap(dep.State)
	return &copy, nil
}

func (s *Service) Deployment(id string) *Deployment {
	s.mu.Lock()
	defer s.mu.Unlock()
	dep, ok := s.deployments[id]
	if !ok {
		return nil
	}
	copy := *dep
	copy.State = cloneMap(dep.State)
	return &copy
}

func (s *Service) InspectCommand(commandID string) (*Command, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cmd, ok := s.commands[commandID]
	if !ok {
		return nil, ErrCommandNotFound
	}
	copy := *cmd
	if cmd.Lease != nil {
		lease := *cmd.Lease
		lease.TokenHash = ""
		lease.PlainToken = ""
		copy.Lease = &lease
	}
	return &copy, nil
}

func (s *Service) Snapshot() map[string]interface{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	agents := make([]*Agent, 0, len(s.agents))
	for _, agent := range s.agents {
		copy := *agent
		agents = append(agents, &copy)
	}
	deployments := make([]*Deployment, 0, len(s.deployments))
	for _, dep := range s.deployments {
		copy := *dep
		copy.State = cloneMap(dep.State)
		deployments = append(deployments, &copy)
	}
	commands := make([]*Command, 0, len(s.commands))
	for _, cmd := range s.commands {
		copy := *cmd
		// The snapshot is readable by the UI; command payloads and results may
		// carry credentials (BMC passwords, target tokens), so never expose them.
		copy.Payload = nil
		copy.Result = nil
		if cmd.Lease != nil {
			lease := *cmd.Lease
			lease.TokenHash = ""
			lease.PlainToken = ""
			copy.Lease = &lease
		}
		commands = append(commands, &copy)
	}
	return map[string]interface{}{"agents": agents, "deployments": deployments, "commands": commands}
}

func (s *Service) CommandStatus(id string) (*Command, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	command, ok := s.commands[id]
	if !ok {
		return nil, false
	}
	copy := *command
	copy.Payload = nil
	copy.Lease = nil
	if command.Result != nil {
		copy.Result = cloneMap(command.Result)
	}
	return &copy, true
}

func cloneMap(input map[string]interface{}) map[string]interface{} {
	if input == nil {
		return map[string]interface{}{}
	}
	raw, err := json.Marshal(input)
	if err != nil {
		return map[string]interface{}{}
	}
	var out map[string]interface{}
	if err := json.Unmarshal(raw, &out); err != nil {
		return map[string]interface{}{}
	}
	return out
}
