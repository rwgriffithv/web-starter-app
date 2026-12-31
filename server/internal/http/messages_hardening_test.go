package http

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	appauth "github.com/rwgriffithv/web-starter-app/server/internal/auth"
	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/config"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
	"github.com/rwgriffithv/web-starter-app/server/internal/testdb"
)

func writeMessagesTestJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func newMessagesTestAuthServer(t *testing.T) *httptest.Server {
	t.Helper()
	users := map[string]map[string]any{
		"admin-token": {
			"sub": "sub-admin", "username": "admin", "name": "Admin",
			"isActive": true, "createdAt": "2026-01-01T00:00:00Z",
		},
		"user-token": {
			"sub": "sub-user", "username": "user", "name": "User",
			"isActive": true, "createdAt": "2026-01-01T00:00:00Z",
		},
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		switch r.URL.Path {
		case "/auth/api/v1/sessions/current":
			user, ok := users[token]
			if !ok {
				writeMessagesTestJSON(w, http.StatusUnauthorized, map[string]any{"error": "invalid_session"})
				return
			}
			writeMessagesTestJSON(w, http.StatusOK, map[string]any{"session": map[string]any{}, "user": user})
		case "/auth/api/v1/capabilities":
			if token != "admin-token" && token != "user-token" {
				writeMessagesTestJSON(w, http.StatusUnauthorized, map[string]any{"error": "invalid_session"})
				return
			}
			writeMessagesTestJSON(w, http.StatusOK, map[string]any{
				"token": "cap-token", "jti": "jti", "expiresAt": 999,
				"purpose": "message", "audience": "message", "sub": "sub-user",
			})
		default:
			writeMessagesTestJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func newMessagesTestServer(t *testing.T, messageHandler http.Handler) (*Server, *store.Store) {
	t.Helper()
	authServer := newMessagesTestAuthServer(t)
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
	messageServer := httptest.NewServer(messageHandler)
	t.Cleanup(messageServer.Close)
	cfg := config.Config{
		AppName: "ContractApp", DatabaseURL: "postgres://test/test",
		AuthServiceURL: authServer.URL, AuthAPIToken: "auth-token", AuthClientID: "app",
		MediaServiceURL: "http://127.0.0.1:1", SpeechServiceURL: "",
		MessageServiceURL: messageServer.URL, MessageAPIToken: "message-token",
	}
	authClient := clients.NewAuthClient(authServer.URL, "auth-token", "app")
	messageClient := clients.NewMessageClient(messageServer.URL, "message-token", nil)
	return New(cfg, st, authClient, nil, nil, messageClient), st
}

func doMessagesHTTP(server *Server, method, path, token string, body []byte) *httptest.ResponseRecorder {
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req := httptest.NewRequest(method, "http://app.test"+path, reader)
	req.Host = "app.test"
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.AddCookie(&http.Cookie{Name: appauth.SessionCookie, Value: token})
	}
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	return rec
}

func decodeMessagesResponse(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response status=%d body=%q: %v", rec.Code, rec.Body.String(), err)
	}
	return body
}

func messagesTestSettings() map[string]any {
	keys := []string{
		"max_group_members", "max_group_recipients",
		"max_group_batch_recipients", "max_sync_recipients",
	}
	settings := map[string]any{}
	definitions := make([]any, 0, len(keys))
	for _, key := range keys {
		settings[key] = 100
		definitions = append(definitions, map[string]any{
			"key": key, "label": key, "default": 100, "min": 1, "max": 1000,
		})
	}
	return map[string]any{"settings": settings, "definitions": definitions}
}

func messagesTestGroup(id string, deletedAt *int64, protection string) map[string]any {
	group := map[string]any{
		"id": id, "label": "general", "displayName": "General",
		"contentProtection": protection, "postPolicy": "members",
		"memberVisibility": "members", "memberLimit": 50,
		"membershipVersion": 1, "role": "owner",
		"createdAt": 100, "updatedAt": 100,
	}
	if deletedAt != nil {
		group["deletedAt"] = *deletedAt
	}
	return group
}

func messagesTestMessage(id, protection string, groupID *string) map[string]any {
	message := map[string]any{
		"id": id, "sourceApp": "ContractApp", "senderPrincipal": "user:sub-user",
		"senderKind": "user", "contentProtection": protection,
		"idempotencyKey": "idem-" + id, "createdAt": 100,
	}
	if groupID != nil {
		message["groupId"] = *groupID
	}
	return message
}

func insertTestWrap(t *testing.T, st *store.Store, groupID, recipient string) {
	t.Helper()
	inserted, err := st.InsertCryptoGroupWrap(context.Background(), store.CryptoGroupWrap{
		GroupID: groupID, RecipientAuthSub: recipient,
		Suite:                "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256",
		RecipientFingerprint: strings.Repeat("a", 64),
		EphemeralPublicKey:   strings.Repeat("A", 43),
		Nonce:                strings.Repeat("B", 16),
		WrappedKey:           strings.Repeat("C", 64),
		CreatedByAuthSub:     "sub-user", CreatedAt: 10,
	})
	if err != nil || !inserted {
		t.Fatalf("insert wrap %s/%s = %v, %v", groupID, recipient, inserted, err)
	}
}

func TestMessageRemoveMuteUsesPathSubject(t *testing.T) {
	preferences := map[string]any{
		"direct": true, "group": true, "thread": true,
		"mutedDirect": []string{"sub-a", "sub-b"}, "mutedGroup": []string{}, "mutedThread": []string{},
	}
	var putBodies []map[string]any
	messageHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/message/api/v1/preferences":
			writeMessagesTestJSON(w, http.StatusOK, map[string]any{"success": true, "preferences": preferences})
		case r.Method == http.MethodPut && r.URL.Path == "/message/api/v1/preferences":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Fatalf("decode preferences PUT: %v", err)
			}
			putBodies = append(putBodies, body)
			updated := map[string]any{
				"direct": true, "group": true, "thread": true,
				"mutedDirect": body["mutedDirect"], "mutedGroup": body["mutedGroup"], "mutedThread": body["mutedThread"],
			}
			preferences = updated
			writeMessagesTestJSON(w, http.StatusOK, map[string]any{"success": true, "preferences": updated})
		default:
			writeMessagesTestJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		}
	})
	server, _ := newMessagesTestServer(t, messageHandler)

	rec := doMessagesHTTP(server, http.MethodDelete, "/api/messages/settings/mutes/sub-b", "user-token",
		[]byte(`{"category":"direct","muteIndex":0}`))
	body := decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusOK || body["success"] != true {
		t.Fatalf("remove mute response = %d %+v", rec.Code, body)
	}
	data, ok := body["data"].(map[string]any)
	if !ok || data["success"] != true {
		t.Fatalf("remove mute data = %+v", body["data"])
	}
	prefs, _ := data["preferences"].(map[string]any)
	muted, _ := prefs["mutedDirect"].([]any)
	if len(muted) != 1 || muted[0] != "sub-a" {
		t.Fatalf("remaining mutes = %#v", prefs["mutedDirect"])
	}
	if len(putBodies) != 1 {
		t.Fatalf("put calls = %d", len(putBodies))
	}
	putMuted, _ := putBodies[0]["mutedDirect"].([]any)
	if len(putMuted) != 1 || putMuted[0] != "sub-a" {
		t.Fatalf("forwarded mutes = %#v", putBodies[0]["mutedDirect"])
	}

	rec = doMessagesHTTP(server, http.MethodDelete, "/api/messages/settings/mutes/sub-b", "user-token",
		[]byte(`{"category":"direct"}`))
	body = decodeMessagesResponse(t, rec)
	data, _ = body["data"].(map[string]any)
	if rec.Code != http.StatusOK || body["success"] != true || data["success"] != false || data["error"] != msgMutedGone {
		t.Fatalf("missing mute response = %d %+v", rec.Code, body)
	}
	if len(putBodies) != 1 {
		t.Fatalf("missing mute should not write preferences: %d", len(putBodies))
	}
}

func TestMessageDeleteConversationDeletesWrapsAndFailsSafely(t *testing.T) {
	deletedAt := int64(150)
	messageHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/message/api/v1/admin/settings":
			writeMessagesTestJSON(w, http.StatusOK, messagesTestSettings())
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/message/api/v1/groups/"):
			id := strings.TrimPrefix(r.URL.Path, "/message/api/v1/groups/")
			if id == "fail-group" {
				writeMessagesTestJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
				return
			}
			writeMessagesTestJSON(w, http.StatusOK, map[string]any{
				"group": messagesTestGroup(id, &deletedAt, "e2ee"),
			})
		default:
			writeMessagesTestJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		}
	})
	server, st := newMessagesTestServer(t, messageHandler)
	ctx := context.Background()
	insertTestWrap(t, st, "group-delete", "sub-user")
	insertTestWrap(t, st, "group-delete", "sub-other")
	insertTestWrap(t, st, "group-keep", "sub-user")
	insertTestWrap(t, st, "fail-group", "sub-user")

	rec := doMessagesHTTP(server, http.MethodDelete, "/api/messages/groups/group-delete", "user-token", nil)
	body := decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusOK || body["success"] != true {
		t.Fatalf("delete response = %d %+v", rec.Code, body)
	}
	data := body["data"].(map[string]any)
	if data["success"] != true {
		t.Fatalf("delete data = %+v", data)
	}
	wraps, err := st.CryptoGroupWrapRecipientSubjects(ctx, "group-delete")
	if err != nil || len(wraps) != 0 {
		t.Fatalf("deleted group wraps = %v, %v", wraps, err)
	}
	kept, err := st.CryptoGroupWrapRecipientSubjects(ctx, "group-keep")
	if err != nil || len(kept) != 1 {
		t.Fatalf("other group wraps = %v, %v", kept, err)
	}

	rec = doMessagesHTTP(server, http.MethodDelete, "/api/messages/groups/group-delete", "user-token", nil)
	body = decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusOK || body["data"].(map[string]any)["success"] != true {
		t.Fatalf("retry delete response = %d %+v", rec.Code, body)
	}

	rec = doMessagesHTTP(server, http.MethodDelete, "/api/messages/groups/fail-group", "user-token", nil)
	body = decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusOK || body["data"].(map[string]any)["success"] != false {
		t.Fatalf("failed DeleteGroup response = %d %+v", rec.Code, body)
	}
	failedWraps, err := st.CryptoGroupWrapRecipientSubjects(ctx, "fail-group")
	if err != nil || len(failedWraps) != 1 {
		t.Fatalf("failed DeleteGroup should keep wraps: %v, %v", failedWraps, err)
	}

	insertTestWrap(t, st, "group-drop", "sub-user")
	if _, err := st.DB().ExecContext(ctx, "DROP TABLE message_crypto_group_wraps"); err != nil {
		t.Fatalf("drop wrap table: %v", err)
	}
	rec = doMessagesHTTP(server, http.MethodDelete, "/api/messages/groups/group-drop", "user-token", nil)
	body = decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusOK || body["success"] != true {
		t.Fatalf("wrap deletion failure envelope = %d %+v", rec.Code, body)
	}
	data = body["data"].(map[string]any)
	if data["success"] != false || data["error"] == "" || data["error"] == nil {
		t.Fatalf("wrap deletion failure data = %+v", data)
	}
}

func TestDeletedGroupWrapEndpointsRejectBeforeRosterOrStoreWork(t *testing.T) {
	deletedAt := int64(150)
	memberCalls := 0
	var paths []string
	messageHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.Method+" "+r.URL.Path)
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/message/api/v1/groups/group-deleted":
			writeMessagesTestJSON(w, http.StatusOK, map[string]any{
				"group": messagesTestGroup("group-deleted", &deletedAt, "e2ee"),
			})
		case r.Method == http.MethodGet && r.URL.Path == "/message/api/v1/groups/group-deleted/members":
			memberCalls++
			writeMessagesTestJSON(w, http.StatusOK, map[string]any{"members": []any{}})
		default:
			writeMessagesTestJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		}
	})
	server, st := newMessagesTestServer(t, messageHandler)
	insertTestWrap(t, st, "group-deleted", "sub-user")

	rec := doMessagesHTTP(server, http.MethodGet, "/api/messages/groups/group-deleted/wrap-setup", "user-token", nil)
	body := decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusOK || body["success"] != true {
		t.Fatalf("wrap-setup envelope = %d %+v", rec.Code, body)
	}
	setupData := body["data"].(map[string]any)
	if setupData["ok"] != false || setupData["error"] != msgConversationDeleted {
		t.Fatalf("wrap-setup deleted response = %+v", setupData)
	}

	for _, path := range []string{
		"/api/messages/groups/group-deleted/wraps",
		"/api/messages/groups/group-deleted/wrap-repairs",
	} {
		rec = doMessagesHTTP(server, http.MethodPost, path, "user-token", []byte(`{"wraps":[]}`))
		body = decodeMessagesResponse(t, rec)
		if rec.Code != http.StatusOK || body["success"] != true {
			t.Fatalf("%s envelope = %d %+v", path, rec.Code, body)
		}
		data := body["data"].(map[string]any)
		if data["success"] != false || data["error"] != msgConversationDeleted {
			t.Fatalf("%s deleted response = %+v", path, data)
		}
	}
	if memberCalls != 0 {
		t.Fatalf("deleted group wrap endpoints fetched roster %d times; paths=%v", memberCalls, paths)
	}
	wraps, err := st.CryptoGroupWrapRecipientSubjects(context.Background(), "group-deleted")
	if err != nil || len(wraps) != 1 {
		t.Fatalf("deleted group wraps changed = %v, %v", wraps, err)
	}
}

func TestMessageOutboxDetailAlwaysIncludesGroupDeleted(t *testing.T) {
	deletedAt := int64(150)
	outbox := map[string]map[string]any{}
	groups := map[string]map[string]any{}
	addCase := func(path, messageID string, groupID *string, deleted *int64) {
		outbox[path] = map[string]any{
			"message":    messagesTestMessage(messageID, "e2ee", groupID),
			"deliveries": []any{}, "recipientLimit": 10, "deliveriesHasMore": false,
		}
		if groupID != nil {
			groups[*groupID] = messagesTestGroup(*groupID, deleted, "e2ee")
		}
	}
	addCase("/message/api/v1/outbox/standalone", "msg-standalone", nil, nil)
	deletedGroupID := "group-deleted"
	addCase("/message/api/v1/outbox/deleted-group", "msg-deleted", &deletedGroupID, &deletedAt)
	activeGroupID := "group-active"
	addCase("/message/api/v1/outbox/active-group", "msg-active", &activeGroupID, nil)

	messageHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if detail, ok := outbox[r.URL.Path]; ok {
			writeMessagesTestJSON(w, http.StatusOK, detail)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/message/api/v1/groups/") {
			groupID := strings.TrimPrefix(r.URL.Path, "/message/api/v1/groups/")
			if group, ok := groups[groupID]; ok {
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{"group": group})
				return
			}
		}
		writeMessagesTestJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
	})
	server, _ := newMessagesTestServer(t, messageHandler)

	for _, tc := range []struct {
		id           string
		groupDeleted bool
	}{
		{"standalone", false},
		{"deleted-group", true},
		{"active-group", false},
	} {
		rec := doMessagesHTTP(server, http.MethodGet, "/api/messages/outbox/"+tc.id, "user-token", nil)
		body := decodeMessagesResponse(t, rec)
		if rec.Code != http.StatusOK || body["success"] != true {
			t.Fatalf("%s outbox envelope = %d %+v", tc.id, rec.Code, body)
		}
		data := body["data"].(map[string]any)
		deleted, present := data["groupDeleted"]
		if !present || deleted != tc.groupDeleted {
			t.Fatalf("%s groupDeleted = %v (present=%v), want %v; data=%+v", tc.id, deleted, present, tc.groupDeleted, data)
		}
	}
}

func messagesTestGcRun(runID, trigger, state string, startedAt, updatedAt int64, finishedAt any, errorCode any) map[string]any {
	return map[string]any{
		"runId": runID, "trigger": trigger, "state": state,
		"startedAt": startedAt, "updatedAt": updatedAt,
		"finishedAt": finishedAt, "errorCode": errorCode,
		"result": map[string]any{
			"deliveriesPurged": 1, "messagesPurged": 2, "emailJobsPurged": 3,
			"audiencesPurged": 4, "tombstonesCreated": 5, "tombstonesPurged": 6,
			"verificationHashesCleared": 7, "moderationWarningsPurged": 8,
			"moderationEventsPurged": 9,
		},
	}
}

func TestAdminMessageGcBffAsyncTriggerStatusAndBounds(t *testing.T) {
	mode := "post-ok"
	completed := messagesTestGcRun("run-completed", "manual", "completed", 100, 120, int64(120), nil)
	running := messagesTestGcRun("run-running", "periodic", "running", 200, 210, nil, nil)
	messageHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/message/api/v1/admin/maintenance/gc" {
			writeMessagesTestJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
			return
		}
		switch mode {
		case "post-ok":
			if r.Method == http.MethodPost {
				writeMessagesTestJSON(w, http.StatusAccepted, map[string]any{"run": completed})
				return
			}
		case "get-null":
			if r.Method == http.MethodGet {
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{"run": nil})
				return
			}
		case "get-run":
			if r.Method == http.MethodGet {
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{"run": running})
				return
			}
		case "rate-limit":
			if r.Method == http.MethodPost {
				w.Header().Set("Retry-After", "3")
				writeMessagesTestJSON(w, http.StatusTooManyRequests, map[string]any{"error": "rate_limited"})
				return
			}
		case "legacy":
			if r.Method == http.MethodPost {
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{"result": map[string]any{}})
				return
			}
		}
		writeMessagesTestJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
	})
	server, st := newMessagesTestServer(t, messageHandler)
	ctx := context.Background()
	if err := st.SetUserRole(ctx, "sub-admin", store.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	if err := st.InsertPreparedSend(ctx, store.PreparedSend{
		AuthSub: "sub-a", Route: "message.group.send", IdempotencyKey: "expired",
		RequestHash: strings.Repeat("a", 64), ContentProtection: "plaintext",
		ContentEnvelope: "AAAA", CreatedAt: 1, ExpiresAt: 100,
	}); err != nil {
		t.Fatalf("insert prepared send: %v", err)
	}

	rec := doMessagesHTTP(server, http.MethodPost, "/api/admin/messages/gc", "admin-token", nil)
	body := decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusAccepted || body["success"] != true {
		t.Fatalf("GC POST response = %d %+v", rec.Code, body)
	}
	run := body["data"].(map[string]any)["run"].(map[string]any)
	if run["runId"] != "run-completed" || run["state"] != "completed" {
		t.Fatalf("GC POST run = %+v", run)
	}
	kept, err := st.PreparedSend(ctx, "sub-a", "message.group.send", "expired")
	if err != nil || kept == nil {
		t.Fatalf("admin GC synchronously purged prepared send: %+v, %v", kept, err)
	}

	mode = "get-null"
	rec = doMessagesHTTP(server, http.MethodGet, "/api/admin/messages/gc", "admin-token", nil)
	body = decodeMessagesResponse(t, rec)
	data := body["data"].(map[string]any)
	if rec.Code != http.StatusOK || body["success"] != true {
		t.Fatalf("GC GET null response = %d %+v", rec.Code, body)
	}
	if value, present := data["run"]; !present || value != nil {
		t.Fatalf("GC GET null run = %v present=%v data=%+v", value, present, data)
	}

	mode = "get-run"
	rec = doMessagesHTTP(server, http.MethodGet, "/api/admin/messages/gc", "admin-token", nil)
	body = decodeMessagesResponse(t, rec)
	run = body["data"].(map[string]any)["run"].(map[string]any)
	if rec.Code != http.StatusOK || run["runId"] != "run-running" || run["state"] != "running" {
		t.Fatalf("GC GET run = %d %+v", rec.Code, body)
	}

	mode = "rate-limit"
	rec = doMessagesHTTP(server, http.MethodPost, "/api/admin/messages/gc", "admin-token", nil)
	body = decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusTooManyRequests || body["success"] != false {
		t.Fatalf("GC rate limit response = %d %+v", rec.Code, body)
	}

	mode = "legacy"
	rec = doMessagesHTTP(server, http.MethodPost, "/api/admin/messages/gc", "admin-token", nil)
	body = decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusBadGateway || body["success"] != false {
		t.Fatalf("legacy GC response mapping = %d %+v", rec.Code, body)
	}
}

func TestAdminMessageEmailJobsBffListRetryAndErrors(t *testing.T) {
	mode := "list"
	requests := []string{}
	messageHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests = append(requests, r.Method+" "+r.URL.Path+"?"+r.URL.RawQuery)
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/message/api/v1/admin/email":
			if mode == "empty" {
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{"jobs": []any{}, "nextCursor": nil})
				return
			}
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
			switch mode {
			case "invalid-state":
				writeMessagesTestJSON(w, http.StatusConflict, map[string]any{"error": "invalid_email_state"})
			case "not-found":
				writeMessagesTestJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
			case "rate-limit":
				w.Header().Set("Retry-After", "3")
				writeMessagesTestJSON(w, http.StatusTooManyRequests, map[string]any{"error": "rate_limited"})
			default:
				writeMessagesTestJSON(w, http.StatusOK, map[string]any{"success": true})
			}
		default:
			writeMessagesTestJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		}
	})
	server, st := newMessagesTestServer(t, messageHandler)
	if err := st.SetUserRole(context.Background(), "sub-admin", store.RoleAdmin); err != nil {
		t.Fatal(err)
	}

	rec := doMessagesHTTP(server, http.MethodGet, "/api/admin/messages/email-jobs?state=failed&limit=5&cursor=cursor-abc", "admin-token", nil)
	body := decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusOK || body["success"] != true {
		t.Fatalf("email jobs GET = %d %+v", rec.Code, body)
	}
	data := body["data"].(map[string]any)
	jobs := data["jobs"].([]any)
	if len(jobs) != 1 || data["nextCursor"] != "next-1" {
		t.Fatalf("email jobs data = %+v", data)
	}
	row := jobs[0].(map[string]any)
	if row["id"] != "job-1" || row["lastError"] != "smtp_failed" {
		t.Fatalf("email job row = %+v", row)
	}
	for _, forbidden := range []string{"authSub", "deliveryId", "toAddress", "verificationUrl"} {
		if _, present := row[forbidden]; present {
			t.Fatalf("email job row leaked %s: %+v", forbidden, row)
		}
	}
	last := requests[len(requests)-1]
	if last != "GET /message/api/v1/admin/email?cursor=cursor-abc&limit=5&state=failed" {
		t.Fatalf("forwarded email list request = %q", last)
	}

	rec = doMessagesHTTP(server, http.MethodGet, "/api/admin/messages/email-jobs", "admin-token", nil)
	body = decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusOK {
		t.Fatalf("default email jobs GET = %d %+v", rec.Code, body)
	}
	last = requests[len(requests)-1]
	if last != "GET /message/api/v1/admin/email?limit=20&state=failed" {
		t.Fatalf("default forwarded email list request = %q", last)
	}

	mode = "empty"
	rec = doMessagesHTTP(server, http.MethodGet, "/api/admin/messages/email-jobs", "admin-token", nil)
	body = decodeMessagesResponse(t, rec)
	data = body["data"].(map[string]any)
	emptyJobs, ok := data["jobs"].([]any)
	if rec.Code != http.StatusOK || !ok || len(emptyJobs) != 0 {
		t.Fatalf("empty email jobs data = %d %+v", rec.Code, data)
	}
	if value, present := data["nextCursor"]; !present || value != nil {
		t.Fatalf("empty email jobs nextCursor = %v present=%v", value, present)
	}

	before := len(requests)
	for _, path := range []string{
		"/api/admin/messages/email-jobs?foo=1",
		"/api/admin/messages/email-jobs?state=failed&state=failed",
		"/api/admin/messages/email-jobs?state=bogus",
		"/api/admin/messages/email-jobs?limit=0",
		"/api/admin/messages/email-jobs?limit=101",
		"/api/admin/messages/email-jobs?limit=abc",
		"/api/admin/messages/email-jobs?limit=1&limit=2",
		"/api/admin/messages/email-jobs?cursor=",
		"/api/admin/messages/email-jobs?cursor=bad%20cursor",
		"/api/admin/messages/email-jobs?cursor=a&cursor=b",
	} {
		rec = doMessagesHTTP(server, http.MethodGet, path, "admin-token", nil)
		body = decodeMessagesResponse(t, rec)
		if rec.Code != http.StatusBadRequest || body["success"] != false {
			t.Fatalf("invalid query %s = %d %+v", path, rec.Code, body)
		}
	}
	if len(requests) != before {
		t.Fatalf("invalid queries called message service: %v", requests[before:])
	}

	mode = "ok"
	rec = doMessagesHTTP(server, http.MethodPost, "/api/admin/messages/email-jobs/job-1/retry", "admin-token", nil)
	body = decodeMessagesResponse(t, rec)
	retryData, retryOK := body["data"].(map[string]any)
	if rec.Code != http.StatusOK || body["success"] != true || !retryOK || len(retryData) != 0 {
		t.Fatalf("retry success = %d %+v", rec.Code, body)
	}
	last = requests[len(requests)-1]
	if last != "POST /message/api/v1/admin/email/job-1/retry?" {
		t.Fatalf("forwarded retry request = %q", last)
	}

	mode = "invalid-state"
	rec = doMessagesHTTP(server, http.MethodPost, "/api/admin/messages/email-jobs/job-1/retry", "admin-token", nil)
	body = decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusConflict || body["success"] != false || body["error"] != msgInvalidState {
		t.Fatalf("invalid_email_state mapping = %d %+v", rec.Code, body)
	}
	mode = "not-found"
	rec = doMessagesHTTP(server, http.MethodPost, "/api/admin/messages/email-jobs/job-1/retry", "admin-token", nil)
	body = decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusNotFound || body["success"] != false {
		t.Fatalf("not_found retry mapping = %d %+v", rec.Code, body)
	}
	mode = "rate-limit"
	rec = doMessagesHTTP(server, http.MethodPost, "/api/admin/messages/email-jobs/job-1/retry", "admin-token", nil)
	body = decodeMessagesResponse(t, rec)
	if rec.Code != http.StatusTooManyRequests || body["success"] != false {
		t.Fatalf("rate_limited retry mapping = %d %+v", rec.Code, body)
	}
}
