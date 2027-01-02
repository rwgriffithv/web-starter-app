package seed

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

type Options struct {
	BestEffort bool
}

var (
	healthAttempts = 30
	healthDelay    = time.Second
	adminAttempts  = 15
	adminDelay     = 2 * time.Second
)

// Direct helpers keep environment reads visible to the configuration checker,
// which looks for key literals on lines that call an *env* helper.
func seedEnv(key string) string { return strings.TrimSpace(os.Getenv(key)) }
func envRaw(key string) string  { return os.Getenv(key) }

func envOrDefault(key, fallback string) string {
	if value := seedEnv(key); value != "" {
		return value
	}
	return fallback
}

func envList(key string) []string {
	raw := seedEnv(key)
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if value := strings.TrimSpace(part); value != "" {
			out = append(out, value)
		}
	}
	return out
}

type seedEnvConfig struct {
	DatabaseURL         string
	AuthServiceURL      string
	AuthAPIToken        string
	AuthClientID        string
	AuthClientAudience  []string
	AppName             string
	AdminUsername       string
	AdminPassword       string
	AdminName           string
	MediaServiceURL     string
	MediaAPIToken       string
	MediaSessionMinters []string
	MediaServiceMinters []string
	VerifierSecret      string
	SpeechServiceURL    string
	SpeechAPIToken      string
	MessageServiceURL   string
	MessageAPIToken     string
	InterruptProfile    string
}

func readEnvConfig() (seedEnvConfig, error) {
	authServiceURL := strings.TrimRight(seedEnv("AUTH_SERVICE_URL"), "/")
	if authServiceURL == "" {
		return seedEnvConfig{}, errors.New("AUTH_SERVICE_URL is required")
	}
	clientID := envOrDefault("AUTH_CLIENT_ID", "app")
	audiences := envList("AUTH_CLIENT_AUDIENCES")
	if len(audiences) == 0 {
		audiences = []string{clientID}
	}
	return seedEnvConfig{
		DatabaseURL:         seedEnv("DATABASE_URL"),
		AuthServiceURL:      authServiceURL,
		AuthAPIToken:        seedEnv("AUTH_API_TOKEN"),
		AuthClientID:        clientID,
		AuthClientAudience:  audiences,
		AppName:             envOrDefault("APP_NAME", "WebStarter"),
		AdminUsername:       seedEnv("ADMIN_USERNAME"),
		AdminPassword:       envRaw("ADMIN_PASSWORD"),
		AdminName:           envOrDefault("ADMIN_NAME", "Admin"),
		MediaServiceURL:     strings.TrimRight(seedEnv("MEDIA_SERVICE_URL"), "/"),
		MediaAPIToken:       seedEnv("MEDIA_API_TOKEN"),
		MediaSessionMinters: envList("MEDIA_CAPABILITY_SESSION_MINTERS"),
		MediaServiceMinters: envList("MEDIA_CAPABILITY_SERVICE_MINTERS"),
		VerifierSecret:      seedEnv("AUTH_VERIFIER_CLIENT_SECRET"),
		SpeechServiceURL:    strings.TrimRight(seedEnv("SPEECH_SERVICE_URL"), "/"),
		SpeechAPIToken:      seedEnv("SPEECH_API_TOKEN"),
		MessageServiceURL:   strings.TrimRight(seedEnv("MESSAGE_SERVICE_URL"), "/"),
		MessageAPIToken:     seedEnv("MESSAGE_API_TOKEN"),
		InterruptProfile:    seedEnv("SPEECH_INTERRUPT_PROFILE"),
	}, nil
}

func logLine(format string, args ...any) {
	fmt.Printf(format+"\n", args...)
}

func warnLine(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
}

func sleepContext(ctx context.Context, delay time.Duration) bool {
	if delay <= 0 {
		return true
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// Run performs the one-shot deployment initialization. Production runs it
// strictly (all stages must succeed); local development runs it with
// BestEffort, which logs an independent warning per failed stage and continues.
func Run(ctx context.Context, opts Options) error {
	cfg, err := readEnvConfig()
	if err != nil {
		return err
	}
	development := opts.BestEffort

	auth := clients.NewAuthClient(cfg.AuthServiceURL, cfg.AuthAPIToken, cfg.AuthClientID)
	media := clients.NewMediaClient(cfg.MediaServiceURL, cfg.MediaAPIToken)
	speech := clients.NewSpeechClient(cfg.SpeechServiceURL, cfg.SpeechAPIToken)
	message := clients.NewMessageClient(cfg.MessageServiceURL, cfg.MessageAPIToken, auth)

	failStage := func(stage string, err error) error {
		if err == nil {
			return nil
		}
		if opts.BestEffort {
			warnLine("[seed] warning: %s stage failed: %v; continuing", stage, err)
			return nil
		}
		return fmt.Errorf("%s: %w", stage, err)
	}

	// Seed always opens and initializes the app database first, then waits
	// for the core auth service and runs the account/contract stages.
	st, err := store.Open(ctx, store.Options{DSN: cfg.DatabaseURL})
	if err != nil {
		return failStage("app database", err)
	}
	defer st.Close()
	if err := st.Startup(ctx, nil); err != nil {
		return failStage("app database", err)
	}

	if err := waitForAuth(ctx, auth); err != nil {
		return failStage("auth health", err)
	}

	// Stage 1: first-party client.
	if err := ensureFirstPartyClient(ctx, auth, cfg); err != nil {
		// In strict mode a failed client registration aborts before contracts,
		// matching the reference seed; in best-effort each stage is independent.
		if !opts.BestEffort {
			return fmt.Errorf("client registration: %w", err)
		}
		_ = failStage("client registration", err)
	}

	// Stage 2: account reconciliation.
	adminResult, adminErr := ensureInitialAdmin(ctx, auth, st, cfg, development)
	if adminErr != nil {
		if !opts.BestEffort {
			// Account failures are reported, but contracts still register so a
			// credential problem cannot silently disable resource authorization.
			warnLine("[seed] %v", adminErr)
		} else {
			_ = failStage("initial admin", adminErr)
		}
	}
	if adminErr == nil {
		logLine("[seed] %s: %s", string(adminResult.status), adminResult.username)
	}

	// Stage 3: media capability contract (only when media is configured).
	if cfg.MediaServiceURL == "" {
		logLine("[seed] media capability contract: skipped (MEDIA_SERVICE_URL is not set)")
	} else {
		mediaRegistration, mediaErr := registerContract(ctx, contractRegistration{
			kind:                 "media",
			version:              1,
			expectedAudience:     "media",
			appClientID:          cfg.AuthClientID,
			additionalSession:    cfg.MediaSessionMinters,
			additionalService:    cfg.MediaServiceMinters,
			verifierClientSecret: cfg.VerifierSecret,
			requiredPurposes:     []string{"media_read_asset", "media_read_reference", "media_read_namespace", "media_upload"},
			auth:                 auth,
			fetch:                mediaContractFetcher(media, cfg),
		})
		if mediaErr != nil {
			if err := failStage("media capability contract", mediaErr); err != nil {
				return err
			}
		} else {
			logLine("[seed] media capability contract: %d created, %d already compatible", len(mediaRegistration.created), len(mediaRegistration.existing))
		}
	}

	// Stage 4: speech capability contract and active interrupt profile.
	speechContractOK := true
	if cfg.SpeechServiceURL == "" {
		logLine("[seed] speech capability contract: skipped (SPEECH_SERVICE_URL is not set)")
		logLine("[seed] active interrupt profile: skipped (speech is not configured)")
	} else {
		speechRegistration, speechErr := registerContract(ctx, contractRegistration{
			kind:             "speech",
			version:          1,
			expectedAudience: "speech",
			appClientID:      cfg.AuthClientID,
			auth:             auth,
			fetch:            speechContractFetcher(speech, cfg),
		})
		if speechErr != nil {
			speechContractOK = false
			if err := failStage("speech capability contract", speechErr); err != nil {
				return err
			}
		} else {
			logLine("[seed] speech capability contract: %d created, %d already compatible", len(speechRegistration.created), len(speechRegistration.existing))
		}
		if speechContractOK || opts.BestEffort {
			active, activeErr := seedActiveInterruptProfile(ctx, st, speech, cfg.InterruptProfile)
			if activeErr != nil {
				if err := failStage("active interrupt profile", activeErr); err != nil {
					return err
				}
			} else {
				profileSuffix := ""
				if active.profile != "" {
					profileSuffix = fmt.Sprintf(" %q", active.profile)
				}
				logLine("[seed] active interrupt profile: %s%s", active.status, profileSuffix)
			}
		}
	}

	// Stage 5: message capability contract.
	if cfg.MessageServiceURL == "" {
		logLine("[seed] message capability contract: skipped (MESSAGE_SERVICE_URL is not set)")
	} else {
		messageRegistration, messageErr := registerContract(ctx, contractRegistration{
			kind:             "message",
			version:          3,
			expectedAudience: "message",
			appClientID:      cfg.AuthClientID,
			requiredPurposes: []string{
				clients.MessagePurposeBox,
				clients.MessagePurposeSend,
				clients.MessagePurposeNotifications,
				clients.MessagePurposeGroupManage,
				clients.MessagePurposeModeration,
			},
			auth:  auth,
			fetch: messageContractFetcher(message, cfg),
		})
		if messageErr != nil {
			if err := failStage("message capability contract", messageErr); err != nil {
				return err
			}
		} else {
			logLine("[seed] message capability contract: %d created, %d already compatible", len(messageRegistration.created), len(messageRegistration.existing))
		}
	}

	if !opts.BestEffort && adminErr != nil {
		return adminErr
	}
	return nil
}

func waitForAuth(ctx context.Context, auth *clients.AuthClient) error {
	attempts := healthAttempts
	if attempts < 1 {
		attempts = 1
	}
	var lastErr error
	for attempt := 1; attempt <= attempts; attempt++ {
		if err := auth.Health(ctx); err == nil {
			return nil
		} else {
			lastErr = err
		}
		if attempt < attempts {
			if !sleepContext(ctx, healthDelay) {
				break
			}
		}
	}
	return fmt.Errorf("auth health check failed after %d attempts: %v", attempts, lastErr)
}

func ensureFirstPartyClient(ctx context.Context, auth *clients.AuthClient, cfg seedEnvConfig) error {
	existing, err := auth.FindClient(ctx, cfg.AuthClientID)
	if err != nil {
		return err
	}
	if existing != nil {
		if drift := clientDrift(*existing, cfg.AppName, cfg.AuthClientAudience); len(drift) > 0 {
			warnLine("[initial-admin] Client %q already exists; leaving operator-managed settings unchanged (%s).", cfg.AuthClientID, strings.Join(drift, "; "))
		}
		return nil
	}
	_, err = auth.UpsertClient(ctx, cfg.AuthClientID, clients.UpsertClientInput{
		Name:      cfg.AppName,
		Kind:      "first_party",
		Enabled:   true,
		Audiences: cfg.AuthClientAudience,
		Scopes:    map[string][]string{},
	})
	if err != nil {
		return err
	}
	logLine("[initial-admin] Registered first-party client %q.", cfg.AuthClientID)
	return nil
}

func clientDrift(existing clients.AuthClientInfo, name string, audiences []string) []string {
	drift := []string{}
	if existing.Name != name {
		drift = append(drift, fmt.Sprintf("name is %q", existing.Name))
	}
	if existing.Kind != "first_party" {
		drift = append(drift, fmt.Sprintf("kind is %q", existing.Kind))
	}
	if !existing.Enabled {
		drift = append(drift, "client is disabled")
	}
	if !sameStringSet(existing.Audiences, audiences) {
		drift = append(drift, fmt.Sprintf("audiences are [%s]", strings.Join(existing.Audiences, ", ")))
	}
	if len(existing.Scopes) > 0 {
		drift = append(drift, "scopes are configured")
	}
	return drift
}

func sameStringSet(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	values := make(map[string]bool, len(left))
	for _, value := range left {
		values[value] = true
	}
	for _, value := range right {
		if !values[value] {
			return false
		}
	}
	return true
}

type adminStatus string

const (
	adminCreated              adminStatus = "created"
	adminExists               adminStatus = "exists"
	adminSkippedNoPassword    adminStatus = "skipped-no-password"
	adminSkippedExistingUsers adminStatus = "skipped-existing-users"
	adminUnavailable          adminStatus = "unavailable"
)

type adminResult struct {
	status   adminStatus
	username string
}

type seedOperation string

const (
	opClient     seedOperation = "client"
	opLookup     seedOperation = "lookup"
	opCreate     seedOperation = "create"
	opReactivate seedOperation = "reactivate"
	opPassword   seedOperation = "password"
	opRole       seedOperation = "role"
)

func authServiceStatus(err error) int {
	if se, ok := clients.IsServiceError(err); ok {
		return se.Status
	}
	return 0
}

func ensureInitialAdmin(ctx context.Context, auth *clients.AuthClient, st *store.Store, cfg seedEnvConfig, development bool) (adminResult, error) {
	configuredUsername := cfg.AdminUsername
	if configuredUsername == "" && !development {
		warnLine("[initial-admin] ADMIN_USERNAME is not set; refusing to seed an account. Set ADMIN_USERNAME in .env.seed.")
		return adminResult{status: adminUnavailable, username: ""}, errors.New("initial admin: ADMIN_USERNAME is not set")
	}
	username := configuredUsername
	if username == "" {
		username = "admin"
		warnLine("[initial-admin] ADMIN_USERNAME is not set; using the dev-only default \"admin\".")
	}
	if cfg.AdminPassword == "" {
		warnLine("[initial-admin] ADMIN_PASSWORD is not set; skipping first-admin creation. Set ADMIN_USERNAME/ADMIN_PASSWORD in .env.seed (or create the first account via the auth management API).")
		return adminResult{status: adminSkippedNoPassword, username: username}, nil
	}
	if cfg.AuthAPIToken == "" {
		warnLine("[initial-admin] AUTH_API_TOKEN is not set; cannot query or create accounts. Set it in .env.")
		return adminResult{status: adminUnavailable, username: username}, errors.New("initial admin: AUTH_API_TOKEN is not set")
	}

	attempts := adminAttempts
	if attempts < 1 {
		attempts = 1
	}
	var lastErr error
	for attempt := 1; attempt <= attempts; attempt++ {
		operation := opClient
		result, done, err := ensureInitialAdminOnce(ctx, auth, st, cfg, username, &operation)
		if err == nil {
			return result, nil
		}
		lastErr = err
		status := authServiceStatus(err)
		if status == http.StatusConflict {
			warnLine("[initial-admin] Cannot create %q: the username is already taken by an account that is not visible (soft-deleted) or was created concurrently. Restore or purge it via the auth management API, then restart.", username)
			return adminResult{status: adminUnavailable, username: username}, err
		}
		if status >= 400 && status < 500 {
			warnLine("%s", rejectionMessage(err, operation, username))
			return adminResult{status: adminUnavailable, username: username}, err
		}
		if done {
			return result, err
		}
		if attempt < attempts && !sleepContext(ctx, adminDelay) {
			break
		}
	}
	lastMessage := "unknown error"
	if lastErr != nil {
		lastMessage = lastErr.Error()
	}
	warnLine("[initial-admin] First-admin initialization did not complete after %d attempts (last error: %s). Check auth health and the app data mount, then rerun the seed or create the account via the auth management API.", attempts, lastMessage)
	return adminResult{status: adminUnavailable, username: username}, fmt.Errorf("initial admin: %s", lastMessage)
}

// ensureInitialAdminOnce returns (result, done, err). done=false means the
// error is transient and may be retried.
func ensureInitialAdminOnce(ctx context.Context, auth *clients.AuthClient, st *store.Store, cfg seedEnvConfig, username string, operation *seedOperation) (adminResult, bool, error) {
	*operation = opClient
	if err := ensureFirstPartyClient(ctx, auth, cfg); err != nil {
		return adminResult{}, false, err
	}

	*operation = opLookup
	existing, err := auth.FindUserByUsername(ctx, username, false, 0)
	if err != nil {
		return adminResult{}, false, err
	}
	now, nowErr := st.Now(ctx)
	if nowErr != nil {
		return adminResult{}, false, nowErr
	}
	if existing != nil {
		if existing.BannedUntil != nil && *existing.BannedUntil > now {
			bannedUntil := time.Unix(*existing.BannedUntil, 0).UTC().Format(time.RFC3339)
			warnLine("[initial-admin] Cannot seed %q: the account is banned until %s. Unban it deliberately via the auth management API, then restart.", username, bannedUntil)
			return adminResult{status: adminUnavailable, username: username}, true, fmt.Errorf("initial admin: account is banned")
		}
		*operation = opPassword
		changed, err := auth.ResetUserPassword(ctx, existing.Sub, cfg.AdminPassword)
		if err != nil {
			return adminResult{}, false, err
		}
		if changed {
			logLine("[initial-admin] Reset %q password to the .env.seed value.", username)
		} else {
			logLine("[initial-admin] %q password already matches the .env.seed value.", username)
		}
		if !existing.IsActive {
			*operation = opReactivate
			if err := auth.SetUserActive(ctx, existing.Sub, true); err != nil {
				return adminResult{}, false, err
			}
			logLine("[initial-admin] Reactivated %q.", username)
		}
		*operation = opRole
		if err := st.SetUserRole(ctx, existing.Sub, store.RoleAdmin); err != nil {
			return adminResult{}, true, err
		}
		return adminResult{status: adminExists, username: username}, true, nil
	}

	*operation = opLookup
	tombstone, err := auth.FindUserByUsername(ctx, username, true, 0)
	if err != nil {
		return adminResult{}, false, err
	}
	if tombstone != nil {
		warnLine("[initial-admin] Cannot seed %q: the username is held by a soft-deleted account. Restore it or purge it deliberately via the auth management API, then restart.", username)
		return adminResult{status: adminUnavailable, username: username}, true, fmt.Errorf("initial admin: username is held by a soft-deleted account")
	}

	totalList, err := auth.ListUsers(ctx, 1, 0)
	if err != nil {
		return adminResult{}, false, err
	}
	if totalList.Total > 0 {
		logLine("[initial-admin] Auth service already has %d account(s); skipping first-admin creation.", totalList.Total)
		return adminResult{status: adminSkippedExistingUsers, username: username}, true, nil
	}

	*operation = opCreate
	created, err := auth.CreateUser(ctx, username, cfg.AdminName, cfg.AdminPassword)
	if err != nil {
		return adminResult{}, false, err
	}
	*operation = opRole
	if err := st.SetUserRole(ctx, created.Sub, store.RoleAdmin); err != nil {
		return adminResult{}, true, err
	}
	logLine("[initial-admin] Created first admin %q from environment credentials.", username)
	return adminResult{status: adminCreated, username: username}, true, nil
}

func rejectionMessage(err error, operation seedOperation, username string) string {
	se, ok := clients.IsServiceError(err)
	status := 0
	message := err.Error()
	if ok {
		status = se.Status
		if strings.TrimSpace(se.Message) != "" {
			message = se.Message
		} else if strings.TrimSpace(se.Code) != "" {
			message = se.Code
		}
	}
	action := "Seed account lookup"
	switch operation {
	case opClient:
		action = "First-party client registration"
	case opCreate:
		action = "First-admin creation"
	case opPassword:
		action = "Password enforcement"
	case opReactivate:
		action = "Account reactivation"
	case opRole:
		action = "Role assignment"
	}
	prefix := fmt.Sprintf("[initial-admin] %s for %q was rejected (%d: %s); ", action, username, status, message)
	switch {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return prefix + "check AUTH_API_TOKEN and its management permissions."
	case status == http.StatusNotFound:
		return prefix + "the account changed during reconciliation; rerun the seed."
	case status == http.StatusTooManyRequests:
		return prefix + "the auth service is rate-limiting requests; wait and rerun the seed."
	case operation == opClient:
		return prefix + "check AUTH_CLIENT_ID and AUTH_CLIENT_AUDIENCES."
	case operation == opPassword:
		return prefix + "check ADMIN_PASSWORD against the auth service password policy."
	case operation == opCreate:
		return prefix + "check ADMIN_USERNAME/ADMIN_PASSWORD against the auth service password policy."
	default:
		return prefix + "check the seed configuration and auth state."
	}
}
