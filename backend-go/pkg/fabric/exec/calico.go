// Package exec applies rendered fabric artifacts to a running cluster.
//
// It never reports success without a read-back: the Calico applier applies the
// manifests, then reads the live BGPConfiguration and BGPPeer objects back and
// compares them with what the plan required.
package exec

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
)

// Runner is the narrow process boundary used by the applier. Tests inject a
// fake; production uses KubectlRunner.
type Runner interface {
	Run(ctx context.Context, stdin []byte, args ...string) ([]byte, error)
}

// KubectlRunner executes kubectl with an explicit kubeconfig when set.
type KubectlRunner struct {
	Path       string
	Kubeconfig string
}

// Run implements Runner.
func (r KubectlRunner) Run(ctx context.Context, stdin []byte, args ...string) ([]byte, error) {
	path := r.Path
	if path == "" {
		path = os.Getenv("KUBECTL")
	}
	if path == "" {
		path = "kubectl"
	}
	if r.Kubeconfig != "" {
		args = append([]string{"--kubeconfig", r.Kubeconfig}, args...)
	}
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Stdin = bytes.NewReader(stdin)
	var out bytes.Buffer
	var stderr bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("kubectl %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(stderr.String()))
	}
	return out.Bytes(), nil
}

// CalicoApplier applies and verifies the Calico BGP domain.
type CalicoApplier struct {
	Runner Runner
}

// Apply applies every manifest, then verifies the read-back. It stops at the
// first failure and returns what was already applied so the caller can roll
// back only real side effects.
func (a CalicoApplier) Apply(ctx context.Context, manifests []map[string]interface{}) (map[string]interface{}, error) {
	if a.Runner == nil {
		return nil, fmt.Errorf("FABRIC_EXECUTOR_UNAVAILABLE")
	}
	if len(manifests) == 0 {
		return nil, fmt.Errorf("FABRIC_CALICO_MANIFESTS_REQUIRED")
	}
	applied := make([]string, 0, len(manifests))
	for _, manifest := range manifests {
		payload, err := json.Marshal(manifest)
		if err != nil {
			return nil, fmt.Errorf("FABRIC_CALICO_MANIFEST_INVALID: %w", err)
		}
		kind := stringValue(manifest["kind"])
		name := ""
		if metadata, ok := manifest["metadata"].(map[string]interface{}); ok {
			name = stringValue(metadata["name"])
		}
		if _, err := a.Runner.Run(ctx, payload, "apply", "-f", "-"); err != nil {
			return map[string]interface{}{"applied": applied, "failed_kind": kind}, fmt.Errorf("FABRIC_CALICO_APPLY_FAILED: %w", err)
		}
		applied = append(applied, kind+"/"+name)
	}
	config, err := a.readBGPConfiguration(ctx)
	if err != nil {
		return map[string]interface{}{"applied": applied}, err
	}
	peers, err := a.readBGPPeers(ctx)
	if err != nil {
		return map[string]interface{}{"applied": applied}, err
	}
	return map[string]interface{}{"applied": applied, "bgp_configuration": config, "bgp_peers": peers}, nil
}

// Verify reads the live objects and compares them with the plan: the ASN must
// match and every peer declared by the plan must exist.
func (a CalicoApplier) Verify(ctx context.Context, expectedASN int, expectedPeerNames []string) (map[string]interface{}, error) {
	if a.Runner == nil {
		return nil, fmt.Errorf("FABRIC_EXECUTOR_UNAVAILABLE")
	}
	config, err := a.readBGPConfiguration(ctx)
	if err != nil {
		return nil, err
	}
	liveASN, _ := config["as_number"].(int)
	if liveASN != expectedASN {
		return map[string]interface{}{"expected_asn": expectedASN, "live_asn": liveASN}, fmt.Errorf("FABRIC_CALICO_ASN_MISMATCH")
	}
	peers, err := a.readBGPPeers(ctx)
	if err != nil {
		return nil, err
	}
	live, _ := peers["names"].([]string)
	present := map[string]bool{}
	for _, name := range live {
		present[name] = true
	}
	missing := make([]string, 0)
	for _, name := range expectedPeerNames {
		if !present[name] {
			missing = append(missing, name)
		}
	}
	if len(missing) > 0 {
		return map[string]interface{}{"missing_peers": missing}, fmt.Errorf("FABRIC_CALICO_PEER_MISSING")
	}
	return map[string]interface{}{"as_number": liveASN, "peers": live}, nil
}

func (a CalicoApplier) readBGPConfiguration(ctx context.Context) (map[string]interface{}, error) {
	out, err := a.Runner.Run(ctx, nil, "get", "bgpconfiguration", "-o", "json")
	if err != nil {
		return nil, fmt.Errorf("FABRIC_CALICO_READBACK_FAILED: %w", err)
	}
	var list struct {
		Items []struct {
			Spec struct {
				ASNumber *int `json:"asNumber"`
			} `json:"spec"`
		} `json:"items"`
	}
	if err := json.Unmarshal(out, &list); err != nil {
		return nil, fmt.Errorf("FABRIC_CALICO_READBACK_FAILED: %w", err)
	}
	if len(list.Items) == 0 {
		return nil, fmt.Errorf("FABRIC_CALICO_READBACK_FAILED: no bgpconfiguration found")
	}
	asn := 0
	if list.Items[0].Spec.ASNumber != nil {
		asn = *list.Items[0].Spec.ASNumber
	}
	return map[string]interface{}{"as_number": asn}, nil
}

func (a CalicoApplier) readBGPPeers(ctx context.Context) (map[string]interface{}, error) {
	out, err := a.Runner.Run(ctx, nil, "get", "bgppeer", "-o", "json")
	if err != nil {
		return nil, fmt.Errorf("FABRIC_CALICO_READBACK_FAILED: %w", err)
	}
	var list struct {
		Items []struct {
			Metadata struct {
				Name string `json:"name"`
			} `json:"metadata"`
		} `json:"items"`
	}
	if err := json.Unmarshal(out, &list); err != nil {
		return nil, fmt.Errorf("FABRIC_CALICO_READBACK_FAILED: %w", err)
	}
	names := make([]string, 0, len(list.Items))
	for _, item := range list.Items {
		names = append(names, item.Metadata.Name)
	}
	return map[string]interface{}{"names": names}, nil
}

func stringValue(value interface{}) string {
	text, _ := value.(string)
	return text
}
