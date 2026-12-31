package http

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	appauth "github.com/rwgriffithv/web-starter-app/server/internal/auth"
	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/config"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
	"github.com/rwgriffithv/web-starter-app/server/internal/testdb"
)

type authTestState struct {
	mu               sync.Mutex
	sessions         map[string]clients.CurrentSession
	loginResult      *clients.LoginResult
	loginStatus      int
	deleteStatus     int
	currentStatus    int
	deletedTokens    []string
	loginHeaders     []http.Header
	loginBodies      []string
	capabilityBodies []string
}

func newAuthTestServer(t *testing.T, state *authTestState) *httptest.Server {
	t.Helper()
	writeJSON := func(w http.ResponseWriter, status int, value any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(value)
	}
	bearer := func(r *http.Request) string {
		header := r.Header.Get("Authorization")
		return strings.TrimPrefix(header, "Bearer ")
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		state.mu.Lock()
		defer state.mu.Unlock()
		switch r.URL.Path {
		case "/auth/api/v1/sessions":
			if r.Method != http.MethodPost {
				writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method_not_allowed"})
				return
			}
			body, _ := io.ReadAll(r.Body)
			state.loginHeaders = append(state.loginHeaders, r.Header.Clone())
			state.loginBodies = append(state.loginBodies, string(body))
			if state.loginStatus != 0 {
				writeJSON(w, state.loginStatus, map[string]any{"error": "login_failed"})
				return
			}
			if state.loginResult == nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "no_login_result"})
				return
			}
			writeJSON(w, http.StatusOK, state.loginResult)
		case "/auth/api/v1/capabilities":
			if r.Method != http.MethodPost {
				writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method_not_allowed"})
				return
			}
			body, _ := io.ReadAll(r.Body)
			state.capabilityBodies = append(state.capabilityBodies, string(body))
			writeJSON(w, http.StatusOK, map[string]any{
				"token": "capability-token", "jti": "jti-1", "expiresAt": 999,
				"purpose": "media_upload", "audience": "media", "sub": "sub-admin",
			})
		case "/auth/api/v1/sessions/current":
			token := bearer(r)
			if r.Method == http.MethodDelete {
				state.deletedTokens = append(state.deletedTokens, token)
				if state.deleteStatus != 0 {
					writeJSON(w, state.deleteStatus, map[string]any{"error": "logout_failed"})
					return
				}
				writeJSON(w, http.StatusOK, map[string]any{})
				return
			}
			if r.Method != http.MethodGet {
				writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method_not_allowed"})
				return
			}
			state.currentStatus++
			if state.currentStatus > 0 && state.loginStatus == 999 {
				writeJSON(w, state.loginStatus, map[string]any{"error": "forced"})
				return
			}
			current, ok := state.sessions[token]
			if !ok {
				writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "invalid_session"})
				return
			}
			writeJSON(w, http.StatusOK, current)
		default:
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func openHTTPTestStore(t *testing.T) *store.Store {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	st, err := store.Open(ctx, store.Options{DSN: testdb.DSN(t)})
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	if err := st.Startup(ctx, nil); err != nil {
		_ = st.Close()
		t.Fatalf("startup store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func newHTTPTestServer(t *testing.T, authURL string, st *store.Store) *Server {
	t.Helper()
	if st == nil {
		st = openHTTPTestStore(t)
	}
	if authURL == "" {
		authURL = "http://127.0.0.1:1"
	}
	cfg := config.Config{
		AppName: "ContractApp", DatabaseURL: "postgres://test/test",
		AuthServiceURL: authURL, AuthAPIToken: "auth-token", AuthClientID: "app",
		MediaServiceURL: "http://127.0.0.1:1", MessageServiceURL: "", SpeechServiceURL: "",
	}
	return New(cfg, st, nil, nil, nil, nil)
}

func decodeBody(t *testing.T, resp *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(resp.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode response %q: %v", resp.Body.String(), err)
	}
	return out
}

func TestHealthNoStoreAndNotFound(t *testing.T) {
	server := newHTTPTestServer(t, "", nil)

	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" ||
		rec.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("health status=%d headers=%v body=%s", rec.Code, rec.Header(), rec.Body.String())
	}
	if body := decodeBody(t, rec); body["status"] != "ok" || body["database"] != "connected" {
		t.Fatalf("health body = %+v", body)
	}

	req = httptest.NewRequest(http.MethodGet, "/api/does-not-exist", nil)
	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unknown status=%d headers=%v", rec.Code, rec.Header())
	}
	body := decodeBody(t, rec)
	if body["success"] != false || body["error"] != "not_found" {
		t.Fatalf("unknown body = %+v", body)
	}

	req = httptest.NewRequest(http.MethodPost, "/api/health", nil)
	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("method mismatch status=%d headers=%v", rec.Code, rec.Header())
	}
}

func TestSameOriginCSRF(t *testing.T) {
	server := newHTTPTestServer(t, "", nil)
	cases := []struct {
		name          string
		method        string
		path          string
		origin        *string
		host          string
		forwardedHost string
		wantStatus    int
		wantError     string
	}{
		{name: "omitted origin allowed", method: http.MethodPost, path: "/api/auth/logout", host: "app.test", wantStatus: 200},
		{name: "matching host", method: http.MethodPost, path: "/api/auth/logout", origin: ptr("http://app.test"), host: "app.test", wantStatus: 200},
		{name: "scheme ignored", method: http.MethodPost, path: "/api/auth/logout", origin: ptr("https://app.test"), host: "app.test", wantStatus: 200},
		{name: "cross origin rejected", method: http.MethodPost, path: "/api/auth/logout", origin: ptr("http://evil.test"), host: "app.test", wantStatus: 403, wantError: "cross_origin_request"},
		{name: "empty origin rejected", method: http.MethodPost, path: "/api/auth/logout", origin: ptr(""), host: "app.test", wantStatus: 403, wantError: "cross_origin_request"},
		{name: "malformed origin rejected", method: http.MethodPost, path: "/api/auth/logout", origin: ptr("not-a-url"), host: "app.test", wantStatus: 403, wantError: "cross_origin_request"},
		{name: "forwarded host wins", method: http.MethodPost, path: "/api/auth/logout", origin: ptr("https://public.test"), host: "app:3000", forwardedHost: "public.test", wantStatus: 200},
		{name: "forwarded host list uses first", method: http.MethodPost, path: "/api/auth/logout", origin: ptr("https://public.test"), host: "app:3000", forwardedHost: "public.test, proxy.test", wantStatus: 200},
		{name: "internal host rejected when forwarded", method: http.MethodPost, path: "/api/auth/logout", origin: ptr("http://app:3000"), host: "app:3000", forwardedHost: "public.test", wantStatus: 403, wantError: "cross_origin_request"},
		{name: "missing host rejected", method: http.MethodPost, path: "/api/auth/logout", origin: ptr("http://app.test"), host: "", wantStatus: 403, wantError: "cross_origin_request"},
		{name: "port mismatch rejected", method: http.MethodPost, path: "/api/auth/logout", origin: ptr("http://app.test:3001"), host: "app.test:3000", wantStatus: 403, wantError: "cross_origin_request"},
		{name: "get ignores origin", method: http.MethodGet, path: "/api/health", origin: ptr("http://evil.test"), host: "app.test", wantStatus: 200},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, "http://"+tc.host+tc.path, nil)
			req.Host = tc.host
			if tc.origin != nil {
				req.Header.Set("Origin", *tc.origin)
			}
			if tc.forwardedHost != "" {
				req.Header.Set("X-Forwarded-Host", tc.forwardedHost)
			}
			rec := httptest.NewRecorder()
			server.ServeHTTP(rec, req)
			if rec.Code != tc.wantStatus || rec.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("status=%d headers=%v body=%s", rec.Code, rec.Header(), rec.Body.String())
			}
			if tc.wantError != "" {
				body := decodeBody(t, rec)
				if body["success"] != false || body["error"] != tc.wantError {
					t.Fatalf("error body = %+v", body)
				}
			}
		})
	}
}

func ptr(value string) *string { return &value }

func TestResolveClientIPTrustBoundary(t *testing.T) {
	server := newHTTPTestServer(t, "", nil)
	cases := []struct {
		name       string
		remoteAddr string
		headers    map[string]string
		want       string
	}{
		{name: "loopback trusts first CF token", remoteAddr: "127.0.0.1:4321",
			headers: map[string]string{"CF-Connecting-IP": " 203.0.113.9 , 10.0.0.1"}, want: "203.0.113.9"},
		{name: "private peer trusts CF", remoteAddr: "10.1.2.3:4321",
			headers: map[string]string{"CF-Connecting-IP": "198.51.100.4"}, want: "198.51.100.4"},
		{name: "ipv6 loopback trusts CF", remoteAddr: "[::1]:4321",
			headers: map[string]string{"CF-Connecting-IP": "2001:db8::1"}, want: "2001:db8::1"},
		{name: "public peer ignores CF", remoteAddr: "192.0.2.10:4321",
			headers: map[string]string{"CF-Connecting-IP": "203.0.113.9"}, want: ""},
		{name: "invalid CF ignored", remoteAddr: "127.0.0.1:4321",
			headers: map[string]string{"CF-Connecting-IP": "not-an-ip"}, want: ""},
		{name: "X-Forwarded-For ignored", remoteAddr: "127.0.0.1:4321",
			headers: map[string]string{"X-Forwarded-For": "203.0.113.9"}, want: ""},
		{name: "inbound X-Client-IP ignored", remoteAddr: "127.0.0.1:4321",
			headers: map[string]string{"X-Client-IP": "203.0.113.9"}, want: ""},
		{name: "missing CF ignored", remoteAddr: "127.0.0.1:4321", headers: map[string]string{}, want: ""},
		{name: "malformed remote ignored", remoteAddr: "garbage",
			headers: map[string]string{"CF-Connecting-IP": "203.0.113.9"}, want: ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
			req.RemoteAddr = tc.remoteAddr
			for key, value := range tc.headers {
				req.Header.Set(key, value)
			}
			if got := server.ResolveClientIP(req); got != tc.want {
				t.Fatalf("ResolveClientIP = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestLoginOutboundClientIPHeaderAndCookieFlags(t *testing.T) {
	expires := time.Now().Add(time.Hour).Unix()
	state := &authTestState{
		sessions: map[string]clients.CurrentSession{},
		loginResult: &clients.LoginResult{
			SessionToken: "session-token",
			Session:      clients.SessionInfo{ID: "sess-1", AbsoluteExpiresAt: expires},
			User: clients.IdentityUser{
				Sub: "sub-alice", Username: "alice", Name: "Alice", IsActive: true,
				CreatedAt: "2026-01-01T00:00:00Z",
			},
		},
	}
	auth := newAuthTestServer(t, state)
	server := newHTTPTestServer(t, auth.URL, nil)

	sendLogin := func(remoteAddr, cfHeader string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"username": "alice", "password": "secret"})
		req := httptest.NewRequest(http.MethodPost, "http://app.test/api/auth/login", bytes.NewReader(body))
		req.Host = "app.test"
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = remoteAddr
		if cfHeader != "" {
			req.Header.Set("CF-Connecting-IP", cfHeader)
		}
		req.Header.Set("X-Forwarded-For", "198.51.100.99")
		req.Header.Set("X-Client-IP", "198.51.100.77")
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, req)
		return rec
	}

	rec := sendLogin("127.0.0.1:4000", "203.0.113.5, 10.0.0.1")
	if rec.Code != http.StatusOK {
		t.Fatalf("login status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := decodeBody(t, rec)
	data, _ := body["data"].(map[string]any)
	if body["success"] != true || data["redirect"] != "/" {
		t.Fatalf("login body = %+v", body)
	}
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("login cookies = %+v", cookies)
	}
	cookie := cookies[0]
	if cookie.Name != appauth.SessionCookie || cookie.Value != "session-token" || cookie.Path != "/" ||
		!cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteLaxMode || cookie.MaxAge <= 0 {
		t.Fatalf("session cookie = %+v", cookie)
	}

	rec = sendLogin("192.0.2.10:4000", "203.0.113.6")
	if rec.Code != http.StatusOK {
		t.Fatalf("public-peer login status=%d body=%s", rec.Code, rec.Body.String())
	}

	state.mu.Lock()
	defer state.mu.Unlock()
	if len(state.loginHeaders) != 2 {
		t.Fatalf("login upstream calls = %d", len(state.loginHeaders))
	}
	first := state.loginHeaders[0]
	if first.Get("X-Client-IP") != "203.0.113.5" {
		t.Fatalf("outbound X-Client-IP = %q headers=%v", first.Get("X-Client-IP"), first)
	}
	if first.Get("X-Forwarded-For") != "" {
		t.Fatalf("X-Forwarded-For was forwarded: %v", first)
	}
	second := state.loginHeaders[1]
	if second.Get("X-Client-IP") != "" {
		t.Fatalf("public peer produced outbound X-Client-IP = %q", second.Get("X-Client-IP"))
	}
	if !strings.Contains(state.loginBodies[0], `"clientId":"app"`) {
		t.Fatalf("login body = %s", state.loginBodies[0])
	}
}

func TestSessionAdminGuardsCookieLogoutAndClearing(t *testing.T) {
	now := "2026-01-01T00:00:00Z"
	state := &authTestState{
		sessions: map[string]clients.CurrentSession{
			"admin-token": {
				Session: clients.SessionInfo{ID: "sess-admin", ClientID: "app"},
				User: clients.IdentityUser{
					Sub: "sub-admin", Username: "admin", Name: "Admin", IsActive: true, CreatedAt: now,
				},
			},
			"guest-token": {
				User: clients.IdentityUser{
					Sub: "sub-guest", Username: "guest", Name: "Guest", IsActive: true, CreatedAt: now,
				},
			},
		},
	}
	auth := newAuthTestServer(t, state)
	st := openHTTPTestStore(t)
	ctx := context.Background()
	if err := st.SetUserRole(ctx, "sub-admin", store.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	server := newHTTPTestServer(t, auth.URL, st)

	do := func(method, path, token, origin string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://app.test"+path, nil)
		req.Host = "app.test"
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if token != "" {
			req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: token})
		}
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, req)
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s missing no-store: %v", method, path, rec.Header())
		}
		return rec
	}

	rec := do(http.MethodGet, "/api/auth/session", "", "")
	body := decodeBody(t, rec)
	if rec.Code != 200 || body["authenticated"] != false {
		t.Fatalf("signed-out session = %d %+v", rec.Code, body)
	}
	rec = do(http.MethodGet, "/api/auth/session", "guest-token", "")
	body = decodeBody(t, rec)
	if body["authenticated"] != true || body["username"] != "guest" || body["isAdmin"] != false {
		t.Fatalf("guest session = %+v", body)
	}
	rec = do(http.MethodGet, "/api/auth/session", "admin-token", "")
	body = decodeBody(t, rec)
	if body["authenticated"] != true || body["username"] != "admin" || body["isAdmin"] != true {
		t.Fatalf("admin session = %+v", body)
	}
	rec = do(http.MethodGet, "/api/auth/session", "bad-token", "")
	body = decodeBody(t, rec)
	if body["authenticated"] != false {
		t.Fatalf("invalid session = %+v", body)
	}

	rec = do(http.MethodGet, "/api/auth/me", "", "")
	body = decodeBody(t, rec)
	if body["success"] != true || body["data"].(map[string]any)["user"] != nil {
		t.Fatalf("signed-out me = %+v", body)
	}
	rec = do(http.MethodGet, "/api/auth/me", "admin-token", "")
	body = decodeBody(t, rec)
	user := body["data"].(map[string]any)["user"].(map[string]any)
	if user["sub"] != "sub-admin" || user["role"] != "admin" || user["username"] != "admin" || user["bannedUntil"] != nil {
		t.Fatalf("admin me = %+v", body)
	}

	for _, tc := range []struct {
		name   string
		token  string
		status int
		code   string
	}{
		{"signed out", "", http.StatusUnauthorized, "unauthorized"},
		{"guest", "guest-token", http.StatusForbidden, "forbidden"},
		{"admin", "admin-token", http.StatusOK, ""},
		{"invalid token", "bad-token", http.StatusUnauthorized, "unauthorized"},
	} {
		rec = do(http.MethodGet, "/api/admin/settings", tc.token, "")
		if rec.Code != tc.status {
			t.Fatalf("%s admin settings status=%d body=%s", tc.name, rec.Code, rec.Body.String())
		}
		body = decodeBody(t, rec)
		if tc.status == http.StatusOK {
			data := body["data"].(map[string]any)
			if body["success"] != true || data["siteName"] != "ContractApp" || data["databasePath"] != nil {
				t.Fatalf("admin settings body = %+v", body)
			}
		} else if body["success"] != false || body["error"] != tc.code {
			t.Fatalf("%s admin error body = %+v", tc.name, body)
		}
	}

	rec = do(http.MethodPost, "/api/auth/logout", "admin-token", "")
	body = decodeBody(t, rec)
	if rec.Code != 200 || body["success"] != true {
		t.Fatalf("logout body = %d %+v", rec.Code, body)
	}
	setCookie := rec.Header().Get("Set-Cookie")
	if !strings.Contains(setCookie, appauth.SessionCookie+"=;") || !strings.Contains(setCookie, "Max-Age=0") ||
		!strings.Contains(setCookie, "HttpOnly") || !strings.Contains(setCookie, "Secure") ||
		!strings.Contains(setCookie, "SameSite=Lax") {
		t.Fatalf("logout clear cookie = %q", setCookie)
	}
	state.mu.Lock()
	if len(state.deletedTokens) != 1 || state.deletedTokens[0] != "admin-token" {
		t.Fatalf("logout revoked tokens = %v", state.deletedTokens)
	}
	state.mu.Unlock()

	// Upstream logout failure still clears the browser cookie and returns success.
	state.mu.Lock()
	state.deleteStatus = http.StatusInternalServerError
	state.mu.Unlock()
	rec = do(http.MethodPost, "/api/auth/logout", "guest-token", "")
	if rec.Code != 200 || !strings.Contains(rec.Header().Get("Set-Cookie"), "Max-Age=0") {
		t.Fatalf("failing upstream logout = %d headers=%v", rec.Code, rec.Header())
	}

	// No cookie means no upstream revocation call.
	state.mu.Lock()
	before := len(state.deletedTokens)
	state.mu.Unlock()
	rec = do(http.MethodPost, "/api/auth/logout", "", "")
	state.mu.Lock()
	after := len(state.deletedTokens)
	state.mu.Unlock()
	if rec.Code != 200 || after != before {
		t.Fatalf("cookie-less logout status=%d deleted=%d->%d", rec.Code, before, after)
	}
}

type routeContractFixture struct {
	Version   int                        `json:"version"`
	Envelopes map[string]json.RawMessage `json:"envelopes"`
	Responses map[string]json.RawMessage `json:"responses"`
	Routes    []struct {
		Method        string `json:"method"`
		Path          string `json:"path"`
		Response      string `json:"response"`
		Envelope      bool   `json:"envelope"`
		Status        int    `json:"status"`
		Admin         bool   `json:"admin"`
		Authenticated bool   `json:"authenticated"`
	} `json:"routes"`
}

func loadRouteContractFixture(t *testing.T) routeContractFixture {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "testdata", "api-contracts", "route-contracts.json"))
	if err != nil {
		t.Fatalf("read route contracts: %v", err)
	}
	var fixture routeContractFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("decode route contracts: %v", err)
	}
	if fixture.Version != 1 || len(fixture.Routes) == 0 || len(fixture.Responses) == 0 {
		t.Fatal("route contracts fixture is incomplete")
	}
	return fixture
}

func canonicalJSON(t *testing.T, raw []byte) any {
	t.Helper()
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		t.Fatalf("decode JSON %s: %v", raw, err)
	}
	return value
}

func TestRouteContractFixturesMatchHandlers(t *testing.T) {
	fixture := loadRouteContractFixture(t)
	now := "2026-01-01T00:00:00Z"
	state := &authTestState{
		sessions: map[string]clients.CurrentSession{
			"admin-token": {
				User: clients.IdentityUser{Sub: "sub-admin", Username: "admin", Name: "Admin", IsActive: true, CreatedAt: now},
			},
			"user-token": {
				User: clients.IdentityUser{Sub: "sub-user", Username: "user", Name: "User", IsActive: true, CreatedAt: now},
			},
		},
	}
	auth := newAuthTestServer(t, state)
	st := openHTTPTestStore(t)
	if err := st.SetUserRole(context.Background(), "sub-admin", store.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	server := newHTTPTestServer(t, auth.URL, st)

	for _, route := range fixture.Routes {
		t.Run(route.Method+" "+route.Path, func(t *testing.T) {
			req := httptest.NewRequest(route.Method, "http://app.test"+route.Path, nil)
			req.Host = "app.test"
			if _, pattern := server.mux.Handler(req); pattern == "" {
				t.Fatalf("route %s %s is not registered", route.Method, route.Path)
			}
			if route.Admin {
				req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "admin-token"})
			} else if route.Authenticated {
				req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "user-token"})
			}
			rec := httptest.NewRecorder()
			server.ServeHTTP(rec, req)
			wantStatus := route.Status
			if wantStatus == 0 {
				wantStatus = http.StatusOK
			}
			if rec.Code != wantStatus || rec.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("status=%d headers=%v body=%s", rec.Code, rec.Header(), rec.Body.String())
			}
			wantRaw := fixture.Responses[route.Response]
			if len(wantRaw) == 0 {
				t.Fatalf("fixture response %q is missing", route.Response)
			}
			if route.Envelope {
				if wantStatus == http.StatusOK {
					wantRaw = []byte(`{"success":true,"data":` + string(wantRaw) + `}`)
				}
			}
			want := canonicalJSON(t, wantRaw)
			got := canonicalJSON(t, rec.Body.Bytes())
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("response mismatch\n got: %s\nwant: %s", rec.Body.String(), wantRaw)
			}
		})
	}
}

func assertRouteFixtureData(t *testing.T, fixture routeContractFixture, rec *httptest.ResponseRecorder, response string, wantStatus int) {
	t.Helper()
	if rec.Code != wantStatus || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status=%d headers=%v body=%s", rec.Code, rec.Header(), rec.Body.String())
	}
	wantRaw := fixture.Responses[response]
	if len(wantRaw) == 0 {
		t.Fatalf("fixture response %q is missing", response)
	}
	var got struct {
		Success bool            `json:"success"`
		Data    json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode response %q: %v", rec.Body.String(), err)
	}
	if !got.Success || len(got.Data) == 0 {
		t.Fatalf("response %q lacked success data: %s", response, rec.Body.String())
	}
	if !reflect.DeepEqual(canonicalJSON(t, got.Data), canonicalJSON(t, wantRaw)) {
		t.Fatalf("response %q mismatch\n got: %s\nwant: %s", response, got.Data, wantRaw)
	}
}

func TestRouteContractHardeningFixturesMatchHandlers(t *testing.T) {
	fixture := loadRouteContractFixture(t)

	t.Run("media upload timeout pages", func(t *testing.T) {
		app, _ := newMediaTimeoutApp(t, config.Config{MediaUploadTimeout: 90 * time.Second}, func(_ mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			writeJSONBody(w, http.StatusServiceUnavailable, `{"error":"unavailable"}`)
		})
		for _, tc := range []struct {
			path     string
			response string
		}{
			{"/api/admin/media", "adminMediaPage"},
			{"/api/admin/media/library", "adminMediaLibraryPage"},
		} {
			rec := adminMediaRequest(t, app, http.MethodGet, tc.path, "")
			assertRouteFixtureData(t, fixture, rec, tc.response, http.StatusOK)
		}
	})

	t.Run("admin GC and email plus outbox groupDeleted", func(t *testing.T) {
		run := messagesTestGcRun("run-1", "manual", "completed", 100, 120, int64(120), nil)
		deletedAt := int64(150)
		deletedGroupID := "group-deleted"
		messageHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.Method == http.MethodGet && r.URL.Path == "/message/api/v1/admin/maintenance/gc":
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{"run": run})
			case r.Method == http.MethodPost && r.URL.Path == "/message/api/v1/admin/maintenance/gc":
				writeMessagesTestJSON(w, http.StatusAccepted, map[string]any{"run": run})
			case r.Method == http.MethodGet && r.URL.Path == "/message/api/v1/admin/email":
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{
					"jobs": []any{map[string]any{
						"id": "job-1", "purpose": "notification", "state": "failed",
						"attempts": 2, "nextAttemptAt": nil, "createdAt": 100,
						"updatedAt": 120, "skipReason": nil, "lastError": "smtp_failed",
						"sentAt": nil,
					}},
					"nextCursor": "next-1",
				})
			case r.Method == http.MethodPost && r.URL.Path == "/message/api/v1/admin/email/job-1/retry":
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{"success": true})
			case r.Method == http.MethodGet && r.URL.Path == "/message/api/v1/outbox/deleted-group":
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{
					"message":    messagesTestMessage("msg-deleted", "e2ee", &deletedGroupID),
					"deliveries": []any{}, "recipientLimit": 10, "deliveriesHasMore": false,
				})
			case r.Method == http.MethodGet && r.URL.Path == "/message/api/v1/groups/group-deleted":
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{"group": messagesTestGroup("group-deleted", &deletedAt, "e2ee")})
			default:
				writeMessagesTestJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
			}
		})
		server, st := newMessagesTestServer(t, messageHandler)
		if err := st.SetUserRole(context.Background(), "sub-admin", store.RoleAdmin); err != nil {
			t.Fatal(err)
		}
		assertRouteFixtureData(t, fixture, doMessagesHTTP(server, http.MethodGet, "/api/admin/messages/gc", "admin-token", nil), "adminMessageGcStatus", http.StatusOK)
		assertRouteFixtureData(t, fixture, doMessagesHTTP(server, http.MethodPost, "/api/admin/messages/gc", "admin-token", nil), "adminMessageGcStatus", http.StatusAccepted)
		assertRouteFixtureData(t, fixture, doMessagesHTTP(server, http.MethodGet, "/api/admin/messages/email-jobs?state=failed&limit=5&cursor=cursor-abc", "admin-token", nil), "adminMessageEmailJobs", http.StatusOK)
		assertRouteFixtureData(t, fixture, doMessagesHTTP(server, http.MethodPost, "/api/admin/messages/email-jobs/job-1/retry", "admin-token", nil), "adminMessageEmailRetry", http.StatusOK)
		assertRouteFixtureData(t, fixture, doMessagesHTTP(server, http.MethodGet, "/api/messages/outbox/deleted-group", "user-token", nil), "messagesOutboxDeletedGroup", http.StatusOK)
	})
}

func TestRouteContractPopulatedFixturesMatchHandlers(t *testing.T) {
	fixture := loadRouteContractFixture(t)

	t.Run("messages configured reads", func(t *testing.T) {
		message := messagesTestMessage("msg-1", "e2ee", nil)
		message["senderAuthSub"] = "sub-user"
		message["idempotencyKey"] = "idem-1"
		delivery := map[string]any{
			"id": "del-1", "messageId": "msg-1", "recipientAuthSub": "sub-user",
			"state": "unread", "createdAt": 100, "updatedAt": 100,
		}
		messageHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/message/api/v1/moderation/status":
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{
					"activeBan": nil,
					"warnings": []any{map[string]any{
						"id": "warn-1", "reason": "Spam", "createdAt": 100,
					}},
				})
			case "/message/api/v1/groups":
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{
					"groups":     []any{messagesTestGroup("group-1", nil, "e2ee")},
					"nextCursor": "cursor-1",
				})
			case "/message/api/v1/inbox":
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{
					"items":      []any{map[string]any{"message": message, "delivery": delivery}},
					"nextCursor": "cursor-1",
				})
			case "/message/api/v1/outbox":
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{
					"items":      []any{message},
					"nextCursor": "cursor-1",
				})
			default:
				writeMessagesTestJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
			}
		})
		server, _ := newMessagesTestServer(t, messageHandler)
		for _, tc := range []struct {
			path     string
			response string
		}{
			{"/api/messages/layout", "messagesLayoutConfigured"},
			{"/api/messages/groups", "messagesGroupsConfigured"},
			{"/api/messages/inbox", "messagesInboxConfigured"},
			{"/api/messages/outbox", "messagesOutboxConfigured"},
		} {
			rec := doMessagesHTTP(server, http.MethodGet, tc.path, "user-token", nil)
			assertRouteFixtureData(t, fixture, rec, tc.response, http.StatusOK)
		}
	})

	t.Run("admin media page configured", func(t *testing.T) {
		assetID := strings.Repeat("a", 64)
		tagID := strings.Repeat("b", 64)
		app, _ := newMediaTimeoutApp(t, config.Config{MediaUploadTimeout: 90 * time.Second}, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			switch {
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/settings":
				writeJSONBody(w, http.StatusOK, `{"settings":{"private_url_ttl":300,"max_upload_mb":50},"definitions":[{"key":"private_url_ttl","label":"Private URL TTL","default":300,"min":60,"max":600,"unit":"seconds"}],"variants":[{"name":"thumb","width":320}]}`)
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs":
				writeJSONBody(w, http.StatusOK, `{"items":[{"ref":{"namespace":"web-starter-app","key":"library:`+assetID+`","assetId":"`+assetID+`","payload":{},"tags":[],"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"},"asset":{"id":"`+assetID+`","blobId":"`+strings.Repeat("c", 64)+`","originalName":"poster.png","mime":"image/png","ext":"png","size":1024,"width":120,"height":80,"kind":"image","visibility":"public","createdAt":"2026-01-01T00:00:00Z","referenced":true,"referencedAt":"2026-01-01T00:00:00Z","unreferencedAt":null}}],"total":1,"limit":12,"offset":0}`)
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/tags":
				writeJSONBody(w, http.StatusOK, `{"items":[{"id":"`+tagID+`","namespace":"web-starter-app","name":"hero","referenceCount":1,"createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}],"total":1,"limit":20,"offset":0}`)
			case call.Method == http.MethodGet && strings.HasPrefix(call.Path, "/media/api/v1/refs/"):
				writeJSONBody(w, http.StatusNotFound, `{"error":"not_found"}`)
			default:
				t.Fatalf("unexpected upstream call %+v", call)
			}
		})
		rec := adminMediaRequest(t, app, http.MethodGet, "/api/admin/media", "")
		assertRouteFixtureData(t, fixture, rec, "adminMediaPageConfigured", http.StatusOK)
	})
}

func TestRouteContractUnavailableFixturesMatchHandlers(t *testing.T) {
	fixture := loadRouteContractFixture(t)
	authUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":"forced"}`))
	}))
	t.Cleanup(authUpstream.Close)
	server := newHTTPTestServer(t, authUpstream.URL, nil)
	checks := []struct {
		method, path, response string
		envelope               bool
	}{
		{http.MethodGet, "/api/auth/session", "authUnavailable", false},
		{http.MethodGet, "/api/auth/me", "authUnavailable", false},
		{http.MethodGet, "/api/messages/layout", "authUnavailable", false},
		{http.MethodPost, "/api/speech/capability", "speechCapabilityAuthUnavailable", false},
	}
	for _, check := range checks {
		t.Run(check.method+" "+check.path, func(t *testing.T) {
			req := httptest.NewRequest(check.method, "http://app.test"+check.path, nil)
			req.Host = "app.test"
			req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "outage-cookie"})
			rec := httptest.NewRecorder()
			server.ServeHTTP(rec, req)
			if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("status=%d headers=%v body=%s", rec.Code, rec.Header(), rec.Body.String())
			}
			wantRaw := fixture.Responses[check.response]
			if len(wantRaw) == 0 {
				t.Fatalf("fixture response %q is missing", check.response)
			}
			if !reflect.DeepEqual(canonicalJSON(t, rec.Body.Bytes()), canonicalJSON(t, wantRaw)) {
				t.Fatalf("response mismatch\n got: %s\nwant: %s", rec.Body.String(), wantRaw)
			}
		})
	}
}

func TestParityInventoryRoutesAreRegistered(t *testing.T) {
	inventory, err := os.ReadFile(filepath.Join("..", "..", "..", "docs", "architecture", "api-parity-inventory.md"))
	if err != nil {
		t.Fatalf("read parity inventory: %v", err)
	}
	pattern := regexp.MustCompile(`(GET|POST|PUT|PATCH|DELETE) (/api/[A-Za-z0-9_{}/.-]+)`)
	matches := pattern.FindAllStringSubmatch(string(inventory), -1)
	if len(matches) < 50 {
		t.Fatalf("parsed only %d routes from parity inventory", len(matches))
	}
	server := newHTTPTestServer(t, "", nil)
	seen := map[string]bool{}
	for _, match := range matches {
		method, path := match[1], match[2]
		key := method + " " + path
		if seen[key] {
			continue
		}
		seen[key] = true
		concrete := regexp.MustCompile(`\{[^/]+\}`).ReplaceAllString(path, "sample")
		req := httptest.NewRequest(method, "http://app.test"+concrete, nil)
		if _, registered := server.mux.Handler(req); registered == "" {
			t.Errorf("inventory route %s %s is not registered", method, path)
		}
	}
	if len(seen) < 50 {
		t.Fatalf("only %d unique inventory routes checked", len(seen))
	}
}
