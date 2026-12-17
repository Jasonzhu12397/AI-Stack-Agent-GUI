package api

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRequirePlatformKeyFailsClosedWhenUnset(t *testing.T) {
	t.Setenv("AGENT_CONTROL_PLATFORM_KEY", "")
	request := httptest.NewRequest(http.MethodPost, "/api/v1/control/commands", nil)
	recorder := httptest.NewRecorder()

	if (&Server{}).requirePlatformKey(recorder, request) {
		t.Fatal("expected missing platform key to be rejected")
	}
	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected HTTP 503, got %d", recorder.Code)
	}
}

func TestRequirePlatformKeyAcceptsMatchingConfiguredKey(t *testing.T) {
	t.Setenv("AGENT_CONTROL_PLATFORM_KEY", "test-platform-key")
	request := httptest.NewRequest(http.MethodPost, "/api/v1/control/commands", nil)
	request.Header.Set("X-Platform-API-Key", "test-platform-key")
	recorder := httptest.NewRecorder()

	if !(&Server{}).requirePlatformKey(recorder, request) {
		t.Fatalf("expected matching platform key to be accepted: %s", recorder.Body.String())
	}
}
