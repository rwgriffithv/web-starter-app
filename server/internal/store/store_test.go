package store

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/testdb"
)

type cryptoVectorFixture struct {
	IdentityDocs []struct {
		Document    string `json:"document"`
		Fingerprint string `json:"fingerprint"`
	} `json:"identityDocs"`
	PlaintextEnvelopes []struct {
		ExpectedEnvelope string `json:"expectedEnvelope"`
	} `json:"plaintextEnvelopes"`
}

func loadCryptoVectors(t *testing.T) cryptoVectorFixture {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "messages", "testdata", "crypto-vectors.json"))
	if err != nil {
		t.Fatalf("read crypto vectors: %v", err)
	}
	var fixture cryptoVectorFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("decode crypto vectors: %v", err)
	}
	if len(fixture.IdentityDocs) == 0 || len(fixture.PlaintextEnvelopes) == 0 {
		t.Fatal("crypto vectors fixture is missing identity or envelope entries")
	}
	return fixture
}

func openTestStore(t *testing.T) *Store {
	t.Helper()
	return openTestStoreDSN(t, testdb.DSN(t))
}

func openTestStoreDSN(t *testing.T, dsn string) *Store {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	st, err := Open(ctx, Options{DSN: dsn})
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

func TestOpenValidationAndStartupSchema(t *testing.T) {
	ctx := context.Background()
	if _, err := Open(ctx, Options{}); err == nil {
		t.Fatal("empty DSN was accepted")
	}
	if _, err := Open(ctx, Options{DSN: "file:data/app/sqlite/dev.db"}); err == nil {
		t.Fatal("SQLite DSN was accepted")
	}
	if _, err := Open(ctx, Options{DSN: testdb.DSN(t), MaxOpenConns: 1, MaxIdleConns: 2}); err == nil {
		t.Fatal("MaxIdleConns > MaxOpenConns was accepted")
	}
	dsn := testdb.DSN(t)
	st := openTestStoreDSN(t, dsn)
	// Startup is idempotent and safe to rerun after another instance.
	second := openTestStoreDSN(t, dsn)
	if err := second.Startup(ctx, nil); err != nil {
		t.Fatalf("second startup: %v", err)
	}
	for _, table := range []string{
		"user_roles", "verified_identities", "site_config", "message_crypto_identities",
		"message_crypto_backups", "message_crypto_group_wraps", "message_prepared_sends",
		"rate_limit_buckets", "maintenance_status", "admin_removal_lease",
	} {
		var count int
		if err := st.DB().QueryRowContext(ctx,
			`SELECT count(*) FROM information_schema.tables
			 WHERE table_schema = current_schema() AND table_name = $1`, table).Scan(&count); err != nil {
			t.Fatalf("check table %s: %v", table, err)
		}
		if count != 1 {
			t.Fatalf("table %s count = %d, want 1", table, count)
		}
	}
	var schemaVersions int
	if err := st.DB().QueryRowContext(ctx,
		`SELECT count(*) FROM information_schema.tables
		 WHERE table_schema = current_schema() AND table_name = 'schema_version'`).Scan(&schemaVersions); err != nil {
		t.Fatal(err)
	}
	if schemaVersions != 0 {
		t.Fatal("schema_version table must not exist")
	}
}

func TestRolesVerifiedSiteConfigAndWipe(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()

	role, err := st.UserRole(ctx, "missing")
	if err != nil || role != RoleGuest {
		t.Fatalf("default role = %q, %v", role, err)
	}
	if err := st.SetUserRole(ctx, "sub-a", RoleAdmin); err != nil {
		t.Fatal(err)
	}
	if err := st.SetUserRole(ctx, "sub-b", RoleGuest); err != nil {
		t.Fatal(err)
	}
	if err := st.SetUserRole(ctx, "sub-a", RoleGuest); err != nil {
		t.Fatal(err)
	}
	roles, err := st.UserRoles(ctx, []string{"sub-a", "sub-b", "missing"})
	if err != nil {
		t.Fatal(err)
	}
	if len(roles) != 2 || roles["sub-a"] != RoleGuest || roles["sub-b"] != RoleGuest {
		t.Fatalf("roles = %+v", roles)
	}
	if err := st.SetUserRole(ctx, "sub-c", RoleAdmin); err != nil {
		t.Fatal(err)
	}
	admins, err := st.AdminRoles(ctx)
	if err != nil || len(admins) != 1 || admins["sub-c"] != RoleAdmin {
		t.Fatalf("admins = %+v err=%v", admins, err)
	}
	if err := st.DeleteUserRole(ctx, "sub-c"); err != nil {
		t.Fatal(err)
	}

	if err := st.MarkIdentityVerified(ctx, "sub-a"); err != nil {
		t.Fatal(err)
	}
	verified, err := st.VerifiedIdentities(ctx, []string{"sub-a", "sub-b"})
	if err != nil || verified["sub-a"] == "" || len(verified) != 1 {
		t.Fatalf("verified = %+v err=%v", verified, err)
	}
	if err := st.DeleteIdentityVerification(ctx, "sub-a"); err != nil {
		t.Fatal(err)
	}

	if err := st.SetSiteConfig(ctx, "site_name", "First"); err != nil {
		t.Fatal(err)
	}
	inserted, err := st.InsertSiteConfigIfAbsent(ctx, "site_name", "Ignored")
	if err != nil || inserted {
		t.Fatalf("insert existing = %v, %v", inserted, err)
	}
	inserted, err = st.InsertSiteConfigIfAbsent(ctx, "other", "value")
	if err != nil || !inserted {
		t.Fatalf("insert absent = %v, %v", inserted, err)
	}
	if err := st.SetSiteConfigMany(ctx, map[string]string{"site_name": "Second", "a": "1", "b": "2"}); err != nil {
		t.Fatal(err)
	}
	many, err := st.SiteConfigMany(ctx, []string{"site_name", "a", "b", "missing"})
	if err != nil || many["site_name"] != "Second" || many["a"] != "1" || many["b"] != "2" || len(many) != 3 {
		t.Fatalf("config many = %+v err=%v", many, err)
	}
	next, err := st.TransactSiteConfig(ctx, "counter", func(current string, present bool) (string, bool, error) {
		if present || current != "" {
			t.Fatalf("unexpected current %q present=%v", current, present)
		}
		return "one", true, nil
	})
	if err != nil || next != "one" {
		t.Fatalf("transact = %q, %v", next, err)
	}
	if _, err := st.TransactSiteConfig(ctx, "counter", func(string, bool) (string, bool, error) {
		return "", false, errors.New("boom")
	}); err == nil {
		t.Fatal("transact error was swallowed")
	}
	if value, present, err := st.SiteConfig(ctx, "counter"); err != nil || !present || value != "one" {
		t.Fatalf("rollback changed value: %q present=%v err=%v", value, present, err)
	}
	if err := st.DeleteSiteConfig(ctx, "counter"); err != nil {
		t.Fatal(err)
	}

	if err := st.WipeAuthKeyedData(); err != nil {
		t.Fatal(err)
	}
	if role, err := st.UserRole(ctx, "sub-a"); err != nil || role != RoleGuest {
		t.Fatalf("role after wipe = %q, %v", role, err)
	}
	if value, present, err := st.SiteConfig(ctx, "site_name"); err != nil || !present || value != "Second" {
		t.Fatalf("site config after wipe = %q present=%v err=%v", value, present, err)
	}
}

func TestCryptoIdentityBackupPreparedSendAndWraps(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	fixture := loadCryptoVectors(t)
	identity := fixture.IdentityDocs[0]

	created, err := st.CreateCryptoIdentity(ctx, CryptoIdentity{
		AuthSub: "sub-a", PublicIdentityJSON: identity.Document, Fingerprint: identity.Fingerprint, CreatedAt: 100,
	})
	if err != nil || created.Fingerprint != identity.Fingerprint || created.CreatedAt != 100 {
		t.Fatalf("create identity = %+v err=%v", created, err)
	}
	existing, err := st.CreateCryptoIdentity(ctx, CryptoIdentity{
		AuthSub: "sub-a", PublicIdentityJSON: identity.Document, Fingerprint: identity.Fingerprint, CreatedAt: 200,
	})
	if !errors.Is(err, ErrConflict) || existing.CreatedAt != 100 {
		t.Fatalf("duplicate identity = %+v err=%v", existing, err)
	}
	if _, err := st.CreateCryptoIdentity(ctx, CryptoIdentity{
		AuthSub: "sub-bad sub", PublicIdentityJSON: identity.Document, CreatedAt: 100,
	}); CryptoErrorCode(err) != "invalid_input" {
		t.Fatalf("invalid subject error = %v", err)
	}

	backupInput := CryptoBackup{
		AuthSub: "sub-a", IdentityFingerprint: identity.Fingerprint, KDF: "PBKDF2-SHA-256",
		KDFIterations: 600000, Salt: "AAECAwQFBgcICQoLDA0ODw", Nonce: "AAECAwQFBgcICQoL",
		Ciphertext: "AA", UpdatedAt: 300,
	}
	backup, err := st.CreateInitialCryptoBackup(ctx, backupInput)
	if err != nil || backup.Version != 1 || backup.Suite == "" {
		t.Fatalf("create backup = %+v err=%v", backup, err)
	}
	if _, err := st.CreateInitialCryptoBackup(ctx, backupInput); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate backup err = %v", err)
	}
	_, _, ready, err := st.CryptoReadiness(ctx, "sub-a")
	if err != nil || !ready {
		t.Fatalf("readiness = %v err=%v", ready, err)
	}
	updated, err := st.UpdateCryptoBackup(ctx, CryptoBackup{
		AuthSub: "sub-a", ExpectedVersion: 1, KDF: "PBKDF2-SHA-256", KDFIterations: 600000,
		Salt: "AAECAwQFBgcICQoLDA0ODw", Nonce: "AAECAwQFBgcICQoL", Ciphertext: "AQ", UpdatedAt: 400,
	})
	if err != nil || !updated {
		t.Fatalf("update backup = %v, %v", updated, err)
	}
	stale, err := st.UpdateCryptoBackup(ctx, CryptoBackup{
		AuthSub: "sub-a", ExpectedVersion: 1, KDF: "PBKDF2-SHA-256", KDFIterations: 600000,
		Salt: "AAECAwQFBgcICQoLDA0ODw", Nonce: "AAECAwQFBgcICQoL", Ciphertext: "Ag", UpdatedAt: 500,
	})
	if err != nil || stale {
		t.Fatalf("stale backup update = %v, %v", stale, err)
	}

	envelope := fixture.PlaintextEnvelopes[0].ExpectedEnvelope
	path := "/messages/example"
	reserve := ReservePreparedSendInput{
		AuthSub: "sub-a", Route: "send", IdempotencyKey: "idem-1",
		RequestHash: strings.Repeat("a", 64), ContentProtection: "plaintext",
		ContentEnvelope: envelope, NotificationPath: &path, TTLSeconds: 60,
	}
	reserved, err := st.ReservePreparedSend(ctx, reserve)
	if err != nil || reserved.Status != "reserved" || reserved.Prepared.NotificationPath == nil ||
		reserved.Prepared.ExpiresAt <= reserved.Prepared.CreatedAt {
		t.Fatalf("reserve = %+v err=%v", reserved, err)
	}
	reused, err := st.ReservePreparedSend(ctx, reserve)
	if err != nil || reused.Status != "reused" {
		t.Fatalf("reuse = %+v err=%v", reused, err)
	}
	conflict := reserve
	conflict.RequestHash = strings.Repeat("b", 64)
	if got, err := st.ReservePreparedSend(ctx, conflict); err != nil || got.Status != "conflict" {
		t.Fatalf("conflict = %+v err=%v", got, err)
	}
	if _, err := st.DB().ExecContext(ctx,
		`UPDATE message_prepared_sends
		 SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour'
		 WHERE auth_sub = 'sub-a' AND route = 'send' AND idempotency_key = 'idem-1'`); err != nil {
		t.Fatal(err)
	}
	expired, err := st.ReservePreparedSend(ctx, reserve)
	if err != nil || expired.Status != "expired" {
		t.Fatalf("expired = %+v err=%v", expired, err)
	}
	if _, err := st.DB().ExecContext(ctx,
		`UPDATE message_prepared_sends
		 SET created_at = now() - interval '90 days', expires_at = now() - interval '61 days'
		 WHERE auth_sub = 'sub-a' AND route = 'send' AND idempotency_key = 'idem-1'`); err != nil {
		t.Fatal(err)
	}
	purged, err := st.PurgeExpiredPreparedSends(ctx)
	if err != nil || purged != 1 {
		t.Fatalf("purge = %d, %v", purged, err)
	}

	if _, err := st.CreateCryptoIdentity(ctx, CryptoIdentity{
		AuthSub: "sub-b", PublicIdentityJSON: identity.Document, Fingerprint: identity.Fingerprint, CreatedAt: 100,
	}); err != nil {
		t.Fatal(err)
	}
	wrap := CryptoGroupWrap{
		GroupID: "group-1", RecipientAuthSub: "sub-a", Suite: "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256",
		RecipientFingerprint: identity.Fingerprint, EphemeralPublicKey: strings.Repeat("A", 43),
		Nonce: strings.Repeat("B", 16), WrappedKey: strings.Repeat("C", 64), CreatedByAuthSub: "sub-b",
		CreatedAt: 10,
	}
	inserted, err := st.InsertCryptoGroupWrap(ctx, wrap)
	if err != nil || !inserted {
		t.Fatalf("insert wrap = %v, %v", inserted, err)
	}
	inserted, err = st.InsertCryptoGroupWrap(ctx, wrap)
	if err != nil || inserted {
		t.Fatalf("insert duplicate wrap = %v, %v", inserted, err)
	}
	got, err := st.CryptoGroupWrap(ctx, "group-1", "sub-a")
	if err != nil || got == nil || got.WrappedKey != wrap.WrappedKey {
		t.Fatalf("group wrap = %+v err=%v", got, err)
	}
	subjects, err := st.CryptoGroupWrapRecipientSubjects(ctx, "group-1")
	if err != nil || len(subjects) != 1 || subjects[0] != "sub-a" {
		t.Fatalf("subjects = %v err=%v", subjects, err)
	}
	coverage, err := st.CryptoGroupWrapCoverage(ctx, "group-1", []string{"sub-a", "sub-b"})
	if err != nil || coverage.Complete || coverage.Present != 1 || coverage.MissingCount != 1 || coverage.StaleCount != 0 {
		t.Fatalf("coverage = %+v err=%v", coverage, err)
	}
}

func TestPreparedSendConcurrentReserveSingleInsert(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	fixture := loadCryptoVectors(t)
	input := ReservePreparedSendInput{
		AuthSub: "sub-a", Route: "send", IdempotencyKey: "concurrent",
		RequestHash: strings.Repeat("a", 64), ContentProtection: "plaintext",
		ContentEnvelope: fixture.PlaintextEnvelopes[0].ExpectedEnvelope, TTLSeconds: 60,
	}
	var wg sync.WaitGroup
	statuses := make(chan string, 8)
	errs := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			result, err := st.ReservePreparedSend(ctx, input)
			if err != nil {
				errs <- err
				return
			}
			statuses <- result.Status
		}()
	}
	wg.Wait()
	close(statuses)
	close(errs)
	for err := range errs {
		t.Fatalf("reserve error: %v", err)
	}
	reserved, reused := 0, 0
	for status := range statuses {
		switch status {
		case "reserved":
			reserved++
		case "reused":
			reused++
		default:
			t.Fatalf("unexpected status %q", status)
		}
	}
	if reserved != 1 || reused != 7 {
		t.Fatalf("reserved=%d reused=%d, want 1/7", reserved, reused)
	}
	var rows int
	if err := st.DB().QueryRowContext(ctx,
		`SELECT count(*) FROM message_prepared_sends WHERE idempotency_key = 'concurrent'`).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 1 {
		t.Fatalf("rows = %d, want 1", rows)
	}
}

func TestUploadCapabilityLimiterSharedNoWriteRejections(t *testing.T) {
	dsn := testdb.DSN(t)
	st := openTestStoreDSN(t, dsn)
	other := openTestStoreDSN(t, dsn)
	ctx := context.Background()
	first, err := st.HitUploadCapabilityLimit(ctx, "sub-user", 1, 60000)
	if err != nil || !first.Allowed || first.RetryAfterSeconds != 0 {
		t.Fatalf("first = %+v, %v", first, err)
	}
	rejected, err := other.HitUploadCapabilityLimit(ctx, "sub-user", 1, 60000)
	if err != nil || rejected.Allowed || rejected.RetryAfterSeconds < 1 {
		t.Fatalf("second = %+v, %v", rejected, err)
	}
	var count int
	if err := st.DB().QueryRowContext(ctx,
		`SELECT count FROM rate_limit_buckets WHERE scope = 'upload_capability' AND key = 'sub-user'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("rejection mutated counter to %d", count)
	}
	fresh, err := other.HitUploadCapabilityLimit(ctx, "sub-other", 1, 60000)
	if err != nil || !fresh.Allowed {
		t.Fatalf("other user = %+v, %v", fresh, err)
	}
}

func TestAdminRemovalLeaseSerializesAndEvictsExpiredHolder(t *testing.T) {
	dsn := testdb.DSN(t)
	st := openTestStoreDSN(t, dsn)
	other := openTestStoreDSN(t, dsn)
	ctx := context.Background()

	lease, err := st.AcquireAdminRemovalLease(ctx, "owner-a", "token-a")
	if err != nil {
		t.Fatalf("acquire lease: %v", err)
	}
	if err := st.FencedTransitionCheck(ctx, "token-a"); err != nil {
		t.Fatalf("fence check: %v", err)
	}
	shortCtx, cancel := context.WithTimeout(ctx, 250*time.Millisecond)
	defer cancel()
	if _, err := other.AcquireAdminRemovalLease(shortCtx, "owner-b", "token-b"); !errors.Is(err, ErrLockBusy) && !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("concurrent acquire err = %v, want busy/deadline", err)
	}
	if _, err := st.DB().ExecContext(ctx,
		`UPDATE admin_removal_lease SET lease_expires_at = now() - interval '1 second' WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	if err := st.FencedTransitionCheck(ctx, "token-a"); !errors.Is(err, ErrAdminLeaseLost) {
		t.Fatalf("expired fence check = %v, want ErrAdminLeaseLost", err)
	}
	if err := st.DeleteUserRoleAndVerificationFenced(ctx, "token-a", "sub-a"); !errors.Is(err, ErrAdminLeaseLost) {
		t.Fatalf("fenced delete = %v, want ErrAdminLeaseLost", err)
	}
	evicted, err := other.AcquireAdminRemovalLease(ctx, "owner-b", "token-b")
	if err != nil {
		t.Fatalf("acquire after expiry/eviction: %v", err)
	}
	defer other.ReleaseAdminRemovalLease(evicted)
	defer st.ReleaseAdminRemovalLease(lease)
	if err := st.SetUserRole(ctx, "sub-a", RoleAdmin); err != nil {
		t.Fatal(err)
	}
	if err := other.DeleteUserRoleAndVerificationFenced(ctx, "token-b", "sub-a"); err != nil {
		t.Fatalf("fenced delete with new token: %v", err)
	}
	if role, err := st.UserRole(ctx, "sub-a"); err != nil || role != RoleGuest {
		t.Fatalf("role after fenced delete = %q, %v", role, err)
	}
}

func TestLockKeysAreNamespaced(t *testing.T) {
	if StartupLockKey == GCLeaderLockKey || GCLeaderLockKey == AdminRemovalLockKey || StartupLockKey == AdminRemovalLockKey {
		t.Fatal("fixed lock class keys collide")
	}
	if ObjectLockKey("a", "x") != ObjectLockKey("a", "x") {
		t.Fatal("object lock key is not deterministic")
	}
	if ObjectLockKey("a", "x") == ObjectLockKey("b", "x") || ObjectLockKey("a", "x") == ObjectLockKey("a", "y") {
		t.Fatal("object lock classes/objects collide")
	}
	if len(GlobalRowLockOrder) == 0 {
		t.Fatal("row lock order is undocumented")
	}
}
