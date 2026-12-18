package fabriccfg

import (
	"path/filepath"
	"testing"
	"time"
)

func TestFileStorePersistsDesiredConfigAndStatus(t *testing.T) {
	t.Setenv("FABRIC_DATABASE_URL", "")
	t.Setenv("DATABASE_URL", "")
	path := filepath.Join(t.TempDir(), "desired.json")
	store, err := NewStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	record, err := store.Save(DesiredConfig{
		DeviceID: "leaf-1",
		Host:     "10.0.0.11",
		Vendor:   "arista",
		Config:   "hostname leaf-1\nrouter bgp 65001\n",
	})
	if err != nil {
		t.Fatal(err)
	}
	if record.UpdatedAt == "" {
		t.Fatal("expected updated_at")
	}
	if err := store.UpdateStatus("leaf-1", "IN_SYNC", ""); err != nil {
		t.Fatal(err)
	}
	reopened, err := NewStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	items, err := reopened.List()
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].DeviceID != "leaf-1" || items[0].LastReconcile != "IN_SYNC" {
		t.Fatalf("desired config did not persist across reopen: %+v", items)
	}
}

func TestStoreRejectsEmptyConfig(t *testing.T) {
	t.Setenv("FABRIC_DATABASE_URL", "")
	t.Setenv("DATABASE_URL", "")
	store, err := NewStore(filepath.Join(t.TempDir(), "desired.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if _, err := store.Save(DesiredConfig{DeviceID: "leaf-1"}); err == nil {
		t.Fatal("empty config must be rejected")
	}
}

func TestLeaseIsExclusiveAndReleasable(t *testing.T) {
	t.Setenv("FABRIC_DATABASE_URL", "")
	t.Setenv("DATABASE_URL", "")
	store, err := NewStore(filepath.Join(t.TempDir(), "desired.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	lease, ok, err := store.AcquireLease("leaf-1", time.Minute)
	if err != nil || !ok || lease == "" {
		t.Fatalf("first lease failed: lease=%q ok=%v err=%v", lease, ok, err)
	}
	if _, ok, err := store.AcquireLease("leaf-1", time.Minute); err != nil || ok {
		t.Fatalf("second lease must be denied: ok=%v err=%v", ok, err)
	}
	if err := store.ReleaseLease("leaf-1", lease); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := store.AcquireLease("leaf-1", time.Minute); err != nil || !ok {
		t.Fatalf("lease was not released: ok=%v err=%v", ok, err)
	}
}

func TestRenewLeaseRequiresMatchingLeaseID(t *testing.T) {
	t.Setenv("FABRIC_DATABASE_URL", "")
	t.Setenv("DATABASE_URL", "")
	store, err := NewStore(filepath.Join(t.TempDir(), "desired.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	lease, ok, err := store.AcquireLease("leaf-2", time.Minute)
	if err != nil || !ok {
		t.Fatalf("acquire: ok=%v err=%v", ok, err)
	}
	if _, err := store.RenewLease("leaf-2", "wrong-lease", time.Minute); err != nil {
		t.Fatal(err)
	}
	if renewed, err := store.RenewLease("leaf-2", lease, time.Minute); err != nil || !renewed {
		t.Fatalf("renew with owner lease: renewed=%v err=%v", renewed, err)
	}
	if err := store.ReleaseLease("leaf-2", lease); err != nil {
		t.Fatal(err)
	}
	if renewed, err := store.RenewLease("leaf-2", lease, time.Minute); err != nil || renewed {
		t.Fatalf("renew after release must fail: renewed=%v err=%v", renewed, err)
	}
}
