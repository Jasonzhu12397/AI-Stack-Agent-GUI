package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/agent/target"
)

func main() {
	log.Println("=================================================================")
	log.Println("  METAL3 TARGET CLUSTER LIFECYCLE AGENT (POD DAEMON - AGENT 2)")
	log.Println("  Version: v2.4.0-capm3-target (Pure Go 1.22+ Runtime)")
	log.Println("=================================================================")

	podName := os.Getenv("POD_NAME")
	if podName == "" {
		log.Fatal("POD_NAME is required; refusing to start with a synthetic identity")
	}
	namespace := os.Getenv("POD_NAMESPACE")
	if namespace == "" {
		log.Fatal("POD_NAMESPACE is required")
	}
	nodeName := os.Getenv("NODE_NAME")
	if nodeName == "" {
		log.Fatal("NODE_NAME is required")
	}
	coordURL := os.Getenv("COORDINATOR_URL")
	if coordURL == "" {
		log.Fatal("COORDINATOR_URL is required")
	}
	nodePool := os.Getenv("NODE_POOL")
	chronyUpstream := os.Getenv("CHRONYD_UPSTREAM")
	probePort := 8082

	agentID := os.Getenv("AGENT_ID")
		if agentID == "" {
			log.Fatal("AGENT_ID is required; refusing to use a shared hard-coded identity")
		}
		clusterID := os.Getenv("AGENT_CLUSTER_ID")
		if clusterID == "" {
			log.Fatal("AGENT_CLUSTER_ID is required")
		}
	cfg := target.AgentConfig{
		AgentID:           agentID,
		PodName:           podName,
		Namespace:         namespace,
		NodeName:          nodeName,
		ClusterID:         clusterID,
		KubeconfigPath:    "/etc/kubernetes/admin.conf",
		MultusConfigPath:  "/etc/cni/net.d/00-multus.conf",
		ProbePort:         probePort,
		HeartbeatInterval: 4 * time.Second,
		CoordinatorURL:    coordURL,
	}

	agent := target.New(cfg)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	agent.Start(ctx)

	sigChan := make(chan os.Signal, 1)
	signal.Notify(sigChan, os.Interrupt, syscall.SIGTERM)

	log.Printf("[Target-Agent Pod %s] Daemon active in namespace %s (pool=%s, chronyd=%s). Orchestrating Multi-CNI mesh and CAPI MachinePool reconciler...", podName, namespace, nodePool, chronyUpstream)

	select {
	case sig := <-sigChan:
		log.Printf("[Target-Agent Pod %s] Received termination signal: %v. Initiating graceful handover and checkpoint save...", podName, sig)
		agent.Stop()
	}

	fmt.Println("[Target-Agent Pod] Shutdown completed cleanly.")
}
