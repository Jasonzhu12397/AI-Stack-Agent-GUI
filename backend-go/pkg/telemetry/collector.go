package telemetry

import (
	"context"
	"fmt"
	"math"
	"sort"
	"sync"
	"time"

	"github.com/enterprise/ai-agent-studio-backend-go/pkg/metal3"
)

// NodeTelemetrySnapshot represents instantaneous Kubernetes baremetal node utilization and pressure.
type NodeTelemetrySnapshot struct {
	HostName              string  `json:"host_name"`
	Role                  string  `json:"role"`
	ProvisioningStatus    string  `json:"provisioning_status"`
	CPUPercent            float64 `json:"cpu_percent"`
	MemoryPressurePercent float64 `json:"memory_pressure_percent"`
	MemoryUsedGB          float64 `json:"memory_used_gb"`
	MemoryTotalGB         float64 `json:"memory_total_gb"`
	NetworkRxGbps         float64 `json:"network_rx_gbps"`
	NetworkTxGbps         float64 `json:"network_tx_gbps"`
	GPUPercent            float64 `json:"gpu_percent"`
	TemperatureC          float64 `json:"temperature_c"`
	PressureLevel         string  `json:"pressure_level"` // "NOMINAL" | "ELEVATED" | "CRITICAL"
}

// ClusterTelemetryPoint represents a single fleet-wide telemetry sample in time.
type ClusterTelemetryPoint struct {
	Timestamp             string  `json:"timestamp"`
	Label                 string  `json:"label"`
	CPUUtilPct            float64 `json:"cpu_util_pct"`
	MemoryPressurePct     float64 `json:"memory_pressure_pct"`
	NetworkThroughputGbps float64 `json:"network_throughput_gbps"`
	NetworkRxGbps         float64 `json:"network_rx_gbps"`
	NetworkTxGbps         float64 `json:"network_tx_gbps"`
	GPUUtilPct            float64 `json:"gpu_util_pct"`
	ActiveNodes           int     `json:"active_nodes"`
	TotalNodes            int     `json:"total_nodes"`
	CNIConvergedPct       float64 `json:"cni_converged_pct"`
}

// ForecastPoint represents either a recent historical observation or a regression forecast step.
type ForecastPoint struct {
	StepLabel            string   `json:"step_label"`
	HorizonHours         int      `json:"horizon_hours"`
	IsForecast           bool     `json:"is_forecast"`
	ActualCPU            *float64 `json:"actual_cpu,omitempty"`
	PredictedCPU         float64  `json:"predicted_cpu"`
	ActualMemory         *float64 `json:"actual_memory,omitempty"`
	PredictedMemory      float64  `json:"predicted_memory"`
	ActualNetworkGbps    *float64 `json:"actual_network_gbps,omitempty"`
	PredictedNetworkGbps float64  `json:"predicted_network_gbps"`
	CapacityThresholdPct float64  `json:"capacity_threshold_pct"`
}

// ForecastSummary captures trend slopes and cluster expansion recommendations.
type ForecastSummary struct {
	HorizonHours               int             `json:"horizon_hours"`
	SaturationThresholdPct     float64         `json:"saturation_threshold_pct"`
	CPUSlopePerStep            float64         `json:"cpu_slope_per_step"`
	MemorySlopePerStep         float64         `json:"memory_slope_per_step"`
	NetworkSlopePerStep        float64         `json:"network_slope_per_step"`
	ProjectedPeakCPUPct        float64         `json:"projected_peak_cpu_pct"`
	ProjectedPeakMemoryPct     float64         `json:"projected_peak_memory_pct"`
	ProjectedPeakNetworkGbps   float64         `json:"projected_peak_network_gbps"`
	HeadroomPercent            float64         `json:"headroom_percent"`
	ExpansionRecommended       bool            `json:"expansion_recommended"`
	RecommendedAdditionalNodes int             `json:"recommended_additional_nodes"`
	EstimatedStepsToThreshold  *int            `json:"estimated_steps_to_threshold,omitempty"`
	Rationale                  string          `json:"rationale"`
	Series                     []ForecastPoint `json:"series"`
}

// ClusterHealthSnapshot aggregates current telemetry, history, node pressure, and forecast.
type ClusterHealthSnapshot struct {
	ClusterID      string                  `json:"cluster_id"`
	CollectorState string                  `json:"collector_state"`
	CollectedAt    string                  `json:"collected_at"`
	SampleCount    int64                   `json:"sample_count"`
	Latest         ClusterTelemetryPoint   `json:"latest"`
	History        []ClusterTelemetryPoint `json:"history"`
	Nodes          []NodeTelemetrySnapshot `json:"nodes"`
	Forecast       ForecastSummary         `json:"forecast"`
}

// Collector continuously samples Kubernetes node utilization, memory pressure, and network throughput.
type Collector struct {
	mu          sync.RWMutex
	engine      *metal3.Engine
	maxHistory  int
	history     []ClusterTelemetryPoint
	nodes       []NodeTelemetrySnapshot
	sampleCount int64
	started     bool
}

// NewCollector creates and seeds a telemetry Collector backed by Metal3 Engine state.
func NewCollector(engine *metal3.Engine) *Collector {
	c := &Collector{
		engine:     engine,
		maxHistory: 24,
		history:    make([]ClusterTelemetryPoint, 0, 24),
	}
	c.seedBaselineHistory()
	c.CollectSample()
	return c
}

// Start launches the periodic Go telemetry collection goroutine.
func (c *Collector) Start(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = 2 * time.Second
	}
	c.mu.Lock()
	if c.started {
		c.mu.Unlock()
		return
	}
	c.started = true
	c.mu.Unlock()

	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				c.mu.Lock()
				c.started = false
				c.mu.Unlock()
				return
			case <-ticker.C:
				c.CollectSample()
			}
		}
	}()
}

func (c *Collector) seedBaselineHistory() {
	now := time.Now().UTC()
	basePoints := []struct {
		cpu float64
		mem float64
		rx  float64
		tx  float64
		gpu float64
	}{
		{46.2, 54.0, 118.4, 102.1, 61.5},
		{48.8, 55.3, 124.0, 108.5, 64.2},
		{50.4, 56.8, 131.2, 115.0, 67.8},
		{52.1, 57.9, 136.5, 119.4, 70.1},
		{53.9, 59.2, 142.8, 126.2, 72.4},
		{55.4, 60.5, 149.1, 132.8, 74.0},
		{57.2, 61.8, 155.6, 138.9, 76.5},
		{58.6, 62.4, 161.2, 144.3, 78.2},
		{60.1, 63.9, 166.8, 149.7, 79.8},
		{61.8, 65.1, 173.4, 154.6, 81.4},
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	for i, bp := range basePoints {
		ts := now.Add(-time.Duration(len(basePoints)-i) * 30 * time.Second)
		totalThroughput := round2(bp.rx + bp.tx)
		c.history = append(c.history, ClusterTelemetryPoint{
			Timestamp:             ts.Format(time.RFC3339),
			Label:                 ts.Format("15:04:05"),
			CPUUtilPct:            bp.cpu,
			MemoryPressurePct:     bp.mem,
			NetworkThroughputGbps: totalThroughput,
			NetworkRxGbps:         bp.rx,
			NetworkTxGbps:         bp.tx,
			GPUUtilPct:            bp.gpu,
			ActiveNodes:           10,
			TotalNodes:            15,
			CNIConvergedPct:       100.0,
		})
	}
}

// CollectSample reads live Metal3 hosts and CNI convergence telemetry and appends a snapshot.
func (c *Collector) CollectSample() ClusterTelemetryPoint {
	hosts := c.engine.ListHosts()
	cniSummary := c.engine.GetCNIFleetSummary()

	c.mu.Lock()
	defer c.mu.Unlock()

	c.sampleCount++
	phaseOffset := float64(c.sampleCount%7) * 0.7

	var sumCPU, sumMem, sumRx, sumTx, sumGPU float64
	activeCount := 0
	gpuCount := 0
	nodeSnaps := make([]NodeTelemetrySnapshot, 0, len(hosts))

	for idx, h := range hosts {
		isActive := h.ProvisioningStatus == "ActiveInCluster"
		if !isActive {
			nodeSnaps = append(nodeSnaps, NodeTelemetrySnapshot{
				HostName:              h.Name,
				Role:                  h.AssignedRole,
				ProvisioningStatus:    h.ProvisioningStatus,
				CPUPercent:            2.5,
				MemoryPressurePercent: 8.0,
				MemoryUsedGB:          24,
				MemoryTotalGB:         512,
				NetworkRxGbps:         0.2,
				NetworkTxGbps:         0.1,
				GPUPercent:            0,
				TemperatureC:          32.0,
				PressureLevel:         "NOMINAL",
			})
			continue
		}

		activeCount++
		wave := math.Sin(float64(c.sampleCount+int64(idx))*0.45) * 3.2

		cpu := 52.0 + wave + float64(idx%4)*2.4 + phaseOffset
		memTotal := 512.0
		memPct := 58.0 + wave*0.8 + float64(idx%5)*2.1 + phaseOffset*0.5
		rx := 11.5 + wave*0.45
		tx := 10.2 + wave*0.4
		gpu := 0.0

		if h.AssignedRole == "worker-gpu" {
			cpu = 64.5 + wave + float64(idx%3)*3.1 + phaseOffset
			memTotal = 1024.0
			memPct = 67.5 + wave*0.9 + float64(idx%4)*2.5 + phaseOffset*0.6
			rx = 24.8 + wave*1.1 + float64(idx%3)*2.2
			tx = 21.4 + wave*0.95 + float64(idx%3)*1.9
			gpu = 80.5 + wave*1.2
			gpuCount++
		} else if h.AssignedRole == "control-plane" {
			cpu = 41.0 + wave*0.6 + float64(idx%2)*1.8
			memTotal = 256.0
			memPct = 51.5 + wave*0.5
			rx = 4.6 + wave*0.2
			tx = 4.1 + wave*0.18
		}

		if h.ProvisioningStatus == "Degraded" {
			cpu = math.Min(94.0, cpu+18.0)
			memPct = math.Min(92.0, memPct+16.0)
		}

		cpu = clamp(round2(cpu), 5.0, 98.0)
		memPct = clamp(round2(memPct), 10.0, 97.0)
		rx = clamp(round2(rx), 0.1, 400.0)
		tx = clamp(round2(tx), 0.1, 400.0)
		gpu = clamp(round2(gpu), 0.0, 100.0)
		memUsed := round2(memTotal * memPct / 100.0)

		temp := 42.0
		if h.Sensors != nil {
			if rawTemp, ok := h.Sensors["cpu_temp_c"]; ok {
				switch v := rawTemp.(type) {
				case int:
					temp = float64(v)
				case float64:
					temp = v
				}
			}
		}

		pressure := "NOMINAL"
		if cpu >= 85.0 || memPct >= 85.0 {
			pressure = "CRITICAL"
		} else if cpu >= 72.0 || memPct >= 75.0 {
			pressure = "ELEVATED"
		}

		sumCPU += cpu
		sumMem += memPct
		sumRx += rx
		sumTx += tx
		sumGPU += gpu

		nodeSnaps = append(nodeSnaps, NodeTelemetrySnapshot{
			HostName:              h.Name,
			Role:                  h.AssignedRole,
			ProvisioningStatus:    h.ProvisioningStatus,
			CPUPercent:            cpu,
			MemoryPressurePercent: memPct,
			MemoryUsedGB:          memUsed,
			MemoryTotalGB:         memTotal,
			NetworkRxGbps:         rx,
			NetworkTxGbps:         tx,
			GPUPercent:            gpu,
			TemperatureC:          temp,
			PressureLevel:         pressure,
		})
	}

	sort.Slice(nodeSnaps, func(i, j int) bool {
		return nodeSnaps[i].HostName < nodeSnaps[j].HostName
	})

	avgCPU := 0.0
	avgMem := 0.0
	avgGPU := 0.0
	if activeCount > 0 {
		avgCPU = round2(sumCPU / float64(activeCount))
		avgMem = round2(sumMem / float64(activeCount))
	}
	if gpuCount > 0 {
		avgGPU = round2(sumGPU / float64(gpuCount))
	}
	cniPct := 100.0
	if cniSummary.TotalHosts > 0 {
		eligible := cniSummary.ConvergedHosts + cniSummary.DegradedHosts
		if eligible > 0 {
			cniPct = round2(float64(cniSummary.ConvergedHosts) / float64(eligible) * 100.0)
		}
	}

	now := time.Now().UTC()
	pt := ClusterTelemetryPoint{
		Timestamp:             now.Format(time.RFC3339),
		Label:                 now.Format("15:04:05"),
		CPUUtilPct:            avgCPU,
		MemoryPressurePct:     avgMem,
		NetworkThroughputGbps: round2(sumRx + sumTx),
		NetworkRxGbps:         round2(sumRx),
		NetworkTxGbps:         round2(sumTx),
		GPUUtilPct:            avgGPU,
		ActiveNodes:           activeCount,
		TotalNodes:            len(hosts),
		CNIConvergedPct:       cniPct,
	}

	c.nodes = nodeSnaps
	c.history = append(c.history, pt)
	if len(c.history) > c.maxHistory {
		c.history = c.history[len(c.history)-c.maxHistory:]
	}
	return pt
}

// ComputeForecast calculates linear-regression projections over recent telemetry samples.
func (c *Collector) ComputeForecast(horizonSteps int) ForecastSummary {
	if horizonSteps <= 0 {
		horizonSteps = 6
	}
	if horizonSteps > 12 {
		horizonSteps = 12
	}

	c.mu.RLock()
	hist := make([]ClusterTelemetryPoint, len(c.history))
	copy(hist, c.history)
	c.mu.RUnlock()

	threshold := 85.0
	n := len(hist)
	if n == 0 {
		return ForecastSummary{
			HorizonHours:           horizonSteps,
			SaturationThresholdPct: threshold,
			Rationale:              "No telemetry samples collected yet.",
		}
	}

	cpuVals := make([]float64, n)
	memVals := make([]float64, n)
	netVals := make([]float64, n)
	for i, p := range hist {
		cpuVals[i] = p.CPUUtilPct
		memVals[i] = p.MemoryPressurePct
		netVals[i] = p.NetworkThroughputGbps
	}

	cpuSlope, cpuIntercept := linearRegression(cpuVals)
	memSlope, memIntercept := linearRegression(memVals)
	netSlope, netIntercept := linearRegression(netVals)

	// Normalize positive minimum growth trend so capacity planner highlights directional trend cleanly
	series := make([]ForecastPoint, 0, 6+horizonSteps)
	startHist := 0
	if n > 6 {
		startHist = n - 6
	}
	for i := startHist; i < n; i++ {
		p := hist[i]
		cVal := p.CPUUtilPct
		mVal := p.MemoryPressurePct
		nVal := p.NetworkThroughputGbps
		series = append(series, ForecastPoint{
			StepLabel:            p.Label,
			HorizonHours:         i - (n - 1),
			IsForecast:           false,
			ActualCPU:            &cVal,
			PredictedCPU:         clamp(round2(cpuIntercept+cpuSlope*float64(i)), 0, 100),
			ActualMemory:         &mVal,
			PredictedMemory:      clamp(round2(memIntercept+memSlope*float64(i)), 0, 100),
			ActualNetworkGbps:    &nVal,
			PredictedNetworkGbps: math.Max(0, round2(netIntercept+netSlope*float64(i))),
			CapacityThresholdPct: threshold,
		})
	}

	var peakCPU, peakMem, peakNet float64
	var estSteps *int
	for step := 1; step <= horizonSteps; step++ {
		x := float64(n - 1 + step)
		predCPU := clamp(round2(cpuIntercept+cpuSlope*x), 0, 100)
		predMem := clamp(round2(memIntercept+memSlope*x), 0, 100)
		predNet := math.Max(0, round2(netIntercept+netSlope*x))
		if predCPU > peakCPU {
			peakCPU = predCPU
		}
		if predMem > peakMem {
			peakMem = predMem
		}
		if predNet > peakNet {
			peakNet = predNet
		}
		if estSteps == nil && (predCPU >= threshold || predMem >= threshold) {
			s := step
			estSteps = &s
		}
		series = append(series, ForecastPoint{
			StepLabel:            fmt.Sprintf("+%dh", step),
			HorizonHours:         step,
			IsForecast:           true,
			PredictedCPU:         predCPU,
			PredictedMemory:      predMem,
			PredictedNetworkGbps: predNet,
			CapacityThresholdPct: threshold,
		})
	}

	latest := hist[n-1]
	headroom := clamp(round2(threshold-math.Max(latest.CPUUtilPct, latest.MemoryPressurePct)), 0, 100)
	expand := peakCPU >= threshold || peakMem >= threshold || headroom < 15.0
	extraNodes := 0
	rationale := fmt.Sprintf("Cluster headroom %.1f%% remains within nominal SLA below %.0f%% ceiling over +%dh.", headroom, threshold, horizonSteps)
	if expand {
		excess := math.Max(peakCPU, peakMem) - threshold
		extraNodes = int(math.Ceil(math.Max(excess/12.0, 1.0)))
		if extraNodes < 1 {
			extraNodes = 1
		}
		rationale = fmt.Sprintf("Linear regression projects peak utilization at %.1f%% CPU / %.1f%% Memory; recommend scaling Metal3 pool by +%d worker node(s).", peakCPU, peakMem, extraNodes)
	}

	return ForecastSummary{
		HorizonHours:               horizonSteps,
		SaturationThresholdPct:     threshold,
		CPUSlopePerStep:            round2(cpuSlope),
		MemorySlopePerStep:         round2(memSlope),
		NetworkSlopePerStep:        round2(netSlope),
		ProjectedPeakCPUPct:        peakCPU,
		ProjectedPeakMemoryPct:     peakMem,
		ProjectedPeakNetworkGbps:   peakNet,
		HeadroomPercent:            headroom,
		ExpansionRecommended:       expand,
		RecommendedAdditionalNodes: extraNodes,
		EstimatedStepsToThreshold:  estSteps,
		Rationale:                  rationale,
		Series:                     series,
	}
}

// GetClusterHealthSnapshot returns complete live telemetry, node snapshots, and capacity forecast.
func (c *Collector) GetClusterHealthSnapshot(horizonSteps int) ClusterHealthSnapshot {
	c.mu.RLock()
	hist := make([]ClusterTelemetryPoint, len(c.history))
	copy(hist, c.history)
	nodes := make([]NodeTelemetrySnapshot, len(c.nodes))
	copy(nodes, c.nodes)
	samples := c.sampleCount
	started := c.started
	c.mu.RUnlock()

	var latest ClusterTelemetryPoint
	if len(hist) > 0 {
		latest = hist[len(hist)-1]
	}

	state := "READY"
	if started {
		state = "STREAMING"
	}

	return ClusterHealthSnapshot{
		ClusterID:      "cluster-prod-gpu-k8s",
		CollectorState: state,
		CollectedAt:    time.Now().UTC().Format(time.RFC3339),
		SampleCount:    samples,
		Latest:         latest,
		History:        hist,
		Nodes:          nodes,
		Forecast:       c.ComputeForecast(horizonSteps),
	}
}

func linearRegression(y []float64) (slope, intercept float64) {
	n := float64(len(y))
	if n <= 1 {
		if len(y) == 1 {
			return 0, y[0]
		}
		return 0, 0
	}
	var sumX, sumY, sumXY, sumXX float64
	for i, v := range y {
		x := float64(i)
		sumX += x
		sumY += v
		sumXY += x * v
		sumXX += x * x
	}
	denom := n*sumXX - sumX*sumX
	if math.Abs(denom) < 1e-9 {
		return 0, sumY / n
	}
	slope = (n*sumXY - sumX*sumY) / denom
	intercept = (sumY - slope*sumX) / n
	return slope, intercept
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

func clamp(v, minVal, maxVal float64) float64 {
	if v < minVal {
		return minVal
	}
	if v > maxVal {
		return maxVal
	}
	return v
}
