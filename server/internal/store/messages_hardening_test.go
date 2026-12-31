package store

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestDeleteCryptoGroupWrapsRemovesOnlyTargetGroup(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	insertWrap := func(groupID, recipient string) {
		t.Helper()
		inserted, err := st.InsertCryptoGroupWrap(ctx, CryptoGroupWrap{
			GroupID: groupID, RecipientAuthSub: recipient,
			Suite:                "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256",
			RecipientFingerprint: strings.Repeat("a", 64),
			EphemeralPublicKey:   strings.Repeat("A", 43),
			Nonce:                strings.Repeat("B", 16),
			WrappedKey:           strings.Repeat("C", 64),
			CreatedByAuthSub:     "sub-owner", CreatedAt: 10,
		})
		if err != nil || !inserted {
			t.Fatalf("insert wrap %s/%s = %v, %v", groupID, recipient, inserted, err)
		}
	}
	insertWrap("group-delete", "sub-a")
	insertWrap("group-delete", "sub-b")
	insertWrap("group-keep", "sub-a")

	deleted, err := st.DeleteCryptoGroupWraps(ctx, "group-delete")
	if err != nil || deleted != 2 {
		t.Fatalf("delete target wraps = %d, %v; want 2, nil", deleted, err)
	}
	remaining, err := st.CryptoGroupWraps(ctx, "group-delete")
	if err != nil || len(remaining) != 0 {
		t.Fatalf("target wraps after delete = %+v, %v", remaining, err)
	}
	other, err := st.CryptoGroupWraps(ctx, "group-keep")
	if err != nil || len(other) != 1 {
		t.Fatalf("other group wraps = %+v, %v", other, err)
	}
	deleted, err = st.DeleteCryptoGroupWraps(ctx, "group-delete")
	if err != nil || deleted != 0 {
		t.Fatalf("idempotent delete = %d, %v; want 0, nil", deleted, err)
	}
}

func TestDeleteCryptoGroupWrapsValidatesGroupID(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	for _, groupID := range []string{"", "bad group", "bad\x00group", strings.Repeat("g", 129)} {
		deleted, err := st.DeleteCryptoGroupWraps(ctx, groupID)
		if deleted != 0 || CryptoErrorCode(err) != "invalid_input" {
			t.Errorf("DeleteCryptoGroupWraps(%q) = %d, %v; want 0, invalid_input", groupID, deleted, err)
		}
	}
}

func TestPurgeExpiredPreparedSendsBatchUsesDBTimeAndLimit(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	insertPrepared := func(key string, ageSeconds int) {
		t.Helper()
		if _, err := st.DB().ExecContext(ctx,
			`INSERT INTO message_prepared_sends
			 (auth_sub, route, idempotency_key, request_hash, content_protection, content_envelope,
			  notification_path, created_at, expires_at)
			 VALUES ('sub-a', 'message.group.send', $1, $2, 'plaintext', 'AAAA', NULL,
			         now() - make_interval(secs => $3 + 10),
			         now() - make_interval(secs => $3))`,
			key, strings.Repeat("a", 64), ageSeconds); err != nil {
			t.Fatalf("insert prepared send %s: %v", key, err)
		}
	}
	cutoffAge := PreparedSendExpiredRetentionSeconds
	insertPrepared("expired-early", cutoffAge+5)
	insertPrepared("inside-grace", cutoffAge-3600)

	for _, limit := range []int{0, -1, -100} {
		deleted, err := st.PurgeExpiredPreparedSendsBatch(ctx, limit)
		if deleted != 0 || CryptoErrorCode(err) != "invalid_input" {
			t.Fatalf("limit %d = %d, %v; want 0, invalid_input", limit, deleted, err)
		}
	}
	deleted, err := st.PurgeExpiredPreparedSendsBatch(ctx, 2)
	if err != nil || deleted != 1 {
		t.Fatalf("first bounded batch = %d, %v; want 1, nil", deleted, err)
	}
	deleted, err = st.PurgeExpiredPreparedSendsBatch(ctx, 2)
	if err != nil || deleted != 0 {
		t.Fatalf("second bounded batch = %d, %v; want 0, nil", deleted, err)
	}
	remaining, err := st.PreparedSend(ctx, "sub-a", "message.group.send", "inside-grace")
	if err != nil || remaining == nil {
		t.Fatalf("inside-grace row = %+v, %v; want present", remaining, err)
	}
}

func TestPurgeExpiredPreparedSendsBatchClampsToMaximumBatch(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	for i := 0; i < 105; i++ {
		if _, err := st.DB().ExecContext(ctx,
			`INSERT INTO message_prepared_sends
			 (auth_sub, route, idempotency_key, request_hash, content_protection, content_envelope,
			  notification_path, created_at, expires_at)
			 VALUES ('sub-a', 'message.group.send', $1, $2, 'plaintext', 'AAAA', NULL,
			         now() - interval '90 days', now() - interval '61 days')`,
			"expired-"+string(rune('a'+i%26))+string(rune('A'+i/26)), strings.Repeat("a", 64)); err != nil {
			t.Fatalf("insert prepared send %d: %v", i, err)
		}
	}
	deleted, err := st.PurgeExpiredPreparedSendsBatch(ctx, 101)
	if err != nil || deleted != 100 {
		t.Fatalf("clamped batch = %d, %v; want 100, nil", deleted, err)
	}
	deleted, err = st.PurgeExpiredPreparedSendsBatch(ctx, 100)
	if err != nil || deleted != 5 {
		t.Fatalf("remaining batch = %d, %v; want 5, nil", deleted, err)
	}
}

func TestMaintenanceRunFencingAndStaleReconcile(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	if err := st.BeginMaintenanceRun(ctx, "owner", "run-1", "token-1"); err != nil {
		t.Fatal(err)
	}
	if err := st.BeginMaintenanceRun(ctx, "other", "run-2", "token-2"); !errors.Is(err, ErrMaintenanceAlreadyRunning) {
		t.Fatalf("concurrent begin = %v, want ErrMaintenanceAlreadyRunning", err)
	}
	if _, err := st.DB().ExecContext(ctx,
		`INSERT INTO message_prepared_sends
		 (auth_sub, route, idempotency_key, request_hash, content_protection, content_envelope,
		  notification_path, created_at, expires_at)
		 VALUES ('sub-a', 'message.group.send', 'expired', $1, 'plaintext', 'AAAA', NULL,
		         now() - interval '90 days', now() - interval '61 days')`,
		strings.Repeat("a", 64)); err != nil {
		t.Fatal(err)
	}
	deleted, err := st.MaintenanceBatch(ctx, "owner", "run-1", "token-1", 100)
	if err != nil || deleted != 1 {
		t.Fatalf("fenced batch = %d, %v; want 1", deleted, err)
	}
	if _, err := st.DB().ExecContext(ctx,
		`UPDATE maintenance_status SET claim_token = 'rotated', lease_expires_at = now() - interval '1 second' WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.MaintenanceBatch(ctx, "owner", "run-1", "token-1", 100); !errors.Is(err, ErrMaintenanceClaimLost) {
		t.Fatalf("revoked batch = %v, want ErrMaintenanceClaimLost", err)
	}
	reconciled, err := st.ReconcileStaleMaintenanceRuns(ctx)
	if err != nil || reconciled != 1 {
		t.Fatalf("reconcile = %d, %v; want 1", reconciled, err)
	}
	if err := st.BeginMaintenanceRun(ctx, "owner2", "run-2", "token-2"); err != nil {
		t.Fatalf("begin after reconcile: %v", err)
	}
	if ok, err := st.FinishMaintenanceRun(ctx, "owner2", "run-2", "token-2", ""); err != nil || !ok {
		t.Fatalf("finish = %v, %v", ok, err)
	}
}
