package store

import (
	"context"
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

func TestPurgeExpiredPreparedSendsBatchExactPredicateAndLimit(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	now := int64(10_000_000)
	cutoff := now - PreparedSendExpiredRetentionSeconds
	insertPrepared := func(key string, expiresAt int64) {
		t.Helper()
		if err := st.InsertPreparedSend(ctx, PreparedSend{
			AuthSub: "sub-a", Route: "message.group.send", IdempotencyKey: key,
			RequestHash: strings.Repeat("a", 64), ContentProtection: "plaintext",
			ContentEnvelope: "AAAA", CreatedAt: 1, ExpiresAt: expiresAt,
		}); err != nil {
			t.Fatalf("insert prepared send %s: %v", key, err)
		}
	}
	insertPrepared("expired-early", cutoff-5)
	insertPrepared("expired-equal", cutoff)
	insertPrepared("expired-equal-2", cutoff)
	insertPrepared("inside-grace", cutoff+1)

	for _, limit := range []int{0, -1, -100} {
		deleted, err := st.PurgeExpiredPreparedSendsBatch(ctx, now, limit)
		if deleted != 0 || CryptoErrorCode(err) != "invalid_input" {
			t.Fatalf("limit %d = %d, %v; want 0, invalid_input", limit, deleted, err)
		}
	}
	deleted, err := st.PurgeExpiredPreparedSendsBatch(ctx, now, 2)
	if err != nil || deleted != 2 {
		t.Fatalf("first bounded batch = %d, %v; want 2, nil", deleted, err)
	}
	deleted, err = st.PurgeExpiredPreparedSendsBatch(ctx, now, 2)
	if err != nil || deleted != 1 {
		t.Fatalf("second bounded batch = %d, %v; want 1, nil", deleted, err)
	}
	deleted, err = st.PurgeExpiredPreparedSendsBatch(ctx, now, 2)
	if err != nil || deleted != 0 {
		t.Fatalf("third bounded batch = %d, %v; want 0, nil", deleted, err)
	}
	remaining, err := st.PreparedSend(ctx, "sub-a", "message.group.send", "inside-grace")
	if err != nil || remaining == nil {
		t.Fatalf("inside-grace row = %+v, %v; want present", remaining, err)
	}
}

func TestPurgeExpiredPreparedSendsBatchClampsToMaximumBatch(t *testing.T) {
	st := openTestStore(t)
	ctx := context.Background()
	now := int64(10_000_000)
	cutoff := now - PreparedSendExpiredRetentionSeconds
	for i := 0; i < 105; i++ {
		if err := st.InsertPreparedSend(ctx, PreparedSend{
			AuthSub: "sub-a", Route: "message.group.send",
			IdempotencyKey: "expired-" + strings.Repeat("x", 3) + string(rune('a'+i%26)) + string(rune('A'+i/26)),
			RequestHash:    strings.Repeat("a", 64), ContentProtection: "plaintext",
			ContentEnvelope: "AAAA", CreatedAt: 1, ExpiresAt: cutoff,
		}); err != nil {
			t.Fatalf("insert prepared send %d: %v", i, err)
		}
	}
	deleted, err := st.PurgeExpiredPreparedSendsBatch(ctx, now, 101)
	if err != nil || deleted != 100 {
		t.Fatalf("clamped batch = %d, %v; want 100, nil", deleted, err)
	}
	deleted, err = st.PurgeExpiredPreparedSendsBatch(ctx, now, 100)
	if err != nil || deleted != 5 {
		t.Fatalf("remaining batch = %d, %v; want 5, nil", deleted, err)
	}
}
