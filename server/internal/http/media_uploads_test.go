package http

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	appauth "github.com/rwgriffithv/web-starter-app/server/internal/auth"
	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/config"
)

func decodeCapabilityRequest(t *testing.T, body string) map[string]any {
	t.Helper()
	var decoded map[string]any
	if err := json.Unmarshal([]byte(body), &decoded); err != nil {
		t.Fatalf("decode auth capability request %q: %v", body, err)
	}
	return decoded
}

func TestUploadCapabilityTTLAndSettingsContract(t *testing.T) {
	app, upstream, authState := newMediaTimeoutAppWithAuth(t, config.Config{
		MediaUploadCapabilitiesPerUser: 20,
		MediaUploadWindowMillis:        60000,
	}, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
		if call.Method != http.MethodGet || call.Path != "/media/api/v1/settings" {
			t.Fatalf("unexpected upstream call %+v", call)
		}
		writeJSONBody(w, http.StatusOK, `{"settings":{"max_upload_mb":10},"definitions":[],"variants":[]}`)
	})

	for _, body := range []string{
		`{"visibility":"public","ttl":88499}`,
		`{"visibility":"public","ttl":172801}`,
		`{"visibility":"public","ttl":90000.5}`,
		`{"visibility":"public","ttl":"90000"}`,
	} {
		rec := adminMediaRequest(t, app, http.MethodPost, "/api/admin/media/upload-capability", body)
		if rec.Code != http.StatusBadRequest || decodeBody(t, rec)["error"] != "invalid_request_body" {
			t.Fatalf("ttl body %s = %d %s", body, rec.Code, rec.Body.String())
		}
	}
	if calls := upstream.take(); len(calls) != 0 {
		t.Fatalf("invalid ttl reached media settings: %+v", calls)
	}

	rec := adminMediaRequest(t, app, http.MethodPost, "/api/admin/media/upload-capability", `{"visibility":"public"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("default capability = %d %s", rec.Code, rec.Body.String())
	}
	response := decodeBody(t, rec)
	if response["uploadUrl"] != "/media/uploads" || response["token"] != "capability-token" {
		t.Fatalf("capability response = %+v", response)
	}
	authState.mu.Lock()
	bodies := append([]string(nil), authState.capabilityBodies...)
	authState.mu.Unlock()
	if len(bodies) != 1 {
		t.Fatalf("auth capability bodies = %v", bodies)
	}
	first := decodeCapabilityRequest(t, bodies[0])
	if first["purpose"] != "media_upload" || first["ttlSeconds"] != float64(90000) {
		t.Fatalf("default auth request = %+v", first)
	}
	claims, _ := first["claims"].(map[string]any)
	if claims["max_bytes"] != float64(10*1024*1024) || claims["visibility"] != "public" || claims["kind"] != nil {
		t.Fatalf("default claims = %+v", claims)
	}

	rec = adminMediaRequest(t, app, http.MethodPost, "/api/admin/media/upload-capability",
		`{"visibility":"private","kind":"video","maxBytes":1234,"ttl":88500}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("custom capability = %d %s", rec.Code, rec.Body.String())
	}
	authState.mu.Lock()
	bodies = append([]string(nil), authState.capabilityBodies...)
	authState.mu.Unlock()
	if len(bodies) != 2 {
		t.Fatalf("auth capability bodies = %v", bodies)
	}
	second := decodeCapabilityRequest(t, bodies[1])
	if second["ttlSeconds"] != float64(88500) {
		t.Fatalf("custom auth request = %+v", second)
	}
	claims, _ = second["claims"].(map[string]any)
	if claims["max_bytes"] != float64(1234) || claims["visibility"] != "private" || claims["kind"] != "video" {
		t.Fatalf("custom claims = %+v", claims)
	}

	rec = adminMediaRequest(t, app, http.MethodPost, "/api/admin/media/upload-capability",
		`{"visibility":"public","ttl":172800}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("max ttl capability = %d %s", rec.Code, rec.Body.String())
	}
}

func TestUploadCapabilityRequiresMaxUploadSetting(t *testing.T) {
	app, _, authState := newMediaTimeoutAppWithAuth(t, config.Config{
		MediaUploadCapabilitiesPerUser: 1,
		MediaUploadWindowMillis:        60000,
	}, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
		if call.Method != http.MethodGet || call.Path != "/media/api/v1/settings" {
			t.Fatalf("unexpected upstream call %+v", call)
		}
		writeJSONBody(w, http.StatusOK, `{"settings":{},"definitions":[],"variants":[]}`)
	})
	rec := adminMediaRequest(t, app, http.MethodPost, "/api/admin/media/upload-capability", `{"visibility":"public"}`)
	if rec.Code != http.StatusServiceUnavailable || decodeBody(t, rec)["error"] != "upload_capability_failed" {
		t.Fatalf("missing max setting = %d %s", rec.Code, rec.Body.String())
	}
	authState.mu.Lock()
	defer authState.mu.Unlock()
	if len(authState.capabilityBodies) != 0 {
		t.Fatalf("minted with missing max setting: %v", authState.capabilityBodies)
	}
}

func TestAdminMediaBackgroundUploadStreamsThroughChunkProtocol(t *testing.T) {
	assetID := strings.Repeat("a", 64)
	app, upstream := newMediaTimeoutApp(t, config.Config{
		MediaUploadTimeout: 2 * time.Second,
	}, uploadProtocolTestHandler(assetID, 4))
	req := httptest.NewRequest(http.MethodPost,
		"http://app.test/api/admin/media/upload?target=home&filename=photo.png", strings.NewReader("abcdef"))
	req.ContentLength = 6
	req.Host = "app.test"
	req.Header.Set("Content-Type", "image/png")
	req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "admin-token"})
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("background upload status=%d body=%s", rec.Code, rec.Body.String())
	}
	if decodeBody(t, rec)["assetId"] != assetID {
		t.Fatalf("background upload body = %s", rec.Body.String())
	}
	calls := upstream.take()
	if len(calls) < 6 {
		t.Fatalf("chunk protocol calls = %+v", calls)
	}
	if calls[0].Method != http.MethodPost || calls[0].Path != "/media/uploads" {
		t.Fatalf("first call = %+v", calls[0])
	}
	chunkCalls := 0
	for _, call := range calls {
		if call.Method == http.MethodPut && strings.Contains(call.Path, "/chunks/") {
			chunkCalls++
		}
	}
	if chunkCalls != 2 {
		t.Fatalf("chunk calls = %d calls=%+v", chunkCalls, calls)
	}
}

func TestUploadErrorMessagesCoverChunkProtocolFailures(t *testing.T) {
	// These status mappings are owned here so the handler contract stays
	// aligned with the media error taxonomy.
	cases := []struct {
		status int
		code   string
		want   int
		text   string
	}{
		{http.StatusBadRequest, "validation_error", http.StatusBadRequest, "rejected"},
		{http.StatusUnauthorized, "capability_invalid", http.StatusServiceUnavailable, "authentication"},
		{http.StatusLengthRequired, "length_required", http.StatusLengthRequired, "size is required"},
		{http.StatusRequestEntityTooLarge, "length_exceeds_limit", http.StatusRequestEntityTooLarge, "too large"},
		{http.StatusBadGateway, "unexpected", http.StatusBadGateway, "rejected"},
		{http.StatusTooManyRequests, "rate_limited", http.StatusTooManyRequests, "Too many uploads"},
		{http.StatusServiceUnavailable, "storage_unavailable", http.StatusServiceUnavailable, "storage is busy"},
		{http.StatusInsufficientStorage, "storage_full", http.StatusInsufficientStorage, "storage is full"},
		{http.StatusGatewayTimeout, "finish_timeout", http.StatusGatewayTimeout, "did not finish"},
	}
	for _, tc := range cases {
		status, text := uploadErrorMessage(&clients.ServiceError{Source: "media", Status: tc.status, Code: tc.code, Message: tc.code})
		if status != tc.want || !strings.Contains(text, tc.text) {
			t.Fatalf("status %d code %s => %d %q", tc.status, tc.code, status, text)
		}
	}
}
