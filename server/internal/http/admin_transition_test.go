package http

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/config"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

type adminAuthUserState struct {
	user    clients.IdentityUser
	deleted bool
}

type adminAuthFixture struct {
	mu                 sync.Mutex
	users              map[string]*adminAuthUserState
	activeMutations    int
	maxActiveMutations int
	mutationDelay      time.Duration
	mutations          []string
}

func newAdminAuthFixture(subs ...string) *adminAuthFixture {
	fixture := &adminAuthFixture{users: map[string]*adminAuthUserState{}}
	for _, sub := range subs {
		fixture.users[sub] = &adminAuthUserState{user: clients.IdentityUser{
			Sub: sub, Username: sub, Name: sub, IsActive: true,
			CreatedAt: "2026-01-01T00:00:00Z",
		}}
	}
	return fixture
}

func (f *adminAuthFixture) beginMutation(label string) time.Duration {
	f.mu.Lock()
	f.activeMutations++
	if f.activeMutations > f.maxActiveMutations {
		f.maxActiveMutations = f.activeMutations
	}
	f.mutations = append(f.mutations, label)
	delay := f.mutationDelay
	f.mu.Unlock()
	return delay
}

func (f *adminAuthFixture) endMutation() {
	f.mu.Lock()
	f.activeMutations--
	f.mu.Unlock()
}

func (f *adminAuthFixture) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	write := func(status int, value any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(value)
	}
	const prefix = "/auth/api/v1/admin/users/"
	if !strings.HasPrefix(r.URL.Path, prefix) {
		write(http.StatusNotFound, map[string]any{"error": "not_found"})
		return
	}
	rest := strings.TrimPrefix(r.URL.Path, prefix)
	parts := strings.Split(rest, "/")
	sub := parts[0]
	switch {
	case r.Method == http.MethodGet && len(parts) == 1:
		f.mu.Lock()
		state, ok := f.users[sub]
		if !ok || state.deleted {
			f.mu.Unlock()
			write(http.StatusNotFound, map[string]any{"error": "not_found"})
			return
		}
		user := state.user
		f.mu.Unlock()
		write(http.StatusOK, user)
	case r.Method == http.MethodDelete && len(parts) == 1:
		delay := f.beginMutation("delete:" + sub)
		time.Sleep(delay)
		defer f.endMutation()
		f.mu.Lock()
		state, ok := f.users[sub]
		if !ok || state.deleted {
			f.mu.Unlock()
			write(http.StatusNotFound, map[string]any{"error": "not_found"})
			return
		}
		state.deleted = true
		f.mu.Unlock()
		write(http.StatusOK, map[string]any{})
	case r.Method == http.MethodPost && len(parts) == 2 && parts[1] == "ban":
		delay := f.beginMutation("ban:" + sub)
		var body struct {
			DurationSeconds int64  `json:"durationSeconds"`
			Reason          string `json:"reason"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		time.Sleep(delay)
		defer f.endMutation()
		f.mu.Lock()
		state, ok := f.users[sub]
		if !ok || state.deleted {
			f.mu.Unlock()
			write(http.StatusNotFound, map[string]any{"error": "not_found"})
			return
		}
		until := time.Now().Add(time.Duration(body.DurationSeconds) * time.Second).Unix()
		state.user.BannedUntil = &until
		if body.Reason != "" {
			reason := body.Reason
			state.user.BanReason = &reason
		}
		f.mu.Unlock()
		write(http.StatusOK, map[string]any{})
	default:
		write(http.StatusNotFound, map[string]any{"error": "not_found"})
	}
}

func newAdminTransitionTestApp(t *testing.T, fixture *adminAuthFixture) (*Server, *store.Store) {
	t.Helper()
	authServer := httptest.NewServer(fixture)
	t.Cleanup(authServer.Close)
	st := openHTTPTestStore(t)
	cfg := config.Config{
		AppName: "ContractApp", DatabaseURL: "postgres://test/test",
		AuthServiceURL: authServer.URL, AuthAPIToken: "auth-token", AuthClientID: "app",
		MediaServiceURL: "http://127.0.0.1:1", MessageServiceURL: "", SpeechServiceURL: "",
	}
	return New(cfg, st, nil, nil, nil, nil), st
}

func adminTransitionRequest(method, sub, actor, body string, timeout time.Duration) (*http.Request, context.CancelFunc) {
	ctx := context.Background()
	var cancel context.CancelFunc = func() {}
	if timeout > 0 {
		ctx, cancel = context.WithTimeout(ctx, timeout)
	}
	ctx = context.WithValue(ctx, ctxKeyAuthResolution, authResolution{
		state: authResolutionAuthenticated,
		user:  &AppUser{Sub: actor, Role: "admin", Username: actor, Name: actor},
	})
	req := httptest.NewRequest(method, "http://app.test/api/admin/users/"+sub, bytes.NewBufferString(body))
	req = req.WithContext(ctx)
	req.SetPathValue("sub", sub)
	req.Header.Set("Content-Type", "application/json")
	return req, cancel
}

func runConcurrentAdminTransitions(t *testing.T, app *Server, first, second func() *httptest.ResponseRecorder) (*httptest.ResponseRecorder, *httptest.ResponseRecorder) {
	t.Helper()
	start := make(chan struct{})
	var wg sync.WaitGroup
	records := make([]*httptest.ResponseRecorder, 2)
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-start
		records[0] = first()
	}()
	go func() {
		defer wg.Done()
		<-start
		records[1] = second()
	}()
	close(start)
	wg.Wait()
	return records[0], records[1]
}

func requireOneAdminTransitionSuccess(t *testing.T, first, second *httptest.ResponseRecorder) {
	t.Helper()
	successes := 0
	rejections := 0
	for _, rec := range []*httptest.ResponseRecorder{first, second} {
		switch rec.Code {
		case http.StatusOK:
			successes++
		case http.StatusBadRequest:
			body := decodeBody(t, rec)
			errText, _ := body["error"].(string)
			if !strings.Contains(errText, "Cannot remove the last usable admin") &&
				!strings.Contains(errText, "Cannot ban the last usable admin") {
				t.Fatalf("unexpected rejection body: %s", rec.Body.String())
			}
			rejections++
		default:
			t.Fatalf("unexpected transition status=%d body=%s", rec.Code, rec.Body.String())
		}
	}
	if successes != 1 || rejections != 1 {
		t.Fatalf("successes=%d rejections=%d, want 1/1", successes, rejections)
	}
}

func TestConcurrentAdminDeleteAndBanKeepUsableAdmin(t *testing.T) {
	t.Run("delete vs ban", func(t *testing.T) {
		fixture := newAdminAuthFixture("sub-a", "sub-b")
		app, st := newAdminTransitionTestApp(t, fixture)
		fixture.mutationDelay = 100 * time.Millisecond
		ctx := context.Background()
		if err := st.SetUserRole(ctx, "sub-a", store.RoleAdmin); err != nil {
			t.Fatal(err)
		}
		if err := st.SetUserRole(ctx, "sub-b", store.RoleAdmin); err != nil {
			t.Fatal(err)
		}

		deleteA := func() *httptest.ResponseRecorder {
			req, cancel := adminTransitionRequest(http.MethodDelete, "sub-a", "sub-b", "", 0)
			defer cancel()
			rec := httptest.NewRecorder()
			app.handleAdminDeleteUser(rec, req)
			return rec
		}
		banB := func() *httptest.ResponseRecorder {
			req, cancel := adminTransitionRequest(http.MethodPost, "sub-b", "sub-a",
				`{"durationSeconds":3600,"reason":"test"}`, 0)
			defer cancel()
			rec := httptest.NewRecorder()
			app.handleAdminBanUser(rec, req)
			return rec
		}
		first, second := runConcurrentAdminTransitions(t, app, deleteA, banB)
		requireOneAdminTransitionSuccess(t, first, second)
		fixture.mu.Lock()
		maxActive := fixture.maxActiveMutations
		a := fixture.users["sub-a"]
		b := fixture.users["sub-b"]
		aDeleted, bDeleted := a.deleted, b.deleted
		now := time.Now().Unix()
		bUsable := b.user.BannedUntil == nil || *b.user.BannedUntil <= now
		fixture.mu.Unlock()
		if maxActive > 1 {
			t.Fatalf("max concurrent auth mutations = %d, want 1", maxActive)
		}
		if aDeleted && (bDeleted || !bUsable) {
			t.Fatalf("no usable admin remained: aDeleted=%v bDeleted=%v bUsable=%v", aDeleted, bDeleted, bUsable)
		}
		if !aDeleted && (bDeleted || bUsable) {
			t.Fatalf("expected ban of B to leave A as sole usable admin: aDeleted=%v bDeleted=%v bUsable=%v", aDeleted, bDeleted, bUsable)
		}
	})

	t.Run("delete vs delete", func(t *testing.T) {
		fixture := newAdminAuthFixture("sub-a", "sub-b")
		app, st := newAdminTransitionTestApp(t, fixture)
		fixture.mutationDelay = 100 * time.Millisecond
		ctx := context.Background()
		if err := st.SetUserRole(ctx, "sub-a", store.RoleAdmin); err != nil {
			t.Fatal(err)
		}
		if err := st.SetUserRole(ctx, "sub-b", store.RoleAdmin); err != nil {
			t.Fatal(err)
		}
		deleteA := func() *httptest.ResponseRecorder {
			req, cancel := adminTransitionRequest(http.MethodDelete, "sub-a", "sub-b", "", 0)
			defer cancel()
			rec := httptest.NewRecorder()
			app.handleAdminDeleteUser(rec, req)
			return rec
		}
		deleteB := func() *httptest.ResponseRecorder {
			req, cancel := adminTransitionRequest(http.MethodDelete, "sub-b", "sub-a", "", 0)
			defer cancel()
			rec := httptest.NewRecorder()
			app.handleAdminDeleteUser(rec, req)
			return rec
		}
		first, second := runConcurrentAdminTransitions(t, app, deleteA, deleteB)
		requireOneAdminTransitionSuccess(t, first, second)
		fixture.mu.Lock()
		maxActive := fixture.maxActiveMutations
		aDeleted := fixture.users["sub-a"].deleted
		bDeleted := fixture.users["sub-b"].deleted
		fixture.mu.Unlock()
		if maxActive > 1 {
			t.Fatalf("max concurrent auth mutations = %d, want 1", maxActive)
		}
		if aDeleted == bDeleted {
			t.Fatalf("deleted states a=%v b=%v, want exactly one deleted", aDeleted, bDeleted)
		}
		admins, err := st.AdminRoles(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if len(admins) != 1 {
			t.Fatalf("local admin roles = %v, want exactly one", admins)
		}
	})
}

func TestAdminTransitionLockBudgetTimeoutFailsClosed(t *testing.T) {
	fixture := newAdminAuthFixture("sub-a", "sub-b")
	app, st := newAdminTransitionTestApp(t, fixture)
	ctx := context.Background()
	if err := st.SetUserRole(ctx, "sub-a", store.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	if err := st.SetUserRole(ctx, "sub-b", store.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	held, err := st.AcquireAdminRemovalLease(ctx, "holder", "holder-token")
	if err != nil {
		t.Fatal(err)
	}
	defer st.ReleaseAdminRemovalLease(held)

	req, cancel := adminTransitionRequest(http.MethodDelete, "sub-a", "sub-b", "", 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	rec := httptest.NewRecorder()
	app.handleAdminDeleteUser(rec, req)
	elapsed := time.Since(start)
	if rec.Code != http.StatusServiceUnavailable || decodeBody(t, rec)["error"] != adminTransitionError {
		t.Fatalf("lock budget status=%d body=%s", rec.Code, rec.Body.String())
	}
	if elapsed > 2*time.Second {
		t.Fatalf("lock budget handler took %s, want <= 2s", elapsed)
	}
	fixture.mu.Lock()
	mutations := append([]string(nil), fixture.mutations...)
	fixture.mu.Unlock()
	if len(mutations) != 0 {
		t.Fatalf("timed-out transition mutated auth: %v", mutations)
	}
	role, err := st.UserRole(ctx, "sub-a")
	if err != nil || role != store.RoleAdmin {
		t.Fatalf("timed-out transition changed role to %q (%v)", role, err)
	}
}

func TestAdminTransitionCleansOrphanLocalRows(t *testing.T) {
	for _, tc := range []struct {
		name   string
		method string
		body   string
	}{
		{"delete", http.MethodDelete, ""},
		{"ban", http.MethodPost, `{"durationSeconds":3600,"reason":"orphan"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fixture := newAdminAuthFixture("sub-a", "sub-b")
			fixture.users["sub-a"].deleted = true
			app, st := newAdminTransitionTestApp(t, fixture)
			ctx := context.Background()
			if err := st.SetUserRole(ctx, "sub-a", store.RoleAdmin); err != nil {
				t.Fatal(err)
			}
			if err := st.SetUserRole(ctx, "sub-b", store.RoleAdmin); err != nil {
				t.Fatal(err)
			}
			if err := st.MarkIdentityVerified(ctx, "sub-a"); err != nil {
				t.Fatal(err)
			}
			req, cancel := adminTransitionRequest(tc.method, "sub-a", "sub-b", tc.body, 0)
			defer cancel()
			rec := httptest.NewRecorder()
			if tc.method == http.MethodDelete {
				app.handleAdminDeleteUser(rec, req)
			} else {
				app.handleAdminBanUser(rec, req)
			}
			if rec.Code != http.StatusNotFound {
				t.Fatalf("orphan cleanup status=%d body=%s", rec.Code, rec.Body.String())
			}
			role, err := st.UserRole(ctx, "sub-a")
			if err != nil || role != store.RoleGuest {
				t.Fatalf("orphan role = %q (%v), want guest", role, err)
			}
			verified, err := st.VerifiedIdentities(ctx, []string{"sub-a"})
			if err != nil || len(verified) != 0 {
				t.Fatalf("orphan verification = %v (%v), want removed", verified, err)
			}
		})
	}
}
