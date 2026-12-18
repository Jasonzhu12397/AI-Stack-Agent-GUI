package api

import (
	"context"
	"log"
	"time"

	fabricexec "github.com/enterprise/ai-agent-studio-backend-go/pkg/fabric/exec"
	"github.com/enterprise/ai-agent-studio-backend-go/pkg/fabriccfg"
)

type FabricReconcileResult struct {
	DeviceID string   `json:"device_id"`
	Status   string   `json:"status"`
	Missing  []string `json:"missing_markers,omitempty"`
	Error    string   `json:"error,omitempty"`
	Applied  bool     `json:"applied"`
}

func reconcileOneDevice(ctx context.Context, store *fabriccfg.Store, record fabriccfg.DesiredConfig, target fabricexec.SwitchTarget, dryRun bool) FabricReconcileResult {
	result := FabricReconcileResult{DeviceID: record.DeviceID}
	readCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	actual, readErr := fabricexec.ReadRunningConfig(readCtx, target)
	cancel()
	if readErr != nil {
		result.Status = "READ_FAILED"
		result.Error = readErr.Error()
		_ = store.UpdateStatus(record.DeviceID, result.Status, result.Error)
		return result
	}
	matched, missing := fabricexec.CompareRunningConfig(actual, record.Config)
	result.Missing = missing
	if matched {
		result.Status = "IN_SYNC"
		_ = store.UpdateStatus(record.DeviceID, result.Status, "")
		return result
	}
	if dryRun {
		result.Status = "DRIFT_DETECTED"
		return result
	}
	applyCtx, applyCancel := context.WithTimeout(ctx, 60*time.Second)
	applyResult := fabricexec.ApplyAndVerify(applyCtx, target, record.Config, false)
	if applyResult.Status != "VERIFIED" {
		previous := actual
		rollbackCtx, rollbackCancel := context.WithTimeout(ctx, 60*time.Second)
		rollbackStatus, rollbackErr := fabricexec.RollbackConfig(rollbackCtx, target, previous)
		rollbackCancel()
		result.Status = "DRIFT_SYNC_FAILED"
		result.Error = applyResult.Error
		if rollbackErr == nil {
			result.Error += "; restored previous config (" + rollbackStatus + ")"
		} else {
			result.Error += "; rollback failed: " + rollbackErr.Error()
		}
	} else {
		result.Status = "SYNCED"
		result.Applied = true
	}
	applyCancel()
	_ = store.UpdateStatus(record.DeviceID, result.Status, result.Error)
	return result
}

func reconcileFabricConfigs(ctx context.Context, store *fabriccfg.Store, deviceIDs []string, dryRun bool) ([]FabricReconcileResult, error) {
	records, err := store.List()
	if err != nil {
		return nil, err
	}
	filter := map[string]bool{}
	for _, id := range deviceIDs {
		filter[id] = true
	}
	var results []FabricReconcileResult
	for _, record := range records {
		if len(filter) > 0 && !filter[record.DeviceID] {
			continue
		}
		result := FabricReconcileResult{DeviceID: record.DeviceID}
		leaseID, acquired, leaseErr := store.AcquireLease(record.DeviceID, 2*time.Minute)
		if leaseErr != nil {
			result.Status = "LEASE_ERROR"
			result.Error = leaseErr.Error()
			results = append(results, result)
			continue
		}
		if !acquired {
			result.Status = "LEASE_HELD"
			result.Error = "another controller instance holds the reconciliation lease"
			results = append(results, result)
			continue
		}
		target := resolveSwitchTarget(fabricSwitchRequest{
			ID: record.DeviceID, Host: record.Host, Port: record.Port, Vendor: record.Vendor,
			Username: record.Username, HostKey: record.HostKeyFile, Insecure: record.Insecure,
		})
		result = reconcileOneDevice(ctx, store, record, target, dryRun)
		_ = store.ReleaseLease(record.DeviceID, leaseID)
		results = append(results, result)
	}
	return results, nil
}

// StartFabricReconciler periodically compares desired configs in the database
// with switch running configs and pushes the desired copy on drift.
func StartFabricReconciler(ctx context.Context, srv *Server, interval time.Duration) {
	if srv == nil || srv.FabricConfigs == nil || interval <= 0 {
		return
	}
	log.Printf("[Fabric Reconcile] desired-state controller started, interval=%s", interval)
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runCtx, cancel := context.WithTimeout(ctx, interval)
				results, err := reconcileFabricConfigs(runCtx, srv.FabricConfigs, nil, false)
				cancel()
				if err != nil {
					log.Printf("[Fabric Reconcile] failed: %v", err)
					continue
				}
				for _, result := range results {
					if result.Status == "DRIFT_SYNC_FAILED" || result.Status == "READ_FAILED" {
						log.Printf("[Fabric Reconcile] device=%s status=%s error=%s", result.DeviceID, result.Status, result.Error)
					}
				}
			}
		}
	}()
}
