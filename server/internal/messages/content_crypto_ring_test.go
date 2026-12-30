package messages

import (
	"crypto/aes"
	"crypto/cipher"
	"errors"
	"strings"
	"testing"
)

func ringTestPayload() Payload {
	return Payload{Kind: "message", Subject: "Subject", Body: "Body"}
}

func TestParseMessageContentKeyRing(t *testing.T) {
	keyA := strings.Repeat("a", 64)
	keyB := strings.Repeat("b", 64)
	keyC := strings.Repeat("c", 64)
	keys, err := ParseMessageContentKeyRing(keyA, " "+keyB+" , "+keyC+" ", 4)
	if err != nil || len(keys) != 3 {
		t.Fatalf("ring = %d keys, err = %v", len(keys), err)
	}
	keys, err = ParseMessageContentKeyRing(keyA, "", 1)
	if err != nil || len(keys) != 1 {
		t.Fatalf("single key ring = %d keys, err = %v", len(keys), err)
	}
	cases := []struct {
		name     string
		active   string
		previous string
		max      int
	}{
		{"non-positive max", keyA, "", 0},
		{"missing active", "", "", 4},
		{"uppercase active", strings.Repeat("A", 64), "", 4},
		{"uppercase previous", keyA, strings.Repeat("B", 64), 4},
		{"empty segment", keyA, keyB + ",,", 4},
		{"duplicate active", keyA, keyA, 4},
		{"duplicate previous", keyA, keyB + "," + keyB, 4},
		{"over configured max", keyA, keyB + "," + keyC, 2},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := ParseMessageContentKeyRing(tc.active, tc.previous, tc.max); err == nil {
				t.Fatal("expected error")
			} else {
				var keyErr *ContentKeyError
				if !errors.As(err, &keyErr) {
					t.Fatalf("error type = %T, want *ContentKeyError", err)
				}
			}
		})
	}
}

func TestManagedEnvelopeKeyRingEncryptActiveDecryptPrevious(t *testing.T) {
	active := strings.Repeat("1", 64)
	previousOne := strings.Repeat("2", 64)
	previousTwo := strings.Repeat("3", 64)
	previousList := previousOne + "," + previousTwo
	route := RouteContext{SourceApp: "app", GroupID: "group-1", RootMessageID: "root-1"}

	// Encrypt always uses the active key only.
	envelope, err := EncryptManagedEnvelopeWithKeyRing(active, previousList, 4, ringTestPayload(), route)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := DecryptManagedEnvelope(active, envelope, route); err != nil {
		t.Fatalf("active decrypt failed: %v", err)
	}
	if _, err := DecryptManagedEnvelope(previousOne, envelope, route); err == nil {
		t.Fatal("previous key decrypted active-key ciphertext")
	}
	if _, err := DecryptManagedEnvelopeWithKeyRing(active, previousList, 4, envelope, route); err != nil {
		t.Fatalf("ring active decrypt failed: %v", err)
	}

	// Envelopes written by a retired key decrypt through the previous ring.
	oldEnvelope, err := EncryptManagedEnvelopeWithNonce(previousOne, ringTestPayload(), route, make([]byte, 12))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := DecryptManagedEnvelope(active, oldEnvelope, route); err == nil {
		t.Fatal("active-only decrypt unexpectedly succeeded for previous-key envelope")
	}
	if _, err := DecryptManagedEnvelopeWithKeyRing(active, previousList, 4, oldEnvelope, route); err != nil {
		t.Fatalf("previous-key ring decrypt failed: %v", err)
	}

	secondOldEnvelope, err := EncryptManagedEnvelopeWithNonce(previousTwo, ringTestPayload(), route, make([]byte, 12))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := DecryptManagedEnvelopeWithKeyRing(active, previousList, 4, secondOldEnvelope, route); err != nil {
		t.Fatalf("second previous-key ring decrypt failed: %v", err)
	}

	serverReadable, err := ReadServerReadableEnvelopeWithKeyRing(active, previousList, 4, oldEnvelope, route)
	if err != nil {
		t.Fatalf("server-readable ring decrypt failed: %v", err)
	}
	if serverReadable.Protection != ProtectionManaged || serverReadable.Payload == nil || serverReadable.Payload.Body != "Body" {
		t.Fatalf("server-readable payload = %+v", serverReadable)
	}

	// Invalid configured keys fail closed even when another key could decrypt.
	_, err = DecryptManagedEnvelopeWithKeyRing(active, strings.Repeat("Z", 64), 4, envelope, route)
	var keyErr *ContentKeyError
	if !errors.As(err, &keyErr) {
		t.Fatalf("invalid previous key error = %T %v, want ContentKeyError", err, err)
	}
	_, err = DecryptManagedEnvelopeWithKeyRing(active, previousOne+","+previousTwo, 2, oldEnvelope, route)
	if !errors.As(err, &keyErr) {
		t.Fatalf("over-limit ring error = %T %v, want ContentKeyError", err, err)
	}
}

func TestManagedEnvelopeKeyRingPreservesAuthenticatedPayloadError(t *testing.T) {
	active := strings.Repeat("4", 64)
	previous := strings.Repeat("5", 64)
	route := RouteContext{SourceApp: "app"}
	envelope := encodeManagedEnvelope(t, previous, []byte(`{"kind":"message"}`), route)
	_, err := DecryptManagedEnvelopeWithKeyRing(active, previous, 4, envelope, route)
	var protocolErr *ProtocolError
	if !errors.As(err, &protocolErr) || protocolErr.Code != "invalid_payload" {
		t.Fatalf("authenticated payload error = %T %v, want invalid_payload", err, err)
	}
}

func encodeManagedEnvelope(t *testing.T, rawKey string, plaintext []byte, route RouteContext) string {
	t.Helper()
	key, err := LoadMessageContentKey(rawKey)
	if err != nil {
		t.Fatal(err)
	}
	nonce := make([]byte, BackupNonceBytes)
	block, err := aes.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	aad, err := WritePayloadAAD(ProtectionManaged, ManagedSuite, route)
	if err != nil {
		t.Fatal(err)
	}
	ciphertext := gcm.Seal(nil, nonce, plaintext, []byte(aad))
	body, err := BuildEncryptedEnvelopeBody(ProtectionManaged, ManagedSuite, nonce, ciphertext)
	if err != nil {
		t.Fatal(err)
	}
	envelope, err := EncodeContentEnvelope(body)
	if err != nil {
		t.Fatal(err)
	}
	return envelope
}
