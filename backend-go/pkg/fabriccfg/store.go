// Package fabriccfg persists the desired switch configuration (the source of
// truth shown and edited in the GUI). Reconciliation compares the stored
// desired config with the switch's running config and pushes the stored copy
// back when they drift.
package fabriccfg

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	_ "github.com/lib/pq"
)

type DesiredConfig struct {
	DeviceID           string `json:"device_id"`
	Host               string `json:"host,omitempty"`
	Port               int    `json:"port,omitempty"`
	Vendor             string `json:"vendor,omitempty"`
	Username           string `json:"username,omitempty"`
	Password           string `json:"-"`
	HostKeyFile        string `json:"host_key_file,omitempty"`
	Insecure           bool   `json:"insecure_ignore_host_key,omitempty"`
	Config             string `json:"config"`
	UpdatedAt          string `json:"updated_at"`
	LastReconcile      string `json:"last_reconcile_status,omitempty"`
	LastReconciledAt   string `json:"last_reconciled_at,omitempty"`
	LastReconcileError string `json:"last_reconcile_error,omitempty"`
}

type leaseRecord struct {
	LeaseID   string
	ExpiresAt time.Time
}

type Store struct {
	mu         sync.Mutex
	db         *sql.DB
	filePath   string
	records    map[string]DesiredConfig
	leases     map[string]leaseRecord
	instanceID string
}

func NewStore(filePath string) (*Store, error) {
	if filePath == "" {
		filePath = filepath.Join(".data", "fabric-desired-configs.json")
	}
	hostname, _ := os.Hostname()
	buf := make([]byte, 6)
	_, _ = rand.Read(buf)
	s := &Store{
		filePath:   filePath,
		records:    map[string]DesiredConfig{},
		leases:     map[string]leaseRecord{},
		instanceID: fmt.Sprintf("%s-%d-%s", hostname, os.Getpid(), hex.EncodeToString(buf)),
	}
	dsn := strings.TrimSpace(os.Getenv("FABRIC_DATABASE_URL"))
	if dsn == "" {
		dsn = strings.TrimSpace(os.Getenv("DATABASE_URL"))
	}
	if dsn != "" {
		db, err := sql.Open("postgres", dsn)
		if err != nil {
			return nil, fmt.Errorf("fabric config database: %w", err)
		}
		if err := db.Ping(); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("fabric config database unreachable: %w", err)
		}
		if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS fabric_desired_configs (
			device_id TEXT PRIMARY KEY,
			host TEXT NOT NULL DEFAULT '',
			port INTEGER NOT NULL DEFAULT 0,
			vendor TEXT NOT NULL DEFAULT 'arista',
			username TEXT NOT NULL DEFAULT '',
			host_key_file TEXT NOT NULL DEFAULT '',
			insecure BOOLEAN NOT NULL DEFAULT FALSE,
			config TEXT NOT NULL,
			updated_at TIMESTAMPTZ NOT NULL,
			last_reconcile_status TEXT NOT NULL DEFAULT '',
			last_reconciled_at TIMESTAMPTZ,
			last_reconcile_error TEXT NOT NULL DEFAULT ''
		)`); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("fabric config database migration: %w", err)
		}
		if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS fabric_reconcile_leases (
			device_id TEXT PRIMARY KEY,
			lease_id TEXT NOT NULL,
			owner TEXT NOT NULL,
			expires_at TIMESTAMPTZ NOT NULL
		)`); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("fabric lease database migration: %w", err)
		}
		s.db = db
		return s, nil
	}
	s.loadFile()
	return s, nil
}

func (s *Store) loadFile() {
	raw, err := os.ReadFile(s.filePath)
	if err != nil {
		return
	}
	var payload struct {
		Records []DesiredConfig `json:"records"`
	}
	if json.Unmarshal(raw, &payload) != nil {
		return
	}
	for _, record := range payload.Records {
		s.records[record.DeviceID] = record
	}
}

func (s *Store) persistFileLocked() error {
	records := make([]DesiredConfig, 0, len(s.records))
	for _, record := range s.records {
		records = append(records, record)
	}
	sort.Slice(records, func(i, j int) bool { return records[i].DeviceID < records[j].DeviceID })
	raw, err := json.MarshalIndent(map[string]interface{}{
		"saved_at": time.Now().UTC().Format(time.RFC3339),
		"records":  records,
	}, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.filePath), 0o700); err != nil {
		return err
	}
	tmp := s.filePath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.filePath)
}

func (s *Store) Save(record DesiredConfig) (DesiredConfig, error) {
	record.DeviceID = strings.TrimSpace(record.DeviceID)
	if record.DeviceID == "" || strings.TrimSpace(record.Config) == "" {
		return DesiredConfig{}, fmt.Errorf("device_id and config are required")
	}
	if record.Vendor == "" {
		record.Vendor = "arista"
	}
	record.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db != nil {
		_, err := s.db.Exec(`INSERT INTO fabric_desired_configs
			(device_id, host, port, vendor, username, host_key_file, insecure, config, updated_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
			ON CONFLICT (device_id) DO UPDATE SET
			host=EXCLUDED.host, port=EXCLUDED.port, vendor=EXCLUDED.vendor, username=EXCLUDED.username,
			host_key_file=EXCLUDED.host_key_file, insecure=EXCLUDED.insecure, config=EXCLUDED.config, updated_at=EXCLUDED.updated_at`,
			record.DeviceID, record.Host, record.Port, record.Vendor, record.Username,
			record.HostKeyFile, record.Insecure, record.Config, record.UpdatedAt)
		if err != nil {
			return DesiredConfig{}, err
		}
		return record, nil
	}
	s.records[record.DeviceID] = record
	if err := s.persistFileLocked(); err != nil {
		return DesiredConfig{}, err
	}
	return record, nil
}

func (s *Store) List() ([]DesiredConfig, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db != nil {
		rows, err := s.db.Query(`SELECT device_id, host, port, vendor, username, host_key_file, insecure, config, updated_at, last_reconcile_status, last_reconciled_at, last_reconcile_error FROM fabric_desired_configs ORDER BY device_id`)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var records []DesiredConfig
		for rows.Next() {
			var record DesiredConfig
			var lastAt sql.NullTime
			if err := rows.Scan(&record.DeviceID, &record.Host, &record.Port, &record.Vendor, &record.Username,
				&record.HostKeyFile, &record.Insecure, &record.Config, &record.UpdatedAt,
				&record.LastReconcile, &lastAt, &record.LastReconcileError); err != nil {
				return nil, err
			}
			if lastAt.Valid {
				record.LastReconciledAt = lastAt.Time.UTC().Format(time.RFC3339)
			}
			records = append(records, record)
		}
		return records, rows.Err()
	}
	records := make([]DesiredConfig, 0, len(s.records))
	for _, record := range s.records {
		records = append(records, record)
	}
	sort.Slice(records, func(i, j int) bool { return records[i].DeviceID < records[j].DeviceID })
	return records, nil
}

func (s *Store) UpdateStatus(deviceID, status, message string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	if s.db != nil {
		_, err := s.db.Exec(`UPDATE fabric_desired_configs SET last_reconcile_status=$2, last_reconciled_at=$3, last_reconcile_error=$4 WHERE device_id=$1`,
			deviceID, status, now, message)
		return err
	}
	record, ok := s.records[deviceID]
	if !ok {
		return fmt.Errorf("desired config %s not found", deviceID)
	}
	record.LastReconcile = status
	record.LastReconciledAt = now.Format(time.RFC3339)
	record.LastReconcileError = message
	s.records[deviceID] = record
	return s.persistFileLocked()
}

func (s *Store) InstanceID() string { return s.instanceID }

func newLeaseID() string {
	buf := make([]byte, 12)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

// AcquireLease grants exclusive reconciliation rights for one switch. In
// PostgreSQL the row is only taken when absent/expired, so multiple controller
// replicas cannot push the same device concurrently.
func (s *Store) AcquireLease(deviceID string, ttl time.Duration) (string, bool, error) {
	if ttl <= 0 {
		ttl = 2 * time.Minute
	}
	leaseID := newLeaseID()
	now := time.Now().UTC()
	expires := now.Add(ttl)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db != nil {
		var returned string
		err := s.db.QueryRow(`INSERT INTO fabric_reconcile_leases (device_id, lease_id, owner, expires_at)
			VALUES ($1,$2,$3,$4)
			ON CONFLICT (device_id) DO UPDATE SET lease_id=EXCLUDED.lease_id, owner=EXCLUDED.owner, expires_at=EXCLUDED.expires_at
			WHERE fabric_reconcile_leases.expires_at < $5
			RETURNING lease_id`, deviceID, leaseID, s.instanceID, expires, now).Scan(&returned)
		if err == sql.ErrNoRows {
			return "", false, nil
		}
		if err != nil {
			return "", false, err
		}
		return returned, true, nil
	}
	if current, ok := s.leases[deviceID]; ok && current.ExpiresAt.After(now) {
		return "", false, nil
	}
	s.leases[deviceID] = leaseRecord{LeaseID: leaseID, ExpiresAt: expires}
	return leaseID, true, nil
}

// RenewLease extends an existing lease. It returns false when the lease was
// lost (expired and taken by another controller or released elsewhere).
func (s *Store) RenewLease(deviceID, leaseID string, ttl time.Duration) (bool, error) {
	if ttl <= 0 {
		ttl = 2 * time.Minute
	}
	now := time.Now().UTC()
	expires := now.Add(ttl)
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db != nil {
		res, err := s.db.Exec(`UPDATE fabric_reconcile_leases SET expires_at=$1
			WHERE device_id=$2 AND lease_id=$3 AND expires_at >= $4`, expires, deviceID, leaseID, now)
		if err != nil {
			return false, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return false, err
		}
		return n == 1, nil
	}
	current, ok := s.leases[deviceID]
	if !ok || current.LeaseID != leaseID || !current.ExpiresAt.After(now) {
		return false, nil
	}
	current.ExpiresAt = expires
	s.leases[deviceID] = current
	return true, nil
}

func (s *Store) ReleaseLease(deviceID, leaseID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db != nil {
		_, err := s.db.Exec(`DELETE FROM fabric_reconcile_leases WHERE device_id=$1 AND lease_id=$2`, deviceID, leaseID)
		return err
	}
	if current, ok := s.leases[deviceID]; ok && current.LeaseID == leaseID {
		delete(s.leases, deviceID)
	}
	return nil
}

func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db != nil {
		return s.db.Close()
	}
	return nil
}
