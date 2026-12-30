package http

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	appauth "github.com/rwgriffithv/web-starter-app/server/internal/auth"
)

func captureLogs(t *testing.T, server *Server) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	server.SetLogger(slog.New(slog.NewJSONHandler(&buf, nil)))
	return &buf
}

func decodeSingleLog(t *testing.T, buf *bytes.Buffer) map[string]any {
	t.Helper()
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 1 || lines[0] == "" {
		t.Fatalf("expected one log line, got %q", buf.String())
	}
	var entry map[string]any
	if err := json.Unmarshal([]byte(lines[0]), &entry); err != nil {
		t.Fatalf("decode log %q: %v", lines[0], err)
	}
	return entry
}

func TestRoutineRequestsAndHealthDoNotLog(t *testing.T) {
	server := newHTTPTestServer(t, "", nil)
	logs := captureLogs(t, server)

	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/health"},
		{http.MethodGet, "/api/does-not-exist"},
		{http.MethodGet, "/api/auth/me"},
		{http.MethodPost, "/api/health"},
	} {
		req := httptest.NewRequest(tc.method, "http://app.test"+tc.path, nil)
		req.Host = "app.test"
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, req)
		if rec.Code >= 500 {
			t.Fatalf("%s %s status=%d", tc.method, tc.path, rec.Code)
		}
	}
	if logs.Len() != 0 {
		t.Fatalf("routine requests emitted logs: %s", logs.String())
	}
}

func TestCrossOriginRejectionLogsSanitizedRequestFieldsOnly(t *testing.T) {
	server := newHTTPTestServer(t, "", nil)
	logs := captureLogs(t, server)
	const marker = "SENSITIVE_CROSS_ORIGIN_MARKER"

	req := httptest.NewRequest(
		http.MethodPost,
		"http://app.test/api/auth/login?token="+marker,
		strings.NewReader(`{"username":"alice","password":"`+marker+`"}`),
	)
	req.Host = "app.test"
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://evil.test")
	req.Header.Set("X-Forwarded-Host", "public.test")
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}

	entry := decodeSingleLog(t, logs)
	if entry["msg"] != "rejected cross-origin request" || entry["level"] != "WARN" ||
		entry["method"] != http.MethodPost || entry["path"] != "/api/auth/login" ||
		entry["origin"] != "http://evil.test" || entry["host"] != "app.test" ||
		entry["forwarded_host"] != "public.test" {
		t.Fatalf("log entry = %+v", entry)
	}
	if strings.Contains(logs.String(), marker) {
		t.Fatalf("log leaked request body or query marker: %s", logs.String())
	}
}

func TestAuthResolutionFailureLogsErrOrStatusWithoutSecrets(t *testing.T) {
	const marker = "SENSITIVE_SESSION_COOKIE_MARKER"

	server := newHTTPTestServer(t, "http://127.0.0.1:1", nil)
	logs := captureLogs(t, server)
	req := httptest.NewRequest(http.MethodGet, "http://app.test/api/auth/session", nil)
	req.Host = "app.test"
	req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: marker})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	entry := decodeSingleLog(t, logs)
	if entry["msg"] != "session lookup failed" || entry["err"] == "" {
		t.Fatalf("log entry = %+v", entry)
	}
	if _, hasLegacy := entry["error"]; hasLegacy {
		t.Fatalf("log entry uses error instead of err: %+v", entry)
	}
	if strings.Contains(logs.String(), marker) {
		t.Fatalf("log leaked session cookie marker: %s", logs.String())
	}

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":"forced"}`))
	}))
	t.Cleanup(upstream.Close)
	upstreamServer := newHTTPTestServer(t, upstream.URL, nil)
	upstreamLogs := captureLogs(t, upstreamServer)
	req = httptest.NewRequest(http.MethodGet, "http://app.test/api/auth/session", nil)
	req.Host = "app.test"
	req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: marker})
	rec = httptest.NewRecorder()
	upstreamServer.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	entry = decodeSingleLog(t, upstreamLogs)
	if entry["msg"] != "session lookup failed" || entry["status"] != float64(http.StatusInternalServerError) {
		t.Fatalf("upstream log entry = %+v", entry)
	}
	if strings.Contains(upstreamLogs.String(), marker) {
		t.Fatalf("upstream log leaked session cookie marker: %s", upstreamLogs.String())
	}
}
