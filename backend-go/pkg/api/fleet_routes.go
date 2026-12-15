package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"strings"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/metal3"
)

// registerFleetRoutes exposes the advanced Metal3 fleet-machine contracts
// ported from the first-generation Rust API: BMC configuration/verification,
// firmware inventory and upgrades, network verification, lifecycle review,
// discovery and one-shot PXE boot.
func (s *Server) registerFleetRoutes() {
	s.Mux.HandleFunc("GET /api/v1/metal3/fleet/machines", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]interface{}{"data": s.Fleet.Hosts()})
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/fleet/machines/{name}", func(w http.ResponseWriter, r *http.Request) {
		host, err := s.Fleet.Host(r.PathValue("name"))
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": host})
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/fleet/machines/{name}/bmc-config", func(w http.ResponseWriter, r *http.Request) {
		cfg, err := s.Fleet.BMCConfig(r.PathValue("name"))
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": cfg})
	})

	s.Mux.HandleFunc("PUT /api/v1/metal3/fleet/machines/{name}/bmc-config", func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("name")
		if _, ok := s.authorize(w, r, "BareMetalHost/"+name+"/BMCConfig", "HOST_MANAGE"); !ok {
			return
		}
		var req struct {
			Endpoint       string `json:"endpoint"`
			CredentialRef  string `json:"credential_ref"`
			TrustBundleRef string `json:"trust_bundle_ref"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "Request body must be a JSON object.")
			return
		}
		cfg, err := s.Fleet.SaveBMCConfig(name, req.Endpoint, req.CredentialRef, req.TrustBundleRef)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": cfg})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fleet/machines/{name}/bmc-config/verify", func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("name")
		if _, ok := s.authorize(w, r, "BareMetalHost/"+name+"/BMCVerify", "HOST_MANAGE"); !ok {
			return
		}
		result, err := s.Fleet.VerifyBMC(name)
		if err != nil {
			writeError(w, http.StatusBadGateway, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": result})
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/fleet/machines/{name}/sol/stream", func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("name")
		if _, ok := s.authorize(w, r, "BareMetalHost/"+name+"/SOL", "HOST_VIEW"); !ok {
			return
		}
		host, err := s.Fleet.Host(name)
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		bmcEndpoint, _ := host["bmc_endpoint"].(string)
		target, err := metal3.ResolveSOLTarget(bmcEndpoint, os.Getenv("METAL3_BMC_USERNAME"), os.Getenv("METAL3_BMC_PASSWORD"))
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		pw, pr, err := os.Pipe()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		defer pr.Close()
		passwordFile, err := os.CreateTemp("", "metal3-sol-pass-*")
		if err != nil {
			pw.Close()
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		defer os.Remove(passwordFile.Name())
		if _, err := passwordFile.WriteString(target.Password); err != nil {
			passwordFile.Close()
			pw.Close()
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		passwordFile.Close()
		_ = os.Chmod(passwordFile.Name(), 0600)

		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)
		fmt.Fprintf(w, "[SOL] attaching to %s over IPMI lanplus...\n", target.Host)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}

		cmd := exec.CommandContext(r.Context(), "ipmitool", "-I", "lanplus", "-H", target.Host, "-U", target.Username, "-f", passwordFile.Name(), "sol", "activate")
		cmd.Stdout = pw
		cmd.Stderr = pw
		stdin, err := cmd.StdinPipe()
		if err != nil {
			pw.Close()
			fmt.Fprintf(w, "[SOL] failed to open stdin: %v\n", err)
			return
		}
		defer func() {
			_ = stdin.Close()
			_ = exec.Command("ipmitool", "-I", "lanplus", "-H", target.Host, "-U", target.Username, "-f", passwordFile.Name(), "sol", "deactivate").Run()
		}()
		if err := cmd.Start(); err != nil {
			pw.Close()
			fmt.Fprintf(w, "[SOL] failed to start ipmitool: %v\n", err)
			return
		}
		pw.Close()
		done := make(chan struct{})
		go func() {
			defer close(done)
			buf := make([]byte, 4096)
			for {
				n, readErr := pr.Read(buf)
				if n > 0 {
					_, _ = w.Write(buf[:n])
					if f, ok := w.(http.Flusher); ok {
						f.Flush()
					}
				}
				if readErr != nil {
					return
				}
			}
		}()
		waitErr := cmd.Wait()
		<-done
		if waitErr != nil {
			fmt.Fprintf(w, "\n[SOL] ipmitool exited: %v\n", waitErr)
		} else {
			fmt.Fprint(w, "\n[SOL] session ended\n")
		}
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/fleet/machines/{name}/network/verify", func(w http.ResponseWriter, r *http.Request) {
		result, err := s.Fleet.NetworkVerify(r.PathValue("name"))
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": result})
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/fleet/machines/{name}/firmware", func(w http.ResponseWriter, r *http.Request) {
		result, err := s.Fleet.Firmware(r.PathValue("name"))
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": result})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fleet/machines/{name}/firmware/upgrades", func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("name")
		if _, ok := s.authorize(w, r, "BareMetalHost/"+name+"/Firmware", "HOST_MANAGE"); !ok {
			return
		}
		var req struct {
			Target   string `json:"target"`
			ImageURI string `json:"image_uri"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		job, err := s.Fleet.StartFirmwareJob(name, req.Target, req.ImageURI)
		if err != nil {
			status := http.StatusBadRequest
			if strings.Contains(err.Error(), "Redfish") || strings.Contains(err.Error(), "BMC") {
				status = http.StatusBadGateway
			}
			writeError(w, status, err.Error())
			return
		}
		writeJSON(w, http.StatusAccepted, map[string]interface{}{"success": true, "data": job})
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/fleet/machines/{name}/firmware/upgrades/{job}", func(w http.ResponseWriter, r *http.Request) {
		job, err := s.Fleet.FirmwareJob(r.PathValue("name"), r.PathValue("job"))
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": job})
	})

	s.Mux.HandleFunc("GET /api/v1/metal3/fleet/machines/{name}/lifecycle-review", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": s.Fleet.Reviews(r.PathValue("name"))})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fleet/machines/{name}/lifecycle-review", func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("name")
		actor, ok := s.authorize(w, r, "BareMetalHost/"+name+"/LifecycleReview", "HOST_MANAGE")
		if !ok {
			return
		}
		var req struct {
			Decision string `json:"decision"`
			Reason   string `json:"reason"`
			Notes    string `json:"notes"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		review, err := s.Fleet.Review(name, req.Decision, req.Reason, req.Notes, actor.ActorName)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusCreated, map[string]interface{}{"success": true, "data": review})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fleet/discovery", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "Fleet/Discovery", "HOST_MANAGE"); !ok {
			return
		}
		var req struct {
			MachineNames []string `json:"machine_names"`
			Execution    bool     `json:"execution"`
			Confirm      string   `json:"confirm"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Execution && strings.ToUpper(req.Confirm) != "DISCOVER_ONCE" {
			writeError(w, http.StatusBadRequest, "execution requires confirm=DISCOVER_ONCE.")
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"success": true, "data": s.Fleet.Discovery(req.MachineNames, req.Execution),
		})
	})

	s.Mux.HandleFunc("POST /api/v1/metal3/fleet/pxe-boot", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := s.authorize(w, r, "Fleet/PXEBoot", "HOST_MANAGE"); !ok {
			return
		}
		var req struct {
			MachineNames []string `json:"machine_names"`
			BootImage    string   `json:"boot_image"`
			Execution    bool     `json:"execution"`
			Confirm      string   `json:"confirm"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if !req.Execution || strings.ToUpper(req.Confirm) != "PXE_ONCE" {
			writeError(w, http.StatusBadRequest, "execution requires confirm=PXE_ONCE.")
			return
		}
		result, err := s.Fleet.PXEBoot(req.MachineNames, req.BootImage)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"success": true, "data": result})
	})
}
