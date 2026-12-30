package http

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	appauth "github.com/rwgriffithv/web-starter-app/server/internal/auth"
	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/config"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

type mediaTagUpstream struct {
	mu       sync.Mutex
	bodies   []string
	paths    []string
	status   int
	response string
}

func (u *mediaTagUpstream) handler(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	u.mu.Lock()
	u.bodies = append(u.bodies, string(body))
	u.paths = append(u.paths, r.Method+" "+r.URL.Path)
	status := u.status
	response := u.response
	u.mu.Unlock()
	if status == 0 {
		status = http.StatusOK
	}
	if response == "" {
		response = `{"ref":{"namespace":"web-starter-app","key":"library:` + strings.Repeat("a", 64) +
			`","assetId":"` + strings.Repeat("a", 64) + `","payload":{},"tags":[]},"asset":{"id":"` +
			strings.Repeat("a", 64) + `","kind":"document","visibility":"public"}}`
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, response)
}

func (u *mediaTagUpstream) take() ([]string, []string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	bodies, paths := u.bodies, u.paths
	u.bodies, u.paths = nil, nil
	return bodies, paths
}

func (u *mediaTagUpstream) setResponse(status int, response string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.status, u.response = status, response
}

func newMediaTagTestServer(t *testing.T, upstream *mediaTagUpstream) *Server {
	t.Helper()
	authState := &authTestState{
		sessions: map[string]clients.CurrentSession{
			"admin-token": {
				User: clients.IdentityUser{
					Sub: "sub-admin", Username: "admin", Name: "Admin", IsActive: true,
				},
			},
		},
	}
	auth := newAuthTestServer(t, authState)
	st := openHTTPTestStore(t)
	if err := st.SetUserRole(context.Background(), "sub-admin", store.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	fake := httptest.NewServer(http.HandlerFunc(upstream.handler))
	t.Cleanup(fake.Close)
	cfg := config.Config{
		AppName: "ContractApp", DatabaseURL: "file:" + st.Path(),
		AuthServiceURL: auth.URL, AuthAPIToken: "auth-token", AuthClientID: "app",
		MediaServiceURL: fake.URL, MediaAPIToken: "media-token",
	}
	return New(cfg, st, nil, clients.NewMediaClient(fake.URL, "media-token"), nil, nil)
}

func putLibraryTags(t *testing.T, server *Server, assetID, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPut, "http://app.test/api/admin/media/library/items/"+assetID+"/tags", bytes.NewBufferString(body))
	req.Host = "app.test"
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "admin-token"})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	return rec
}

func TestLibraryTagAssignmentPresenceForwardingAndErrors(t *testing.T) {
	assetID := strings.Repeat("a", 64)
	tagID := strings.Repeat("b", 64)

	t.Run("forwards ids and raw names as non-null arrays", func(t *testing.T) {
		upstream := &mediaTagUpstream{}
		server := newMediaTagTestServer(t, upstream)
		rec := putLibraryTags(t, server, assetID,
			`{"tagIds":["`+tagID+`"],"tagNames":["Hero","Smith, John","  Straße  "]}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		body := decodeBody(t, rec)
		if body["success"] != true {
			t.Fatalf("envelope = %+v", body)
		}
		bodies, paths := upstream.take()
		if len(bodies) != 1 || len(paths) != 1 || paths[0] != "PUT /media/api/v1/refs/web-starter-app/library:"+assetID+"/tags" {
			t.Fatalf("upstream paths=%v bodies=%v", paths, bodies)
		}
		var forwarded map[string]any
		if err := json.Unmarshal([]byte(bodies[0]), &forwarded); err != nil {
			t.Fatal(err)
		}
		ids, ok := forwarded["tagIds"].([]any)
		if !ok || len(ids) != 1 || ids[0] != tagID {
			t.Fatalf("forwarded tagIds = %#v", forwarded["tagIds"])
		}
		names, ok := forwarded["tagNames"].([]any)
		if !ok || len(names) != 3 || names[0] != "Hero" || names[1] != "Smith, John" || names[2] != "  Straße  " {
			t.Fatalf("forwarded tagNames = %#v", forwarded["tagNames"])
		}
	})

	t.Run("names-only forwards empty tagIds and absent names forward empty tagNames", func(t *testing.T) {
		upstream := &mediaTagUpstream{}
		server := newMediaTagTestServer(t, upstream)
		rec := putLibraryTags(t, server, assetID, `{"tagNames":["Hero"]}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("names-only status = %d body=%s", rec.Code, rec.Body.String())
		}
		bodies, _ := upstream.take()
		var forwarded map[string]any
		if err := json.Unmarshal([]byte(bodies[0]), &forwarded); err != nil {
			t.Fatal(err)
		}
		if ids, ok := forwarded["tagIds"].([]any); !ok || len(ids) != 0 {
			t.Fatalf("names-only tagIds = %#v", forwarded["tagIds"])
		}
		if names, ok := forwarded["tagNames"].([]any); !ok || len(names) != 1 || names[0] != "Hero" {
			t.Fatalf("names-only tagNames = %#v", forwarded["tagNames"])
		}

		rec = putLibraryTags(t, server, assetID, `{"tagIds":[]}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("ids-only clear status = %d body=%s", rec.Code, rec.Body.String())
		}
		bodies, _ = upstream.take()
		if err := json.Unmarshal([]byte(bodies[0]), &forwarded); err != nil {
			t.Fatal(err)
		}
		if ids, ok := forwarded["tagIds"].([]any); !ok || len(ids) != 0 {
			t.Fatalf("ids-only clear tagIds = %#v", forwarded["tagIds"])
		}
		if names, ok := forwarded["tagNames"].([]any); !ok || len(names) != 0 {
			t.Fatalf("ids-only clear tagNames = %#v", forwarded["tagNames"])
		}
	})

	t.Run("rejects invalid presence and shapes locally", func(t *testing.T) {
		upstream := &mediaTagUpstream{}
		server := newMediaTagTestServer(t, upstream)
		invalid := []string{
			`{}`,
			`{"tagIds":null,"tagNames":["Hero"]}`,
			`{"tagIds":[],"tagNames":null}`,
			`{"tagIds":[],"tagNames":"Hero"}`,
			`{"tagIds":[],"tagNames":[1]}`,
			`{"tagIds":[],"tagNames":[null]}`,
			`{"tagIds":[],"tagNames":[[]]}`,
		}
		for _, body := range invalid {
			rec := putLibraryTags(t, server, assetID, body)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("body %s status = %d %s", body, rec.Code, rec.Body.String())
			}
			if got := decodeBody(t, rec)["error"]; got != "The tag selection is invalid." {
				t.Fatalf("body %s error = %v", body, got)
			}
		}
		rec := putLibraryTags(t, server, assetID, `{"tagIds":["bad"]}`)
		if rec.Code != http.StatusBadRequest || decodeBody(t, rec)["error"] != "One of the selected tags is invalid or no longer available." {
			t.Fatalf("invalid id = %d %s", rec.Code, rec.Body.String())
		}
		many := make([]string, 0, 33)
		for i := 0; i < 33; i++ {
			many = append(many, fmt.Sprintf("%064x", i+1))
		}
		rec = putLibraryTags(t, server, assetID, mustJSONString(t, map[string]any{"tagIds": many}))
		if rec.Code != http.StatusBadRequest || decodeBody(t, rec)["error"] != "A reference can have at most 32 tags." {
			t.Fatalf("too many ids = %d %s", rec.Code, rec.Body.String())
		}
		bodies, paths := upstream.take()
		if len(bodies) != 0 || len(paths) != 0 {
			t.Fatalf("invalid requests reached upstream: paths=%v", paths)
		}
	})

	t.Run("maps downstream invalid name and timeout copy", func(t *testing.T) {
		upstream := &mediaTagUpstream{}
		server := newMediaTagTestServer(t, upstream)
		upstream.setResponse(http.StatusBadRequest, `{"error":"invalid_tag_name"}`)
		rec := putLibraryTags(t, server, assetID, `{"tagNames":["a,b"]}`)
		if rec.Code != http.StatusBadGateway {
			t.Fatalf("invalid name status = %d %s", rec.Code, rec.Body.String())
		}
		want := "Tag names must be 1–64 characters and cannot contain commas, semicolons, control, or line separator characters."
		if got := decodeBody(t, rec)["error"]; got != want {
			t.Fatalf("invalid name error = %v, want %s", got, want)
		}

		upstream.setResponse(http.StatusBadRequest, `{"error":"too_many_tags"}`)
		rec = putLibraryTags(t, server, assetID, `{"tagIds":[],"tagNames":["x"]}`)
		if rec.Code != http.StatusBadGateway || decodeBody(t, rec)["error"] != "A reference can have at most 32 tags." {
			t.Fatalf("too many mapped = %d %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("invalid tag-name copy on tag create shape", func(t *testing.T) {
		upstream := &mediaTagUpstream{}
		server := newMediaTagTestServer(t, upstream)
		req := httptest.NewRequest(http.MethodPost, "http://app.test/api/admin/media/library/tags", bytes.NewBufferString(`{"name":5}`))
		req.Host = "app.test"
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "admin-token"})
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest || decodeBody(t, rec)["error"] != "Tag names must be 1–64 characters and cannot contain commas, semicolons, control, or line separator characters." {
			t.Fatalf("create invalid shape = %d %s", rec.Code, rec.Body.String())
		}
	})
}

func TestTagTimeoutReconciliationDecision(t *testing.T) {
	if !tagTimeoutReconciliationAllowed(nil) || !tagTimeoutReconciliationAllowed([]string{}) {
		t.Fatal("empty names should allow ID readback proof")
	}
	if tagTimeoutReconciliationAllowed([]string{"Hero"}) {
		t.Fatal("non-empty names must not use ID readback proof")
	}
}

func mustJSONString(t *testing.T, value any) string {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}
