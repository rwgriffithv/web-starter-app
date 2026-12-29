package messages

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type payloadVector struct {
	Name     string          `json:"name"`
	Input    json.RawMessage `json:"input"`
	Payload  json.RawMessage `json:"payload"`
	Expected string          `json:"expected"`
}

type payloadAadVector struct {
	Name  string `json:"name"`
	Input struct {
		Protection    string `json:"protection"`
		Suite         string `json:"suite"`
		SourceApp     string `json:"sourceApp"`
		GroupID       string `json:"groupId"`
		RootMessageID string `json:"rootMessageId"`
	} `json:"input"`
	Expected string `json:"expected"`
}

type backupAadVector struct {
	Name  string `json:"name"`
	Input struct {
		AuthSub             string `json:"authSub"`
		IdentityFingerprint string `json:"identityFingerprint"`
		Suite               string `json:"suite"`
		KDF                 string `json:"kdf"`
		KDFIterations       int    `json:"kdfIterations"`
		Salt                string `json:"salt"`
	} `json:"input"`
	Expected string `json:"expected"`
}

type wrapAadVector struct {
	Name     string     `json:"name"`
	Input    WrapFields `json:"input"`
	Expected string     `json:"expected"`
}

type identityVector struct {
	Name         string `json:"name"`
	UnsignedJSON string `json:"unsignedJson"`
	Fingerprint  string `json:"fingerprint"`
	Document     string `json:"document"`
}

type plaintextEnvelopeVector struct {
	Name              string          `json:"name"`
	Payload           json.RawMessage `json:"payload"`
	ExpectedCanonical string          `json:"expectedCanonical"`
	ExpectedEnvelope  string          `json:"expectedEnvelope"`
}

type managedEnvelopeVector struct {
	Name    string          `json:"name"`
	KeyHex  string          `json:"keyHex"`
	Nonce   string          `json:"nonce"`
	Payload json.RawMessage `json:"payload"`
	Route   struct {
		SourceApp     string `json:"sourceApp"`
		GroupID       string `json:"groupId"`
		RootMessageID string `json:"rootMessageId"`
	} `json:"route"`
	ExpectedCanonicalPayload  string `json:"expectedCanonicalPayload"`
	ExpectedAad               string `json:"expectedAad"`
	ExpectedCiphertext        string `json:"expectedCiphertext"`
	ExpectedCanonicalEnvelope string `json:"expectedCanonicalEnvelope"`
	ExpectedEnvelope          string `json:"expectedEnvelope"`
}

type sendHashVector struct {
	Name                string          `json:"name"`
	Input               json.RawMessage `json:"input"`
	EnvelopeSha256      string          `json:"envelopeSha256"`
	ExpectedHashInput   string          `json:"expectedHashInput"`
	ExpectedRequestHash string          `json:"expectedRequestHash"`
}

type malformedEnvelopeVector struct {
	Name         string `json:"name"`
	Envelope     string `json:"envelope"`
	ExpectedCode string `json:"expectedCode"`
}

type vectorFixture struct {
	Version            int                       `json:"version"`
	CanonicalPayloads  []payloadVector           `json:"canonicalPayloads"`
	PayloadAads        []payloadAadVector        `json:"payloadAads"`
	BackupAads         []backupAadVector         `json:"backupAads"`
	WrapAads           []wrapAadVector           `json:"wrapAads"`
	IdentityDocs       []identityVector          `json:"identityDocs"`
	PlaintextEnvelopes []plaintextEnvelopeVector `json:"plaintextEnvelopes"`
	ManagedEnvelopes   []managedEnvelopeVector   `json:"managedEnvelopes"`
	SendHashes         []sendHashVector          `json:"sendHashes"`
	MalformedEnvelopes []malformedEnvelopeVector `json:"malformedEnvelopes"`
}

func loadCryptoVectors(t *testing.T) vectorFixture {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "crypto-vectors.json"))
	if err != nil {
		t.Fatalf("read crypto vectors: %v", err)
	}
	var fixture vectorFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("decode crypto vectors: %v", err)
	}
	if fixture.Version != 1 {
		t.Fatalf("unexpected fixture version %d", fixture.Version)
	}
	return fixture
}

func validateRawPayload(t *testing.T, raw json.RawMessage) Payload {
	t.Helper()
	value, err := ParseJSONValue(raw)
	if err != nil {
		t.Fatalf("parse payload: %v", err)
	}
	payload, err := ValidatePayload(value)
	if err != nil {
		t.Fatalf("validate payload: %v", err)
	}
	return payload
}

func TestCryptoVectorsCanonicalPayloads(t *testing.T) {
	fixture := loadCryptoVectors(t)
	if len(fixture.CanonicalPayloads) == 0 {
		t.Fatal("fixture has no canonical payload vectors")
	}
	for _, vector := range fixture.CanonicalPayloads {
		t.Run(vector.Name, func(t *testing.T) {
			payload := validateRawPayload(t, vector.Input)
			got, err := WriteCanonicalPayloadJSON(payload)
			if err != nil {
				t.Fatalf("canonical payload: %v", err)
			}
			if got != vector.Expected {
				t.Fatalf("canonical payload mismatch\nwant: %s\ngot:  %s", vector.Expected, got)
			}
		})
	}
}

func TestCryptoVectorsAADs(t *testing.T) {
	fixture := loadCryptoVectors(t)
	for _, vector := range fixture.PayloadAads {
		t.Run("payload/"+vector.Name, func(t *testing.T) {
			got, err := WritePayloadAAD(vector.Input.Protection, vector.Input.Suite, RouteContext{
				SourceApp: vector.Input.SourceApp, GroupID: vector.Input.GroupID, RootMessageID: vector.Input.RootMessageID,
			})
			if err != nil {
				t.Fatalf("payload aad: %v", err)
			}
			if got != vector.Expected {
				t.Fatalf("payload aad mismatch\nwant: %s\ngot:  %s", vector.Expected, got)
			}
		})
	}
	for _, vector := range fixture.BackupAads {
		t.Run("backup/"+vector.Name, func(t *testing.T) {
			got, err := WriteBackupAAD(BackupMetadata{
				AuthSub: vector.Input.AuthSub, IdentityFingerprint: vector.Input.IdentityFingerprint,
				Suite: vector.Input.Suite, KDF: vector.Input.KDF, KDFIterations: vector.Input.KDFIterations,
				Salt: vector.Input.Salt,
			})
			if err != nil {
				t.Fatalf("backup aad: %v", err)
			}
			if got != vector.Expected {
				t.Fatalf("backup aad mismatch\nwant: %s\ngot:  %s", vector.Expected, got)
			}
		})
	}
	for _, vector := range fixture.WrapAads {
		t.Run("wrap/"+vector.Name, func(t *testing.T) {
			got, err := WriteWrapAAD(vector.Input)
			if err != nil {
				t.Fatalf("wrap aad: %v", err)
			}
			if got != vector.Expected {
				t.Fatalf("wrap aad mismatch\nwant: %s\ngot:  %s", vector.Expected, got)
			}
		})
	}
}

func TestCryptoVectorsIdentity(t *testing.T) {
	fixture := loadCryptoVectors(t)
	for _, vector := range fixture.IdentityDocs {
		t.Run(vector.Name, func(t *testing.T) {
			parsed, err := ParseJSONValue([]byte(vector.Document))
			if err != nil {
				t.Fatalf("parse identity: %v", err)
			}
			doc, err := ValidatePublicIdentityDocument(parsed)
			if err != nil {
				t.Fatalf("validate identity: %v", err)
			}
			unsigned, err := WriteIdentityUnsignedJSON(doc)
			if err != nil {
				t.Fatalf("unsigned identity: %v", err)
			}
			if unsigned != vector.UnsignedJSON {
				t.Fatalf("unsigned identity mismatch\nwant: %s\ngot:  %s", vector.UnsignedJSON, unsigned)
			}
			fingerprint, err := ComputeIdentityFingerprint(doc)
			if err != nil {
				t.Fatalf("identity fingerprint: %v", err)
			}
			if fingerprint != vector.Fingerprint {
				t.Fatalf("fingerprint mismatch: want %s got %s", vector.Fingerprint, fingerprint)
			}
		})
	}
}

func TestCryptoVectorsPlaintextEnvelopes(t *testing.T) {
	fixture := loadCryptoVectors(t)
	for _, vector := range fixture.PlaintextEnvelopes {
		t.Run(vector.Name, func(t *testing.T) {
			payload := validateRawPayload(t, vector.Payload)
			envelope, err := EncryptPlaintextEnvelope(payload)
			if err != nil {
				t.Fatalf("plaintext envelope: %v", err)
			}
			if envelope != vector.ExpectedEnvelope {
				t.Fatalf("plaintext envelope mismatch\nwant: %s\ngot:  %s", vector.ExpectedEnvelope, envelope)
			}
			decoded, err := DecodeContentEnvelope(envelope)
			if err != nil {
				t.Fatalf("decode plaintext envelope: %v", err)
			}
			if decoded.Protection != ProtectionPlaintext || !decoded.HasPayload {
				t.Fatalf("unexpected decoded envelope: %+v", decoded)
			}
			canonicalEnvelope, err := decoded.canonicalJSON()
			if err != nil {
				t.Fatalf("decoded canonical envelope: %v", err)
			}
			if canonicalEnvelope != vector.ExpectedCanonical {
				t.Fatalf("decoded envelope mismatch\nwant: %s\ngot:  %s", vector.ExpectedCanonical, canonicalEnvelope)
			}
			payloadCanonical, err := WriteCanonicalPayloadJSON(payload)
			if err != nil {
				t.Fatalf("input payload canonical: %v", err)
			}
			decodedPayloadCanonical, err := WriteCanonicalPayloadJSON(decoded.Payload)
			if err != nil {
				t.Fatalf("decoded payload canonical: %v", err)
			}
			if decodedPayloadCanonical != payloadCanonical {
				t.Fatalf("decoded payload mismatch\nwant: %s\ngot:  %s", payloadCanonical, decodedPayloadCanonical)
			}
			// Re-encoding the decoded envelope must round-trip byte-for-byte.
			reencoded, err := EncodeContentEnvelope(decoded)
			if err != nil {
				t.Fatalf("reencode plaintext envelope: %v", err)
			}
			if reencoded != envelope {
				t.Fatalf("plaintext reencode mismatch")
			}
		})
	}
}

func TestCryptoVectorsManagedEnvelopes(t *testing.T) {
	fixture := loadCryptoVectors(t)
	for _, vector := range fixture.ManagedEnvelopes {
		t.Run(vector.Name, func(t *testing.T) {
			payload := validateRawPayload(t, vector.Payload)
			route := RouteContext{
				SourceApp: vector.Route.SourceApp, GroupID: vector.Route.GroupID, RootMessageID: vector.Route.RootMessageID,
			}
			nonce, err := DecodeBase64URLStrict(vector.Nonce, "invalid_envelope")
			if err != nil {
				t.Fatalf("decode nonce: %v", err)
			}
			envelope, err := EncryptManagedEnvelopeWithNonce(vector.KeyHex, payload, route, nonce)
			if err != nil {
				t.Fatalf("managed envelope: %v", err)
			}
			if envelope != vector.ExpectedEnvelope {
				t.Fatalf("managed envelope mismatch\nwant: %s\ngot:  %s", vector.ExpectedEnvelope, envelope)
			}
			decoded, err := DecodeContentEnvelope(envelope)
			if err != nil {
				t.Fatalf("decode managed envelope: %v", err)
			}
			if decoded.Ciphertext != vector.ExpectedCiphertext {
				t.Fatalf("ciphertext mismatch: want %s got %s", vector.ExpectedCiphertext, decoded.Ciphertext)
			}
			decrypted, err := DecryptManagedEnvelope(vector.KeyHex, envelope, route)
			if err != nil {
				t.Fatalf("decrypt managed envelope: %v", err)
			}
			canonical, err := WriteCanonicalPayloadJSON(decrypted)
			if err != nil {
				t.Fatalf("decrypted canonical: %v", err)
			}
			if canonical != vector.ExpectedCanonicalPayload {
				t.Fatalf("decrypted payload mismatch\nwant: %s\ngot:  %s", vector.ExpectedCanonicalPayload, canonical)
			}
			// Wrong route AAD and wrong key must fail closed.
			wrongRoute := route
			wrongRoute.RootMessageID = "different"
			if _, err := DecryptManagedEnvelope(vector.KeyHex, envelope, wrongRoute); err == nil {
				t.Fatal("expected wrong route to fail")
			}
			wrongKey := strings.Repeat("f", 64)
			if wrongKey == vector.KeyHex {
				wrongKey = strings.Repeat("e", 64)
			}
			if _, err := DecryptManagedEnvelope(wrongKey, envelope, route); err == nil {
				t.Fatal("expected wrong key to fail")
			}
		})
	}
}

func optionalStringField(t *testing.T, record map[string]any, key string) *string {
	t.Helper()
	value, present := record[key]
	if !present || value == nil {
		return nil
	}
	s, ok := value.(string)
	if !ok {
		t.Fatalf("%s: expected string or null, got %T", key, value)
	}
	return &s
}

func TestCryptoVectorsSendHashes(t *testing.T) {
	fixture := loadCryptoVectors(t)
	for _, vector := range fixture.SendHashes {
		t.Run(vector.Name, func(t *testing.T) {
			parsed, err := ParseJSONValue(vector.Input)
			if err != nil {
				t.Fatalf("parse send hash input: %v", err)
			}
			record, ok := parsed.(map[string]any)
			if !ok {
				t.Fatal("send hash input is not an object")
			}
			sourceApp, _ := record["sourceApp"].(string)
			protection, _ := record["contentProtection"].(string)
			envelope, _ := record["contentEnvelope"].(string)
			input := SendHashInput{
				SourceApp:         sourceApp,
				GroupID:           optionalStringField(t, record, "groupId"),
				RootMessageID:     optionalStringField(t, record, "rootMessageId"),
				ThreadID:          optionalStringField(t, record, "threadId"),
				ReplyToMessageID:  optionalStringField(t, record, "replyToMessageId"),
				AudienceID:        optionalStringField(t, record, "audienceId"),
				ContentProtection: protection,
				ContentEnvelope:   envelope,
				NotificationPath:  optionalStringField(t, record, "notificationPath"),
			}
			if rawRecipients, present := record["recipients"]; present && rawRecipients != nil {
				input.RecipientsPresent = true
				array, ok := rawRecipients.([]any)
				if !ok {
					t.Fatalf("recipients must be an array, got %T", rawRecipients)
				}
				for _, item := range array {
					value, ok := item.(string)
					if !ok {
						t.Fatalf("recipient must be a string, got %T", item)
					}
					input.Recipients = append(input.Recipients, value)
				}
			}
			gotInput, err := WriteMessageSendHashInput(input, vector.EnvelopeSha256)
			if err != nil {
				t.Fatalf("write send hash input: %v", err)
			}
			if gotInput != vector.ExpectedHashInput {
				t.Fatalf("send hash input mismatch\nwant: %s\ngot:  %s", vector.ExpectedHashInput, gotInput)
			}
			gotHash, err := MessageSendRequestHash(input)
			if err != nil {
				t.Fatalf("message send request hash: %v", err)
			}
			if gotHash != vector.ExpectedRequestHash {
				t.Fatalf("request hash mismatch: want %s got %s", vector.ExpectedRequestHash, gotHash)
			}
		})
	}
}

func TestCryptoVectorsMalformedEnvelopes(t *testing.T) {
	fixture := loadCryptoVectors(t)
	for _, vector := range fixture.MalformedEnvelopes {
		t.Run(vector.Name, func(t *testing.T) {
			_, err := DecodeContentEnvelope(vector.Envelope)
			if err == nil {
				t.Fatal("expected malformed envelope to be rejected")
			}
			protoErr, ok := AsProtocolError(err)
			if !ok {
				t.Fatalf("expected ProtocolError, got %T: %v", err, err)
			}
			if protoErr.Code != vector.ExpectedCode {
				t.Fatalf("error code mismatch: want %s got %s (%s)", vector.ExpectedCode, protoErr.Code, protoErr.Message)
			}
		})
	}
}

func TestLoadMessageContentKeyAndCanonicalNumberFormatting(t *testing.T) {
	valid := strings.Repeat("0123456789abcdef", 4)
	if _, err := LoadMessageContentKey(valid); err != nil {
		t.Fatalf("valid key rejected: %v", err)
	}
	for _, bad := range []string{"", strings.Repeat("A", 64), strings.Repeat("a", 63), valid + "0"} {
		if _, err := LoadMessageContentKey(bad); err == nil {
			t.Fatalf("bad key accepted: %q", bad)
		}
	}
	// The managed vectors already exercise the AES-GCM wire format; also check
	// nonce validation rejects the wrong length.
	payload := Payload{Kind: "note", Subject: "s", Body: "b"}
	if _, err := EncryptManagedEnvelopeWithNonce(valid, payload, RouteContext{SourceApp: "app"}, make([]byte, 11)); err == nil {
		t.Fatal("expected 11-byte nonce to be rejected")
	}
	decodedHex, err := hex.DecodeString(valid)
	if err != nil || len(decodedHex) != 32 {
		t.Fatalf("test key decode failed: %v", err)
	}
}
