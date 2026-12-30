package http

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	appauth "github.com/rwgriffithv/web-starter-app/server/internal/auth"
	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/config"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

func TestNewHTTPServerAndNewUseConfiguredTimeoutDefaults(t *testing.T) {
	handler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	srv := NewHTTPServer(config.Config{ListenAddr: "127.0.0.1:1234"}, handler)
	if srv.Addr != "127.0.0.1:1234" || srv.ReadHeaderTimeout != config.DefaultHTTPReadHeaderTimeout ||
		srv.ReadTimeout != config.DefaultHTTPReadTimeout || srv.WriteTimeout != config.DefaultHTTPWriteTimeout ||
		srv.IdleTimeout != config.DefaultHTTPIdleTimeout {
		t.Fatalf("default server = %+v", srv)
	}
	custom := NewHTTPServer(config.Config{
		HTTPReadHeaderTimeout: 2 * time.Second,
		HTTPReadTimeout:       20 * time.Second,
		HTTPWriteTimeout:      3 * time.Minute,
		HTTPIdleTimeout:       30 * time.Second,
	}, handler)
	if custom.ReadHeaderTimeout != 2*time.Second || custom.ReadTimeout != 20*time.Second ||
		custom.WriteTimeout != 3*time.Minute || custom.IdleTimeout != 30*time.Second {
		t.Fatalf("custom server = %+v", custom)
	}
	app := New(config.Config{}, openHTTPTestStore(t), nil, nil, nil, nil)
	if app.Cfg.HTTPReadHeaderTimeout != config.DefaultHTTPReadHeaderTimeout ||
		app.Cfg.HTTPReadTimeout != config.DefaultHTTPReadTimeout ||
		app.Cfg.HTTPWriteTimeout != config.DefaultHTTPWriteTimeout ||
		app.Cfg.HTTPIdleTimeout != config.DefaultHTTPIdleTimeout ||
		app.Cfg.MediaUploadTimeout != config.DefaultMediaUploadTimeout {
		t.Fatalf("app config defaults = %+v", app.Cfg)
	}
}

func newMediaTimeoutApp(t *testing.T, cfg config.Config, handler mediaTestHandler) (*Server, *mediaTestUpstream) {
	t.Helper()
	const now = "2026-01-01T00:00:00Z"
	authState := &authTestState{sessions: map[string]clients.CurrentSession{
		"admin-token": {User: clients.IdentityUser{Sub: "sub-admin", Username: "admin", Name: "Admin", IsActive: true, CreatedAt: now}},
	}}
	auth := newAuthTestServer(t, authState)
	st := openHTTPTestStore(t)
	if err := st.SetUserRole(context.Background(), "sub-admin", store.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	upstream := &mediaTestUpstream{handler: handler}
	fake := httptest.NewServer(upstream)
	t.Cleanup(fake.Close)
	cfg.DatabaseURL = "file:" + st.Path()
	cfg.AuthServiceURL = auth.URL
	cfg.AuthAPIToken = "auth-token"
	cfg.AuthClientID = "app"
	cfg.MediaServiceURL = fake.URL
	cfg.MediaAPIToken = "media-token"
	app := New(cfg, st, nil, clients.NewMediaClient(fake.URL, "media-token"), nil, nil)
	return app, upstream
}

func TestAdminMediaPagesExposeUploadTimeoutMs(t *testing.T) {
	app, _ := newMediaTimeoutApp(t, config.Config{MediaUploadTimeout: 90 * time.Second}, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
		writeJSONBody(w, http.StatusServiceUnavailable, `{"error":"unavailable"}`)
	})
	for _, path := range []string{"/api/admin/media", "/api/admin/media/library"} {
		rec := adminMediaRequest(t, app, http.MethodGet, path, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status=%d body=%s", path, rec.Code, rec.Body.String())
		}
		body := decodeBody(t, rec)
		data, ok := body["data"].(map[string]any)
		if !ok {
			t.Fatalf("%s data = %#v", path, body["data"])
		}
		if got, ok := data["uploadTimeoutMs"].(float64); !ok || got != 90000 {
			t.Fatalf("%s uploadTimeoutMs = %#v, want 90000", path, data["uploadTimeoutMs"])
		}
	}
}

func TestHTTPServerCutsOffSlowNonUploadBody(t *testing.T) {
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.ReadAll(r.Body); err != nil {
			w.WriteHeader(http.StatusRequestTimeout)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	srv := NewHTTPServer(config.Config{
		HTTPReadHeaderTimeout: 20 * time.Millisecond,
		HTTPReadTimeout:       80 * time.Millisecond,
		HTTPWriteTimeout:      500 * time.Millisecond,
		HTTPIdleTimeout:       time.Second,
	}, handler)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	pr, pw := io.Pipe()
	req, err := http.NewRequest(http.MethodPost, "http://"+ln.Addr().String()+"/slow", pr)
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		_, _ = pw.Write([]byte("first"))
		time.Sleep(200 * time.Millisecond)
		_, _ = pw.Write([]byte("late"))
		_ = pw.Close()
	}()
	start := time.Now()
	resp, err := (&http.Client{Timeout: 2 * time.Second}).Do(req)
	if err == nil {
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusOK {
			t.Fatal("slow non-upload body was accepted past read timeout")
		}
	}
	if time.Since(start) > 1500*time.Millisecond {
		t.Fatalf("slow body cutoff took too long: %s", time.Since(start))
	}
}

func TestUploadExtendsReadAndWriteDeadlinesPastGlobalServerTimeouts(t *testing.T) {
	assetID := strings.Repeat("a", 64)
	app, _ := newMediaTimeoutApp(t, config.Config{
		HTTPReadHeaderTimeout: 20 * time.Millisecond,
		HTTPReadTimeout:       80 * time.Millisecond,
		HTTPWriteTimeout:      80 * time.Millisecond,
		HTTPIdleTimeout:       time.Second,
		MediaUploadTimeout:    1200 * time.Millisecond,
	}, func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
		if call.Method != http.MethodPost || call.Path != "/media/api/v1/media" {
			t.Fatalf("unexpected upstream call %+v", call)
		}
		if _, err := io.ReadAll(r.Body); err != nil {
			t.Fatalf("upstream body read: %v", err)
		}
		writeJSONBody(w, http.StatusOK, `{"id":"`+assetID+`","kind":"image","mime":"image/png"}`)
	})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := NewHTTPServer(app.Cfg, app)
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	pr, pw := io.Pipe()
	req, err := http.NewRequest(http.MethodPost, "http://"+ln.Addr().String()+"/api/admin/media/upload?target=home&filename=slow.png", pr)
	if err != nil {
		t.Fatal(err)
	}
	req.Host = "app.test"
	req.Header.Set("Content-Type", "image/png")
	req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "admin-token"})
	go func() {
		_, _ = pw.Write([]byte("first-chunk"))
		time.Sleep(180 * time.Millisecond)
		_, _ = pw.Write([]byte("second-chunk"))
		_ = pw.Close()
	}()
	resp, err := (&http.Client{Timeout: 4 * time.Second}).Do(req)
	if err != nil {
		t.Fatalf("upload through extended deadlines failed: %v", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(raw), assetID) {
		t.Fatalf("upload status=%d body=%s", resp.StatusCode, raw)
	}
}

func TestUploadUsesConfiguredTimeoutForMediaClient(t *testing.T) {
	app, _ := newMediaTimeoutApp(t, config.Config{MediaUploadTimeout: 80 * time.Millisecond}, func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		time.Sleep(250 * time.Millisecond)
		writeJSONBody(w, http.StatusOK, `{"id":"`+strings.Repeat("a", 64)+`","kind":"image","mime":"image/png"}`)
	})
	req := httptest.NewRequest(http.MethodPost, "http://app.test/api/admin/media/upload?target=home&filename=x.png", strings.NewReader("payload"))
	req.Host = "app.test"
	req.Header.Set("Content-Type", "image/png")
	req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "admin-token"})
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "did not respond in time") {
		t.Fatalf("timeout body = %s", rec.Body.String())
	}
}

type deadlineErrorWriter struct {
	*httptest.ResponseRecorder
	readErr  error
	writeErr error
}

func (w *deadlineErrorWriter) SetReadDeadline(time.Time) error  { return w.readErr }
func (w *deadlineErrorWriter) SetWriteDeadline(time.Time) error { return w.writeErr }
func (w *deadlineErrorWriter) Flush()                           {}

func TestUploadDeadlineExtensionErrorsAreLoggedSafely(t *testing.T) {
	assetID := strings.Repeat("a", 64)
	cfg := config.Config{MediaUploadTimeout: time.Second}
	app, _ := newMediaTimeoutApp(t, cfg, func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		writeJSONBody(w, http.StatusOK, `{"id":"`+assetID+`","kind":"image","mime":"image/png"}`)
	})
	var logBuf bytes.Buffer
	app.SetLogger(slog.New(slog.NewJSONHandler(&logBuf, nil)))
	const marker = "SENSITIVE_UPLOAD_BODY_MARKER"
	req := httptest.NewRequest(http.MethodPost, "http://app.test/api/admin/media/upload?target=home&filename=x.png", strings.NewReader(marker))
	req.Host = "app.test"
	req.Header.Set("Content-Type", "image/png")
	req = req.WithContext(context.WithValue(req.Context(), ctxKeyAuthResolution, authResolution{
		state: authResolutionAuthenticated,
		user:  &AppUser{Sub: "sub-admin", Username: "admin", Role: "admin"},
	}))
	rec := httptest.NewRecorder()
	wrapped := &deadlineErrorWriter{ResponseRecorder: rec, readErr: errors.New("read boom"), writeErr: errors.New("write boom")}
	app.handleAdminMediaUpload(wrapped, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	lines := strings.Split(strings.TrimSpace(logBuf.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 safe warning logs, got %q", logBuf.String())
	}
	seen := map[string]bool{}
	for _, line := range lines {
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatal(err)
		}
		if entry["msg"] != "media upload deadline extension failed" {
			t.Fatalf("log entry = %+v", entry)
		}
		direction, _ := entry["direction"].(string)
		seen[direction] = true
		if direction != "read" && direction != "write" {
			t.Fatalf("direction = %q", direction)
		}
		if _, hasOnlySafe := entry["err"]; !hasOnlySafe {
			t.Fatalf("missing err field: %+v", entry)
		}
		for key := range entry {
			switch key {
			case "time", "level", "msg", "direction", "err":
			default:
				t.Fatalf("unexpected log field %q: %+v", key, entry)
			}
		}
	}
	if !seen["read"] || !seen["write"] {
		t.Fatalf("directions = %+v", seen)
	}
	if strings.Contains(logBuf.String(), marker) {
		t.Fatalf("log leaked body: %s", logBuf.String())
	}
}
