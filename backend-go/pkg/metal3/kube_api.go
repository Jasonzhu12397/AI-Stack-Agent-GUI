package metal3

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/models"
)

type targetKubeAPI struct {
	base  string
	token string
	http  *http.Client
}

func (e *Engine) targetKubeAPI(req models.OmniDeployRequest, cpHosts []string) (*targetKubeAPI, error) {
	base := strings.TrimRight(strings.TrimSpace(os.Getenv("OMNI_KUBE_API")), "/")
	if base == "" {
		e.mu.RLock()
		for _, name := range cpHosts {
			if host, ok := e.hosts[name]; ok {
				if ip := strings.TrimSpace(host.IPAddresses["target_ip"]); ip != "" {
					base = "https://" + ip + ":6443"
					break
				}
			}
		}
		e.mu.RUnlock()
	}
	if base == "" {
		return nil, fmt.Errorf("target Kubernetes API is not configured. Set OMNI_KUBE_API, or enroll a control-plane host with a target_ip")
	}
	parsed, err := url.Parse(base)
	if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil || parsed.Fragment != "" {
		return nil, fmt.Errorf("OMNI_KUBE_API must be an absolute HTTPS URL without userinfo or fragments")
	}
	token := strings.TrimSpace(os.Getenv("OMNI_KUBE_TOKEN"))
	if token == "" {
		if raw, err := os.ReadFile("/var/run/secrets/kubernetes.io/serviceaccount/token"); err == nil {
			token = strings.TrimSpace(string(raw))
		}
	}
	if token == "" {
		return nil, fmt.Errorf("target Kubernetes API token is not configured. Set OMNI_KUBE_TOKEN or mount a service-account token")
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if raw := strings.TrimSpace(os.Getenv("OMNI_KUBE_CA_FILE")); raw != "" {
		pem, err := os.ReadFile(raw)
		if err != nil {
			return nil, fmt.Errorf("read OMNI_KUBE_CA_FILE: %w", err)
		}
		pool, poolErr := x509.SystemCertPool()
		if poolErr != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("OMNI_KUBE_CA_FILE contains no valid certificates")
		}
		tlsConfig.RootCAs = pool
	}
	switch strings.ToLower(strings.TrimSpace(os.Getenv("OMNI_KUBE_INSECURE"))) {
	case "1", "true", "yes", "on":
		return nil, fmt.Errorf("OMNI_KUBE_INSECURE is not supported; configure OMNI_KUBE_CA_FILE for private cluster certificates")
	}
	transport := &http.Transport{TLSClientConfig: tlsConfig}
	client := &http.Client{Timeout: 20 * time.Second, Transport: transport}
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) == 0 || req.URL.Scheme != "https" || !strings.EqualFold(req.URL.Host, via[0].URL.Host) {
			return fmt.Errorf("Kubernetes API redirect outside the original HTTPS origin is blocked")
		}
		if len(via) >= 3 {
			return fmt.Errorf("too many Kubernetes API redirects")
		}
		return nil
	}
	return &targetKubeAPI{base: base, token: token, http: client}, nil
}

func (k *targetKubeAPI) get(path string) (int, map[string]interface{}, error) {
	req, err := http.NewRequest(http.MethodGet, k.base+path, nil)
	if err != nil {
		return 0, nil, err
	}
	if strings.TrimSpace(k.token) != "" {
		req.Header.Set("Authorization", "Bearer "+k.token)
	}
	req.Header.Set("Accept", "application/json")
	resp, err := k.http.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("Kubernetes API transport error for %s: %w", path, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	var parsed map[string]interface{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &parsed)
	}
	if resp.StatusCode >= 400 {
		message, _ := parsed["message"].(string)
		if message == "" {
			message = strings.TrimSpace(string(raw))
			if len(message) > 200 {
				message = message[:200]
			}
		}
		return resp.StatusCode, parsed, fmt.Errorf("Kubernetes API GET %s failed (%d): %s", path, resp.StatusCode, message)
	}
	return resp.StatusCode, parsed, nil
}

func (e *Engine) verifyTargetKubernetesAPI(req models.OmniDeployRequest, cpHosts []string) (string, error) {
	client, err := e.targetKubeAPI(req, cpHosts)
	if err != nil {
		return "", err
	}
	return verifyKubernetesWithClient(client, req)
}

func verifyKubernetesWithClient(client *targetKubeAPI, req models.OmniDeployRequest) (string, error) {
	_, version, err := client.get("/version")
	if err != nil {
		return "", err
	}
	gitVersion, _ := version["gitVersion"].(string)
	if gitVersion == "" {
		return "", fmt.Errorf("target Kubernetes API returned no gitVersion")
	}
	if req.K8sVersion != "" {
		normalized := strings.TrimSpace(req.K8sVersion)
		if !strings.HasPrefix(gitVersion, strings.TrimSuffix(normalized, ".0")) && normalized != "any" {
			// Kubernetes reports v1.35.0 while requests may say v1.35.0; allow
			// patch-level drift but reject a different minor version.
			if !strings.HasPrefix(gitVersion, minorVersionPrefix(normalized)) {
				return "", fmt.Errorf("target Kubernetes version %s does not match requested %s", gitVersion, normalized)
			}
		}
	}
	// A reachable API server alone does not prove that this run bootstrapped a
	// cluster. Require kubeadm's own cluster configuration and the requested
	// number of Ready control-plane nodes before treating step 4 as complete.
	if _, configMap, err := client.get("/api/v1/namespaces/kube-system/configmaps/kubeadm-config"); err != nil {
		return "", fmt.Errorf("target API is reachable but is not a kubeadm-bootstrapped cluster: %w", err)
	} else if configMap == nil || configMap["data"] == nil {
		return "", fmt.Errorf("target API has no kubeadm-config data; cluster bootstrap cannot be verified")
	}
	readyCP, totalCP, err := countReadyNodesByLabel(client, "node-role.kubernetes.io/control-plane")
	if err != nil {
		return "", err
	}
	requiredCP := req.ControlPlaneNodes
	if requiredCP <= 0 {
		requiredCP = 3
	}
	if readyCP < requiredCP {
		return "", fmt.Errorf("only %d/%d control-plane nodes are Ready (of %d control-plane nodes); cluster bootstrap is incomplete", readyCP, requiredCP, totalCP)
	}
	return fmt.Sprintf("%s (%d/%d control-plane Ready)", gitVersion, readyCP, requiredCP), nil
}

func countReadyNodesByLabel(client *targetKubeAPI, label string) (int, int, error) {
	_, payload, err := client.get("/api/v1/nodes?labelSelector=" + url.QueryEscape(label))
	if err != nil {
		return 0, 0, fmt.Errorf("control-plane node check failed: %w", err)
	}
	items, _ := payload["items"].([]interface{})
	total := len(items)
	ready := 0
	for _, item := range items {
		node, ok := item.(map[string]interface{})
		if !ok {
			continue
		}
		status, _ := node["status"].(map[string]interface{})
		conditions, _ := status["conditions"].([]interface{})
		for _, condition := range conditions {
			cond, ok := condition.(map[string]interface{})
			if ok && cond["type"] == "Ready" && cond["status"] == "True" {
				ready++
				break
			}
		}
	}
	return ready, total, nil
}

func minorVersionPrefix(version string) string {
	trimmed := strings.TrimSpace(strings.TrimPrefix(version, "v"))
	parts := strings.Split(trimmed, ".")
	if len(parts) < 2 {
		return trimmed
	}
	return "v" + parts[0] + "." + parts[1] + "."
}

func (e *Engine) verifyTargetCAPIClusters(req models.OmniDeployRequest, cpHosts []string) (int, error) {
	client, err := e.targetKubeAPI(req, cpHosts)
	if err != nil {
		return 0, err
	}
	_, payload, err := client.get("/apis/cluster.x-k8s.io/v1beta1/namespaces/default/clusters")
	if err != nil {
		return 0, fmt.Errorf("Cluster API CRDs are not served by the target cluster: %w", err)
	}
	items, _ := payload["items"].([]interface{})
	if strings.TrimSpace(req.ClusterName) == "" {
		return len(items), nil
	}
	matched := 0
	for _, item := range items {
		cluster, ok := item.(map[string]interface{})
		if !ok {
			continue
		}
		metadata, _ := cluster["metadata"].(map[string]interface{})
		if name, _ := metadata["name"].(string); name == req.ClusterName {
			matched++
		}
	}
	if matched == 0 {
		return 0, fmt.Errorf("Cluster API is present but no Cluster resource named %q exists", req.ClusterName)
	}
	return matched, nil
}

func (e *Engine) verifyTargetCNIPods(req models.OmniDeployRequest, cpHosts []string) (int, int, error) {
	client, err := e.targetKubeAPI(req, cpHosts)
	if err != nil {
		return 0, 0, err
	}
	calico, err := countRunningPods(client, "/api/v1/pods?labelSelector=k8s-app%3Dcalico-node")
	if err != nil {
		return 0, 0, fmt.Errorf("Calico daemon check failed: %w", err)
	}
	multus, err := countRunningPods(client, "/api/v1/pods?labelSelector=k8s-app%3Dmultus")
	if err != nil {
		return 0, 0, fmt.Errorf("Multus daemon check failed: %w", err)
	}
	if calico == 0 || multus == 0 {
		return calico, multus, fmt.Errorf("Multi-CNI daemons are not both Running (Calico=%d, Multus=%d)", calico, multus)
	}
	return calico, multus, nil
}

func countRunningPods(client *targetKubeAPI, path string) (int, error) {
	_, payload, err := client.get(path)
	if err != nil {
		return 0, err
	}
	items, _ := payload["items"].([]interface{})
	running := 0
	for _, item := range items {
		pod, ok := item.(map[string]interface{})
		if !ok {
			continue
		}
		statusMap, _ := pod["status"].(map[string]interface{})
		if phase, _ := statusMap["phase"].(string); phase == "Running" {
			running++
		}
	}
	return running, nil
}

func (e *Engine) verifyTargetNodesReady(req models.OmniDeployRequest, cpHosts []string) (int, int, error) {
	client, err := e.targetKubeAPI(req, cpHosts)
	if err != nil {
		return 0, 0, err
	}
	_, payload, err := client.get("/api/v1/nodes")
	if err != nil {
		return 0, 0, err
	}
	items, _ := payload["items"].([]interface{})
	total := len(items)
	ready := 0
	for _, item := range items {
		node, ok := item.(map[string]interface{})
		if !ok {
			continue
		}
		status, _ := node["status"].(map[string]interface{})
		conditions, _ := status["conditions"].([]interface{})
		isReady := false
		for _, condition := range conditions {
			cond, ok := condition.(map[string]interface{})
			if !ok {
				continue
			}
			if cond["type"] == "Ready" && cond["status"] == "True" {
				isReady = true
				break
			}
		}
		if isReady {
			ready++
		}
	}
	return ready, total, nil
}

// credentialKubeAPI builds a client authenticated with the client certificate
// that kubeadm generated on the bootstrap control plane. This removes the
// previous hidden prerequisite of a pre-provisioned OMNI_KUBE_TOKEN/CA.
func (e *Engine) credentialKubeAPI(clusterID string, cpHosts []string) (*targetKubeAPI, error) {
	creds, ok := e.ClusterCredentials(clusterID)
	if !ok {
		return nil, fmt.Errorf("cluster %s has not published kubeadm credentials yet", clusterID)
	}
	base := strings.TrimRight(strings.TrimSpace(creds.APIEndpoint), "/")
	if base == "" {
		e.mu.RLock()
		for _, name := range cpHosts {
			if host, ok := e.hosts[name]; ok {
				if ip := strings.TrimSpace(host.IPAddresses["target_ip"]); ip != "" {
					base = "https://" + ip + ":6443"
					break
				}
			}
		}
		e.mu.RUnlock()
	}
	if base == "" {
		return nil, fmt.Errorf("bootstrap credentials contain no API endpoint and no control-plane host has target_ip")
	}
	parsed, err := url.Parse(base)
	if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" {
		return nil, fmt.Errorf("bootstrap API endpoint %q is not an absolute HTTPS URL", base)
	}
	caPEM, err := base64Decode(creds.CAPEM)
	if err != nil {
		return nil, fmt.Errorf("decode bootstrap CA: %w", err)
	}
	certPEM, err := base64Decode(creds.ClientCertPEM)
	if err != nil {
		return nil, fmt.Errorf("decode bootstrap client certificate: %w", err)
	}
	keyPEM, err := base64Decode(creds.ClientKeyPEM)
	if err != nil {
		return nil, fmt.Errorf("decode bootstrap client key: %w", err)
	}
	pair, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		return nil, fmt.Errorf("load bootstrap client certificate: %w", err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caPEM) {
		return nil, fmt.Errorf("bootstrap CA contains no valid certificates")
	}
	transport := &http.Transport{TLSClientConfig: &tls.Config{
		MinVersion:   tls.VersionTLS12,
		RootCAs:      pool,
		Certificates: []tls.Certificate{pair},
	}}
	client := &http.Client{Timeout: 20 * time.Second, Transport: transport}
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) == 0 || req.URL.Scheme != "https" || !strings.EqualFold(req.URL.Host, via[0].URL.Host) {
			return fmt.Errorf("Kubernetes API redirect outside the original HTTPS origin is blocked")
		}
		if len(via) >= 3 {
			return fmt.Errorf("too many Kubernetes API redirects")
		}
		return nil
	}
	return &targetKubeAPI{base: base, http: client}, nil
}

func base64Decode(value string) ([]byte, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil, fmt.Errorf("empty base64 value")
	}
	return base64.StdEncoding.DecodeString(trimmed)
}

// verifyBootstrappedCluster verifies the cluster using credentials issued by
// this bootstrap run, falling back to the operator-provided API only when the
// control plane has not reported yet.
func (e *Engine) verifyBootstrappedCluster(clusterID string, req models.OmniDeployRequest, cpHosts []string) (string, error) {
	if _, ok := e.ClusterCredentials(clusterID); ok {
		client, err := e.credentialKubeAPI(clusterID, cpHosts)
		if err != nil {
			return "", err
		}
		return verifyKubernetesWithClient(client, req)
	}
	return e.verifyTargetKubernetesAPI(req, cpHosts)
}
