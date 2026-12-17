package metal3

// First-boot bootstrap for the direct Metal3 provisioning path.
//
// The direct path does not use Cluster API. Ironic boots the selected disk
// image, and this module supplies the missing link that used to be assumed:
// a per-host cloud-init payload delivered as an Ironic config drive. The
// control-plane host runs `kubeadm init`, publishes the join command back to
// this API, and worker hosts consume that join command at first boot. Without
// a real config drive the image would boot into an unknown state and the old
// pipeline could only wait forever for evidence that never appeared.

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const bootstrapJoinTokenTTL = 24 * time.Hour

// BootstrapPlan describes the first-boot contract for one BareMetalHost.
type BootstrapPlan struct {
	Token          string    `json:"token"`
	ClusterID      string    `json:"cluster_id"`
	HostName       string    `json:"host_name"`
	Role           string    `json:"role"` // control-plane-primary | control-plane-secondary | worker
	CertificateKey string    `json:"certificate_key"`
	Version        string    `json:"k8s_version"`
	APIEndpoint    string    `json:"api_endpoint"`
	PodCIDR        string    `json:"pod_cidr"`
	CNI            string    `json:"cni"`
	JoinCommand    string    `json:"join_command"`
	RegistryIP     string    `json:"registry_ip"`
	Status         string    `json:"status"` // pending | booting | initialized | joined | failed
	Message        string    `json:"message"`
	UpdatedAt      time.Time `json:"updated_at"`
}

type bootstrapStore struct {
	mu          sync.RWMutex
	plans       map[string]*BootstrapPlan
	credentials map[string]*BootstrapCredentials
}

// BootstrapCredentials are published by the control-plane host after
// kubeadm init. They let the control plane verify the new cluster over its
// self-signed CA instead of requiring out-of-band CA configuration.
type BootstrapCredentials struct {
	ClusterID     string    `json:"cluster_id"`
	APIEndpoint   string    `json:"api_endpoint"`
	CAPEM         string    `json:"ca_pem"`
	ClientCertPEM string    `json:"client_cert_pem"`
	ClientKeyPEM  string    `json:"client_key_pem"`
	UpdatedAt     time.Time `json:"updated_at"`
}

func newBootstrapStore() *bootstrapStore {
	return &bootstrapStore{plans: make(map[string]*BootstrapPlan), credentials: make(map[string]*BootstrapCredentials)}
}

func bootstrapToken() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func (s *bootstrapStore) deleteCredentialsLocked(token string) {
	if s.credentials != nil {
		delete(s.credentials, token)
	}
}

func (s *bootstrapStore) create(clusterID, hostName, role, version, apiEndpoint, cni, podCIDR string) (*BootstrapPlan, error) {
	token, err := bootstrapToken()
	if err != nil {
		return nil, fmt.Errorf("generate bootstrap token: %w", err)
	}
	plan := &BootstrapPlan{
		Token:       token,
		ClusterID:   clusterID,
		HostName:    hostName,
		Role:        role,
		Version:     version,
		APIEndpoint: apiEndpoint,
		PodCIDR:     podCIDR,
		CNI:         cni,
		Status:      "pending",
		UpdatedAt:   time.Now(),
	}
	s.mu.Lock()
	// A redeploy of the same cluster/host must not accumulate stale plans;
	// otherwise planFor can return a random old token after a restart.
	for existingToken, existing := range s.plans {
		if existing.ClusterID == clusterID && existing.HostName == hostName {
			s.deleteCredentialsLocked(existingToken)
			delete(s.plans, existingToken)
		}
	}
	s.plans[token] = plan
	s.mu.Unlock()
	return plan, nil
}

func (s *bootstrapStore) get(token string) (*BootstrapPlan, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	plan, ok := s.plans[strings.TrimSpace(token)]
	if !ok {
		return nil, false
	}
	copyValue := *plan
	return &copyValue, true
}

func (s *bootstrapStore) update(token, status, message, joinCommand string) (*BootstrapPlan, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	plan, ok := s.plans[strings.TrimSpace(token)]
	if !ok {
		return nil, false
	}
	if status != "" {
		plan.Status = status
	}
	if message != "" {
		plan.Message = message
	}
	if joinCommand != "" {
		plan.JoinCommand = strings.TrimSpace(joinCommand)
	}
	plan.UpdatedAt = time.Now()
	copyValue := *plan
	return &copyValue, true
}

// setJoinCommand publishes the control-plane join command to every worker plan
// of the same cluster. Workers are provisioned only after the control plane has
// reported readiness, so this is the normal ordering.
func (s *bootstrapStore) setJoinCommand(clusterID, command string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	updated := 0
	for _, plan := range s.plans {
		if plan.ClusterID == clusterID && plan.Role != "control-plane-primary" {
			plan.JoinCommand = strings.TrimSpace(command)
			plan.UpdatedAt = time.Now()
			updated++
		}
	}
	return updated
}

func (s *bootstrapStore) setCertificateKey(clusterID, key string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	updated := 0
	for _, plan := range s.plans {
		if plan.ClusterID == clusterID && plan.Role == "control-plane-secondary" {
			plan.CertificateKey = strings.TrimSpace(key)
			plan.UpdatedAt = time.Now()
			updated++
		}
	}
	return updated
}

func (s *bootstrapStore) primaryPlan(clusterID string) (*BootstrapPlan, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, plan := range s.plans {
		if plan.ClusterID == clusterID && plan.Role == "control-plane-primary" {
			copyValue := *plan
			return &copyValue, true
		}
	}
	return nil, false
}

func (s *bootstrapStore) planFor(clusterID, hostName string) (*BootstrapPlan, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, plan := range s.plans {
		if plan.ClusterID == clusterID && plan.HostName == hostName {
			copyValue := *plan
			return &copyValue, true
		}
	}
	return nil, false
}

// cloudInitYAML renders the user-data consumed by cloud-init from the config
// drive. The image must ship cloud-init, containerd, kubelet and kubeadm; the
// payload deliberately fails loudly when a prerequisite is missing instead of
// pretending the node converged.
func (p *BootstrapPlan) cloudInitYAML(callbackBase string) string {
	hostname := strings.ToLower(strings.ReplaceAll(p.HostName, "_", "-"))
	cniManifest := strings.TrimSpace(os.Getenv("METAL3_CNI_MANIFEST_URL"))
	reportURL := callbackBase + p.Token + "/status"
	var builder strings.Builder
	builder.WriteString("#cloud-config\n")
	builder.WriteString("hostname: " + hostname + "\n")
	builder.WriteString("manage_etc_hosts: true\n")
	builder.WriteString("write_files:\n")
	builder.WriteString("  - path: /etc/metal3/bootstrap.json\n")
	builder.WriteString("    permissions: '0600'\n")
	builder.WriteString("    content: |\n")
	builder.WriteString("      {\"token\":\"" + p.Token + "\",\"role\":\"" + p.Role + "\",\"cluster_id\":\"" + p.ClusterID + "\"}\n")
	builder.WriteString("  - path: /usr/local/bin/metal3-report\n")
	builder.WriteString("    permissions: '0755'\n")
	builder.WriteString("    content: |\n")
	builder.WriteString("      #!/usr/bin/env bash\n")
	builder.WriteString("      set -euo pipefail\n")
	builder.WriteString("      status=\"${1:-}\"\n")
	builder.WriteString("      join=\"${2:-}\"\n")
	builder.WriteString("      pki=\"${3:-}\"\n")
	builder.WriteString("      python3 - \"$status\" \"$join\" \"$pki\" <<'PY' | curl -sS -X POST -H 'Content-Type: application/json' --data-binary @- " + reportURL + " || true\n")
	builder.WriteString("      import base64,json,os,sys\n")
	builder.WriteString("      payload={\"status\":sys.argv[1]}\n")
	builder.WriteString("      if len(sys.argv)>2 and sys.argv[2]: payload[\"join_command\"]=sys.argv[2]\n")
	builder.WriteString("      pki=sys.argv[3] if len(sys.argv)>3 else ''\n")
	builder.WriteString("      if len(sys.argv)>4 and sys.argv[4]: payload[\"certificate_key\"]=sys.argv[4]\n")
	builder.WriteString("      if len(sys.argv)>5 and sys.argv[5]: payload[\"registry_ip\"]=sys.argv[5]\n")
	builder.WriteString("      if pki and os.path.isdir(pki):\n")
	builder.WriteString("          for key,name in (('ca_pem','ca.crt'),('client_cert_pem','admin.crt'),('client_key_pem','admin.key')):\n")
	builder.WriteString("              path=os.path.join(pki,name)\n")
	builder.WriteString("              if os.path.exists(path): payload[key]=base64.b64encode(open(path,'rb').read()).decode()\n")
	builder.WriteString("      print(json.dumps(payload))\n")
	builder.WriteString("      PY\n")
	if p.Role == "control-plane-primary" {
		builder.WriteString("  - path: /etc/metal3/kubeadm-init.yaml\n")
		builder.WriteString("    permissions: '0600'\n")
		builder.WriteString("    content: |\n")
		builder.WriteString("      apiVersion: kubeadm.k8s.io/v1beta4\n")
		builder.WriteString("      kind: InitConfiguration\n")
		builder.WriteString("      nodeRegistration:\n")
		builder.WriteString("        name: \"" + hostname + "\"\n")
		builder.WriteString("      ---\n")
		builder.WriteString("      apiVersion: kubeadm.k8s.io/v1beta4\n")
		builder.WriteString("      kind: ClusterConfiguration\n")
		builder.WriteString("      kubernetesVersion: \"" + p.Version + "\"\n")
		if repo := offlineKubernetesImageRepository(); repo != "" {
			builder.WriteString("      imageRepository: \"" + repo + "\"\n")
		}
		builder.WriteString("      networking:\n")
		builder.WriteString("        podSubnet: \"" + p.PodCIDR + "\"\n")
		if strings.TrimSpace(p.APIEndpoint) != "" {
			builder.WriteString("      controlPlaneEndpoint: \"" + p.APIEndpoint + "\"\n")
		}
	}
	builder.WriteString("runcmd:\n")
	builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; modprobe br_netfilter || true; sysctl -w net.ipv4.ip_forward=1; sysctl -w net.bridge.bridge-nf-call-iptables=1\" ]\n")
	// The OS image is built offline and already ships these binaries. Falling
	// back to dl.k8s.io here silently breaks air-gapped deployments and can
	// install a version that does not match the release lock.
	builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; command -v kubeadm >/dev/null || { echo 'offline OS image is missing prebaked kubeadm' >&2; exit 1; }\" ]\n")
	builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; command -v kubelet >/dev/null || { echo 'offline OS image is missing prebaked kubelet' >&2; exit 1; }\" ]\n")
	builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; systemctl enable --now containerd\" ]\n")
	if p.RegistryIP != "" {
		builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; grep -q ' registry.metal3.local$' /etc/hosts || echo '" + p.RegistryIP + " registry.metal3.local' >> /etc/hosts\" ]\n")
	}
	builder.WriteString("  - [ bash, -lc, \"/usr/local/bin/metal3-report booting\" ]\n")
	if p.Role == "control-plane-primary" {
		// kubeadm pulls every control-plane image from the local registry. The
		// registry must be serving the packaged archives before init starts.
		builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; /opt/metal3-offline/scripts/metal3-registry-bootstrap.sh\" ]\n")
		builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; if [ ! -f /etc/kubernetes/admin.conf ]; then kubeadm init --config /etc/metal3/kubeadm-init.yaml --upload-certs | tee /var/log/kubeadm-init.log; fi\" ]\n")
		builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; mkdir -p /root/.kube; cp -f /etc/kubernetes/admin.conf /root/.kube/config\" ]\n")
		if strings.Contains(strings.ToLower(p.CNI), "calico") {
			// The bundled eph-cni ConfigMap is only a bridge placeholder for the
			// EPH bootstrap pod. A real target cluster needs the Tigera operator
			// and its Calico CRs, otherwise "Calico Running" can never pass.
			apply := "if [ -s /opt/metal3-offline/manifests/calico/tigera-operator-v3.33.1.yaml ] && [ -s /opt/metal3-offline/manifests/calico/custom-resources-v3.33.1.yaml ]; then kubectl apply -f /opt/metal3-offline/manifests/calico/tigera-operator-v3.33.1.yaml && kubectl apply -f /opt/metal3-offline/manifests/calico/custom-resources-v3.33.1.yaml; "
			if cniManifest != "" {
				apply += "elif [ -n '" + shellSingleQuote(cniManifest) + "' ]; then curl -fsSL '" + shellSingleQuote(cniManifest) + "' | kubectl apply -f -; "
			}
			apply += "else echo 'offline Calico manifests are missing from the OS image' >&2; exit 1; fi"
			builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; " + apply + "\" ]\n")
		}
		builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; JOIN=$(kubeadm token create --print-join-command); KEY=$(grep -o 'certificate-key [a-f0-9]*' /var/log/kubeadm-init.log | tail -n 1 | awk '{print $2}'); /usr/local/bin/metal3-report initialized \\\"$JOIN\\\" /etc/kubernetes/pki \\\"$KEY\\\" $(hostname -I | awk '{print $1}')\" ]\n")
	} else {
		if p.Role == "control-plane-secondary" {
			builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; JOIN='" + shellSingleQuote(p.JoinCommand) + "'; KEY='" + shellSingleQuote(p.CertificateKey) + "'; if [ -z \\\"$JOIN\\\" ] || [ -z \\\"$KEY\\\" ]; then echo 'control-plane join command or certificate key is missing' >&2; exit 1; fi; if [ ! -f /etc/kubernetes/kubelet.conf ]; then $JOIN --control-plane --certificate-key $KEY; fi\" ]\n")
		} else {
			builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; JOIN='" + shellSingleQuote(p.JoinCommand) + "'; if [ -z \\\"$JOIN\\\" ]; then echo 'no join command published by control plane' >&2; exit 1; fi; if [ ! -f /etc/kubernetes/kubelet.conf ]; then $JOIN; fi\" ]\n")
		}
		builder.WriteString("  - [ bash, -lc, \"/usr/local/bin/metal3-report joined\" ]\n")
	}
	builder.WriteString("  - [ bash, -lc, \"set -euo pipefail; systemctl enable --now kubelet\" ]\n")
	return builder.String()
}

func shellSingleQuote(value string) string {
	return strings.ReplaceAll(value, "'", "'\"'\"'")
}

// buildConfigDrive encodes an OpenStack config drive (gzip tar with
// openstack/latest/user_data and meta_data.json) exactly as Ironic expects it
// for the `configdrive` field of a provision request.
func buildConfigDrive(plan *BootstrapPlan, callbackBase string) (string, error) {
	userData := plan.cloudInitYAML(callbackBase)
	metaData := fmt.Sprintf(`{"uuid":"%s","name":"%s","hostname":"%s","launch_index":0}`, plan.Token, plan.HostName, plan.HostName)

	var tarBuf bytes.Buffer
	tw := tar.NewWriter(&tarBuf)
	write := func(name string, content []byte) error {
		hdr := &tar.Header{Name: name, Mode: 0o600, Size: int64(len(content)), ModTime: time.Now()}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		_, err := tw.Write(content)
		return err
	}
	if err := write("openstack/latest/user_data", []byte(userData)); err != nil {
		return "", err
	}
	if err := write("openstack/latest/meta_data.json", []byte(metaData)); err != nil {
		return "", err
	}
	if err := tw.Close(); err != nil {
		return "", err
	}

	var gzBuf bytes.Buffer
	gw := gzip.NewWriter(&gzBuf)
	if _, err := gw.Write(tarBuf.Bytes()); err != nil {
		return "", err
	}
	if err := gw.Close(); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(gzBuf.Bytes()), nil
}

// bootstrapCallbackBase is the public base URL that booted hosts use to call
// back. It must be reachable from the provisioning network.
func bootstrapCallbackBase() string {
	// Booted hosts must call back through the deployment's public origin. It is
	// supplied by the operator, never inferred from a hard-coded tenant domain.
	if value := strings.TrimSpace(os.Getenv("METAL3_BOOTSTRAP_CALLBACK_URL")); value != "" {
		return strings.TrimSuffix(value, "/") + "/"
	}
	return ""
}

// ReportBootstrapStatus is called by booted hosts through the token endpoint.
func (e *Engine) ReportBootstrapStatus(token, status, message, joinCommand, caPEM, clientCertPEM, clientKeyPEM, apiEndpoint, certificateKey, registryIP string) (*BootstrapPlan, bool) {
	if e.bootstrap == nil {
		return nil, false
	}
	existing, ok := e.bootstrap.get(token)
	if !ok {
		return nil, false
	}
	plan, ok := e.bootstrap.update(token, status, message, joinCommand)
	if !ok {
		return nil, false
	}
	if existing.Role == "control-plane-primary" && strings.TrimSpace(joinCommand) != "" {
		e.bootstrap.setJoinCommand(existing.ClusterID, joinCommand)
	}
	if existing.Role == "control-plane-primary" && strings.TrimSpace(certificateKey) != "" {
		e.bootstrap.setCertificateKey(existing.ClusterID, certificateKey)
	}
	if existing.Role == "control-plane-primary" && strings.TrimSpace(registryIP) != "" {
		e.bootstrap.setRegistryIP(existing.ClusterID, registryIP)
	}
	if existing.Role == "control-plane-primary" && caPEM != "" && clientCertPEM != "" && clientKeyPEM != "" {
		e.bootstrap.mu.Lock()
		e.bootstrap.credentials[existing.ClusterID] = &BootstrapCredentials{
			ClusterID:     existing.ClusterID,
			APIEndpoint:   apiEndpoint,
			CAPEM:         caPEM,
			ClientCertPEM: clientCertPEM,
			ClientKeyPEM:  clientKeyPEM,
			UpdatedAt:     time.Now(),
		}
		e.bootstrap.mu.Unlock()
	}
	return plan, true
}

func (bs *bootstrapStore) setRegistryIP(clusterID, registryIP string) {
	bs.mu.Lock()
	defer bs.mu.Unlock()
	for _, plan := range bs.plans {
		if plan.ClusterID == clusterID {
			plan.RegistryIP = strings.TrimSpace(registryIP)
			plan.UpdatedAt = time.Now()
		}
	}
}

func (e *Engine) registryIPForCluster(clusterID string) string {
	if e.bootstrap == nil {
		return ""
	}
	e.bootstrap.mu.RLock()
	defer e.bootstrap.mu.RUnlock()
	for _, plan := range e.bootstrap.plans {
		if plan.ClusterID == clusterID && plan.Role == "control-plane-primary" {
			return strings.TrimSpace(plan.RegistryIP)
		}
	}
	return ""
}

// GetBootstrapPlan returns one plan; the token is the capability secret.
func (e *Engine) GetBootstrapPlan(token string) (*BootstrapPlan, bool) {
	if e.bootstrap == nil {
		return nil, false
	}
	return e.bootstrap.get(token)
}

// BootstrapSummary is the secret-free view rendered in the cluster detail UI.
type BootstrapSummary struct {
	HostName  string    `json:"host_name"`
	Role      string    `json:"role"`
	Status    string    `json:"status"`
	Message   string    `json:"message"`
	HasJoin   bool      `json:"has_join_command"`
	UpdatedAt time.Time `json:"updated_at"`
}

// BootstrapSummaries lists first-boot progress for one cluster without tokens.
func (e *Engine) BootstrapSummaries(clusterID string) []BootstrapSummary {
	result := []BootstrapSummary{}
	if e.bootstrap == nil {
		return result
	}
	e.bootstrap.mu.RLock()
	defer e.bootstrap.mu.RUnlock()
	for _, plan := range e.bootstrap.plans {
		if plan.ClusterID != clusterID {
			continue
		}
		result = append(result, BootstrapSummary{
			HostName:  plan.HostName,
			Role:      plan.Role,
			Status:    plan.Status,
			Message:   plan.Message,
			HasJoin:   plan.JoinCommand != "",
			UpdatedAt: plan.UpdatedAt,
		})
	}
	return result
}

// ClusterCredentials returns the kubeadm-issued credentials for one cluster.
func (e *Engine) ClusterCredentials(clusterID string) (*BootstrapCredentials, bool) {
	if e.bootstrap == nil {
		return nil, false
	}
	e.bootstrap.mu.RLock()
	defer e.bootstrap.mu.RUnlock()
	creds, ok := e.bootstrap.credentials[clusterID]
	if !ok {
		return nil, false
	}
	copyValue := *creds
	return &copyValue, true
}

func bootstrapWaitTimeout() time.Duration {
	seconds := 900
	if raw := strings.TrimSpace(os.Getenv("METAL3_BOOTSTRAP_WAIT_SEC")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			seconds = parsed
		}
	}
	return time.Duration(seconds) * time.Second
}

// waitForBootstrapReady blocks until the booted host reports the expected
// cloud-init milestone through its bootstrap token. It never treats an Ironic
// "active" state as Kubernetes readiness.
func (e *Engine) waitForBootstrapReady(clusterID, hostName, expected string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		plan, ok := e.bootstrap.planFor(clusterID, hostName)
		if ok {
			status := strings.ToLower(strings.TrimSpace(plan.Status))
			if status == expected || (expected == "initialized" && status == "joined") {
				return nil
			}
			if status == "failed" {
				return fmt.Errorf("bootstrap reported failed: %s", plan.Message)
			}
		}
		time.Sleep(2 * time.Second)
	}
	return fmt.Errorf("timed out after %s waiting for bootstrap status %q", timeout, expected)
}

func offlineKubernetesImageRepository() string {
	if raw := strings.TrimSpace(os.Getenv("METAL3_K8S_IMAGE_REPOSITORY")); raw != "" {
		return raw
	}
	if strings.TrimSpace(os.Getenv("METAL3_OFFLINE_MODE")) == "false" {
		return ""
	}
	return "registry.metal3.local:5000/k8s"
}
