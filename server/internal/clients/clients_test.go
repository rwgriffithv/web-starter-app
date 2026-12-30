package clients

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

type recordedRequest struct {
	Method      string
	Path        string
	Query       string
	ContentType string
	Auth        string
	ClientIP    string
	Cache       string
	Body        string
}

func jsonResponse(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}

func TestHTTPClientDoRequestOptionsAndResponseErrors(t *testing.T) {
	var mu sync.Mutex
	recorded := []recordedRequest{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		recorded = append(recorded, recordedRequest{
			Method: r.Method, Path: r.URL.Path, Query: r.URL.RawQuery,
			ContentType: r.Header.Get("Content-Type"), Auth: r.Header.Get("Authorization"),
			ClientIP: r.Header.Get("X-Client-IP"), Cache: r.Header.Get("Cache-Control"), Body: string(body),
		})
		mu.Unlock()
		switch r.URL.Path {
		case "/ok":
			jsonResponse(w, http.StatusOK, `{"ok":true}`)
		case "/raw":
			jsonResponse(w, http.StatusCreated, `{"created":true}`)
		case "/banned":
			jsonResponse(w, http.StatusForbidden, `{"error":"account_banned","bannedUntil":1700000000}`)
		case "/plain":
			http.Error(w, "boom", http.StatusInternalServerError)
		case "/limited":
			jsonResponse(w, http.StatusTooManyRequests, `{"error":"slow_down"}`)
		case "/slow":
			time.Sleep(80 * time.Millisecond)
			jsonResponse(w, http.StatusOK, `{}`)
		}
	}))
	defer server.Close()

	client := NewHTTPClient(server.URL)
	ctx := context.Background()

	data, status, err := client.Do(ctx, "auth", RequestOptions{
		Method: http.MethodPost, Path: "/ok?x=1", Body: map[string]any{"hello": "world"},
		Bearer: "service-token", ClientIP: "203.0.113.9", NoStore: true,
	})
	if err != nil || status != http.StatusOK || string(data) != `{"ok":true}` {
		t.Fatalf("Do success = %q status=%d err=%v", data, status, err)
	}
	req := recorded[0]
	if req.Method != http.MethodPost || req.Path != "/ok" || req.Query != "x=1" ||
		req.ContentType != "application/json" || req.Auth != "Bearer service-token" ||
		req.ClientIP != "203.0.113.9" || req.Cache != "no-store" ||
		!strings.Contains(req.Body, `"hello":"world"`) {
		t.Fatalf("recorded request = %+v", req)
	}

	data, status, err = client.Do(ctx, "media", RequestOptions{
		Method: http.MethodPut, Path: "/raw", RawBody: strings.NewReader("streamed"),
		ContentType: "application/octet-stream", Timeout: 2 * time.Second,
	})
	if err != nil || status != http.StatusCreated || string(data) != `{"created":true}` {
		t.Fatalf("Do raw = %q status=%d err=%v", data, status, err)
	}
	req = recorded[1]
	if req.ContentType != "application/octet-stream" || req.Body != "streamed" {
		t.Fatalf("raw request = %+v", req)
	}

	_, _, err = client.Do(ctx, "auth", RequestOptions{Method: http.MethodGet, Path: "/banned"})
	var se *ServiceError
	if !errors.As(err, &se) || se.Status != http.StatusForbidden || se.Code != "account_banned" ||
		se.BannedUntil == nil || *se.BannedUntil != 1700000000 || se.Error() != "account_banned" {
		t.Fatalf("banned error = %#v %v", se, err)
	}

	_, _, err = client.Do(ctx, "auth", RequestOptions{Method: http.MethodGet, Path: "/plain"})
	se = nil
	if !errors.As(err, &se) || se.Status != http.StatusInternalServerError || se.Code != "boom" || se.Error() != "boom" {
		t.Fatalf("plain error = %#v %v", se, err)
	}

	_, _, err = client.Do(ctx, "message", RequestOptions{Method: http.MethodGet, Path: "/limited"})
	se = nil
	if !errors.As(err, &se) || se.Status != http.StatusTooManyRequests || se.Code != "slow_down" || se.Message != "rate_limited" {
		t.Fatalf("limited error = %#v %v", se, err)
	}

	_, _, err = client.Do(ctx, "message", RequestOptions{Method: http.MethodGet, Path: "/slow", Timeout: 5 * time.Millisecond})
	se = nil
	if !errors.As(err, &se) || !se.TimedOut || se.Status != 0 || !strings.Contains(se.Message, "unavailable") {
		t.Fatalf("timeout error = %#v %v", se, err)
	}

	if _, _, err := client.Do(ctx, "auth", RequestOptions{Method: http.MethodGet, Path: "/ok", Body: func() {}}); err == nil {
		t.Fatal("unmarshalable body was accepted")
	}
}

func TestAuthClientGuardsAndCapabilityPurposeParsing(t *testing.T) {
	var mu sync.Mutex
	requests := []recordedRequest{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		requests = append(requests, recordedRequest{
			Method: r.Method, Path: r.URL.Path, Query: r.URL.RawQuery, Auth: r.Header.Get("Authorization"), Body: string(body),
		})
		mu.Unlock()
		switch r.URL.Path {
		case "/auth/api/v1/admin/clients/missing":
			jsonResponse(w, http.StatusNotFound, `{"error":"not_found"}`)
		case "/auth/api/v1/admin/clients/app":
			jsonResponse(w, http.StatusOK, `{"clientId":"app","name":"App","kind":"first_party","enabled":true,"audiences":["app"],"scopes":{}}`)
		case "/auth/api/v1/admin/capability-purposes/media_upload":
			jsonResponse(w, http.StatusOK, `{"name":"media_upload","audience":"media","claimSchema":"{\"required\":[\"asset_id\"],\"properties\":{\"asset_id\":{\"type\":\"string\"}}}","enabled":true}`)
		default:
			jsonResponse(w, http.StatusNotFound, `{"error":"not_found"}`)
		}
	}))
	defer server.Close()

	ctx := context.Background()
	client := NewAuthClient(server.URL, "token", "app")

	if err := client.Health(ctx); err == nil {
		t.Fatal("health against 404 root succeeded")
	}
	missing, err := client.FindClient(ctx, "missing")
	if err != nil || missing != nil {
		t.Fatalf("FindClient missing = %+v, %v", missing, err)
	}
	info, err := client.FindClient(ctx, "app")
	if err != nil || info == nil || info.ClientID != "app" || info.Kind != "first_party" || len(info.Audiences) != 1 || info.Scopes == nil {
		t.Fatalf("FindClient app = %+v, %v", info, err)
	}

	purpose, err := client.GetCapabilityPurpose(ctx, "media_upload")
	if err != nil || purpose == nil || purpose.Name != "media_upload" || purpose.Audience != "media" {
		t.Fatalf("GetCapabilityPurpose = %+v, %v", purpose, err)
	}
	var schema map[string]any
	if err := json.Unmarshal(purpose.ClaimSchema, &schema); err != nil || schema["required"] == nil {
		t.Fatalf("claimSchema was not unwrapped: %s err=%v", purpose.ClaimSchema, err)
	}
	if purpose.ServiceMinters == nil || purpose.SessionMinters == nil {
		t.Fatalf("minters should be initialized: %+v", purpose)
	}

	mu.Lock()
	sawServiceRequest := false
	for _, request := range requests {
		if request.Auth == "Bearer token" {
			sawServiceRequest = true
		}
	}
	mu.Unlock()
	if !sawServiceRequest {
		t.Fatal("no request used the service bearer token")
	}

	noToken := NewAuthClient(server.URL, "", "app")
	if _, err := noToken.ListUsers(ctx, 10, 0); err == nil {
		t.Fatal("ListUsers without AUTH_API_TOKEN succeeded")
	} else if se, ok := IsServiceError(err); !ok || !strings.Contains(se.Message, "AUTH_API_TOKEN") {
		t.Fatalf("missing token error = %#v %v", err, err)
	}

	if _, err := client.SearchUsers(ctx, "   ", 0); err == nil {
		t.Fatal("empty search succeeded")
	}
	if _, err := client.SearchUsers(ctx, strings.Repeat("a", AuthUserSearchMaxByte+1), 0); err == nil {
		t.Fatal("oversized search succeeded")
	}
	if _, err := client.SearchUsers(ctx, "ok", AuthUserSearchMax+1); err == nil {
		t.Fatal("oversized search limit succeeded")
	}
}

func TestMediaClientHeadersErrorsAndTokenGuards(t *testing.T) {
	var mu sync.Mutex
	recorded := []recordedRequest{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		recorded = append(recorded, recordedRequest{
			Method: r.Method, Path: r.URL.Path, Query: r.URL.RawQuery, Auth: r.Header.Get("Authorization"),
			ContentType: r.Header.Get("Content-Type"), Body: string(body),
		})
		mu.Unlock()
		switch {
		case r.URL.Path == "/media/api/v1/media/missing":
			jsonResponse(w, http.StatusNotFound, `{"error":"not_found"}`)
		case r.URL.Path == "/media/api/v1/media/broken":
			jsonResponse(w, http.StatusInternalServerError, `{"error":"storage_error: disk full"}`)
		case r.URL.Path == "/media/api/v1/media" && r.Method == http.MethodPost:
			if r.Header.Get("X-Filename-B64") == "" || r.Header.Get("X-Visibility") != "private" ||
				r.Header.Get("X-Allowed-Kinds") != "image,video" {
				jsonResponse(w, http.StatusBadRequest, `{"error":"missing_upload_headers"}`)
				return
			}
			jsonResponse(w, http.StatusOK, `{"id":"asset-1"}`)
		case r.URL.Path == "/media/api/v1/refs":
			jsonResponse(w, http.StatusOK, `{"items":[],"total":0,"limit":10,"offset":0}`)
		default:
			jsonResponse(w, http.StatusNotFound, `{"error":"not_found"}`)
		}
	}))
	defer server.Close()

	ctx := context.Background()
	empty := NewMediaClient(server.URL, "")
	if _, err := empty.Do(ctx, http.MethodGet, "/media/api/v1/media/x", nil, 0); err == nil {
		t.Fatal("media Do without token succeeded")
	}
	if _, err := empty.UploadMedia(ctx, strings.NewReader("x"), "a.png", "image/png", "public", nil, 0); err == nil {
		t.Fatal("media UploadMedia without token succeeded")
	}

	client := NewMediaClient(server.URL, "media-token")
	client.Namespace = "test-ns"
	if err := client.DeleteMedia(ctx, "missing"); err != nil {
		t.Fatalf("DeleteMedia 404 = %v", err)
	}
	if err := client.DeleteReference(ctx, "test-ns", "missing"); err != nil {
		t.Fatalf("DeleteReference 404 = %v", err)
	}
	if err := client.DeleteMedia(ctx, "broken"); err == nil {
		t.Fatal("DeleteMedia 500 succeeded")
	} else if MediaErrorCode(err) != "storage_error" {
		t.Fatalf("MediaErrorCode = %q err=%v", MediaErrorCode(err), err)
	}
	if MediaErrorCode(errors.New("plain")) != "" {
		t.Fatal("MediaErrorCode accepted non-service error")
	}

	raw, err := client.UploadMedia(ctx, strings.NewReader("payload"), "photo.png", "image/png", "private", []string{"image", "video"}, 2*time.Second)
	if err != nil || !strings.Contains(string(raw), "asset-1") {
		t.Fatalf("UploadMedia = %q, %v", raw, err)
	}
	if _, err := client.UploadMedia(ctx, strings.NewReader("payload"), "photo.png", "image/png", "private", []string{"image", "video"}, 0); err == nil {
		t.Fatal("UploadMedia accepted non-positive timeout")
	}
	if _, err := client.ListReferences(ctx, "test-ns", "library/", "tag-1", "q", "public", []string{"image"}, 10, 5); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(recorded) == 0 {
		t.Fatal("no requests recorded")
	}
	var upload, list *recordedRequest
	for i := range recorded {
		switch {
		case recorded[i].Method == http.MethodPost && recorded[i].Path == "/media/api/v1/media":
			upload = &recorded[i]
		case recorded[i].Path == "/media/api/v1/refs":
			list = &recorded[i]
		}
	}
	if upload == nil || upload.Auth != "Bearer media-token" || upload.ContentType != "image/png" {
		t.Fatalf("upload request = %+v", upload)
	}
	if list == nil || !strings.Contains(list.Query, "namespace=test-ns") ||
		!strings.Contains(list.Query, "prefix=library%2F") || !strings.Contains(list.Query, "kind=image") ||
		!strings.Contains(list.Query, "limit=10") || !strings.Contains(list.Query, "offset=5") {
		t.Fatalf("list request = %+v", list)
	}
}

func TestMediaClientTagAndReferenceBodies(t *testing.T) {
	var mu sync.Mutex
	type captured struct {
		method string
		path   string
		body   string
	}
	recorded := []captured{}
	tagCalls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		recorded = append(recorded, captured{r.Method, r.URL.Path, string(body)})
		status := http.StatusOK
		payload := `{"ref":{"namespace":"ns","key":"library:x","assetId":"a","tags":[]},"asset":{"id":"a"}}`
		if r.Method == http.MethodPost && r.URL.Path == "/media/api/v1/tags" {
			tagCalls++
			if tagCalls == 1 {
				status = http.StatusCreated
			}
			payload = `{"id":"tag-1","namespace":"ns","name":"Hero","referenceCount":0}`
		}
		mu.Unlock()
		jsonResponse(w, status, payload)
	}))
	defer server.Close()

	client := NewMediaClient(server.URL, "media-token")
	ctx := context.Background()
	lastBody := func() string {
		t.Helper()
		mu.Lock()
		defer mu.Unlock()
		return recorded[len(recorded)-1].body
	}
	decodeBody := func(t *testing.T, body string) map[string]any {
		t.Helper()
		var decoded map[string]any
		if err := json.Unmarshal([]byte(body), &decoded); err != nil {
			t.Fatalf("decode body %q: %v", body, err)
		}
		return decoded
	}
	assertIDsOnly := func(t *testing.T, body string, wantIDs []string) {
		t.Helper()
		decoded := decodeBody(t, body)
		ids, ok := decoded["tagIds"].([]any)
		if !ok {
			t.Fatalf("tagIds not array: %s", body)
		}
		if got := stringList(ids); !equalStrings(got, wantIDs) {
			t.Fatalf("tagIds = %v, want %v", got, wantIDs)
		}
		if _, exists := decoded["tagNames"]; exists {
			t.Fatalf("unexpected tagNames: %s", body)
		}
		if _, exists := decoded["tags"]; exists {
			t.Fatalf("unexpected tags field: %s", body)
		}
	}

	for _, tc := range []struct {
		name    string
		tagIDs  []string
		wantIDs []string
	}{
		{"replace nil", nil, []string{}},
		{"replace ids", []string{"id-1", "id-2"}, []string{"id-1", "id-2"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := client.ReplaceReferenceTags(ctx, "ns", "library:x", tc.tagIDs); err != nil {
				t.Fatalf("replace = %v", err)
			}
			assertIDsOnly(t, lastBody(), tc.wantIDs)
		})
	}
	for _, tc := range []struct {
		name    string
		tagIDs  []string
		wantIDs []string
	}{
		{"put nil", nil, []string{}},
		{"put ids", []string{"id-1"}, []string{"id-1"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := client.PutReference(ctx, "ns", "library:x", "asset-1", map[string]any{}, tc.tagIDs); err != nil {
				t.Fatalf("put = %v", err)
			}
			body := lastBody()
			decoded := decodeBody(t, body)
			if decoded["assetId"] != "asset-1" {
				t.Fatalf("assetId = %v body=%s", decoded["assetId"], body)
			}
			assertIDsOnly(t, body, tc.wantIDs)
		})
	}
	for i := 0; i < 2; i++ {
		if _, err := client.EnsureTag(ctx, "ns", "Hero"); err != nil {
			t.Fatalf("ensure tag call %d = %v", i+1, err)
		}
		body := lastBody()
		decoded := decodeBody(t, body)
		if decoded["namespace"] != "ns" || decoded["name"] != "Hero" || len(decoded) != 2 {
			t.Fatalf("ensure tag body = %s", body)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	tagPosts := 0
	for _, req := range recorded {
		if req.method == http.MethodPost && req.path == "/media/api/v1/tags" {
			tagPosts++
		}
	}
	if tagPosts != 2 {
		t.Fatalf("ensure tag posts = %d, want 2", tagPosts)
	}
}

func stringList(items []any) []string {
	out := make([]string, 0, len(items))
	for _, item := range items {
		out = append(out, item.(string))
	}
	return out
}

func equalStrings(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for i := range left {
		if left[i] != right[i] {
			return false
		}
	}
	return true
}

func TestSpeechClientGuardsValidationAndErrorMapping(t *testing.T) {
	var mu sync.Mutex
	recorded := []recordedRequest{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		recorded = append(recorded, recordedRequest{
			Method: r.Method, Path: r.URL.Path, Auth: r.Header.Get("Authorization"), Body: string(body),
		})
		mu.Unlock()
		switch r.URL.Path {
		case "/speech/api/v1/phrase-profiles/missing":
			jsonResponse(w, http.StatusNotFound, `{"error":"not_found"}`)
		case "/speech/api/v1/phrase-profiles/disabled":
			jsonResponse(w, http.StatusOK, `{"id":"disabled","label":"Disabled","enabled":false,"phrases":[]}`)
		case "/speech/api/v1/phrase-profiles/bad":
			jsonResponse(w, http.StatusOK, `{"id":"other","label":"Bad","enabled":true,"phrases":[]}`)
		case "/speech/api/v1/phrase-profiles/good":
			jsonResponse(w, http.StatusOK, `{"id":"good","label":"Good","enabled":true,"phrases":["hello"]}`)
		case "/speech/api/v1/phrase-profiles/delete-ok":
			jsonResponse(w, http.StatusOK, `{"deleted":true}`)
		case "/speech/api/v1/phrase-profiles/delete-bad":
			jsonResponse(w, http.StatusOK, `{"deleted":false}`)
		case "/speech/api/v1/settings":
			jsonResponse(w, http.StatusOK, `{"settings":{"speed":1},"definitions":[]}`)
		default:
			jsonResponse(w, http.StatusNotFound, `{"error":"not_found"}`)
		}
	}))
	defer server.Close()

	ctx := context.Background()
	empty := NewSpeechClient("", "")
	if empty.IsConfigured() || empty.IsManagementConfigured() {
		t.Fatal("empty speech client reported configured")
	}
	if _, err := empty.Do(ctx, http.MethodGet, "/x", nil, 0); err == nil || !strings.Contains(err.Error(), "SPEECH_SERVICE_URL") {
		t.Fatalf("unconfigured Do error = %v", err)
	}
	noToken := NewSpeechClient(server.URL, "")
	if !noToken.IsConfigured() || noToken.IsManagementConfigured() {
		t.Fatal("tokenless speech client configuration flags are wrong")
	}
	if _, err := noToken.Do(ctx, http.MethodGet, "/x", nil, 0); err == nil || !strings.Contains(err.Error(), "SPEECH_API_TOKEN") {
		t.Fatalf("tokenless Do error = %v", err)
	}

	client := NewSpeechClient(server.URL, "speech-token")
	if !client.IsConfigured() || !client.IsManagementConfigured() {
		t.Fatal("configured speech client reported unconfigured")
	}
	if _, err := client.GetPhraseProfile(ctx, "missing"); err == nil {
		t.Fatal("missing profile succeeded")
	} else if se, ok := IsServiceError(err); !ok || se.Status != http.StatusNotFound || se.Code != "not_found" || !strings.Contains(se.Message, "missing") {
		t.Fatalf("missing profile error = %#v %v", se, err)
	}
	if err := client.VerifyPhraseProfile(ctx, "disabled"); err == nil || !strings.Contains(err.Error(), "disabled") {
		t.Fatalf("disabled profile error = %v", err)
	}
	if err := client.VerifyPhraseProfile(ctx, "good"); err != nil {
		t.Fatalf("good profile error = %v", err)
	}
	if _, err := client.GetPhraseProfile(ctx, "bad"); err == nil {
		t.Fatal("mismatched profile response succeeded")
	}
	if err := client.DeletePhraseProfile(ctx, "delete-ok"); err != nil {
		t.Fatalf("delete ok = %v", err)
	}
	if err := client.DeletePhraseProfile(ctx, "delete-bad"); err == nil {
		t.Fatal("delete false response succeeded")
	}
	if settings, err := client.GetSettings(ctx); err != nil || settings.Settings["speed"] != 1 {
		t.Fatalf("GetSettings = %+v, %v", settings, err)
	}

	for _, tc := range []struct {
		id   string
		want bool
	}{
		{"good", true}, {"a", true}, {"good-id_1", true}, {"Upper", false}, {"1bad", false},
		{"has space", false}, {"", false}, {strings.Repeat("a", 33), false},
	} {
		if got := IsSpeechProfileID(tc.id); got != tc.want {
			t.Errorf("IsSpeechProfileID(%q) = %v, want %v", tc.id, got, tc.want)
		}
	}

	mu.Lock()
	defer mu.Unlock()
	if len(recorded) == 0 || recorded[0].Auth != "Bearer speech-token" {
		t.Fatalf("speech requests = %+v", recorded)
	}
}

func TestMessageClientMintingGuardsAndErrorMapping(t *testing.T) {
	var mu sync.Mutex
	requests := []recordedRequest{}
	messageHandler := func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		requests = append(requests, recordedRequest{
			Method: r.Method, Path: r.URL.Path, Query: r.URL.RawQuery, Auth: r.Header.Get("Authorization"),
			Cache: r.Header.Get("Cache-Control"), Body: string(body),
		})
		mu.Unlock()
		switch r.URL.Path {
		case "/auth/api/v1/capabilities":
			if r.Header.Get("Authorization") != "Bearer session-token" {
				jsonResponse(w, http.StatusUnauthorized, `{"error":"invalid_session"}`)
				return
			}
			jsonResponse(w, http.StatusOK, `{"token":"cap-token","jti":"j","expiresAt":999,"purpose":"message_box","audience":"message","sub":"user"}`)
		case "/message/api/v1/inbox":
			jsonResponse(w, http.StatusOK, `{"items":[]}`)
		case "/message/api/v1/outbox":
			jsonResponse(w, http.StatusTooManyRequests, `{"error":"fanout_backlog_full"}`)
		case "/message/api/v1/admin/stats":
			jsonResponse(w, http.StatusOK, `{"uptimeSeconds":1,"counters":{"requests":0,"rateLimited":0,"httpServerErrors":0,"emailSent":0,"emailRetried":0,"emailFailed":0,"emailSkipped":0,"emailReclaimed":0,"fanoutBatches":0,"fanoutCompleted":0,"fanoutFailed":0,"gcStarted":0,"gcCompleted":0,"gcFailed":0,"gcInterrupted":0},"storage":{"messages":0,"deliveries":0},"emailJobs":{"pending":0}}`)
		case "/message/api/v1/admin/settings":
			jsonResponse(w, http.StatusBadRequest, `{"error":"bad thing"}`)
		case "/message/api/v1/admin/maintenance/gc":
			jsonResponse(w, http.StatusServiceUnavailable, `not json`)
		case "/message/api/v1/admin/moderation/lexicon":
			jsonResponse(w, http.StatusOK, `{"unexpected":true}`)
		default:
			jsonResponse(w, http.StatusNotFound, `{"error":"not_found"}`)
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/message/") && r.URL.Path == "/message/api/v1/outbox" {
			w.Header().Set("Retry-After", "7")
		}
		messageHandler(w, r)
	}))
	defer server.Close()

	ctx := context.Background()
	if _, err := NewMessageClient("", "", nil).GetMessageStats(ctx); err == nil {
		t.Fatal("empty message client succeeded")
	} else if me, ok := IsMessageError(err); !ok || me.Code != "not_configured" {
		t.Fatalf("empty message client error = %#v %v", err, err)
	}
	if _, err := NewMessageClient(server.URL, "token", nil).ListInbox(ctx, "session", ListInboxOptions{Limit: 10}); err == nil {
		t.Fatal("nil-auth ListInbox succeeded")
	} else if me, ok := IsMessageError(err); !ok || me.Code != "not_configured" || me.Source != "config" {
		t.Fatalf("nil-auth error = %#v %v", me, err)
	}

	auth := NewAuthClient(server.URL, "auth-token", "app")
	client := NewMessageClient(server.URL, "message-token", auth)
	if _, err := client.ListInbox(ctx, "", ListInboxOptions{Limit: 10}); err == nil {
		t.Fatal("empty session ListInbox succeeded")
	} else if me, ok := IsMessageError(err); !ok || me.Code != "session_invalid" || me.Source != "auth" {
		t.Fatalf("empty session error = %#v %v", me, err)
	}
	if _, err := client.mintBox(ctx, "session", "bad-box", 0); err == nil {
		t.Fatal("invalid box mint succeeded")
	}
	if _, err := client.mintGroupRead(ctx, "session", "bad-scope", 0); err == nil {
		t.Fatal("invalid group scope mint succeeded")
	}
	if _, err := client.mintSend(ctx, "session", 0, 0); err == nil {
		t.Fatal("invalid max recipients mint succeeded")
	}
	if _, err := client.mintGroupManage(ctx, "session", "member", 5, 0); err == nil {
		t.Fatal("invalid group manage scope mint succeeded")
	}

	inbox, err := client.ListInbox(ctx, "session-token", ListInboxOptions{State: "unread", Limit: 5, IncludeContent: true})
	if err != nil || len(inbox.Items) != 0 {
		t.Fatalf("ListInbox = %+v, %v", inbox, err)
	}

	_, err = client.ListOutbox(ctx, "session-token", ListOutboxOptions{Limit: 5})
	if err == nil {
		t.Fatal("ListOutbox error succeeded")
	} else if me, ok := IsMessageError(err); !ok || me.Status != http.StatusTooManyRequests ||
		me.Code != "fanout_backlog_full" || me.RetryAfterSeconds == nil || *me.RetryAfterSeconds != 7 {
		t.Fatalf("rate limit error = %#v %v", me, err)
	}

	if _, err := client.GetMessageStats(ctx); err != nil {
		t.Fatalf("GetMessageStats = %v", err)
	}
	if _, err := client.GetMessageSettings(ctx); err == nil {
		t.Fatal("unsafe error code accepted")
	} else if me, ok := IsMessageError(err); !ok || me.Code != "http_400" || me.Status != http.StatusBadRequest {
		t.Fatalf("unsafe code error = %#v %v", me, err)
	}
	if _, err := client.RunMessageGC(ctx); err == nil {
		t.Fatal("non-json error accepted")
	} else if me, ok := IsMessageError(err); !ok || me.Code != "http_503" {
		t.Fatalf("non-json error = %#v %v", me, err)
	}
	if _, err := client.GetModerationLexicon(ctx); err == nil {
		t.Fatal("unguarded response accepted")
	} else if me, ok := IsMessageError(err); !ok || me.Code != "invalid_response" {
		t.Fatalf("invalid response error = %#v %v", me, err)
	}

	mu.Lock()
	defer mu.Unlock()
	var capability, inboxRequest *recordedRequest
	for i := range requests {
		switch requests[i].Path {
		case "/auth/api/v1/capabilities":
			if requests[i].Auth == "Bearer session-token" && strings.Contains(requests[i].Body, `"box":"inbox"`) {
				capability = &requests[i]
			}
		case "/message/api/v1/inbox":
			inboxRequest = &requests[i]
		}
	}
	if capability == nil || capability.Auth != "Bearer session-token" || !strings.Contains(capability.Body, `"purpose":"message_box"`) ||
		!strings.Contains(capability.Body, `"box":"inbox"`) {
		t.Fatalf("capability request = %+v", capability)
	}
	if inboxRequest == nil || inboxRequest.Auth != "Capability cap-token" || inboxRequest.Cache != "no-store" ||
		!strings.Contains(inboxRequest.Query, "state=unread") || !strings.Contains(inboxRequest.Query, "limit=5") ||
		!strings.Contains(inboxRequest.Query, "includeContent=true") {
		t.Fatalf("inbox request = %+v", inboxRequest)
	}
}

func TestNormalizeAuthError(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		op   string
		code string
	}{
		{"mint unauthorized", &ServiceError{Status: 401}, "mint", "session_invalid"},
		{"mint bad request", &ServiceError{Status: 400}, "mint", "auth_contract_error"},
		{"mint forbidden", &ServiceError{Status: 403}, "mint", "auth_contract_error"},
		{"mint rate", &ServiceError{Status: 429}, "mint", "rate_limited"},
		{"mint server", &ServiceError{Status: 500}, "mint", "auth_unavailable"},
		{"lookup not found", &ServiceError{Status: 404}, "lookup", "not_found"},
		{"lookup unauthorized", &ServiceError{Status: 401}, "lookup", "auth_contract_error"},
		{"lookup rate", &ServiceError{Status: 429}, "lookup", "rate_limited"},
		{"lookup server", &ServiceError{Status: 500}, "lookup", "auth_unavailable"},
		{"default safe code", &ServiceError{Status: 400, Code: "bad_code"}, "other", "bad_code"},
		{"default unsafe code", &ServiceError{Status: 400, Code: "Bad Code"}, "other", "http_400"},
		{"default rate", &ServiceError{Status: 429}, "other", "rate_limited"},
		{"default server", &ServiceError{Status: 502}, "other", "auth_unavailable"},
		{"non-service", errors.New("x"), "mint", "auth_unavailable"},
	} {
		me := normalizeAuthError(tc.err, tc.op)
		if me == nil || me.Code != tc.code {
			t.Errorf("%s: normalizeAuthError = %#v, want code %q", tc.name, me, tc.code)
		}
	}
	already := &MessageError{Source: "auth", Code: "session_invalid"}
	if normalizeAuthError(already, "mint") != already {
		t.Fatal("normalizeAuthError did not preserve existing MessageError")
	}
}

func TestEnvelopeValidationAndGuards(t *testing.T) {
	if err := validateEnvelopeInput("bogus", "idem", "", nil, nil); err == nil {
		t.Fatal("bogus protection accepted")
	}
	if err := validateEnvelopeInput("plaintext", "", "", nil, nil); err == nil {
		t.Fatal("empty idempotency key accepted")
	}
	badPath := "/messages/x?y=1"
	if err := validateEnvelopeInput("plaintext", "idem", "not-an-envelope", &badPath, nil); err == nil {
		t.Fatal("invalid notification path/accepted envelope")
	}
	text := "hello"
	if err := validateEnvelopeInput("e2ee", "idem", "not-an-envelope", nil, &text); err == nil {
		t.Fatal("e2ee moderation text accepted")
	}
	if err := decodeGuarded([]byte(`{"items":[]}`), guardInboxList, nil); err != nil {
		t.Fatalf("decodeGuarded valid = %v", err)
	}
	if err := decodeGuarded([]byte(`{"items":[{"bad":true}]}`), guardInboxList, nil); err == nil {
		t.Fatal("decodeGuarded accepted invalid list")
	} else if me, ok := IsMessageError(err); !ok || me.Code != "invalid_response" {
		t.Fatalf("decodeGuarded error = %#v %v", me, err)
	}
	if !guardMessage(map[string]any{
		"id": "m1", "sourceApp": "app", "senderPrincipal": "u", "senderKind": "user",
		"contentProtection": "plaintext", "idempotencyKey": "k", "createdAt": float64(1),
	}) {
		t.Fatal("guardMessage rejected minimal valid message")
	}
}
