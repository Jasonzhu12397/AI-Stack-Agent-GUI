package exec

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

type fakeRunner struct {
	calls   [][]string
	outputs map[string][]byte
	failOn  string
}

func (f *fakeRunner) Run(ctx context.Context, stdin []byte, args ...string) ([]byte, error) {
	f.calls = append(f.calls, args)
	if f.failOn != "" && strings.Join(args, " ") == f.failOn {
		return nil, errors.New("boom")
	}
	return f.outputs[strings.Join(args, " ")], nil
}

func calicoManifests() []map[string]interface{} {
	return []map[string]interface{}{
		{
			"apiVersion": "projectcalico.org/v3",
			"kind":       "BGPConfiguration",
			"metadata":   map[string]interface{}{"name": "default"},
			"spec":       map[string]interface{}{"asNumber": 64512},
		},
		{
			"apiVersion": "projectcalico.org/v3",
			"kind":       "BGPPeer",
			"metadata":   map[string]interface{}{"name": "rr-cp-1-worker-1"},
			"spec":       map[string]interface{}{"peerIP": "10.0.14.11"},
		},
	}
}

func readbackOutputs() map[string][]byte {
	config, _ := json.Marshal(map[string]interface{}{
		"items": []map[string]interface{}{{"spec": map[string]interface{}{"asNumber": 64512}}},
	})
	peers, _ := json.Marshal(map[string]interface{}{
		"items": []map[string]interface{}{{"metadata": map[string]interface{}{"name": "rr-cp-1-worker-1"}}},
	})
	return map[string][]byte{
		"apply -f -":                   []byte("{}"),
		"get bgpconfiguration -o json": config,
		"get bgppeer -o json":          peers,
	}
}

func TestApplyAppliesEveryManifestThenReadsBack(t *testing.T) {
	runner := &fakeRunner{outputs: readbackOutputs()}
	applier := CalicoApplier{Runner: runner}
	result, err := applier.Apply(context.Background(), calicoManifests())
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if len(runner.calls) != 4 {
		t.Fatalf("expected 2 applies + 2 readbacks, got %v", runner.calls)
	}
	applied, _ := result["applied"].([]string)
	if len(applied) != 2 || applied[0] != "BGPConfiguration/default" {
		t.Fatalf("unexpected applied list: %v", result["applied"])
	}
}

func TestApplyStopsOnFirstFailure(t *testing.T) {
	runner := &fakeRunner{outputs: readbackOutputs()}
	applier := CalicoApplier{Runner: runner}
	runner.failOn = "apply -f -"
	_, err := applier.Apply(context.Background(), calicoManifests())
	if err == nil || !strings.Contains(err.Error(), "FABRIC_CALICO_APPLY_FAILED") {
		t.Fatalf("expected apply failure, got %v", err)
	}
}

func TestVerifyDetectsASNMismatch(t *testing.T) {
	outputs := readbackOutputs()
	outputs["get bgpconfiguration -o json"], _ = json.Marshal(map[string]interface{}{
		"items": []map[string]interface{}{{"spec": map[string]interface{}{"asNumber": 64513}}},
	})
	applier := CalicoApplier{Runner: &fakeRunner{outputs: outputs}}
	_, err := applier.Verify(context.Background(), 64512, []string{"rr-cp-1-worker-1"})
	if err == nil || !strings.Contains(err.Error(), "FABRIC_CALICO_ASN_MISMATCH") {
		t.Fatalf("expected ASN mismatch, got %v", err)
	}
}

func TestVerifyDetectsMissingPeer(t *testing.T) {
	applier := CalicoApplier{Runner: &fakeRunner{outputs: readbackOutputs()}}
	_, err := applier.Verify(context.Background(), 64512, []string{"rr-cp-1-worker-1", "rr-cp-1-worker-2"})
	if err == nil || !strings.Contains(err.Error(), "FABRIC_CALICO_PEER_MISSING") {
		t.Fatalf("expected missing peer, got %v", err)
	}
}

func TestVerifyPassesWhenLiveMatchesPlan(t *testing.T) {
	applier := CalicoApplier{Runner: &fakeRunner{outputs: readbackOutputs()}}
	result, err := applier.Verify(context.Background(), 64512, []string{"rr-cp-1-worker-1"})
	if err != nil {
		t.Fatalf("verify: %v", err)
	}
	if result["as_number"] != 64512 {
		t.Fatalf("unexpected readback: %v", result)
	}
}
