// Package infra stores the remaining Metal3 control-plane records that were
// previously only available in the first-generation Rust API: OS images,
// node bundles, agent nodes/commands, infrastructure networks, registry
// images and cluster deployment state. The service deliberately keeps the
// records as JSON objects so the V2 API can accept the same loose payloads as
// the original control plane while still persisting state across restarts.
package infra

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type Service struct {
	mu   sync.Mutex
	path string
	data map[string][]map[string]interface{}
}

func New(path string) *Service {
	if path == "" {
		path = filepath.Join(".data", "metal3-infra.json")
	}
	s := &Service{path: path, data: map[string][]map[string]interface{}{}}
	s.load()
	return s
}

func (s *Service) load() {
	raw, err := os.ReadFile(s.path)
	if err != nil {
		return
	}
	var loaded map[string][]map[string]interface{}
	if json.Unmarshal(raw, &loaded) != nil || loaded == nil {
		return
	}
	for k, v := range loaded {
		if v != nil {
			s.data[k] = v
		}
	}
}

func (s *Service) persistLocked() {
	raw, err := json.MarshalIndent(map[string]interface{}{
		"saved_at": time.Now().UTC().Format(time.RFC3339),
		"records":  s.data,
	}, "", "  ")
	if err != nil {
		return
	}
	_ = os.MkdirAll(filepath.Dir(s.path), 0o755)
	tmp := s.path + ".tmp"
	if os.WriteFile(tmp, raw, 0o600) == nil {
		_ = os.Rename(tmp, s.path)
	}
}

func NewID(prefix string) string {
	buf := make([]byte, 5)
	_, _ = rand.Read(buf)
	return prefix + "_" + hex.EncodeToString(buf)
}

func (s *Service) List(kind string) []map[string]interface{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]map[string]interface{}, len(s.data[kind]))
	for i, item := range s.data[kind] {
		out[i] = clone(item)
	}
	return out
}

func (s *Service) Add(kind string, item map[string]interface{}) map[string]interface{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	if item == nil {
		item = map[string]interface{}{}
	}
	item["created_at"] = nowString()
	item["updated_at"] = nowString()
	s.data[kind] = append(s.data[kind], clone(item))
	s.persistLocked()
	return clone(item)
}

func (s *Service) Find(kind, id string) (map[string]interface{}, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, item := range s.data[kind] {
		if idMatches(item, id) {
			return clone(item), true
		}
	}
	return nil, false
}

func (s *Service) Update(kind, id string, patch map[string]interface{}) (map[string]interface{}, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.data[kind] {
		if !idMatches(item, id) {
			continue
		}
		for k, v := range patch {
			item[k] = v
		}
		item["updated_at"] = nowString()
		s.data[kind][i] = item
		s.persistLocked()
		return clone(item), true
	}
	return nil, false
}

func (s *Service) Delete(kind, id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.data[kind] {
		if idMatches(item, id) {
			s.data[kind] = append(s.data[kind][:i], s.data[kind][i+1:]...)
			s.persistLocked()
			return true
		}
	}
	return false
}

func (s *Service) AppendEvent(kind, id string, event map[string]interface{}) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, item := range s.data[kind] {
		if !idMatches(item, id) {
			continue
		}
		events, _ := item["events"].([]interface{})
		event["at"] = nowString()
		events = append(events, event)
		item["events"] = events
		item["updated_at"] = nowString()
		s.data[kind][i] = item
		s.persistLocked()
		return true
	}
	return false
}

func clone(item map[string]interface{}) map[string]interface{} {
	raw, _ := json.Marshal(item)
	out := map[string]interface{}{}
	_ = json.Unmarshal(raw, &out)
	return out
}

func idMatches(item map[string]interface{}, id string) bool {
	return strings.EqualFold(asString(item["id"]), id)
}

func asString(v interface{}) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func nowString() string {
	return time.Now().UTC().Format(time.RFC3339)
}
