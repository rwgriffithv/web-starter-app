package http

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"

	appauth "github.com/rwgriffithv/web-starter-app/server/internal/auth"
	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/config"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

type mediaTestCall struct {
	Method   string
	Path     string
	RawQuery string
	Body     string
}

type mediaTestHandler func(call mediaTestCall, w http.ResponseWriter, r *http.Request)

type mediaTestUpstream struct {
	mu      sync.Mutex
	calls   []mediaTestCall
	handler mediaTestHandler
}

func (u *mediaTestUpstream) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	call := mediaTestCall{Method: r.Method, Path: r.URL.Path, RawQuery: r.URL.RawQuery, Body: string(body)}
	u.mu.Lock()
	u.calls = append(u.calls, call)
	handler := u.handler
	u.mu.Unlock()
	handler(call, w, r)
}

func (u *mediaTestUpstream) take() []mediaTestCall {
	u.mu.Lock()
	defer u.mu.Unlock()
	calls := u.calls
	u.calls = nil
	return calls
}

func (u *mediaTestUpstream) all() []mediaTestCall {
	u.mu.Lock()
	defer u.mu.Unlock()
	return append([]mediaTestCall(nil), u.calls...)
}

func newMediaTestServer(t *testing.T, handler mediaTestHandler) (*Server, *mediaTestUpstream) {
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
	upstream := &mediaTestUpstream{handler: handler}
	fake := httptest.NewServer(upstream)
	t.Cleanup(fake.Close)
	cfg := config.Config{
		AppName: "ContractApp", DatabaseURL: "postgres://test/test",
		AuthServiceURL: auth.URL, AuthAPIToken: "auth-token", AuthClientID: "app",
		MediaServiceURL: fake.URL, MediaAPIToken: "media-token",
	}
	return New(cfg, st, nil, clients.NewMediaClient(fake.URL, "media-token"), nil, nil), upstream
}

func adminMediaRequest(t *testing.T, server *Server, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, "http://app.test"+path, bytes.NewBufferString(body))
	req.Host = "app.test"
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "admin-token"})
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	return rec
}

func putLibraryTags(t *testing.T, server *Server, assetID, body string) *httptest.ResponseRecorder {
	t.Helper()
	return adminMediaRequest(t, server, http.MethodPut, "/api/admin/media/library/items/"+assetID+"/tags", body)
}

func postMediaJSON(t *testing.T, server *Server, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	return adminMediaRequest(t, server, http.MethodPost, path, body)
}

func writeJSONBody(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}

func abortConnection(w http.ResponseWriter) {
	hijacker, ok := w.(http.Hijacker)
	if !ok {
		panic("test response writer does not support hijacking")
	}
	conn, _, err := hijacker.Hijack()
	if err != nil {
		panic(err)
	}
	_ = conn.Close()
}

func mediaAssetJSON(id, kind, visibility string, referenced bool) string {
	raw, _ := json.Marshal(map[string]any{
		"id": id, "blobId": "blob-" + id, "originalName": "file.png", "mime": "image/png",
		"ext": "png", "size": 1, "kind": kind, "visibility": visibility,
		"referenced": referenced,
	})
	return string(raw)
}

func mediaReferenceJSON(namespace, key, assetID, kind, visibility string, tagIDs []string) string {
	tags := make([]map[string]string, 0, len(tagIDs))
	for i, id := range tagIDs {
		tags = append(tags, map[string]string{"id": id, "name": fmt.Sprintf("Tag %d", i+1)})
	}
	raw, _ := json.Marshal(map[string]any{
		"ref": map[string]any{
			"namespace": namespace, "key": key, "assetId": assetID, "payload": map[string]any{},
			"tags": tags,
		},
		"asset": map[string]any{"id": assetID, "kind": kind, "visibility": visibility},
	})
	return string(raw)
}

func validTagIDs(count int) []string {
	out := make([]string, 0, count)
	for i := 0; i < count; i++ {
		out = append(out, fmt.Sprintf("%064x", i+1))
	}
	return out
}

func TestLibraryTagAssignmentPresenceForwardingAndErrors(t *testing.T) {
	assetID := strings.Repeat("a", 64)
	tagID := strings.Repeat("b", 64)
	namespace := "web-starter-app"
	key := "library:" + assetID

	t.Run("forwards tagIds only and ignores tagNames", func(t *testing.T) {
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			if call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+key+"/tags" {
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, key, assetID, "image", "public", []string{tagID}))
				return
			}
			t.Fatalf("unexpected upstream call %+v", call)
		})
		rec := putLibraryTags(t, server, assetID,
			`{"tagIds":["`+tagID+`"],"tagNames":["Hero","Smith, John","  Straße  "]}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		body := decodeBody(t, rec)
		if body["success"] != true {
			t.Fatalf("envelope = %+v", body)
		}
		calls := upstream.take()
		if len(calls) != 1 {
			t.Fatalf("calls = %+v", calls)
		}
		var forwarded map[string]any
		if err := json.Unmarshal([]byte(calls[0].Body), &forwarded); err != nil {
			t.Fatal(err)
		}
		if len(forwarded) != 1 {
			t.Fatalf("forwarded body = %#v", forwarded)
		}
		ids, ok := forwarded["tagIds"].([]any)
		if !ok || len(ids) != 1 || ids[0] != tagID {
			t.Fatalf("forwarded tagIds = %#v", forwarded["tagIds"])
		}
	})

	t.Run("empty array clears and forwards non-null tagIds", func(t *testing.T) {
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			if call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+key+"/tags" {
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, key, assetID, "image", "public", []string{}))
				return
			}
			t.Fatalf("unexpected upstream call %+v", call)
		})
		rec := putLibraryTags(t, server, assetID, `{"tagIds":[]}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		calls := upstream.take()
		var forwarded map[string]any
		if err := json.Unmarshal([]byte(calls[0].Body), &forwarded); err != nil {
			t.Fatal(err)
		}
		ids, ok := forwarded["tagIds"].([]any)
		if !ok || len(ids) != 0 || len(forwarded) != 1 {
			t.Fatalf("forwarded body = %#v", forwarded)
		}
	})

	t.Run("requires tagIds and rejects invalid shapes and ids locally", func(t *testing.T) {
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			t.Fatalf("invalid request reached upstream: %+v", call)
		})
		invalid := []string{
			`{}`,
			`{"tagNames":["Hero"]}`,
			`{"tagIds":null}`,
			`{"tagIds":null,"tagNames":[]}`,
			`{"tagIds":"` + tagID + `"}`,
			`{"tagIds":[1]}`,
			`{"tagIds":[null]}`,
			`{"tagIds":[[]]}`,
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
		rec = putLibraryTags(t, server, assetID, mustJSONString(t, map[string]any{"tagIds": validTagIDs(33)}))
		if rec.Code != http.StatusBadRequest || decodeBody(t, rec)["error"] != "A reference can have at most 32 tags." {
			t.Fatalf("too many ids = %d %s", rec.Code, rec.Body.String())
		}
		if len(upstream.all()) != 0 {
			t.Fatalf("invalid requests reached upstream: %+v", upstream.all())
		}
	})

	t.Run("network failure proves ID save including remove-only via readback", func(t *testing.T) {
		for _, tags := range [][]string{{tagID}, {}} {
			current := []string{}
			if len(tags) > 0 {
				current = []string{tagID}
			}
			server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
				switch {
				case call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+key+"/tags":
					abortConnection(w)
				case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+key:
					writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, key, assetID, "image", "public", current))
				default:
					t.Fatalf("unexpected upstream call %+v", call)
				}
			})
			rec := putLibraryTags(t, server, assetID, mustJSONString(t, map[string]any{"tagIds": tags}))
			if rec.Code != http.StatusOK {
				t.Fatalf("tags %v status = %d %s", tags, rec.Code, rec.Body.String())
			}
			calls := upstream.take()
			if len(calls) != 2 {
				t.Fatalf("tags %v calls = %+v", tags, calls)
			}
			if calls[0].Method != http.MethodPut || calls[1].Method != http.MethodGet {
				t.Fatalf("tags %v unexpected call order = %+v", tags, calls)
			}
		}
	})

	t.Run("maps downstream tag errors", func(t *testing.T) {
		cases := []struct {
			status int
			code   string
			want   string
		}{
			{http.StatusBadRequest, "invalid_tag_id", "One of the selected tags is invalid or no longer available."},
			{http.StatusBadRequest, "invalid_tags", "The tag selection is invalid."},
			{http.StatusBadRequest, "too_many_tags", "A reference can have at most 32 tags."},
		}
		for _, tc := range cases {
			server, _ := newMediaTestServer(t, func(_ mediaTestCall, w http.ResponseWriter, _ *http.Request) {
				writeJSONBody(w, tc.status, `{"error":"`+tc.code+`"}`)
			})
			rec := putLibraryTags(t, server, assetID, `{"tagIds":[]}`)
			if rec.Code != http.StatusBadGateway || decodeBody(t, rec)["error"] != tc.want {
				t.Fatalf("code %s = %d %s", tc.code, rec.Code, rec.Body.String())
			}
		}
	})
}

func TestLibraryTagCreateIdempotentMapping(t *testing.T) {
	namespace := "web-starter-app"
	tagID := strings.Repeat("c", 64)
	server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
		if call.Method != http.MethodPost || call.Path != "/media/api/v1/tags" {
			t.Fatalf("unexpected upstream call %+v", call)
		}
		writeJSONBody(w, http.StatusOK, `{"id":"`+tagID+`","namespace":"`+namespace+
			`","name":"Straße","referenceCount":2,"createdAt":"t1","updatedAt":"t2"}`)
	})
	rec := postMediaJSON(t, server, "/api/admin/media/library/tags", `{"name":"STRASSE"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	body := decodeBody(t, rec)
	if body["success"] != true {
		t.Fatalf("envelope = %+v", body)
	}
	data, ok := body["data"].(map[string]any)
	if !ok || data["id"] != tagID || data["name"] != "Straße" || data["referenceCount"] != float64(2) {
		t.Fatalf("tag data = %#v", body["data"])
	}
	calls := upstream.take()
	if len(calls) != 1 {
		t.Fatalf("calls = %+v", calls)
	}
	var forwarded map[string]any
	if err := json.Unmarshal([]byte(calls[0].Body), &forwarded); err != nil {
		t.Fatal(err)
	}
	if len(forwarded) != 2 || forwarded["namespace"] != namespace || forwarded["name"] != "STRASSE" {
		t.Fatalf("forwarded body = %#v", forwarded)
	}

	t.Run("invalid tag-name shape stays local", func(t *testing.T) {
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			t.Fatalf("invalid create reached upstream: %+v", call)
		})
		rec := postMediaJSON(t, server, "/api/admin/media/library/tags", `{"name":5}`)
		if rec.Code != http.StatusBadRequest || decodeBody(t, rec)["error"] != "Tag names must be 1–64 characters with no control or line separator characters." {
			t.Fatalf("create invalid shape = %d %s", rec.Code, rec.Body.String())
		}
		if len(upstream.all()) != 0 {
			t.Fatalf("calls = %+v", upstream.all())
		}
	})
}

func TestLibraryTagDeleteTimeoutReadbackRequiresAbsentTag(t *testing.T) {
	namespace := "web-starter-app"
	tagID := strings.Repeat("d", 64)
	tagJSON := mustJSONString(t, map[string]any{
		"id": tagID, "namespace": namespace, "name": "Hero",
		"referenceCount": 0, "createdAt": "t1", "updatedAt": "t2",
	})
	server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
		switch {
		case call.Method == http.MethodGet && call.Path == "/media/api/v1/tags/"+tagID:
			writeJSONBody(w, http.StatusOK, tagJSON)
		case call.Method == http.MethodDelete && call.Path == "/media/api/v1/tags/"+tagID:
			<-r.Context().Done()
		default:
			t.Fatalf("unexpected upstream call %+v", call)
		}
	})
	rec := adminMediaRequest(t, server, http.MethodDelete, "/api/admin/media/library/tags/"+tagID, "")
	if rec.Code != http.StatusBadGateway || decodeBody(t, rec)["error"] != mediaAmbiguousTimeout {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	calls := upstream.take()
	if len(calls) != 3 || calls[0].Method != http.MethodGet ||
		calls[1].Method != http.MethodDelete || calls[2].Method != http.MethodGet {
		t.Fatalf("calls = %+v", calls)
	}
}

func TestUploadCapabilityLimiterCountsOnlyAdmittedRequests(t *testing.T) {
	app, upstream := newMediaTimeoutApp(t, config.Config{
		MediaUploadCapabilitiesPerUser: 1,
		MediaUploadWindowMillis:        60000,
	}, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
		if call.Method != http.MethodGet || call.Path != "/media/api/v1/settings" {
			t.Fatalf("unexpected upstream call %+v", call)
		}
		writeJSONBody(w, http.StatusOK,
			`{"settings":{"max_upload_mb":10},"definitions":[],"variants":[]}`)
	})

	invalid := adminMediaRequest(t, app, http.MethodPost, "/api/admin/media/upload-capability", `{}`)
	if invalid.Code != http.StatusBadRequest || invalid.Header().Get("Retry-After") != "" {
		t.Fatalf("invalid status=%d headers=%v body=%s", invalid.Code, invalid.Header(), invalid.Body.String())
	}
	if calls := upstream.take(); len(calls) != 0 {
		t.Fatalf("invalid request reached media service: %+v", calls)
	}

	valid := adminMediaRequest(t, app, http.MethodPost, "/api/admin/media/upload-capability", `{"visibility":"public"}`)
	if valid.Code != http.StatusOK || valid.Header().Get("Retry-After") != "" {
		t.Fatalf("valid status=%d headers=%v body=%s", valid.Code, valid.Header(), valid.Body.String())
	}
	if calls := upstream.take(); len(calls) != 1 {
		t.Fatalf("valid calls = %+v", calls)
	}

	limited := adminMediaRequest(t, app, http.MethodPost, "/api/admin/media/upload-capability", `{"visibility":"public"}`)
	if limited.Code != http.StatusTooManyRequests ||
		decodeBody(t, limited)["error"] != "rate_limited" ||
		limited.Header().Get("Retry-After") == "" {
		t.Fatalf("limited status=%d headers=%v body=%s", limited.Code, limited.Header(), limited.Body.String())
	}
	for _, header := range []string{"RateLimit-Limit", "RateLimit-Remaining", "RateLimit-Reset", "RateLimit"} {
		if limited.Header().Get(header) != "" {
			t.Fatalf("legacy rate-limit header %s = %q", header, limited.Header().Get(header))
		}
	}
}

func TestUploadCapabilityLimiterFailsClosedWhenStoreUnavailable(t *testing.T) {
	app, upstream := newMediaTimeoutApp(t, config.Config{
		MediaUploadCapabilitiesPerUser: 1,
		MediaUploadWindowMillis:        60000,
	}, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
		if call.Method != http.MethodGet || call.Path != "/media/api/v1/settings" {
			t.Fatalf("unexpected upstream call %+v", call)
		}
		writeJSONBody(w, http.StatusOK,
			`{"settings":{"max_upload_mb":10},"definitions":[],"variants":[]}`)
	})
	if _, err := app.Store.DB().ExecContext(context.Background(), `DROP TABLE rate_limit_buckets`); err != nil {
		t.Fatalf("drop limiter table: %v", err)
	}
	rec := adminMediaRequest(t, app, http.MethodPost, "/api/admin/media/upload-capability", `{"visibility":"public"}`)
	if rec.Code != http.StatusServiceUnavailable ||
		decodeBody(t, rec)["error"] != "upload_capability_failed" ||
		rec.Header().Get("Retry-After") != "" {
		t.Fatalf("limiter unavailable status=%d headers=%v body=%s", rec.Code, rec.Header(), rec.Body.String())
	}
	if calls := upstream.take(); len(calls) != 1 {
		t.Fatalf("limiter unavailable upstream calls = %+v, want settings only", calls)
	}
}

func TestFinalizeTagValidationAndForwarding(t *testing.T) {
	namespace := "web-starter-app"
	assetID := strings.Repeat("a", 64)
	tagIDs := validTagIDs(2)
	libraryKey := "library:" + assetID

	t.Run("local tagIds validation returns distinct codes before media writes", func(t *testing.T) {
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			t.Fatalf("invalid finalize reached upstream: %+v", call)
		})
		cases := []struct {
			body string
			code string
		}{
			{`{"assetId":"` + assetID + `","target":"library","visibility":"public","tagIds":null}`, "invalid_tags"},
			{`{"assetId":"` + assetID + `","target":"library","visibility":"public","tagIds":"bad"}`, "invalid_tags"},
			{`{"assetId":"` + assetID + `","target":"library","visibility":"public","tagIds":[1]}`, "invalid_tags"},
			{`{"assetId":"` + assetID + `","target":"library","visibility":"public","tagIds":[null]}`, "invalid_tags"},
			{`{"assetId":"` + assetID + `","target":"library","visibility":"public","tagIds":["bad"]}`, "invalid_tag_id"},
			{mustJSONString(t, map[string]any{
				"assetId": assetID, "target": "library", "visibility": "public", "tagIds": validTagIDs(33),
			}), "too_many_tags"},
		}
		for _, tc := range cases {
			rec := postMediaJSON(t, server, "/api/admin/media/finalize", tc.body)
			if rec.Code != http.StatusBadRequest || decodeBody(t, rec)["error"] != tc.code {
				t.Fatalf("body %s = %d %s", tc.body, rec.Code, rec.Body.String())
			}
		}
		if len(upstream.all()) != 0 {
			t.Fatalf("calls = %+v", upstream.all())
		}
	})

	t.Run("library finalize forwards tagIds and absent means empty", func(t *testing.T) {
		for _, tc := range []struct {
			name       string
			tagsField  string
			wantTagIDs []string
		}{
			{"present", mustJSONString(t, tagIDs), tagIDs},
			{"absent", "", []string{}},
		} {
			server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
				switch {
				case call.Method == http.MethodGet && call.Path == "/media/api/v1/media/"+assetID:
					writeJSONBody(w, http.StatusOK, mediaAssetJSON(assetID, "image", "public", false))
				case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
					writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
				case call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
					writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, libraryKey, assetID, "image", "public", tc.wantTagIDs))
				default:
					t.Fatalf("unexpected call %+v", call)
				}
			})
			body := `{"assetId":"` + assetID + `","target":"library","visibility":"public"`
			if tc.tagsField != "" {
				body += `,"tagIds":` + tc.tagsField
			}
			body += `}`
			rec := postMediaJSON(t, server, "/api/admin/media/finalize", body)
			if rec.Code != http.StatusOK || decodeBody(t, rec)["success"] != true {
				t.Fatalf("%s status = %d %s", tc.name, rec.Code, rec.Body.String())
			}
			calls := upstream.take()
			if len(calls) != 3 {
				t.Fatalf("%s calls = %+v", tc.name, calls)
			}
			var forwarded map[string]any
			if err := json.Unmarshal([]byte(calls[2].Body), &forwarded); err != nil {
				t.Fatal(err)
			}
			if forwarded["assetId"] != assetID {
				t.Fatalf("%s assetId = %#v", tc.name, forwarded["assetId"])
			}
			ids, ok := forwarded["tagIds"].([]any)
			if !ok || len(ids) != len(tc.wantTagIDs) {
				t.Fatalf("%s forwarded body = %#v", tc.name, forwarded)
			}
			for i, want := range tc.wantTagIDs {
				if ids[i] != want {
					t.Fatalf("%s tagIds = %#v", tc.name, ids)
				}
			}
			if _, exists := forwarded["tags"]; exists {
				t.Fatalf("%s unexpected tags field: %#v", tc.name, forwarded)
			}
			if _, exists := forwarded["tagNames"]; exists {
				t.Fatalf("%s unexpected tagNames field: %#v", tc.name, forwarded)
			}
		}
	})

	t.Run("library finalize idempotence requires exact tags", func(t *testing.T) {
		for _, tc := range []struct {
			name       string
			existing   []string
			wantStatus int
			wantCalls  int
		}{
			{"matching tags", tagIDs, http.StatusOK, 2},
			{"mismatched tags", []string{tagIDs[0]}, http.StatusConflict, 2},
		} {
			server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
				switch {
				case call.Method == http.MethodGet && call.Path == "/media/api/v1/media/"+assetID:
					writeJSONBody(w, http.StatusOK, mediaAssetJSON(assetID, "image", "public", true))
				case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
					writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, libraryKey, assetID, "image", "public", tc.existing))
				default:
					t.Fatalf("%s unexpected call %+v", tc.name, call)
				}
			})
			body := mustJSONString(t, map[string]any{
				"assetId": assetID, "target": "library", "visibility": "public", "tagIds": tagIDs,
			})
			rec := postMediaJSON(t, server, "/api/admin/media/finalize", body)
			if rec.Code != tc.wantStatus {
				t.Fatalf("%s status = %d %s", tc.name, rec.Code, rec.Body.String())
			}
			if tc.wantStatus == http.StatusConflict && decodeBody(t, rec)["error"] != "asset_already_referenced" {
				t.Fatalf("%s conflict = %s", tc.name, rec.Body.String())
			}
			if calls := upstream.take(); len(calls) != tc.wantCalls {
				t.Fatalf("%s calls = %+v", tc.name, calls)
			}
		}
	})

	t.Run("picker finalize tags library and clears target", func(t *testing.T) {
		targetKey := homeBackgroundKey
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			switch {
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/media/"+assetID:
				writeJSONBody(w, http.StatusOK, mediaAssetJSON(assetID, "image", "public", false))
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
				writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+targetKey:
				writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
			case call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, libraryKey, assetID, "image", "public", tagIDs))
			case call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+targetKey:
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, targetKey, assetID, "image", "public", []string{}))
			default:
				t.Fatalf("unexpected call %+v", call)
			}
		})
		body := mustJSONString(t, map[string]any{
			"assetId": assetID, "target": "home", "tagIds": tagIDs,
		})
		rec := postMediaJSON(t, server, "/api/admin/media/finalize", body)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d %s", rec.Code, rec.Body.String())
		}
		calls := upstream.take()
		putCalls := []mediaTestCall{}
		for _, call := range calls {
			if call.Method == http.MethodPut {
				putCalls = append(putCalls, call)
			}
		}
		if len(putCalls) != 2 {
			t.Fatalf("put calls = %+v", putCalls)
		}
		var libraryBody, targetBody map[string]any
		if err := json.Unmarshal([]byte(putCalls[0].Body), &libraryBody); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal([]byte(putCalls[1].Body), &targetBody); err != nil {
			t.Fatal(err)
		}
		libraryIDs, ok := libraryBody["tagIds"].([]any)
		if !ok || len(libraryIDs) != 2 || libraryIDs[0] != tagIDs[0] || libraryIDs[1] != tagIDs[1] {
			t.Fatalf("library body = %#v", libraryBody)
		}
		targetIDs, ok := targetBody["tagIds"].([]any)
		if !ok || len(targetIDs) != 0 {
			t.Fatalf("target body = %#v", targetBody)
		}
	})

	t.Run("picker idempotence requires exact library tags", func(t *testing.T) {
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			switch {
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/media/"+assetID:
				writeJSONBody(w, http.StatusOK, mediaAssetJSON(assetID, "image", "public", true))
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, libraryKey, assetID, "image", "public", tagIDs))
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+homeBackgroundKey:
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, homeBackgroundKey, assetID, "image", "public", []string{}))
			default:
				t.Fatalf("unexpected call %+v", call)
			}
		})
		body := mustJSONString(t, map[string]any{
			"assetId": assetID, "target": "home", "tagIds": tagIDs,
		})
		rec := postMediaJSON(t, server, "/api/admin/media/finalize", body)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d %s", rec.Code, rec.Body.String())
		}
		if calls := upstream.take(); len(calls) != 3 {
			t.Fatalf("calls = %+v", calls)
		}
	})

	t.Run("downstream tag errors map and clean up staged asset", func(t *testing.T) {
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			switch {
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/media/"+assetID:
				writeJSONBody(w, http.StatusOK, mediaAssetJSON(assetID, "image", "public", false))
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
				writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
			case call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
				writeJSONBody(w, http.StatusBadRequest, `{"error":"invalid_tag_id"}`)
			case call.Method == http.MethodDelete && call.Path == "/media/api/v1/media/"+assetID:
				writeJSONBody(w, http.StatusOK, `{}`)
			default:
				t.Fatalf("unexpected call %+v", call)
			}
		})
		body := mustJSONString(t, map[string]any{
			"assetId": assetID, "target": "library", "visibility": "public", "tagIds": []string{tagIDs[0]},
		})
		rec := postMediaJSON(t, server, "/api/admin/media/finalize", body)
		if rec.Code != http.StatusBadRequest || decodeBody(t, rec)["error"] != "invalid_tag_id" {
			t.Fatalf("error = %d %s", rec.Code, rec.Body.String())
		}
		calls := upstream.take()
		if len(calls) != 4 || calls[3].Method != http.MethodDelete {
			t.Fatalf("calls = %+v", calls)
		}
	})
}

func TestFinalizeFirstLibraryWriteNetworkFailureReadback(t *testing.T) {
	namespace := "web-starter-app"
	assetID := strings.Repeat("a", 64)
	tagID := strings.Repeat("b", 64)
	libraryKey := "library:" + assetID
	targetKey := homeBackgroundKey

	newHandler := func(t *testing.T, readback func(w http.ResponseWriter)) mediaTestHandler {
		return func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			switch {
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/media/"+assetID:
				writeJSONBody(w, http.StatusOK, mediaAssetJSON(assetID, "image", "public", false))
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
				readback(w)
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+targetKey:
				writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
			case call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
				abortConnection(w)
			case call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+targetKey:
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, targetKey, assetID, "image", "public", []string{}))
			case call.Method == http.MethodDelete && call.Path == "/media/api/v1/media/"+assetID:
				writeJSONBody(w, http.StatusOK, `{}`)
			default:
				t.Fatalf("unexpected call %+v", call)
			}
		}
	}
	pickerBody := mustJSONString(t, map[string]any{
		"assetId": assetID, "target": "home", "tagIds": []string{tagID},
	})
	libraryBody := mustJSONString(t, map[string]any{
		"assetId": assetID, "target": "library", "visibility": "public", "tagIds": []string{tagID},
	})

	t.Run("picker committed library write continues to target", func(t *testing.T) {
		getLibraryCalls := 0
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
			if call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey {
				getLibraryCalls++
				if getLibraryCalls == 1 {
					writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
					return
				}
			}
			newHandler(t, func(w http.ResponseWriter) {
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, libraryKey, assetID, "image", "public", []string{tagID}))
			})(call, w, r)
		})
		rec := postMediaJSON(t, server, "/api/admin/media/finalize", pickerBody)
		if rec.Code != http.StatusOK || decodeBody(t, rec)["key"] != targetKey {
			t.Fatalf("status = %d %s", rec.Code, rec.Body.String())
		}
		calls := upstream.take()
		putTargets := 0
		readbacks := 0
		for i, call := range calls {
			if call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey {
				if i+1 >= len(calls) || calls[i+1].Method != http.MethodGet || calls[i+1].Path != "/media/api/v1/refs/"+namespace+"/"+libraryKey {
					t.Fatalf("missing library readback after timed-out put: %+v", calls)
				}
				readbacks++
			}
			if call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+targetKey {
				putTargets++
			}
		}
		if readbacks != 1 || putTargets != 1 {
			t.Fatalf("readbacks=%d targetPuts=%d calls=%+v", readbacks, putTargets, calls)
		}
	})

	t.Run("picker confirmed absent cleans up and returns timeout", func(t *testing.T) {
		getLibraryCalls := 0
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
			if call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey {
				getLibraryCalls++
				if getLibraryCalls == 1 {
					writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
					return
				}
			}
			newHandler(t, func(w http.ResponseWriter) {
				writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
			})(call, w, r)
		})
		rec := postMediaJSON(t, server, "/api/admin/media/finalize", pickerBody)
		if rec.Code != http.StatusGatewayTimeout || decodeBody(t, rec)["error"] != "finalize_timeout" {
			t.Fatalf("status = %d %s", rec.Code, rec.Body.String())
		}
		calls := upstream.take()
		deletes, targetPuts := 0, 0
		for _, call := range calls {
			if call.Method == http.MethodDelete && call.Path == "/media/api/v1/media/"+assetID {
				deletes++
			}
			if call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+targetKey {
				targetPuts++
			}
		}
		if deletes != 1 || targetPuts != 0 {
			t.Fatalf("deletes=%d targetPuts=%d calls=%+v", deletes, targetPuts, calls)
		}
	})

	t.Run("picker uncertain readback returns timeout without delete", func(t *testing.T) {
		getLibraryCalls := 0
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
			if call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey {
				getLibraryCalls++
				if getLibraryCalls == 1 {
					writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
					return
				}
			}
			newHandler(t, func(w http.ResponseWriter) {
				abortConnection(w)
			})(call, w, r)
		})
		rec := postMediaJSON(t, server, "/api/admin/media/finalize", pickerBody)
		if rec.Code != http.StatusGatewayTimeout || decodeBody(t, rec)["error"] != "finalize_timeout" {
			t.Fatalf("status = %d %s", rec.Code, rec.Body.String())
		}
		calls := upstream.take()
		for _, call := range calls {
			if call.Method == http.MethodDelete || (call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+targetKey) {
				t.Fatalf("uncertain readback caused cleanup or target write: %+v", calls)
			}
		}
	})

	t.Run("library committed write returns success on readback", func(t *testing.T) {
		getLibraryCalls := 0
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
			if call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey {
				getLibraryCalls++
				if getLibraryCalls == 1 {
					writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
					return
				}
			}
			newHandler(t, func(w http.ResponseWriter) {
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, libraryKey, assetID, "image", "public", []string{tagID}))
			})(call, w, r)
		})
		rec := postMediaJSON(t, server, "/api/admin/media/finalize", libraryBody)
		if rec.Code != http.StatusOK || decodeBody(t, rec)["key"] != libraryKey {
			t.Fatalf("status = %d %s", rec.Code, rec.Body.String())
		}
		for _, call := range upstream.take() {
			if call.Method == http.MethodDelete {
				t.Fatalf("committed library write deleted asset: %+v", call)
			}
		}
	})

	t.Run("library confirmed absent cleans up and returns timeout", func(t *testing.T) {
		getLibraryCalls := 0
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
			if call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey {
				getLibraryCalls++
				if getLibraryCalls == 1 {
					writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
					return
				}
			}
			newHandler(t, func(w http.ResponseWriter) {
				writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
			})(call, w, r)
		})
		rec := postMediaJSON(t, server, "/api/admin/media/finalize", libraryBody)
		if rec.Code != http.StatusGatewayTimeout || decodeBody(t, rec)["error"] != "finalize_timeout" {
			t.Fatalf("status = %d %s", rec.Code, rec.Body.String())
		}
		deletes := 0
		for _, call := range upstream.take() {
			if call.Method == http.MethodDelete && call.Path == "/media/api/v1/media/"+assetID {
				deletes++
			}
		}
		if deletes != 1 {
			t.Fatalf("deletes = %d", deletes)
		}
	})

	t.Run("library uncertain readback returns timeout without delete", func(t *testing.T) {
		getLibraryCalls := 0
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
			if call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey {
				getLibraryCalls++
				if getLibraryCalls == 1 {
					writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
					return
				}
			}
			newHandler(t, func(w http.ResponseWriter) {
				abortConnection(w)
			})(call, w, r)
		})
		rec := postMediaJSON(t, server, "/api/admin/media/finalize", libraryBody)
		if rec.Code != http.StatusGatewayTimeout || decodeBody(t, rec)["error"] != "finalize_timeout" {
			t.Fatalf("status = %d %s", rec.Code, rec.Body.String())
		}
		for _, call := range upstream.take() {
			if call.Method == http.MethodDelete {
				t.Fatalf("uncertain readback deleted asset: %+v", call)
			}
		}
	})
}

func TestPickerReconcileTagPresenceAndMatching(t *testing.T) {
	namespace := "web-starter-app"
	assetID := strings.Repeat("a", 64)
	tagID := strings.Repeat("b", 64)
	libraryKey := "library:" + assetID
	targetKey := homeBackgroundKey

	t.Run("rejects invalid tagIds locally", func(t *testing.T) {
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			t.Fatalf("invalid reconcile reached upstream: %+v", call)
		})
		invalid := []string{
			`{"assetId":"` + assetID + `","target":"home","tagIds":null}`,
			`{"assetId":"` + assetID + `","target":"home","tagIds":"bad"}`,
			`{"assetId":"` + assetID + `","target":"home","tagIds":[1]}`,
			`{"assetId":"` + assetID + `","target":"home","tagIds":[null]}`,
			`{"assetId":"` + assetID + `","target":"home","tagIds":["bad"]}`,
			mustJSONString(t, map[string]any{
				"assetId": assetID, "target": "home", "tagIds": validTagIDs(33),
			}),
		}
		for _, body := range invalid {
			rec := postMediaJSON(t, server, "/api/admin/media/picker/reconcile", body)
			if rec.Code != http.StatusBadRequest || decodeBody(t, rec)["error"] != "The tag selection is invalid." {
				t.Fatalf("body %s = %d %s", body, rec.Code, rec.Body.String())
			}
		}
		if len(upstream.all()) != 0 {
			t.Fatalf("calls = %+v", upstream.all())
		}
	})

	runReconcile := func(t *testing.T, body string, libraryTags []string, wantStatus int, wantCalls int) {
		t.Helper()
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			switch {
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+targetKey:
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, targetKey, assetID, "image", "public", []string{}))
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, libraryKey, assetID, "image", "public", libraryTags))
			default:
				t.Fatalf("unexpected call %+v", call)
			}
		})
		rec := postMediaJSON(t, server, "/api/admin/media/picker/reconcile", body)
		if rec.Code != wantStatus {
			t.Fatalf("status = %d want %d body=%s", rec.Code, wantStatus, rec.Body.String())
		}
		if calls := upstream.take(); len(calls) != wantCalls {
			t.Fatalf("calls = %+v", calls)
		}
	}

	t.Run("absent tagIds means empty set", func(t *testing.T) {
		runReconcile(t, `{"assetId":"`+assetID+`","target":"home"}`, []string{}, http.StatusOK, 2)
		runReconcile(t, `{"assetId":"`+assetID+`","target":"home"}`, []string{tagID}, http.StatusConflict, 2)
	})

	t.Run("present tagIds matches exact library tags", func(t *testing.T) {
		body := `{"assetId":"` + assetID + `","target":"home","tagIds":["` + tagID + `"]}`
		runReconcile(t, body, []string{tagID}, http.StatusOK, 2)
		runReconcile(t, body, []string{}, http.StatusConflict, 2)
	})
}

func mediaReferenceListJSON(items []string, total, limit, offset int) string {
	return fmt.Sprintf(`{"items":[%s],"total":%d,"limit":%d,"offset":%d}`,
		strings.Join(items, ","), total, limit, offset)
}

func TestAdminMediaPickerBrowseVisibility(t *testing.T) {
	namespace := "web-starter-app"
	publicID := strings.Repeat("1", 64)
	privateID := strings.Repeat("2", 64)
	tagID := strings.Repeat("3", 64)
	publicRef := mediaReferenceJSON(namespace, "library:"+publicID, publicID, "image", "public", []string{})
	privateRef := mediaReferenceJSON(namespace, "library:"+privateID, privateID, "video", "private", []string{})
	tagJSON := mustJSONString(t, map[string]any{
		"id": tagID, "namespace": namespace, "name": "Hero",
		"referenceCount": 0, "createdAt": "", "updatedAt": "",
	})

	browseHandler := func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
		switch call.Method {
		case http.MethodGet:
			if call.Path == "/media/api/v1/tags/"+tagID {
				writeJSONBody(w, http.StatusOK, tagJSON)
				return
			}
			if call.Path != "/media/api/v1/refs" {
				t.Fatalf("unexpected call %+v", call)
			}
			query := r.URL.Query()
			visibility := query.Get("visibility")
			items := []string{publicRef, privateRef}
			total := 2
			if visibility == "public" {
				items = []string{publicRef}
				total = 1
			} else if visibility == "private" {
				items = []string{privateRef}
				total = 1
			}
			limit, offset := 12, 0
			if raw := query.Get("limit"); raw != "" {
				if parsed, err := strconv.Atoi(raw); err == nil {
					limit = parsed
				}
			}
			if raw := query.Get("offset"); raw != "" {
				if parsed, err := strconv.Atoi(raw); err == nil {
					offset = parsed
				}
			}
			writeJSONBody(w, http.StatusOK, mediaReferenceListJSON(items, total, limit, offset))
			return
		default:
			t.Fatalf("unexpected call %+v", call)
		}
	}

	t.Run("valid visibility parsing and upstream query", func(t *testing.T) {
		cases := []struct {
			name             string
			path             string
			wantUpstreamVis  string
			wantPublicItems  int
			wantPrivateItems int
		}{
			{"admin absent defaults all", "/api/admin/media/picker?target=admin", "", 1, 1},
			{"admin all", "/api/admin/media/picker?target=admin&visibility=all", "", 1, 1},
			{"admin public", "/api/admin/media/picker?target=admin&visibility=public", "public", 1, 0},
			{"admin private", "/api/admin/media/picker?target=admin&visibility=private", "private", 0, 1},
			{"home absent defaults public", "/api/admin/media/picker?target=home", "public", 1, 0},
			{"home public", "/api/admin/media/picker?target=home&visibility=public", "public", 1, 0},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				server, upstream := newMediaTestServer(t, browseHandler)
				rec := adminMediaRequest(t, server, http.MethodGet, tc.path, "")
				if rec.Code != http.StatusOK {
					t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
				}
				var payload struct {
					Data struct {
						Items []struct {
							Visibility string `json:"visibility"`
						} `json:"items"`
						Total int `json:"total"`
					} `json:"data"`
				}
				if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
					t.Fatal(err)
				}
				publicItems, privateItems := 0, 0
				for _, item := range payload.Data.Items {
					switch item.Visibility {
					case "public":
						publicItems++
					case "private":
						privateItems++
					}
				}
				if publicItems != tc.wantPublicItems || privateItems != tc.wantPrivateItems {
					t.Fatalf("items public=%d private=%d body=%s", publicItems, privateItems, rec.Body.String())
				}
				if payload.Data.Total != tc.wantPublicItems+tc.wantPrivateItems {
					t.Fatalf("total = %d", payload.Data.Total)
				}
				calls := upstream.take()
				if len(calls) != 1 {
					t.Fatalf("calls = %+v", calls)
				}
				query, err := url.ParseQuery(calls[0].RawQuery)
				if err != nil {
					t.Fatal(err)
				}
				if tc.wantUpstreamVis == "" {
					if _, present := query["visibility"]; present {
						t.Fatalf("unexpected upstream visibility query %q", calls[0].RawQuery)
					}
				} else if got := query.Get("visibility"); got != tc.wantUpstreamVis {
					t.Fatalf("upstream visibility = %q want %q (%q)", got, tc.wantUpstreamVis, calls[0].RawQuery)
				}
			})
		}
	})

	t.Run("filters forward unchanged with all visibility omitted", func(t *testing.T) {
		server, upstream := newMediaTestServer(t, browseHandler)
		path := "/api/admin/media/picker?target=admin&visibility=all&q=hero&tag=" + tagID +
			"&kinds=image&kinds=video&limit=5&offset=10"
		rec := adminMediaRequest(t, server, http.MethodGet, path, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		calls := upstream.take()
		if len(calls) != 2 || calls[0].Path != "/media/api/v1/tags/"+tagID || calls[1].Path != "/media/api/v1/refs" {
			t.Fatalf("calls = %+v", calls)
		}
		query, err := url.ParseQuery(calls[1].RawQuery)
		if err != nil {
			t.Fatal(err)
		}
		if _, present := query["visibility"]; present {
			t.Fatalf("visibility should be omitted: %q", calls[1].RawQuery)
		}
		if query.Get("q") != "hero" || query.Get("tag") != tagID || query.Get("limit") != "5" || query.Get("offset") != "10" {
			t.Fatalf("forwarded query = %v", query)
		}
		if kinds := query["kind"]; len(kinds) != 2 || kinds[0] != "image" || kinds[1] != "video" {
			t.Fatalf("forwarded kinds = %v", kinds)
		}
	})

	t.Run("invalid visibility fails before tag or upstream calls", func(t *testing.T) {
		cases := []string{
			"/api/admin/media/picker?target=admin&visibility=",
			"/api/admin/media/picker?target=admin&visibility=all&visibility=private",
			"/api/admin/media/picker?target=admin&visibility=PRIVATE",
			"/api/admin/media/picker?target=admin&visibility=hidden",
			"/api/admin/media/picker?target=home&visibility=private",
			"/api/admin/media/picker?target=home&visibility=all",
			"/api/admin/media/picker?target=home&visibility=public&visibility=public",
			"/api/admin/media/picker?target=admin&visibility=hidden&tag=" + tagID,
		}
		for _, path := range cases {
			t.Run(path, func(t *testing.T) {
				server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
					t.Fatalf("invalid visibility reached upstream: %+v", call)
				})
				rec := adminMediaRequest(t, server, http.MethodGet, path, "")
				if rec.Code != http.StatusBadRequest || decodeBody(t, rec)["error"] != "Invalid media visibility." {
					t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
				}
				if calls := upstream.take(); len(calls) != 0 {
					t.Fatalf("calls = %+v", calls)
				}
			})
		}
	})
}

func TestListLibraryPageAllVisibilityGuard(t *testing.T) {
	namespace := "web-starter-app"
	publicID := strings.Repeat("1", 64)
	privateID := strings.Repeat("2", 64)
	invalidID := strings.Repeat("3", 64)
	items := []string{
		mediaReferenceJSON(namespace, "library:"+publicID, publicID, "image", "public", []string{}),
		mediaReferenceJSON(namespace, "library:"+invalidID, invalidID, "image", "hidden", []string{}),
		mediaReferenceJSON(namespace, "library:"+privateID, privateID, "video", "private", []string{}),
	}
	server, _ := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
		if call.Method == http.MethodGet && call.Path == "/media/api/v1/refs" {
			writeJSONBody(w, http.StatusOK, mediaReferenceListJSON(items, 3, 12, 0))
			return
		}
		t.Fatalf("unexpected call %+v", call)
	})
	rec := adminMediaRequest(t, server, http.MethodGet, "/api/admin/media/picker?target=admin", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Data struct {
			Items []struct {
				AssetID    string `json:"assetId"`
				Visibility string `json:"visibility"`
			} `json:"items"`
			Total int `json:"total"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload.Data.Items) != 2 || payload.Data.Total != 3 {
		t.Fatalf("items=%+v total=%d", payload.Data.Items, payload.Data.Total)
	}
	if payload.Data.Items[0].AssetID != publicID || payload.Data.Items[1].AssetID != privateID {
		t.Fatalf("order = %+v", payload.Data.Items)
	}
}

func TestAdminMediaPickerSelectVisibilityMatrix(t *testing.T) {
	namespace := "web-starter-app"
	assetID := strings.Repeat("a", 64)
	otherID := strings.Repeat("b", 64)
	libraryKey := "library:" + assetID

	cases := []struct {
		name          string
		target        string
		assetKind     string
		assetVis      string
		refExists     bool
		refKind       string
		refVis        string
		refAssetID    string
		wantStatus    int
		wantTargetPut string
	}{
		{"admin public allow", "admin", "image", "public", true, "image", "public", assetID, http.StatusOK, adminBackgroundKey},
		{"admin private allow", "admin", "video", "private", true, "video", "private", assetID, http.StatusOK, adminBackgroundKey},
		{"home public allow", "home", "image", "public", true, "image", "public", assetID, http.StatusOK, homeBackgroundKey},
		{"home private reject", "home", "image", "private", true, "image", "private", assetID, http.StatusBadRequest, ""},
		{"audio reject", "admin", "audio", "public", true, "audio", "public", assetID, http.StatusBadRequest, ""},
		{"missing library ref", "admin", "image", "public", false, "image", "public", assetID, http.StatusBadRequest, ""},
		{"mismatched library asset", "admin", "image", "public", true, "image", "public", otherID, http.StatusBadRequest, ""},
		{"asset library visibility mismatch", "admin", "image", "public", true, "image", "private", assetID, http.StatusBadRequest, ""},
		{"asset library kind mismatch", "admin", "image", "public", true, "video", "public", assetID, http.StatusBadRequest, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
				switch {
				case call.Method == http.MethodGet && call.Path == "/media/api/v1/media/"+assetID:
					writeJSONBody(w, http.StatusOK, mediaAssetJSON(assetID, tc.assetKind, tc.assetVis, true))
				case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
					if !tc.refExists {
						writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
						return
					}
					writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, libraryKey, tc.refAssetID, tc.refKind, tc.refVis, []string{}))
				case call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+tc.wantTargetPut:
					if tc.wantTargetPut == "" {
						t.Fatalf("rejected selection wrote target: %+v", call)
					}
					writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, tc.wantTargetPut, assetID, tc.assetKind, tc.assetVis, []string{}))
				default:
					t.Fatalf("unexpected call %+v", call)
				}
			})
			body := mustJSONString(t, map[string]any{"target": tc.target, "assetId": assetID})
			rec := postMediaJSON(t, server, "/api/admin/media/picker/select", body)
			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d want %d body=%s", rec.Code, tc.wantStatus, rec.Body.String())
			}
			puts := 0
			for _, call := range upstream.take() {
				if call.Method == http.MethodPut {
					puts++
					if call.Path != "/media/api/v1/refs/"+namespace+"/"+tc.wantTargetPut {
						t.Fatalf("target put path = %s", call.Path)
					}
					if strings.Contains(call.Body, "visibility") {
						t.Fatalf("selection attempted visibility mutation: %s", call.Body)
					}
				}
			}
			wantPuts := 0
			if tc.wantStatus == http.StatusOK {
				wantPuts = 1
			}
			if puts != wantPuts {
				t.Fatalf("puts = %d want %d", puts, wantPuts)
			}
		})
	}
}

func TestAdminMediaPickerReconcileVisibilityMatrix(t *testing.T) {
	namespace := "web-starter-app"
	assetID := strings.Repeat("a", 64)
	otherID := strings.Repeat("b", 64)
	libraryKey := "library:" + assetID

	cases := []struct {
		name          string
		target        string
		targetAssetID string
		targetKind    string
		targetVis     string
		libraryKind   string
		libraryVis    string
		libraryTags   []string
		wantStatus    int
	}{
		{"admin private", "admin", assetID, "image", "private", "image", "private", []string{}, http.StatusOK},
		{"admin public conflict", "admin", assetID, "image", "public", "image", "public", []string{}, http.StatusConflict},
		{"home public", "home", assetID, "image", "public", "image", "public", []string{}, http.StatusOK},
		{"home private conflict", "home", assetID, "image", "private", "image", "private", []string{}, http.StatusConflict},
		{"asset mismatch conflict", "admin", otherID, "image", "private", "image", "private", []string{}, http.StatusConflict},
		{"kind mismatch conflict", "admin", assetID, "image", "private", "video", "private", []string{}, http.StatusConflict},
		{"visibility mismatch conflict", "admin", assetID, "image", "private", "image", "public", []string{}, http.StatusConflict},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			targetKey := pickerTargetKey(tc.target)
			if targetKey == "" {
				t.Fatal("missing target key")
			}
			server, _ := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
				switch {
				case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+targetKey:
					writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, targetKey, tc.targetAssetID, tc.targetKind, tc.targetVis, []string{}))
				case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
					writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, libraryKey, assetID, tc.libraryKind, tc.libraryVis, tc.libraryTags))
				default:
					t.Fatalf("unexpected call %+v", call)
				}
			})
			body := mustJSONString(t, map[string]any{"target": tc.target, "assetId": assetID})
			rec := postMediaJSON(t, server, "/api/admin/media/picker/reconcile", body)
			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d want %d body=%s", rec.Code, tc.wantStatus, rec.Body.String())
			}
		})
	}

	t.Run("tag mismatch conflicts", func(t *testing.T) {
		tagID := strings.Repeat("c", 64)
		server, _ := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			switch {
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+adminBackgroundKey:
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, adminBackgroundKey, assetID, "image", "private", []string{}))
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, libraryKey, assetID, "image", "private", []string{}))
			default:
				t.Fatalf("unexpected call %+v", call)
			}
		})
		body := mustJSONString(t, map[string]any{"target": "admin", "assetId": assetID, "tagIds": []string{tagID}})
		rec := postMediaJSON(t, server, "/api/admin/media/picker/reconcile", body)
		if rec.Code != http.StatusConflict {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
	})
}

func TestPickerUploadAndFinalizeVisibilityPolicy(t *testing.T) {
	namespace := "web-starter-app"
	assetID := strings.Repeat("a", 64)
	libraryKey := "library:" + assetID

	t.Run("upload visibility stays target-owned", func(t *testing.T) {
		for _, tc := range []struct {
			target string
			want   string
		}{{"home", "public"}, {"admin", "private"}} {
			var gotVisibility string
			protocol := uploadProtocolTestHandler(assetID, 4)
			server, _ := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
				if call.Method == http.MethodPost && call.Path == "/media/uploads" {
					var created struct {
						Visibility string `json:"visibility"`
					}
					if err := json.Unmarshal([]byte(call.Body), &created); err != nil {
						t.Fatalf("decode create body %q: %v", call.Body, err)
					}
					gotVisibility = created.Visibility
				}
				protocol(call, w, r)
			})
			req := httptest.NewRequest(http.MethodPost, "http://app.test/api/admin/media/upload?target="+tc.target+"&filename=x.png", bytes.NewBufferString("png"))
			req.Host = "app.test"
			req.Header.Set("Content-Type", "image/png")
			req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: "admin-token"})
			rec := httptest.NewRecorder()
			server.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("%s status = %d body=%s", tc.target, rec.Code, rec.Body.String())
			}
			if gotVisibility != tc.want {
				t.Fatalf("%s visibility = %q want %q", tc.target, gotVisibility, tc.want)
			}
		}
	})

	t.Run("admin private picker finalize succeeds", func(t *testing.T) {
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			switch {
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/media/"+assetID:
				writeJSONBody(w, http.StatusOK, mediaAssetJSON(assetID, "image", "private", false))
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
				writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
			case call.Method == http.MethodGet && call.Path == "/media/api/v1/refs/"+namespace+"/"+adminBackgroundKey:
				writeJSONBody(w, http.StatusNotFound, `{"error":"reference_not_found"}`)
			case call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+libraryKey:
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, libraryKey, assetID, "image", "private", []string{}))
			case call.Method == http.MethodPut && call.Path == "/media/api/v1/refs/"+namespace+"/"+adminBackgroundKey:
				writeJSONBody(w, http.StatusOK, mediaReferenceJSON(namespace, adminBackgroundKey, assetID, "image", "private", []string{}))
			default:
				t.Fatalf("unexpected call %+v", call)
			}
		})
		body := mustJSONString(t, map[string]any{"assetId": assetID, "target": "admin", "tagIds": []string{}})
		rec := postMediaJSON(t, server, "/api/admin/media/finalize", body)
		if rec.Code != http.StatusOK || decodeBody(t, rec)["success"] != true {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		puts := 0
		for _, call := range upstream.take() {
			if call.Method == http.MethodPut {
				puts++
			}
		}
		if puts != 2 {
			t.Fatalf("puts = %d", puts)
		}
	})

	t.Run("admin public staged asset finalize rejects", func(t *testing.T) {
		server, upstream := newMediaTestServer(t, func(call mediaTestCall, w http.ResponseWriter, _ *http.Request) {
			if call.Method == http.MethodGet && call.Path == "/media/api/v1/media/"+assetID {
				writeJSONBody(w, http.StatusOK, mediaAssetJSON(assetID, "image", "public", false))
				return
			}
			t.Fatalf("unexpected call %+v", call)
		})
		body := mustJSONString(t, map[string]any{"assetId": assetID, "target": "admin", "tagIds": []string{}})
		rec := postMediaJSON(t, server, "/api/admin/media/finalize", body)
		if rec.Code != http.StatusUnprocessableEntity || decodeBody(t, rec)["error"] != "invalid_asset" {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		if calls := upstream.take(); len(calls) != 1 {
			t.Fatalf("calls = %+v", calls)
		}
	})
}

func mustJSONString(t *testing.T, value any) string {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}
