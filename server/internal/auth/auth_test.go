package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestSessionCookieHelpers(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "https://app.test/api/auth/session", nil)
	if got := SessionToken(req); got != "" {
		t.Fatalf("missing cookie token = %q", got)
	}
	req.AddCookie(&http.Cookie{Name: SessionCookie, Value: "session-token"})
	if got := SessionToken(req); got != "session-token" {
		t.Fatalf("session token = %q", got)
	}

	rec := httptest.NewRecorder()
	SetSessionCookie(rec, "session-token", time.Now().Add(time.Hour).Unix())
	cookies := rec.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("set cookies = %+v", cookies)
	}
	cookie := cookies[0]
	if cookie.Name != SessionCookie || cookie.Value != "session-token" || cookie.Path != "/" ||
		!cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteLaxMode || cookie.MaxAge <= 0 {
		t.Fatalf("set cookie = %+v", cookie)
	}

	rec = httptest.NewRecorder()
	ClearSessionCookie(rec)
	cookies = rec.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("clear cookies = %+v", cookies)
	}
	cookie = cookies[0]
	if cookie.Name != SessionCookie || cookie.Value != "" || cookie.Path != "/" ||
		!cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteLaxMode || cookie.MaxAge >= 0 {
		t.Fatalf("clear cookie = %+v", cookie)
	}
}

func TestIsStateChanging(t *testing.T) {
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete} {
		if !IsStateChanging(method) {
			t.Errorf("IsStateChanging(%q) = false", method)
		}
	}
	for _, method := range []string{http.MethodGet, http.MethodHead, http.MethodOptions} {
		if IsStateChanging(method) {
			t.Errorf("IsStateChanging(%q) = true", method)
		}
	}
}

func TestIsCrossOrigin(t *testing.T) {
	tests := []struct {
		name            string
		host            string
		origin          string
		forwardedHost   string
		includeOrigin   bool
		wantCrossOrigin bool
	}{
		{name: "missing origin allowed", host: "app.test", includeOrigin: false},
		{name: "same host allowed", host: "app.test", origin: "https://app.test", includeOrigin: true},
		{name: "scheme ignored", host: "app.test", origin: "http://app.test", includeOrigin: true},
		{name: "forwarded host preferred", host: "127.0.0.1:3000", origin: "https://public.example", forwardedHost: "public.example", includeOrigin: true},
		{name: "foreign host rejected", host: "app.test", origin: "https://evil.example", includeOrigin: true, wantCrossOrigin: true},
		{name: "null origin rejected", host: "app.test", origin: "null", includeOrigin: true, wantCrossOrigin: true},
		{name: "empty origin rejected", host: "app.test", origin: "", includeOrigin: true, wantCrossOrigin: true},
		{name: "malformed origin rejected", host: "app.test", origin: "app.test", includeOrigin: true, wantCrossOrigin: true},
		{name: "hostless origin rejected", host: "", origin: "https://", includeOrigin: true, wantCrossOrigin: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "https://app.test/api/auth/login", nil)
			req.Host = tt.host
			if tt.forwardedHost != "" {
				req.Header.Set("X-Forwarded-Host", tt.forwardedHost)
			}
			if tt.includeOrigin {
				req.Header["Origin"] = []string{tt.origin}
			} else {
				req.Header.Del("Origin")
			}
			if got := IsCrossOrigin(req); got != tt.wantCrossOrigin {
				t.Fatalf("IsCrossOrigin() = %v, want %v", got, tt.wantCrossOrigin)
			}
		})
	}
}
