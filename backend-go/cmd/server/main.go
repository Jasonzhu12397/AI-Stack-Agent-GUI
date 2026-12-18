package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/api"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/connectors"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/metal3"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/store"
)

// CORS & Security Headers Middleware. Origins come from ALLOWED_ORIGINS; a
// wildcard is never emitted, so a browser on an unknown origin gets no CORS
// grant even if it reaches the listener.
func allowedOrigins() map[string]bool {
	origins := map[string]bool{}
	for _, origin := range strings.Split(os.Getenv("ALLOWED_ORIGINS"), ",") {
		if trimmed := strings.TrimSpace(origin); trimmed != "" {
			origins[trimmed] = true
		}
	}
	if len(origins) == 0 {
		origins["http://localhost:3000"] = true
		origins["http://localhost:5173"] = true
	}
	return origins
}

func securityMiddleware(next http.Handler) http.Handler {
	origins := allowedOrigins()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		if origin != "" && origins[origin] {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Credentials", "true")
		}
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With, X-Actor-ID, X-Agent-Token, X-Platform-API-Key")
		if r.TLS != nil {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Server", "Nova-Atlas-Go-Control-Plane")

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

	log.Printf("[NOVA ATLAS] Initializing 100%% Golang Production Backend...")
	log.Printf("[NOVA ATLAS] Go Runtime: %s on %s/%s (GOMAXPROCS=%d)", runtime.Version(), runtime.GOOS, runtime.GOARCH, runtime.GOMAXPROCS(0))

	// 1. Initialize Domain Singletons & Background VersionController
	// Apply encrypted Metal3 runtime configuration saved from the admin UI
	// before seeding the engine, so Ironic/VBMC control is automatic after
	// the first connection and never depends on manually edited shell files.
	if err := metal3.LoadRuntimeConfig(); err != nil {
		log.Printf("[NOVA ATLAS] Metal3 runtime configuration not applied: %v", err)
	}

	memStore := store.NewStore()
	m3Engine := metal3.NewEngine()
	if endpoint := m3Engine.AutoConnectIronic(); endpoint != "" {
		log.Printf("[NOVA ATLAS] Ironic/VBMC auto-connected at %s", endpoint)
		if result, err := m3Engine.SyncFromIronic(); err != nil {
			log.Printf("[NOVA ATLAS] Ironic inventory sync failed: %v", err)
		} else {
			log.Printf("[NOVA ATLAS] Ironic inventory synced: %v", result)
		}
	} else {
		log.Printf("[NOVA ATLAS] No reachable Ironic control plane found; Metal3 will use configured BMC or simulation")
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
	fabricReconcileInterval := 0 * time.Second
	if raw := strings.TrimSpace(os.Getenv("FABRIC_RECONCILE_INTERVAL_SECONDS")); raw != "" && raw != "0" {
		if seconds, err := strconv.Atoi(raw); err == nil && seconds > 0 {
			fabricReconcileInterval = time.Duration(seconds) * time.Second
		}
	}
	if fabricReconcileInterval > 0 {
		api.StartFabricReconciler(ctrlCtx, srv, fabricReconcileInterval)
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
		certFile := strings.TrimSpace(os.Getenv("TLS_CERT_FILE"))
		keyFile := strings.TrimSpace(os.Getenv("TLS_KEY_FILE"))
		if certFile != "" && keyFile != "" {
			log.Printf("[NOVA ATLAS GO CONTROL PLANE] Serving HTTPS on :%s (cert=%s)", port, certFile)
			if err := httpServer.ListenAndServeTLS(certFile, keyFile); err != nil && err != http.ErrServerClosed {
				log.Fatalf("Fatal server error: %v", err)
			}
			return
		}
		log.Printf("[NOVA ATLAS GO CONTROL PLANE] TLS_CERT_FILE/TLS_KEY_FILE not set; serving plain HTTP on :%s. Terminate TLS at a trusted reverse proxy.", port)
		log.Printf("[NOVA ATLAS GO CONTROL PLANE] Health check: http://0.0.0.0:%s/api/v1/health", port)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("Fatal server error: %v", err)
		}
	}()

	<-ctrlCtx.Done()
	log.Println("[NOVA ATLAS] Gracefully shutting down Go backend...")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := httpServer.Shutdown(ctx); err != nil {
		log.Fatalf("Server forced to shutdown: %v", err)
	}
	fmt.Println("[NOVA ATLAS] Go backend daemon stopped cleanly.")
}
