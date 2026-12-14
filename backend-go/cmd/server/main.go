package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"syscall"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/api"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/connectors"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/metal3"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/store"
)

// CORS & Security Headers Middleware
func securityMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With, X-Actor-ID")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Server", "AI-Agent-Studio-Go-Control-Plane")

		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusOK)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	log.Printf("[AI AGENT STUDIO] Initializing 100%% Golang Production Backend...")
	log.Printf("[AI AGENT STUDIO] Go Runtime: %s on %s/%s (GOMAXPROCS=%d)", runtime.Version(), runtime.GOOS, runtime.GOARCH, runtime.GOMAXPROCS(0))

	// 1. Initialize Domain Singletons & Background VersionController
	// Apply encrypted Metal3 runtime configuration saved from the admin UI
	// before seeding the engine, so Ironic/VBMC control is automatic after
	// the first connection and never depends on manually edited shell files.
	if err := metal3.LoadRuntimeConfig(); err != nil {
		log.Printf("[AI AGENT STUDIO] Metal3 runtime configuration not applied: %v", err)
	}

	memStore := store.NewStore()
	m3Engine := metal3.NewEngine()
	if endpoint := m3Engine.AutoConnectIronic(); endpoint != "" {
		log.Printf("[AI AGENT STUDIO] Ironic/VBMC auto-connected at %s", endpoint)
		if result, err := m3Engine.SyncFromIronic(); err != nil {
			log.Printf("[AI AGENT STUDIO] Ironic inventory sync failed: %v", err)
		} else {
			log.Printf("[AI AGENT STUDIO] Ironic inventory synced: %v", result)
		}
	} else {
		log.Printf("[AI AGENT STUDIO] No reachable Ironic control plane found; Metal3 will use configured BMC or simulation")
	}
	connRegistry := connectors.NewRegistry()

	ctrlCtx, ctrlCancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer ctrlCancel()
	m3Engine.StartController(ctrlCtx)

	// 2. Build Server and Register All RESTful Endpoints
	srv := api.NewServer(memStore, m3Engine, connRegistry)
	if srv.Telemetry != nil {
		srv.Telemetry.Start(ctrlCtx, 2*time.Second)
	}

	httpServer := &http.Server{
		Addr:         ":" + port,
		Handler:      securityMiddleware(srv.Handler()),
		ReadTimeout:  15 * time.Second,
		WriteTimeout: 15 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	// 3. Graceful Shutdown listener
	go func() {
		log.Printf("[AI AGENT STUDIO GO CONTROL PLANE] Listening and serving at http://0.0.0.0:%s", port)
		log.Printf("[AI AGENT STUDIO GO CONTROL PLANE] Health check: http://0.0.0.0:%s/api/v1/health", port)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("Fatal server error: %v", err)
		}
	}()

	<-ctrlCtx.Done()
	log.Println("[AI AGENT STUDIO] Gracefully shutting down Go backend...")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := httpServer.Shutdown(ctx); err != nil {
		log.Fatalf("Server forced to shutdown: %v", err)
	}
	fmt.Println("[AI AGENT STUDIO] Go backend daemon stopped cleanly.")
}
