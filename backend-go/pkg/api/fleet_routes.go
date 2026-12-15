package api

import (
	"encoding/json"
	"net/http"
	"strings"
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
