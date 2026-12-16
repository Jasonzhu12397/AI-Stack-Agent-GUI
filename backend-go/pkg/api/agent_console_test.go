package api

import "testing"

func TestQueueManualAgentCommandRejectsUnsupportedInput(t *testing.T) {
	server := &Server{}
	if _, status, err := server.queueManualAgentCommand("hello world"); err == nil || status != 400 {
		t.Fatalf("expected 400 for unsupported command, got status=%d err=%v", status, err)
	}
	if _, status, err := server.queueManualAgentCommand("bmh list"); err == nil || status != 503 {
		t.Fatalf("expected 503 without an agent control store, got status=%d err=%v", status, err)
	}
}
