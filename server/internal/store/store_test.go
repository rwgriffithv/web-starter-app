package store

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
	path := filepath.Join(t.TempDir(), "app", "test.db")
	st, err := Open("file:" + path)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestOpenAppliesRecipeAndPermissions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "app.db")
	st, err := Open("file:" + path + "?mode=rwc")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	ctx := context.Background()
	var journal, sync, foreignKeys, busyTimeout string
	if err := st.DB().QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&journal); err != nil {
		t.Fatalf("journal_mode: %v", err)
	}
	if err := st.DB().QueryRowContext(ctx, "PRAGMA synchronous").Scan(&sync); err != nil {
		t.Fatalf("synchronous: %v", err)
	}
	if err := st.DB().QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&foreignKeys); err != nil {
		t.Fatalf("foreign_keys: %v", err)
	}
	if err := st.DB().QueryRowContext(ctx, "PRAGMA busy_timeout").Scan(&busyTimeout); err != nil {
		t.Fatalf("busy_timeout: %v", err)
	}
	if journal != "wal" || sync != "1" || foreignKeys != "1" || busyTimeout != "5000" {
		t.Fatalf("pragmas = journal=%q synchronous=%q foreign_keys=%q busy_timeout=%q", journal, sync, foreignKeys, busyTimeout)
	}
	if info, err := os.Stat(filepath.Dir(path)); err != nil || info.Mode().Perm() != 0o770 {
		t.Fatalf("database directory mode = %v err=%v", info.Mode().Perm(), err)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o660 {
		t.Fatalf("database file mode = %v err=%v", info.Mode().Perm(), err)
	}
	for _, table := range []string{
		"user_roles", "verified_identities", "site_config", "message_crypto_identities",
		"message_crypto_backups", "message_crypto_group_wraps", "message_prepared_sends",
	} {
		var name string
		if err := st.DB().QueryRowContext(ctx, "SELECT name FROM sqlite_master WHERE type='table' AND name=?", table).Scan(&name); err != nil {
			t.Fatalf("missing table %s: %v", table, err)
		}
	}
}

func TestDatabasePath(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want string
		ok   bool
	}{
		{"file:/data/app.db", "/data/app.db", true},
		{"file:/data/app.db?cache=shared", "/data/app.db", true},
		{"file:relative.db", "relative.db", true},
		{"", "", false},
		{"file:", "", false},
	} {
		got, err := DatabasePath(tc.raw)
		if tc.ok && (err != nil || got != tc.want) {
			t.Errorf("DatabasePath(%q) = %q, %v; want %q", tc.raw, got, err, tc.want)
		}
		if !tc.ok && err == nil {
			t.Errorf("DatabasePath(%q) succeeded; want error", tc.raw)
		}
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
		ContentEnvelope: envelope, NotificationPath: &path, Now: 1000, TTLSeconds: 60,
	}
	reserved, err := st.ReservePreparedSend(ctx, reserve)
	if err != nil || reserved.Status != "reserved" || reserved.Prepared.NotificationPath == nil {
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
	expired := reserve
	expired.Now = 1060
	if got, err := st.ReservePreparedSend(ctx, expired); err != nil || got.Status != "expired" {
		t.Fatalf("expired = %+v err=%v", got, err)
	}
	purged, err := st.PurgeExpiredPreparedSends(ctx, 1060+PreparedSendExpiredRetentionSeconds+1)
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
