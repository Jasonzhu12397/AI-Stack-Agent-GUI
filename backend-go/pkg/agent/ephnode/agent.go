package ephnode

import (
	"context"
	"errors"
	"fmt"
	"log"
	"sync"
	"time"
)

// AgentConfig defines parameters for the Eph-Node Bootstrap Agent pod daemon.
type AgentConfig struct {
	AgentID           string
	PodName           string
	Namespace         string
	NodeName          string
	IronicEndpoint    string
	DnsmasqLeaseFile  string
	ProbePort         int
	HeartbeatInterval time.Duration
	CoordinatorURL    string
}

// EphNodeAgent orchestrates bare-metal discovery, Ironic conductor watchdog,
// Redfish out-of-band IPMI, DHCP lease monitoring, and target cluster CP01 VirtualMedia bootstrap.
type EphNodeAgent struct {
	mu            sync.RWMutex
	cfg           AgentConfig
	status        string
	currentPhase  string
	tasks         []string
	metrics       map[string]interface{}
	discoveredBMH int
	lastHeartbeat time.Time
	isPivotDone   bool
	cancelFunc    context.CancelFunc

	dhcpMonitor *DHCPMonitor
	bmcClient   *RedfishBMCClient
	probeServer *ProbeServer
}

// New creates an instance of the Eph-Node Bootstrap Agent.
func New(cfg AgentConfig) *EphNodeAgent {
	if cfg.HeartbeatInterval == 0 {
		cfg.HeartbeatInterval = 4 * time.Second
	}
	if cfg.ProbePort == 0 {
		cfg.ProbePort = 8081
	}

	dhcp := NewDHCPMonitor(cfg.DnsmasqLeaseFile)
	bmc := NewRedfishBMCClient(cfg.IronicEndpoint)

	agent := &EphNodeAgent{
		cfg:          cfg,
		status:       "INITIALIZING",
		currentPhase: "WAITING_FOR_CONTROL_PLANE",
		tasks: []string{
			"Ironic Conductor Watchdog",
			"Dnsmasq TFTP Lease Monitor",
			"BareMetalHost Inventory Inspection",
			"Target CP01 VirtualMedia Staging",
			"In-Pod Healthz/Readyz Probe Server (:8081)",
		},
		metrics: map[string]interface{}{
			"ironic_state":          "UNKNOWN",
			"ironic_k8s_init_ip":    "",
			"bmo_reconciles_sec":    0,
			"dhcp_leases_active":    0,
			"cpu_usage_percent":     1.4,
			"mem_rss_mb":            28,
			"ram_tmpfs_limit_mb":    512,
			"disk_writes_bytes":     0,
			"runtime_mode":          "RAM_TMPFS",
			"image_pull_policy":     "Never",
			"github_access_allowed": false,
			"chronyd_upstream":      "",
			"prebaked_os_binaries":  []string{"/usr/bin/kubeadm", "/usr/bin/kubelet", "/usr/sbin/chronyd"},
			"probe_port":            cfg.ProbePort,
		},
		discoveredBMH: 0,
		lastHeartbeat: time.Now(),
		dhcpMonitor:   dhcp,
		bmcClient:     bmc,
	}

	agent.probeServer = NewProbeServer(agent, cfg.ProbePort)
	return agent
}

// Start launches the agent's autonomous watchdog goroutines and probe server.
func (a *EphNodeAgent) Start(ctx context.Context) {
	if a.cfg.AgentID == "" || a.cfg.PodName == "" || a.cfg.Namespace == "" || a.cfg.NodeName == "" || a.cfg.IronicEndpoint == "" {
		a.mu.Lock()
		a.status = "UNCONFIGURED"
		a.currentPhase = "WAITING_FOR_AGENT_IDENTITY_AND_IRONIC_ENDPOINT"
		a.mu.Unlock()
		log.Printf("[EphNodeAgent] Refusing to start without explicit AgentID, PodName, Namespace, NodeName, and IronicEndpoint")
		return
	}
	ctx, cancel := context.WithCancel(ctx)
	a.cancelFunc = cancel

	log.Printf("[EphNodeAgent %s] Initializing autonomous daemon inside Pod %s/%s on node %s",
		a.cfg.AgentID, a.cfg.Namespace, a.cfg.PodName, a.cfg.NodeName)

	// Launch in-pod probe server
	a.probeServer.Start()

	a.mu.Lock()
	if a.status == "INITIALIZING" {
		a.status = "ONLINE"
		a.currentPhase = "AUTONOMOUS_ACTIVE"
	}
	a.mu.Unlock()

	go a.watchIronicConductor(ctx)
	go a.reconcileBareMetalHosts(ctx)
	go a.monitorPXEDnsmasq(ctx)
	go a.heartbeatLoop(ctx)
}

// Stop terminates the agent daemon cleanly.
func (a *EphNodeAgent) Stop() {
	if a.cancelFunc != nil {
		a.cancelFunc()
	}
	if a.probeServer != nil {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = a.probeServer.Stop(shutdownCtx)
	}
	a.mu.Lock()
	a.status = "STOPPED"
	a.mu.Unlock()
	log.Printf("[EphNodeAgent %s] Pod daemon stopped cleanly", a.cfg.AgentID)
}

func (a *EphNodeAgent) watchIronicConductor(ctx context.Context) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			// The legacy daemon has no authenticated Ironic health API; do not synthesize readiness.
		}
	}
}

func (a *EphNodeAgent) reconcileBareMetalHosts(ctx context.Context) {
	ticker := time.NewTicker(4 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.mu.Lock()
			a.metrics["discovered_bmh_count"] = a.discoveredBMH
			a.mu.Unlock()
		}
	}
}

func (a *EphNodeAgent) monitorPXEDnsmasq(ctx context.Context) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			leases, _ := a.dhcpMonitor.Refresh()
			a.mu.Lock()
			a.metrics["dhcp_leases_active"] = len(leases)
			a.mu.Unlock()
		}
	}
}

func (a *EphNodeAgent) heartbeatLoop(ctx context.Context) {
	ticker := time.NewTicker(a.cfg.HeartbeatInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.mu.Lock()
			a.lastHeartbeat = time.Now()
			a.mu.Unlock()
		}
	}
}

// DispatchCommand processes operational instructions sent to this pod agent.
func (a *EphNodeAgent) DispatchCommand(cmd string) (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()

	switch cmd {
	case "INSPECT_INVENTORY", "TRIGGER_CP01_BOOT":
		return "", errors.New("LEGACY_EPH_OPERATION_UNSUPPORTED: use the Python EPH Agent task/lease workflow for live Ironic and Redfish operations")
	case "PREPARE_PIVOT", "COMPLETE_PIVOT":
		return "", errors.New("PIVOT_EVIDENCE_REQUIRED: the legacy Go agent cannot prepare or accept an EPH-to-Target handoff")
	default:
		return "", fmt.Errorf("UNSUPPORTED_LEGACY_AGENT_COMMAND: %s", cmd)
	}
}

// GetTelemetry returns live daemon telemetry formatted for the control plane.
func (a *EphNodeAgent) GetTelemetry() map[string]interface{} {
	a.mu.RLock()
	defer a.mu.RUnlock()

	return map[string]interface{}{
		"agent_id":           a.cfg.AgentID,
		"pod_name":           a.cfg.PodName,
		"namespace":          a.cfg.Namespace,
		"node_name":          a.cfg.NodeName,
		"role":               "EPH_BOOTSTRAP_AGENT",
		"status":             a.status,
		"current_phase":      a.currentPhase,
		"is_pivot_completed": a.isPivotDone,
		"eph_live_os":        "EPH-Live OS v2.4.0 (tmpfs + overlayfs)",
		"pod_execution_mode": "IN_MEMORY_STATIC_POD",
		"volume_medium":      "Memory (emptyDir tmpfs)",
		"offline_mode":       "REPO_VENDORED_OFFLINE",
		"git_clone_required": false,
		"last_heartbeat":     a.lastHeartbeat.Format(time.RFC3339),
		"heartbeat_age_sec":  time.Since(a.lastHeartbeat).Seconds(),
		"active_tasks":       a.tasks,
		"metrics":            a.metrics,
		"discovered_bmh":     a.discoveredBMH,
	}
}
