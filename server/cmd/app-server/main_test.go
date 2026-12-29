package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestNewLoggerWritesStructuredJSONAtConfiguredLevel(t *testing.T) {
	var buf bytes.Buffer
	logger := newLogger("warn", &buf)
	logger.Info("ignored info")
	logger.Warn("visible warning", "err", errors.New("boom"), "code", "sample_code")

	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 1 {
		t.Fatalf("expected one line, got %q", buf.String())
	}
	var entry map[string]any
	if err := json.Unmarshal([]byte(lines[0]), &entry); err != nil {
		t.Fatalf("decode log: %v", err)
	}
	if entry["level"] != "WARN" || entry["msg"] != "visible warning" ||
		entry["err"] != "boom" || entry["code"] != "sample_code" {
		t.Fatalf("log entry = %+v", entry)
	}
	if _, hasLegacy := entry["error"]; hasLegacy {
		t.Fatalf("log entry unexpectedly has error field: %+v", entry)
	}
}

func TestNewLoggerDefaultsToInfo(t *testing.T) {
	var buf bytes.Buffer
	logger := newLogger(" INFO ", &buf)
	logger.Debug("ignored debug")
	logger.Info("shown info")
	if strings.Contains(buf.String(), "ignored debug") || !strings.Contains(buf.String(), "shown info") {
		t.Fatalf("log output = %q", buf.String())
	}
}
