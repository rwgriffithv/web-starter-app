package messages

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/hex"
	"errors"
)

// LoadMessageContentKey parses the strict 64-lowercase-hex MESSAGE_CONTENT_KEY.
func LoadMessageContentKey(raw string) ([]byte, error) {
	if !contentKeyPattern.MatchString(raw) {
		return nil, &ContentKeyError{Message: "MESSAGE_CONTENT_KEY is missing or is not 64 lowercase hex characters"}
	}
	key, err := hex.DecodeString(raw)
	if err != nil || len(key) != 32 {
		return nil, &ContentKeyError{Message: "MESSAGE_CONTENT_KEY is missing or is not 64 lowercase hex characters"}
	}
	return key, nil
}

func canonicalPayloadText(payload Payload) (string, error) {
	validated, err := ValidatePayload(PayloadToMap(payload))
	if err != nil {
		return "", err
	}
	return WriteCanonicalPayloadJSON(validated)
}

func encryptManagedEnvelopeWithNonce(keyBytes []byte, payload Payload, route RouteContext, nonce []byte) (string, error) {
	text, err := canonicalPayloadText(payload)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(keyBytes)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	aad, err := WritePayloadAAD(ProtectionManaged, ManagedSuite, route)
	if err != nil {
		return "", err
	}
	ciphertext := gcm.Seal(nil, nonce, []byte(text), []byte(aad))
	env, err := BuildEncryptedEnvelopeBody(ProtectionManaged, ManagedSuite, nonce, ciphertext)
	if err != nil {
		return "", err
	}
	return EncodeContentEnvelope(env)
}

// EncryptManagedEnvelopeWithContentKey encrypts one validated payload with the
// managed key using a fresh random nonce, returning the canonical envelope.
func EncryptManagedEnvelopeWithContentKey(rawKey string, payload Payload, route RouteContext) (string, error) {
	keyBytes, err := LoadMessageContentKey(rawKey)
	if err != nil {
		return "", err
	}
	nonce, err := RandomNonce()
	if err != nil {
		return "", err
	}
	return encryptManagedEnvelopeWithNonce(keyBytes, payload, route, nonce)
}

// EncryptManagedEnvelopeWithNonce is the deterministic variant used by tests
// and crypto vectors.
func EncryptManagedEnvelopeWithNonce(rawKey string, payload Payload, route RouteContext, nonce []byte) (string, error) {
	keyBytes, err := LoadMessageContentKey(rawKey)
	if err != nil {
		return "", err
	}
	if len(nonce) != BackupNonceBytes {
		return "", protoErr("invalid_envelope", "nonce must be 12 bytes")
	}
	return encryptManagedEnvelopeWithNonce(keyBytes, payload, route, nonce)
}

// DecryptManagedEnvelope decodes, authenticates, decrypts, and re-validates a
// managed envelope. Wrong key/route/protection fails closed.
func DecryptManagedEnvelope(rawKey, envelope string, route RouteContext) (Payload, error) {
	decoded, err := DecodeContentEnvelope(envelope)
	if err != nil {
		return Payload{}, err
	}
	if decoded.Protection != ProtectionManaged || decoded.Suite != ManagedSuite {
		return Payload{}, protoErr("invalid_envelope", "envelope is not a managed envelope")
	}
	keyBytes, err := LoadMessageContentKey(rawKey)
	if err != nil {
		return Payload{}, err
	}
	nonce, err := DecodeBase64URLStrict(decoded.Nonce, "invalid_envelope")
	if err != nil {
		return Payload{}, err
	}
	ciphertext, err := DecodeBase64URLStrict(decoded.Ciphertext, "invalid_envelope")
	if err != nil {
		return Payload{}, err
	}
	aad, err := WritePayloadAAD(ProtectionManaged, ManagedSuite, route)
	if err != nil {
		return Payload{}, err
	}
	block, err := aes.NewCipher(keyBytes)
	if err != nil {
		return Payload{}, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return Payload{}, err
	}
	plaintext, err := gcm.Open(nil, nonce, ciphertext, []byte(aad))
	if err != nil {
		return Payload{}, protoErr("invalid_envelope", "managed envelope could not be decrypted")
	}
	if !IsWellFormedUnicode(string(plaintext)) {
		return Payload{}, protoErr("invalid_envelope", "envelope is not valid UTF-8")
	}
	parsed, err := ParseJSONValue(plaintext)
	if err != nil {
		return Payload{}, protoErr("invalid_payload", "decrypted payload is not valid JSON")
	}
	payload, err := ValidatePayload(parsed)
	if err != nil {
		return Payload{}, err
	}
	canonical, err := WriteCanonicalPayloadJSON(payload)
	if err != nil {
		return Payload{}, err
	}
	if canonical != string(plaintext) {
		return Payload{}, protoErr("invalid_payload", "decrypted payload is not canonical")
	}
	return payload, nil
}

// EncryptPlaintextEnvelope builds and validates a plaintext envelope.
func EncryptPlaintextEnvelope(payload Payload) (string, error) {
	return BuildPlaintextEnvelope(payload)
}

// ServerReadableEnvelope is the result of decoding an envelope on the server.
type ServerReadableEnvelope struct {
	Protection string
	Payload    *Payload
}

func ReadServerReadableEnvelope(rawKey, envelope string, route RouteContext) (ServerReadableEnvelope, error) {
	decoded, err := DecodeContentEnvelope(envelope)
	if err != nil {
		return ServerReadableEnvelope{}, err
	}
	switch decoded.Protection {
	case ProtectionE2EE:
		return ServerReadableEnvelope{Protection: ProtectionE2EE}, nil
	case ProtectionPlaintext:
		payload := decoded.Payload
		return ServerReadableEnvelope{Protection: ProtectionPlaintext, Payload: &payload}, nil
	case ProtectionManaged:
		payload, err := DecryptManagedEnvelope(rawKey, envelope, route)
		if err != nil {
			return ServerReadableEnvelope{}, err
		}
		return ServerReadableEnvelope{Protection: ProtectionManaged, Payload: &payload}, nil
	default:
		return ServerReadableEnvelope{}, protoErr("invalid_envelope", "invalid envelope protection")
	}
}

func AsProtocolError(err error) (*ProtocolError, bool) {
	var pe *ProtocolError
	if errors.As(err, &pe) {
		return pe, true
	}
	return nil, false
}
