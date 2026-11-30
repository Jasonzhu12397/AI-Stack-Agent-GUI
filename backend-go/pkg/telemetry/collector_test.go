package telemetry

import (
	"testing"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/metal3"
)

func TestCollectorSamplesAndForecast(t *testing.T) {
	eng := metal3.NewEngine()
	col := NewCollector(eng)

	snap := col.GetClusterHealthSnapshot(6)
	if len(snap.History) < 10 {
		t.Fatalf("expected seeded history >= 10 points, got %d", len(snap.History))
	}
	if snap.Latest.ActiveNodes != 10 || snap.Latest.TotalNodes != 15 {
		t.Fatalf("expected 10 active / 15 total nodes from Metal3 seed, got %d/%d", snap.Latest.ActiveNodes, snap.Latest.TotalNodes)
	}
	if snap.Latest.CPUUtilPct <= 0 || snap.Latest.MemoryPressurePct <= 0 || snap.Latest.NetworkThroughputGbps <= 0 {
		t.Fatalf("expected positive utilization metrics, got %+v", snap.Latest)
	}
	if len(snap.Nodes) != 15 {
		t.Fatalf("expected 15 per-node telemetry snapshots, got %d", len(snap.Nodes))
	}

	// Collect an extra tick and confirm sample count increments
	prevCount := snap.SampleCount
	col.CollectSample()
	next := col.GetClusterHealthSnapshot(8)
	if next.SampleCount != prevCount+1 {
		t.Fatalf("expected sample count %d, got %d", prevCount+1, next.SampleCount)
	}
	if next.Forecast.HorizonHours != 8 {
		t.Fatalf("expected horizon 8, got %d", next.Forecast.HorizonHours)
	}
	if len(next.Forecast.Series) < 10 {
		t.Fatalf("expected combined history + forecast series, got %d points", len(next.Forecast.Series))
	}
	if next.Forecast.ProjectedPeakCPUPct <= 0 || next.Forecast.ProjectedPeakMemoryPct <= 0 {
		t.Fatalf("expected positive projected peaks, got %+v", next.Forecast)
	}
}
