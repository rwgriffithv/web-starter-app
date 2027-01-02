package seed

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/speech"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
	"github.com/rwgriffithv/web-starter-app/server/internal/testdb"
)

type fakeSeedState struct {
	mu             sync.Mutex
	healthy        bool
	clients        map[string]clients.AuthClientInfo
	clientInputs   map[string]clients.UpsertClientInput
	users          map[string]*clients.IdentityUser
	passwords      map[string]string
	deleted        map[string]clients.IdentityUser
	createStatus   int
	createCalls    int
	clientPutCalls int
	purposes       map[string]clients.CapabilityPurpose
	profiles       map[string]clients.SpeechPhraseProfile
	profileInputs  map[string]clients.SpeechPhraseProfileInput
	profileCalls   []string
	contracts      map[string]string
}

func newFakeSeedState() *fakeSeedState {
	return &fakeSeedState{
		healthy:       true,
		clients:       map[string]clients.AuthClientInfo{},
		clientInputs:  map[string]clients.UpsertClientInput{},
		users:         map[string]*clients.IdentityUser{},
		passwords:     map[string]string{},
		deleted:       map[string]clients.IdentityUser{},
		purposes:      map[string]clients.CapabilityPurpose{},
		profiles:      map[string]clients.SpeechPhraseProfile{},
		profileInputs: map[string]clients.SpeechPhraseProfileInput{},
		contracts:     map[string]string{},
	}
}

func contractPurposeJSON(kind, name string) map[string]any {
	return map[string]any{
		"name": name, "audience": kind, "description": "seed test purpose",
		"defaultTtlSeconds": 600, "maxTtlSeconds": 3600,
		"claimSchema": map[string]any{
			"required":   []string{"scope"},
			"properties": map[string]any{"scope": map[string]any{"type": "string"}},
		},
		"revocable": true, "requireIntrospection": false, "maxMintsPerMinute": 60,
	}
}

func contractJSON(kind string, version int, names ...string) string {
	purposes := make([]any, 0, len(names))
	for _, name := range names {
		purposes = append(purposes, contractPurposeJSON(kind, name))
	}
	raw, _ := json.Marshal(map[string]any{"version": version, "audience": kind, "purposes": purposes})
	return string(raw)
}

func newFakeSeedUpstream(t *testing.T, state *fakeSeedState) *httptest.Server {
	t.Helper()
	contracts := map[string]string{
		"/media/api/v1/capability-contract": contractJSON("media", 1,
			"media_read_asset", "media_read_reference", "media_read_namespace", "media_upload"),
		"/speech/api/v1/capability-contract": contractJSON("speech", 1, "speech_stt"),
		"/message/api/v1/capability-contract": contractJSON("message", 3,
			clients.MessagePurposeBox, clients.MessagePurposeSend, clients.MessagePurposeNotifications,
			clients.MessagePurposeGroupManage, clients.MessagePurposeModeration),
	}
	state.contracts = contracts

	writeJSON := func(w http.ResponseWriter, status int, value any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(value)
	}
	writeErr := func(w http.ResponseWriter, status int, code string) {
		writeJSON(w, status, map[string]any{"error": code})
	}
	decode := func(r *http.Request) map[string]any {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		return body
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		state.mu.Lock()
		defer state.mu.Unlock()
		if contract, ok := state.contracts[r.URL.Path]; ok && r.Method == http.MethodGet {
			writeJSON(w, http.StatusOK, json.RawMessage(contract))
			return
		}
		if r.URL.Path == "/healthz" {
			if state.healthy {
				writeJSON(w, http.StatusOK, map[string]any{"status": "ok"})
			} else {
				writeErr(w, http.StatusServiceUnavailable, "unavailable")
			}
			return
		}
		if strings.HasPrefix(r.URL.Path, "/speech/api/v1/phrase-profiles/") {
			id := strings.TrimPrefix(r.URL.Path, "/speech/api/v1/phrase-profiles/")
			switch r.Method {
			case http.MethodGet:
				state.profileCalls = append(state.profileCalls, id)
				profile, ok := state.profiles[id]
				if !ok {
					writeErr(w, http.StatusNotFound, "not_found")
					return
				}
				writeJSON(w, http.StatusOK, profile)
				return
			case http.MethodPut:
				var input clients.SpeechPhraseProfileInput
				_ = json.NewDecoder(r.Body).Decode(&input)
				state.profileInputs[id] = input
				profile := clients.SpeechPhraseProfile{
					ID: id, Label: input.Label, Enabled: input.Enabled, Phrases: input.Phrases,
				}
				state.profiles[id] = profile
				writeJSON(w, http.StatusOK, profile)
				return
			default:
				writeErr(w, http.StatusMethodNotAllowed, "method_not_allowed")
				return
			}
		}
		if strings.HasPrefix(r.URL.Path, "/auth/api/v1/admin/clients/") {
			id := strings.TrimPrefix(r.URL.Path, "/auth/api/v1/admin/clients/")
			switch r.Method {
			case http.MethodGet:
				info, ok := state.clients[id]
				if !ok {
					writeErr(w, http.StatusNotFound, "not_found")
					return
				}
				writeJSON(w, http.StatusOK, info)
			case http.MethodPut:
				state.clientPutCalls++
				var input clients.UpsertClientInput
				_ = json.NewDecoder(r.Body).Decode(&input)
				state.clientInputs[id] = input
				info := clients.AuthClientInfo{
					ClientID: id, Name: input.Name, Kind: input.Kind, Enabled: input.Enabled,
					Audiences: input.Audiences, Scopes: input.Scopes,
				}
				state.clients[id] = info
				writeJSON(w, http.StatusOK, info)
			default:
				writeErr(w, http.StatusMethodNotAllowed, "method_not_allowed")
			}
			return
		}
		if r.URL.Path == "/auth/api/v1/admin/users" {
			if r.Method == http.MethodPost {
				state.createCalls++
				if state.createStatus != 0 {
					writeErr(w, state.createStatus, "username_taken")
					return
				}
				body := decode(r)
				username, _ := body["username"].(string)
				name, _ := body["name"].(string)
				password, _ := body["password"].(string)
				sub := "sub-" + username
				user := clients.IdentityUser{
					Sub: sub, Username: username, Name: name, IsActive: true,
					CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z",
				}
				state.users[sub] = &user
				state.passwords[sub] = password
				writeJSON(w, http.StatusCreated, user)
				return
			}
			if r.Method == http.MethodGet {
				query := r.URL.Query()
				username := query.Get("username")
				deleted := query.Get("deleted") == "true"
				items := []clients.IdentityUser{}
				if deleted {
					for _, user := range state.deleted {
						if username == "" || user.Username == username {
							items = append(items, user)
						}
					}
				} else {
					for _, user := range state.users {
						if username == "" || user.Username == username {
							items = append(items, *user)
						}
					}
				}
				writeJSON(w, http.StatusOK, map[string]any{
					"items": items, "total": len(items), "limit": 20, "offset": 0,
				})
				return
			}
		}
		if strings.HasPrefix(r.URL.Path, "/auth/api/v1/admin/users/") {
			rest := strings.TrimPrefix(r.URL.Path, "/auth/api/v1/admin/users/")
			parts := strings.Split(rest, "/")
			sub := parts[0]
			user, ok := state.users[sub]
			if !ok {
				user = state.users["sub-"+sub]
				if user != nil {
					sub = user.Sub
					ok = true
				}
			}
			if !ok {
				writeErr(w, http.StatusNotFound, "not_found")
				return
			}
			if len(parts) == 2 && parts[1] == "password" && r.Method == http.MethodPost {
				body := decode(r)
				changed := false
				if password, _ := body["password"].(string); state.passwords[sub] != password {
					state.passwords[sub] = password
					changed = true
				}
				writeJSON(w, http.StatusOK, map[string]any{"success": true, "changed": changed})
				return
			}
			if len(parts) == 1 && r.Method == http.MethodPatch {
				body := decode(r)
				if active, ok := body["isActive"].(bool); ok {
					user.IsActive = active
				}
				writeJSON(w, http.StatusOK, user)
				return
			}
		}
		if strings.HasPrefix(r.URL.Path, "/auth/api/v1/admin/capability-purposes/") {
			rest := strings.TrimPrefix(r.URL.Path, "/auth/api/v1/admin/capability-purposes/")
			if strings.HasSuffix(rest, "/minters") && r.Method == http.MethodPut {
				name := strings.TrimSuffix(rest, "/minters")
				current, ok := state.purposes[name]
				if !ok {
					writeErr(w, http.StatusNotFound, "not_found")
					return
				}
				body := decode(r)
				current.ServiceMinters = stringSlice(body["serviceMinters"])
				current.SessionMinters = stringSlice(body["sessionMinters"])
				state.purposes[name] = current
				writeJSON(w, http.StatusOK, current)
				return
			}
			name := rest
			switch r.Method {
			case http.MethodGet:
				current, ok := state.purposes[name]
				if !ok {
					writeErr(w, http.StatusNotFound, "not_found")
					return
				}
				writeJSON(w, http.StatusOK, current)
			case http.MethodPut:
				var input clients.CapabilityPurposeInput
				_ = json.NewDecoder(r.Body).Decode(&input)
				description := ""
				if input.Description != nil {
					description = *input.Description
				}
				current := clients.CapabilityPurpose{
					Name: name, Audience: input.Audience, Description: description,
					DefaultTTLSeconds: input.DefaultTTLSeconds, MaxTTLSeconds: input.MaxTTLSeconds,
					ClaimSchema: input.ClaimSchema, Revocable: input.Revocable,
					RequireIntrospection: input.RequireIntrospection,
					MaxMintsPerMinute:    input.MaxMintsPerMinute, Enabled: input.Enabled,
					ServiceMinters: append([]string{}, input.ServiceMinters...),
					SessionMinters: append([]string{}, input.SessionMinters...),
				}
				state.purposes[name] = current
				writeJSON(w, http.StatusOK, current)
			default:
				writeErr(w, http.StatusMethodNotAllowed, "method_not_allowed")
			}
			return
		}
		writeErr(w, http.StatusNotFound, "not_found")
	}))
	t.Cleanup(server.Close)
	return server
}

func stringSlice(value any) []string {
	items, _ := value.([]any)
	out := []string{}
	for _, item := range items {
		if text, ok := item.(string); ok {
			out = append(out, text)
		}
	}
	return out
}

func resetSeedTiming(t *testing.T) {
	t.Helper()
	oldHealthAttempts, oldHealthDelay := healthAttempts, healthDelay
	oldAdminAttempts, oldAdminDelay := adminAttempts, adminDelay
	oldContractAttempts, oldContractDelay := contractAttempts, contractDelay
	healthAttempts, healthDelay = 1, 0
	adminAttempts, adminDelay = 1, 0
	contractAttempts, contractDelay = 1, 0
	t.Cleanup(func() {
		healthAttempts, healthDelay = oldHealthAttempts, oldHealthDelay
		adminAttempts, adminDelay = oldAdminAttempts, oldAdminDelay
		contractAttempts, contractDelay = oldContractAttempts, oldContractDelay
	})
}

func setSeedEnv(t *testing.T, serverURL, databaseURL string) {
	t.Helper()
	values := map[string]string{
		"DATABASE_URL":                     databaseURL,
		"AUTH_SERVICE_URL":                 serverURL,
		"AUTH_API_TOKEN":                   "auth-token",
		"AUTH_CLIENT_ID":                   "app",
		"AUTH_CLIENT_AUDIENCES":            "app,extra",
		"APP_NAME":                         "Seed Test App",
		"ADMIN_USERNAME":                   "admin",
		"ADMIN_PASSWORD":                   "admin-password",
		"ADMIN_NAME":                       "Administrator",
		"MEDIA_SERVICE_URL":                serverURL,
		"MEDIA_API_TOKEN":                  "media-token",
		"MEDIA_CAPABILITY_SESSION_MINTERS": "media-session",
		"MEDIA_CAPABILITY_SERVICE_MINTERS": "media-service",
		"AUTH_VERIFIER_CLIENT_SECRET":      "verifier-secret",
		"SPEECH_SERVICE_URL":               serverURL,
		"SPEECH_API_TOKEN":                 "speech-token",
		"SPEECH_INTERRUPT_PROFILE":         "",
		"MESSAGE_SERVICE_URL":              serverURL,
		"MESSAGE_API_TOKEN":                "message-token",
	}
	for key, value := range values {
		t.Setenv(key, value)
	}
}

func newSeedTestStore(t *testing.T) (*store.Store, string) {
	t.Helper()
	databaseURL := testdb.DSN(t)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	st, err := store.Open(ctx, store.Options{DSN: databaseURL})
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	if err := st.Startup(ctx, nil); err != nil {
		_ = st.Close()
		t.Fatalf("startup store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st, databaseURL
}

func TestParseContractValidationAndErrorMessages(t *testing.T) {
	valid := contractJSON("media", 1, "media_upload")
	parsed, err := parseContract([]byte(valid), "media", 1, false)
	if err != nil || parsed.Version != 1 || parsed.Audience != "media" || len(parsed.Purposes) != 1 {
		t.Fatalf("parseContract valid = %+v, %v", parsed, err)
	}
	if _, err := parseContract([]byte(contractJSON("media", 2, "media_upload")), "media", 1, false); err == nil ||
		!strings.Contains(err.Error(), "unsupported media capability contract version") {
		t.Fatalf("version mismatch error = %v", err)
	}
	if _, err := parseContract([]byte(contractJSON("message", 1, "speech_stt")), "speech", 1, true); err == nil ||
		!strings.Contains(err.Error(), "audience") {
		t.Fatalf("wrong audience error = %v", err)
	}
	if _, err := parseContract([]byte(`{"version":1,"purposes":[]}`), "speech", 1, false); err == nil {
		t.Fatal("empty purposes accepted")
	}
	duplicate := `{"version":1,"audience":"speech","purposes":[` +
		`{"name":"p","audience":"speech","defaultTtlSeconds":1,"maxTtlSeconds":2,"claimSchema":{"properties":{"x":{"type":"string"}}},"revocable":true,"requireIntrospection":false,"maxMintsPerMinute":1},` +
		`{"name":"p","audience":"speech","defaultTtlSeconds":1,"maxTtlSeconds":2,"claimSchema":{"properties":{"x":{"type":"string"}}},"revocable":true,"requireIntrospection":false,"maxMintsPerMinute":1}]}`
	if _, err := parseContract([]byte(duplicate), "speech", 1, true); err == nil {
		t.Fatal("duplicate purpose accepted")
	}
	invalidSchema := `{"version":1,"audience":"speech","purposes":[` +
		`{"name":"p","audience":"speech","defaultTtlSeconds":1,"maxTtlSeconds":2,"claimSchema":{"properties":{"x":{"type":"string","bogus":true}}},"revocable":true,"requireIntrospection":false,"maxMintsPerMinute":1}]}`
	if _, err := parseContract([]byte(invalidSchema), "speech", 1, true); err == nil {
		t.Fatal("invalid claim schema key accepted")
	}
	if _, err := parseContract([]byte(`not json`), "speech", 1, true); err == nil {
		t.Fatal("malformed contract accepted")
	}
}

func TestPurposeDriftComparesNormalizedSchemasStructurally(t *testing.T) {
	expected := capabilityPurpose{
		Name: "media_upload", Audience: "media", DefaultTTLSeconds: 600, MaxTTLSeconds: 3600,
		ClaimSchema: json.RawMessage(`{"required":["asset_id"],"properties":{"asset_id":{"type":"string"}}}`),
		Revocable:   true, MaxMintsPerMinute: 60,
	}
	registered := clients.CapabilityPurpose{
		Name: "media_upload", Audience: "media", Enabled: true, DefaultTTLSeconds: 600, MaxTTLSeconds: 3600,
		ClaimSchema: json.RawMessage(`{ "properties": { "asset_id": { "type": "string" } }, "required": ["asset_id"] }`),
		Revocable:   true, MaxMintsPerMinute: 60,
	}
	if drift := purposeDrift(expected, registered); len(drift) != 0 {
		t.Fatalf("normalized schema drift = %+v", drift)
	}

	changed := registered
	changed.ClaimSchema = json.RawMessage(`{"required":["asset_id"],"properties":{"asset_id":{"type":"number"}}}`)
	drift := purposeDrift(expected, changed)
	if len(drift) != 1 || drift[0].field != "claimSchema" || !strings.Contains(drift[0].actual, "number") {
		t.Fatalf("schema drift = %+v", drift)
	}
	changed = registered
	changed.MaxTTLSeconds = 7200
	changed.Enabled = false
	drift = purposeDrift(expected, changed)
	if len(drift) != 2 {
		t.Fatalf("field drift = %+v", drift)
	}
	message := driftMessage("media", "media_upload", drift)
	if !strings.Contains(message, "media purpose \"media_upload\" drifts") || !strings.Contains(message, "maxTtlSeconds") {
		t.Fatalf("driftMessage = %q", message)
	}
}

func TestClientDrift(t *testing.T) {
	existing := clients.AuthClientInfo{
		Name: "App", Kind: "first_party", Enabled: true, Audiences: []string{"app", "extra"},
	}
	if drift := clientDrift(existing, "App", []string{"extra", "app"}); len(drift) != 0 {
		t.Fatalf("compatible client drift = %v", drift)
	}
	existing.Kind = "third_party"
	existing.Enabled = false
	existing.Scopes = map[string][]string{"read": {"x"}}
	drift := clientDrift(existing, "Other", []string{"app"})
	joined := strings.Join(drift, "\n")
	for _, snippet := range []string{"name is", `kind is "third_party"`, "client is disabled", "audiences are", "scopes are configured"} {
		if !strings.Contains(joined, snippet) {
			t.Errorf("clientDrift missing %q in %q", snippet, joined)
		}
	}
}

func newSeedProfileFixture(t *testing.T) (*fakeSeedState, *clients.SpeechClient, *store.Store) {
	t.Helper()
	state := newFakeSeedState()
	server := newFakeSeedUpstream(t, state)
	st, _ := newSeedTestStore(t)
	return state, clients.NewSpeechClient(server.URL, "speech-token"), st
}

func storedInterruptProfile(t *testing.T, st *store.Store) (string, bool) {
	t.Helper()
	value, present, err := st.SiteConfig(context.Background(), speech.ActiveInterruptProfileKey)
	if err != nil {
		t.Fatalf("read stored active profile: %v", err)
	}
	return value, present
}

func TestSeedActiveInterruptProfileDefaultUsesExistingProfile(t *testing.T) {
	state, speechClient, st := newSeedProfileFixture(t)
	state.profiles[defaultInterruptProfileID] = clients.SpeechPhraseProfile{
		ID: defaultInterruptProfileID, Label: "Admin edited", Enabled: true, Phrases: []string{"halt"},
	}
	result, err := seedActiveInterruptProfile(context.Background(), st, speechClient, "")
	if err != nil || result.status != "seeded" || result.profile != defaultInterruptProfileID {
		t.Fatalf("seeded default with existing profile = %+v, %v", result, err)
	}
	if len(state.profileInputs) != 0 {
		t.Fatalf("existing default profile was rewritten: %+v", state.profileInputs)
	}
	profile := state.profiles[defaultInterruptProfileID]
	if profile.Label != "Admin edited" || !profile.Enabled || strings.Join(profile.Phrases, ",") != "halt" {
		t.Fatalf("existing default profile changed: %+v", profile)
	}
	if value, present := storedInterruptProfile(t, st); !present || value != defaultInterruptProfileID {
		t.Fatalf("stored active profile = %q present=%v", value, present)
	}
}

func TestSeedActiveInterruptProfileDefaultCreatesOnlyWhenMissing(t *testing.T) {
	for _, envValue := range []string{"", "  ", defaultInterruptProfileID} {
		t.Run("env="+envValue, func(t *testing.T) {
			state, speechClient, st := newSeedProfileFixture(t)
			result, err := seedActiveInterruptProfile(context.Background(), st, speechClient, envValue)
			if err != nil || result.status != "seeded" || result.profile != defaultInterruptProfileID {
				t.Fatalf("created default = %+v, %v", result, err)
			}
			input, ok := state.profileInputs[defaultInterruptProfileID]
			if !ok || input.Label != defaultInterruptProfileLabel || !input.Enabled ||
				strings.Join(input.Phrases, ",") != "stop,cancel" {
				t.Fatalf("created default input = %+v ok=%v", input, ok)
			}
			if value, present := storedInterruptProfile(t, st); !present || value != defaultInterruptProfileID {
				t.Fatalf("stored active profile = %q present=%v", value, present)
			}
		})
	}
}

func TestSeedActiveInterruptProfileDefaultFailures(t *testing.T) {
	t.Run("disabled profile", func(t *testing.T) {
		state, speechClient, st := newSeedProfileFixture(t)
		state.profiles[defaultInterruptProfileID] = clients.SpeechPhraseProfile{
			ID: defaultInterruptProfileID, Label: "Interrupt", Enabled: false, Phrases: []string{"stop"},
		}
		if _, err := seedActiveInterruptProfile(context.Background(), st, speechClient, ""); err == nil ||
			!strings.Contains(err.Error(), "disabled") {
			t.Fatalf("disabled default profile error = %v", err)
		}
		if len(state.profileInputs) != 0 {
			t.Fatalf("disabled profile was rewritten: %+v", state.profileInputs)
		}
		if value, present := storedInterruptProfile(t, st); present {
			t.Fatalf("disabled default wrote selection %q", value)
		}
	})

	t.Run("invalid explicit id", func(t *testing.T) {
		state, speechClient, st := newSeedProfileFixture(t)
		if _, err := seedActiveInterruptProfile(context.Background(), st, speechClient, "Bad ID"); err == nil ||
			!strings.Contains(err.Error(), "invalid SPEECH_INTERRUPT_PROFILE") {
			t.Fatalf("invalid profile id error = %v", err)
		}
		if len(state.profileCalls) != 0 || len(state.profileInputs) != 0 {
			t.Fatalf("invalid id reached speech service: gets=%v puts=%v", state.profileCalls, state.profileInputs)
		}
		if value, present := storedInterruptProfile(t, st); present {
			t.Fatalf("invalid id wrote selection %q", value)
		}
	})
}

func TestSeedActiveInterruptProfileExplicitCustomProfile(t *testing.T) {
	t.Run("existing enabled", func(t *testing.T) {
		state, speechClient, st := newSeedProfileFixture(t)
		state.profiles["custom_1"] = clients.SpeechPhraseProfile{
			ID: "custom_1", Label: "Custom", Enabled: true, Phrases: []string{"stop now"},
		}
		result, err := seedActiveInterruptProfile(context.Background(), st, speechClient, "custom_1")
		if err != nil || result.status != "seeded" || result.profile != "custom_1" {
			t.Fatalf("custom profile = %+v, %v", result, err)
		}
		if len(state.profileInputs) != 0 {
			t.Fatalf("explicit custom profile was created or rewritten: %+v", state.profileInputs)
		}
		if len(state.profileCalls) != 1 || state.profileCalls[0] != "custom_1" {
			t.Fatalf("profile calls = %v", state.profileCalls)
		}
		if value, present := storedInterruptProfile(t, st); !present || value != "custom_1" {
			t.Fatalf("stored active profile = %q present=%v", value, present)
		}
	})

	t.Run("missing", func(t *testing.T) {
		state, speechClient, st := newSeedProfileFixture(t)
		if _, err := seedActiveInterruptProfile(context.Background(), st, speechClient, "custom_1"); err == nil ||
			!strings.Contains(err.Error(), "does not exist") {
			t.Fatalf("missing custom profile error = %v", err)
		}
		if len(state.profileInputs) != 0 {
			t.Fatalf("missing custom profile was created: %+v", state.profileInputs)
		}
		if value, present := storedInterruptProfile(t, st); present {
			t.Fatalf("missing custom profile wrote selection %q", value)
		}
	})
}

func TestSeedActiveInterruptProfilePreservesExistingSelection(t *testing.T) {
	t.Run("selected profile", func(t *testing.T) {
		state, speechClient, st := newSeedProfileFixture(t)
		if err := st.SetSiteConfig(context.Background(), speech.ActiveInterruptProfileKey, "interrupt"); err != nil {
			t.Fatal(err)
		}
		result, err := seedActiveInterruptProfile(context.Background(), st, speechClient, "custom_1")
		if err != nil || result.status != "existing" || result.profile != "interrupt" {
			t.Fatalf("existing selection = %+v, %v", result, err)
		}
		if len(state.profileCalls) != 0 || len(state.profileInputs) != 0 {
			t.Fatalf("existing selection reached speech service: gets=%v puts=%v", state.profileCalls, state.profileInputs)
		}
	})

	t.Run("explicit None", func(t *testing.T) {
		state, speechClient, st := newSeedProfileFixture(t)
		if err := st.SetSiteConfig(context.Background(), speech.ActiveInterruptProfileKey, ""); err != nil {
			t.Fatal(err)
		}
		result, err := seedActiveInterruptProfile(context.Background(), st, speechClient, "")
		if err != nil || result.status != "existing" || result.profile != "" {
			t.Fatalf("explicit None selection = %+v, %v", result, err)
		}
		if len(state.profileCalls) != 0 || len(state.profileInputs) != 0 {
			t.Fatalf("explicit None reached speech service: gets=%v puts=%v", state.profileCalls, state.profileInputs)
		}
		if value, present := storedInterruptProfile(t, st); !present || value != "" {
			t.Fatalf("explicit None changed to %q present=%v", value, present)
		}
	})

	t.Run("invalid stored value", func(t *testing.T) {
		state, speechClient, st := newSeedProfileFixture(t)
		if err := st.SetSiteConfig(context.Background(), speech.ActiveInterruptProfileKey, "invalid stored"); err != nil {
			t.Fatal(err)
		}
		result, err := seedActiveInterruptProfile(context.Background(), st, speechClient, "interrupt")
		if err != nil || result.status != "existing" || result.profile != "" {
			t.Fatalf("invalid stored profile = %+v, %v", result, err)
		}
		if len(state.profileCalls) != 0 || len(state.profileInputs) != 0 {
			t.Fatalf("invalid stored selection reached speech service: gets=%v puts=%v", state.profileCalls, state.profileInputs)
		}
	})
}

func TestEnsureInitialAdminReconcilesExistingAndRejectsBannedOrTombstone(t *testing.T) {
	state := newFakeSeedState()
	server := newFakeSeedUpstream(t, state)
	auth := clients.NewAuthClient(server.URL, "auth-token", "app")
	cfg := seedEnvConfig{
		AppName: "App", AuthClientID: "app", AuthClientAudience: []string{"app"},
		AuthAPIToken: "auth-token", AdminUsername: "admin", AdminPassword: "new-password",
	}
	st, _ := newSeedTestStore(t)
	ctx := context.Background()

	// A compatible client already exists; registration should not upsert it.
	state.clients["app"] = clients.AuthClientInfo{
		ClientID: "app", Name: "App", Kind: "first_party", Enabled: true, Audiences: []string{"app"},
	}
	state.users["sub-existing"] = &clients.IdentityUser{
		Sub: "sub-existing", Username: "admin", Name: "Old", IsActive: false,
		CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z",
	}
	state.passwords["sub-existing"] = "old-password"
	result, err := ensureInitialAdmin(ctx, auth, st, cfg, false)
	if err != nil || result.status != adminExists || result.username != "admin" {
		t.Fatalf("existing admin = %+v, %v", result, err)
	}
	if state.passwords["sub-existing"] != "new-password" || !state.users["sub-existing"].IsActive {
		t.Fatalf("existing admin was not reconciled: password=%q active=%v",
			state.passwords["sub-existing"], state.users["sub-existing"].IsActive)
	}
	if role, err := st.UserRole(ctx, "sub-existing"); err != nil || role != store.RoleAdmin {
		t.Fatalf("existing admin role = %q, %v", role, err)
	}
	if state.clientPutCalls != 0 {
		t.Fatalf("existing client was upserted %d times", state.clientPutCalls)
	}

	bannedUntil := int64(4102444800)
	state.users["sub-banned"] = &clients.IdentityUser{
		Sub: "sub-banned", Username: "banned", Name: "Banned", IsActive: true,
		BannedUntil: &bannedUntil, CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z",
	}
	cfg.AdminUsername = "banned"
	if result, err := ensureInitialAdmin(ctx, auth, st, cfg, false); err == nil || result.status != adminUnavailable {
		t.Fatalf("banned admin = %+v, %v", result, err)
	}

	deletedName := "2026-01-01T00:00:00Z"
	state.deleted["sub-deleted"] = clients.IdentityUser{
		Sub: "sub-deleted", Username: "gone", Name: "Gone", IsActive: false,
		DeletedAt: &deletedName, CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z",
	}
	cfg.AdminUsername = "gone"
	if result, err := ensureInitialAdmin(ctx, auth, st, cfg, false); err == nil || result.status != adminUnavailable {
		t.Fatalf("tombstoned admin = %+v, %v", result, err)
	}

	// Another account already exists; first-admin creation must be skipped.
	state.users["sub-other"] = &clients.IdentityUser{
		Sub: "sub-other", Username: "someone", Name: "Someone", IsActive: true,
		CreatedAt: "2026-01-01T00:00:00Z", UpdatedAt: "2026-01-01T00:00:00Z",
	}
	cfg.AdminUsername = "fresh"
	createsBefore := state.createCalls
	result, err = ensureInitialAdmin(ctx, auth, st, cfg, false)
	if err != nil || result.status != adminSkippedExistingUsers || state.createCalls != createsBefore {
		t.Fatalf("skipped existing users = %+v, err=%v creates=%d", result, err, state.createCalls-createsBefore)
	}
}

func TestSeedRunStrictSucceedsWithFakeUpstreams(t *testing.T) {
	resetSeedTiming(t)
	state := newFakeSeedState()
	server := newFakeSeedUpstream(t, state)
	_, databaseURL := newSeedTestStore(t)
	setSeedEnv(t, server.URL, databaseURL)
	// Use a closed store handle for the seed itself; newSeedTestStore cleanup
	// only removes the temp directory after the test.
	ctx := context.Background()
	if err := Run(ctx, Options{}); err != nil {
		t.Fatalf("Run strict = %v", err)
	}

	state.mu.Lock()
	defer state.mu.Unlock()
	input, ok := state.clientInputs["app"]
	if !ok || input.Name != "Seed Test App" || input.Kind != "first_party" || !input.Enabled ||
		strings.Join(input.Audiences, ",") != "app,extra" {
		t.Fatalf("registered client = %+v, ok=%v", input, ok)
	}
	user, ok := state.users["sub-admin"]
	if !ok || state.passwords["sub-admin"] != "admin-password" {
		t.Fatalf("created admin = %+v, ok=%v", user, ok)
	}
	for _, name := range []string{
		"media_read_asset", "media_read_reference", "media_read_namespace", "media_upload",
		"speech_stt", "message_box", "message_send", "message_notifications",
		"message_group_manage", "message_moderation",
	} {
		purpose, ok := state.purposes[name]
		if !ok || !purpose.Enabled {
			t.Errorf("purpose %q was not registered: %+v", name, purpose)
		}
		if name == "media_upload" {
			if !strings.Contains(strings.Join(purpose.SessionMinters, ","), "app") ||
				!strings.Contains(strings.Join(purpose.SessionMinters, ","), "media-session") ||
				!strings.Contains(strings.Join(purpose.ServiceMinters, ","), "media-service") {
				t.Errorf("media minters = %+v", purpose)
			}
		}
	}
	profileInput, ok := state.profileInputs[defaultInterruptProfileID]
	if !ok || profileInput.Label != defaultInterruptProfileLabel || !profileInput.Enabled ||
		strings.Join(profileInput.Phrases, ",") != "stop,cancel" {
		t.Errorf("created default profile = %+v, ok=%v", profileInput, ok)
	}
	if len(state.profileCalls) != 2 ||
		state.profileCalls[0] != defaultInterruptProfileID ||
		state.profileCalls[1] != defaultInterruptProfileID {
		t.Errorf("profile verification calls = %v", state.profileCalls)
	}

	st, err := store.Open(ctx, store.Options{DSN: databaseURL})
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if role, err := st.UserRole(ctx, "sub-admin"); err != nil || role != store.RoleAdmin {
		t.Fatalf("admin role = %q, %v", role, err)
	}
	if value, present, err := st.SiteConfig(ctx, speech.ActiveInterruptProfileKey); err != nil || !present || value != "interrupt" {
		t.Fatalf("stored active profile = %q present=%v err=%v", value, present, err)
	}
}

func TestSeedRunStrictFailsAndBestEffortContinues(t *testing.T) {
	resetSeedTiming(t)
	ctx := context.Background()

	t.Run("health failure", func(t *testing.T) {
		state := newFakeSeedState()
		state.healthy = false
		server := newFakeSeedUpstream(t, state)
		st, databaseURL := newSeedTestStore(t)
		_ = st
		setSeedEnv(t, server.URL, databaseURL)
		if err := Run(ctx, Options{}); err == nil || !strings.Contains(err.Error(), "auth health") {
			t.Fatalf("strict health failure = %v", err)
		}
	})

	t.Run("missing admin username", func(t *testing.T) {
		state := newFakeSeedState()
		server := newFakeSeedUpstream(t, state)
		st, databaseURL := newSeedTestStore(t)
		_ = st
		setSeedEnv(t, server.URL, databaseURL)
		t.Setenv("ADMIN_USERNAME", "")
		if err := Run(ctx, Options{}); err == nil || !strings.Contains(err.Error(), "ADMIN_USERNAME") {
			t.Fatalf("strict missing admin = %v", err)
		}
	})

	t.Run("best effort continues after failures", func(t *testing.T) {
		state := newFakeSeedState()
		state.healthy = false
		state.createStatus = http.StatusConflict
		server := newFakeSeedUpstream(t, state)
		st, databaseURL := newSeedTestStore(t)
		_ = st
		setSeedEnv(t, server.URL, databaseURL)
		if err := Run(ctx, Options{BestEffort: true}); err != nil {
			t.Fatalf("best-effort Run = %v", err)
		}
	})
}

func TestSeedRunRequiresAuthURLAndSkipsAbsentOptionalServices(t *testing.T) {
	resetSeedTiming(t)
	ctx := context.Background()

	t.Run("missing auth url", func(t *testing.T) {
		state := newFakeSeedState()
		server := newFakeSeedUpstream(t, state)
		_, databaseURL := newSeedTestStore(t)
		setSeedEnv(t, server.URL, databaseURL)
		t.Setenv("AUTH_SERVICE_URL", "")
		if err := Run(ctx, Options{}); err == nil || !strings.Contains(err.Error(), "AUTH_SERVICE_URL") {
			t.Fatalf("missing auth URL error = %v", err)
		}
	})

	t.Run("core only skips optional contracts and profile", func(t *testing.T) {
		state := newFakeSeedState()
		server := newFakeSeedUpstream(t, state)
		_, databaseURL := newSeedTestStore(t)
		setSeedEnv(t, server.URL, databaseURL)
		for _, key := range []string{"MEDIA_SERVICE_URL", "SPEECH_SERVICE_URL", "MESSAGE_SERVICE_URL"} {
			t.Setenv(key, "")
		}
		if err := Run(ctx, Options{}); err != nil {
			t.Fatalf("core-only Run = %v", err)
		}
		state.mu.Lock()
		defer state.mu.Unlock()
		if len(state.purposes) != 0 {
			t.Fatalf("optional purposes registered without optional services: %+v", state.purposes)
		}
		if len(state.profileInputs) != 0 || len(state.profileCalls) != 0 {
			t.Fatalf("speech profile touched without speech: inputs=%+v calls=%v", state.profileInputs, state.profileCalls)
		}
		if _, ok := state.users["sub-admin"]; !ok {
			t.Fatal("core admin was not seeded")
		}
	})

	t.Run("each optional service registers independently", func(t *testing.T) {
		for _, configured := range []string{"MEDIA_SERVICE_URL", "SPEECH_SERVICE_URL", "MESSAGE_SERVICE_URL"} {
			t.Run(configured, func(t *testing.T) {
				state := newFakeSeedState()
				server := newFakeSeedUpstream(t, state)
				_, databaseURL := newSeedTestStore(t)
				setSeedEnv(t, server.URL, databaseURL)
				for _, key := range []string{"MEDIA_SERVICE_URL", "SPEECH_SERVICE_URL", "MESSAGE_SERVICE_URL"} {
					if key != configured {
						t.Setenv(key, "")
					}
				}
				if err := Run(ctx, Options{}); err != nil {
					t.Fatalf("Run with only %s = %v", configured, err)
				}
				state.mu.Lock()
				defer state.mu.Unlock()
				if len(state.purposes) == 0 {
					t.Fatalf("%s configured but no contract registered", configured)
				}
				if configured == "SPEECH_SERVICE_URL" && len(state.profileInputs) == 0 {
					t.Fatal("speech configured but interrupt profile was not seeded")
				}
				if configured != "SPEECH_SERVICE_URL" && len(state.profileCalls) != 0 {
					t.Fatalf("speech profile touched without speech: %v", state.profileCalls)
				}
			})
		}
	})
}

func TestRegisterContractRequiresVerifierSecretForIntrospection(t *testing.T) {
	resetSeedTiming(t)
	state := newFakeSeedState()
	server := newFakeSeedUpstream(t, state)
	introspectionContract := `{"version":1,"audience":"media","purposes":[` +
		`{"name":"media_upload","audience":"media","defaultTtlSeconds":600,"maxTtlSeconds":3600,` +
		`"claimSchema":{"properties":{"scope":{"type":"string"}}},"revocable":true,` +
		`"requireIntrospection":true,"maxMintsPerMinute":60}]}`
	state.contracts["/media/api/v1/capability-contract"] = introspectionContract
	ctx := context.Background()
	media := clients.NewMediaClient(server.URL, "media-token")
	auth := clients.NewAuthClient(server.URL, "auth-token", "app")
	opts := contractRegistration{
		kind: "media", version: 1, expectedAudience: "media", appClientID: "app",
		auth: auth, fetch: mediaContractFetcher(media, seedEnvConfig{MediaAPIToken: "media-token"}),
	}
	if _, err := registerContract(ctx, opts); err == nil || !strings.Contains(err.Error(), "AUTH_VERIFIER_CLIENT_SECRET") {
		t.Fatalf("introspection without verifier secret = %v", err)
	}
	opts.verifierClientSecret = "verifier-secret"
	if _, err := registerContract(ctx, opts); err != nil {
		t.Fatalf("introspection with verifier secret = %v", err)
	}
}

func TestSeedRunOptionalContractFailureStrictVsBestEffort(t *testing.T) {
	resetSeedTiming(t)
	ctx := context.Background()
	for _, tc := range []struct {
		kind string
		path string
	}{
		{"media", "/media/api/v1/capability-contract"},
		{"speech", "/speech/api/v1/capability-contract"},
		{"message", "/message/api/v1/capability-contract"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			t.Run("strict fails", func(t *testing.T) {
				state := newFakeSeedState()
				server := newFakeSeedUpstream(t, state)
				_, databaseURL := newSeedTestStore(t)
				setSeedEnv(t, server.URL, databaseURL)
				state.contracts[tc.path] = `{"version":999}`
				err := Run(ctx, Options{})
				if err == nil || !strings.Contains(err.Error(), tc.kind+" capability contract") {
					t.Fatalf("strict %s contract failure = %v", tc.kind, err)
				}
			})
			t.Run("best effort continues", func(t *testing.T) {
				state := newFakeSeedState()
				server := newFakeSeedUpstream(t, state)
				_, databaseURL := newSeedTestStore(t)
				setSeedEnv(t, server.URL, databaseURL)
				state.contracts[tc.path] = `{"version":999}`
				if err := Run(ctx, Options{BestEffort: true}); err != nil {
					t.Fatalf("best-effort %s contract failure = %v", tc.kind, err)
				}
				state.mu.Lock()
				defer state.mu.Unlock()
				if _, ok := state.users["sub-admin"]; !ok {
					t.Fatal("core admin was not seeded")
				}
			})
		})
	}
}
