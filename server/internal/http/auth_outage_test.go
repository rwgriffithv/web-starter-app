package http

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	appauth "github.com/rwgriffithv/web-starter-app/server/internal/auth"
	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

func assertEnvelopeError(t *testing.T, rec *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	if rec.Code != status {
		t.Fatalf("status = %d, want %d; body=%s", rec.Code, status, rec.Body.String())
	}
	body := decodeBody(t, rec)
	if body["success"] != false || body["error"] != code {
		t.Fatalf("envelope = %+v, want error %q", body, code)
	}
}

func assertPlainError(t *testing.T, rec *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	if rec.Code != status {
		t.Fatalf("status = %d, want %d; body=%s", rec.Code, status, rec.Body.String())
	}
	body := decodeBody(t, rec)
	if len(body) != 1 || body["error"] != code {
		t.Fatalf("plain error = %+v, want %q", body, code)
	}
}

func TestAuthOutageExactShapes(t *testing.T) {
	const marker = "SENSITIVE_OUTAGE_COOKIE"
	authUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":"forced"}`))
	}))
	t.Cleanup(authUpstream.Close)
	server := newHTTPTestServer(t, authUpstream.URL, nil)
	logs := captureLogs(t, server)

	do := func(method, path, token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://app.test"+path, nil)
		req.Host = "app.test"
		if token != "" {
			req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: token})
		}
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, req)
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s missing no-store", method, path)
		}
		return rec
	}

	assertEnvelopeError(t, do(http.MethodGet, "/api/auth/session", marker), http.StatusServiceUnavailable, "auth_unavailable")
	assertEnvelopeError(t, do(http.MethodGet, "/api/auth/me", marker), http.StatusServiceUnavailable, "auth_unavailable")
	assertEnvelopeError(t, do(http.MethodGet, "/api/messages/layout", marker), http.StatusServiceUnavailable, "auth_unavailable")
	assertEnvelopeError(t, do(http.MethodGet, "/api/admin/settings", marker), http.StatusServiceUnavailable, "auth_unavailable")
	assertEnvelopeError(t, do(http.MethodGet, "/api/site/speech", marker), http.StatusServiceUnavailable, "auth_unavailable")
	assertPlainError(t, do(http.MethodPost, "/api/speech/capability", marker), http.StatusServiceUnavailable, "auth_unavailable")

	// Public reads with a cookie still attempt resolution but continue to succeed.
	rec := do(http.MethodGet, "/api/site/config", marker)
	if rec.Code != http.StatusOK {
		t.Fatalf("public config during outage status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := decodeBody(t, rec)
	if body["success"] != true {
		t.Fatalf("public config envelope = %+v", body)
	}

	// Logout stays best-effort even during an outage.
	rec = do(http.MethodPost, "/api/auth/logout", marker)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Header().Get("Set-Cookie"), "Max-Age=0") {
		t.Fatalf("logout during outage status=%d headers=%v", rec.Code, rec.Header())
	}
	body = decodeBody(t, rec)
	if body["success"] != true {
		t.Fatalf("logout envelope = %+v", body)
	}

	if strings.Contains(logs.String(), marker) {
		t.Fatalf("logs leaked cookie marker: %s", logs.String())
	}
}

func TestSessionResolutionIdentityFreeRoutesAndCancelSuppression(t *testing.T) {
	authUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":"forced"}`))
	}))
	t.Cleanup(authUpstream.Close)
	server := newHTTPTestServer(t, authUpstream.URL, nil)
	logs := captureLogs(t, server)

	do := func(method, path, bodyHex string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://app.test"+path, strings.NewReader(bodyHex))
		req.Host = "app.test"
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "cookie-marker"})
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, req)
		return rec
	}

	if rec := do(http.MethodGet, "/api/health", ""); rec.Code != http.StatusOK {
		t.Fatalf("health status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := do(http.MethodPost, "/api/auth/verify", `{"token":""}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("verify status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := do(http.MethodPost, "/api/auth/login", `{}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("login status=%d body=%s", rec.Code, rec.Body.String())
	}
	if logs.Len() != 0 {
		t.Fatalf("identity-free routes attempted session resolution: %s", logs.String())
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	req := httptest.NewRequest(http.MethodGet, "http://app.test/api/auth/session", nil).WithContext(ctx)
	req.Host = "app.test"
	req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "cancel-marker"})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	assertEnvelopeError(t, rec, http.StatusServiceUnavailable, "auth_unavailable")
	if logs.Len() != 0 {
		t.Fatalf("canceled lookup emitted logs: %s", logs.String())
	}
}

func TestInvalidSessionIsQuietUnauthenticated(t *testing.T) {
	state := &authTestState{sessions: map[string]clients.CurrentSession{}}
	auth := newAuthTestServer(t, state)
	server := newHTTPTestServer(t, auth.URL, nil)
	logs := captureLogs(t, server)

	get := func(path string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "http://app.test"+path, nil)
		req.Host = "app.test"
		req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "invalid-session"})
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, req)
		return rec
	}
	rec := get("/api/auth/session")
	if rec.Code != http.StatusOK {
		t.Fatalf("session status=%d body=%s", rec.Code, rec.Body.String())
	}
	if body := decodeBody(t, rec); body["authenticated"] != false {
		t.Fatalf("session body = %+v", body)
	}
	rec = get("/api/auth/me")
	if rec.Code != http.StatusOK {
		t.Fatalf("me status=%d body=%s", rec.Code, rec.Body.String())
	}
	if body := decodeBody(t, rec); body["success"] != true || body["data"].(map[string]any)["user"] != nil {
		t.Fatalf("me body = %+v", body)
	}
	assertEnvelopeError(t, get("/api/messages/layout"), http.StatusUnauthorized, "unauthorized")
	assertEnvelopeError(t, get("/api/admin/settings"), http.StatusUnauthorized, "unauthorized")
	assertEnvelopeError(t, get("/api/site/speech"), http.StatusUnauthorized, "unauthorized")
	capReq := httptest.NewRequest(http.MethodPost, "http://app.test/api/speech/capability", nil)
	capReq.Host = "app.test"
	capReq.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "invalid-session"})
	capRec := httptest.NewRecorder()
	server.ServeHTTP(capRec, capReq)
	assertPlainError(t, capRec, http.StatusUnauthorized, "unauthorized")
	if logs.Len() != 0 {
		t.Fatalf("authoritative 401 emitted logs: %s", logs.String())
	}
}

func TestAuthGatesFailClosedWithoutResolutionContext(t *testing.T) {
	server := newHTTPTestServer(t, "", nil)
	req := httptest.NewRequest(http.MethodGet, "http://app.test/api/auth/session", nil)
	rec := httptest.NewRecorder()
	server.mux.ServeHTTP(rec, req)
	assertEnvelopeError(t, rec, http.StatusServiceUnavailable, "auth_unavailable")

	for _, tc := range []struct {
		method string
		path   string
		plain  bool
	}{
		{http.MethodGet, "/api/auth/me", false},
		{http.MethodGet, "/api/messages/layout", false},
		{http.MethodGet, "/api/admin/settings", false},
		{http.MethodGet, "/api/site/speech", false},
		{http.MethodPost, "/api/speech/capability", true},
	} {
		req := httptest.NewRequest(tc.method, "http://app.test"+tc.path, nil)
		rec := httptest.NewRecorder()
		server.mux.ServeHTTP(rec, req)
		if tc.plain {
			assertPlainError(t, rec, http.StatusServiceUnavailable, "auth_unavailable")
		} else {
			assertEnvelopeError(t, rec, http.StatusServiceUnavailable, "auth_unavailable")
		}
	}
}

func TestAdminForbiddenDoesNotAffectSignedInUser(t *testing.T) {
	const now = "2026-01-01T00:00:00Z"
	state := &authTestState{sessions: map[string]clients.CurrentSession{
		"user-token": {User: clients.IdentityUser{Sub: "sub-user", Username: "user", Name: "User", IsActive: true, CreatedAt: now}},
	}}
	auth := newAuthTestServer(t, state)
	st := openHTTPTestStore(t)
	if err := st.SetUserRole(context.Background(), "sub-user", store.RoleGuest); err != nil {
		t.Fatal(err)
	}
	server := newHTTPTestServer(t, auth.URL, st)
	req := httptest.NewRequest(http.MethodGet, "http://app.test/api/admin/settings", nil)
	req.Host = "app.test"
	req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "user-token"})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	assertEnvelopeError(t, rec, http.StatusForbidden, "forbidden")

	req = httptest.NewRequest(http.MethodGet, "http://app.test/api/auth/session", nil)
	req.Host = "app.test"
	req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "user-token"})
	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body["authenticated"] != true || body["username"] != "user" || body["isAdmin"] != false {
		t.Fatalf("signed-in user state changed after 403: %+v", body)
	}
}

func TestRoleStoreFailureIsUnavailableAndLoggedSafely(t *testing.T) {
	const marker = "SENSITIVE_ROLE_FAILURE_COOKIE"
	state := &authTestState{sessions: map[string]clients.CurrentSession{
		marker: {User: clients.IdentityUser{Sub: "sub-user", Username: "user", Name: "User", IsActive: true}},
	}}
	auth := newAuthTestServer(t, state)
	st := openHTTPTestStore(t)
	server := newHTTPTestServer(t, auth.URL, st)
	var buf strings.Builder
	server.SetLogger(slog.New(slog.NewJSONHandler(&buf, nil)))
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "http://app.test/api/auth/session", nil)
	req.Host = "app.test"
	req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: marker})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	assertEnvelopeError(t, rec, http.StatusServiceUnavailable, "auth_unavailable")
	if !strings.Contains(buf.String(), `"msg":"session lookup failed"`) || !strings.Contains(buf.String(), `"err"`) {
		t.Fatalf("role store failure log = %s", buf.String())
	}
	if strings.Contains(buf.String(), marker) {
		t.Fatalf("role store failure log leaked cookie: %s", buf.String())
	}
}
