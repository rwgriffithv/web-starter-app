package messages

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/hex"
	"errors"
	"strings"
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

// ParseMessageContentKeyRing validates the active key plus optional previous
// keys and enforces the configured total ring size including the active key.
func ParseMessageContentKeyRing(activeRaw, previousRaw string, maxKeys int) ([][]byte, error) {
	if maxKeys < 1 {
		return nil, &ContentKeyError{Message: "MESSAGE_CONTENT_MAX_KEYS must be a positive integer"}
	}
	active, err := LoadMessageContentKey(activeRaw)
	if err != nil {
		return nil, err
	}
	keys := [][]byte{active}
	seen := map[string]bool{activeRaw: true}
	trimmed := strings.TrimSpace(previousRaw)
	if trimmed != "" {
		for _, segment := range strings.Split(trimmed, ",") {
			raw := strings.TrimSpace(segment)
			if raw == "" {
				return nil, &ContentKeyError{Message: "MESSAGE_CONTENT_PREVIOUS_KEYS contains an empty key"}
			}
			key, err := LoadMessageContentKey(raw)
			if err != nil {
				return nil, &ContentKeyError{Message: "MESSAGE_CONTENT_PREVIOUS_KEYS must contain only 64 lowercase hex keys"}
			}
			if seen[raw] {
				return nil, &ContentKeyError{Message: "MESSAGE_CONTENT_PREVIOUS_KEYS must not duplicate a key"}
			}
			seen[raw] = true
			keys = append(keys, key)
		}
	}
	if len(keys) > maxKeys {
		return nil, &ContentKeyError{Message: "MESSAGE_CONTENT_PREVIOUS_KEYS exceeds MESSAGE_CONTENT_MAX_KEYS"}
	}
	return keys, nil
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

// EncryptManagedEnvelopeWithKeyRing validates the configured ring and encrypts
// with the active (first) key only.
func EncryptManagedEnvelopeWithKeyRing(activeKey, previousKeys string, maxKeys int, payload Payload, route RouteContext) (string, error) {
	keys, err := ParseMessageContentKeyRing(activeKey, previousKeys, maxKeys)
	if err != nil {
		return "", err
	}
	nonce, err := RandomNonce()
	if err != nil {
		return "", err
	}
	return encryptManagedEnvelopeWithNonce(keys[0], payload, route, nonce)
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

type decodedManagedEnvelope struct {
	nonce      []byte
	ciphertext []byte
	aad        string
}

func decodeManagedEnvelopeForDecrypt(envelope string, route RouteContext) (decodedManagedEnvelope, error) {
	decoded, err := DecodeContentEnvelope(envelope)
	if err != nil {
		return decodedManagedEnvelope{}, err
	}
	if decoded.Protection != ProtectionManaged || decoded.Suite != ManagedSuite {
		return decodedManagedEnvelope{}, protoErr("invalid_envelope", "envelope is not a managed envelope")
	}
	nonce, err := DecodeBase64URLStrict(decoded.Nonce, "invalid_envelope")
	if err != nil {
		return decodedManagedEnvelope{}, err
	}
	ciphertext, err := DecodeBase64URLStrict(decoded.Ciphertext, "invalid_envelope")
	if err != nil {
		return decodedManagedEnvelope{}, err
	}
	aad, err := WritePayloadAAD(ProtectionManaged, ManagedSuite, route)
	if err != nil {
		return decodedManagedEnvelope{}, err
	}
	return decodedManagedEnvelope{nonce: nonce, ciphertext: ciphertext, aad: aad}, nil
}

func openManagedEnvelope(keyBytes []byte, decoded decodedManagedEnvelope) ([]byte, bool, error) {
	block, err := aes.NewCipher(keyBytes)
	if err != nil {
		return nil, false, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, false, err
	}
	plaintext, err := gcm.Open(nil, decoded.nonce, decoded.ciphertext, []byte(decoded.aad))
	if err != nil {
		return nil, false, nil
	}
	return plaintext, true, nil
}

func validateDecryptedManagedPayload(plaintext []byte) (Payload, error) {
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

func decryptManagedEnvelopeWithKey(keyBytes []byte, decoded decodedManagedEnvelope) (Payload, error) {
	plaintext, opened, err := openManagedEnvelope(keyBytes, decoded)
	if err != nil {
		return Payload{}, err
	}
	if !opened {
		return Payload{}, protoErr("invalid_envelope", "managed envelope could not be decrypted")
	}
	return validateDecryptedManagedPayload(plaintext)
}

// DecryptManagedEnvelope decodes, authenticates, decrypts, and re-validates a
// managed envelope. Wrong key/route/protection fails closed.
func DecryptManagedEnvelope(rawKey, envelope string, route RouteContext) (Payload, error) {
	decoded, err := decodeManagedEnvelopeForDecrypt(envelope, route)
	if err != nil {
		return Payload{}, err
	}
	keyBytes, err := LoadMessageContentKey(rawKey)
	if err != nil {
		return Payload{}, err
	}
	return decryptManagedEnvelopeWithKey(keyBytes, decoded)
}

// DecryptManagedEnvelopeWithKeyRing tries the active key followed by configured
// previous keys. A later key is tried only after GCM authentication failure;
// once a key authenticates, payload validation errors are returned unchanged.
func DecryptManagedEnvelopeWithKeyRing(activeKey, previousKeys string, maxKeys int, envelope string, route RouteContext) (Payload, error) {
	decoded, err := decodeManagedEnvelopeForDecrypt(envelope, route)
	if err != nil {
		return Payload{}, err
	}
	keys, err := ParseMessageContentKeyRing(activeKey, previousKeys, maxKeys)
	if err != nil {
		return Payload{}, err
	}
	for _, keyBytes := range keys {
		plaintext, opened, err := openManagedEnvelope(keyBytes, decoded)
		if err != nil {
			return Payload{}, err
		}
		if !opened {
			continue
		}
		return validateDecryptedManagedPayload(plaintext)
	}
	return Payload{}, protoErr("invalid_envelope", "managed envelope could not be decrypted")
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
	return readServerReadableEnvelope(envelope, func() (Payload, error) {
		return DecryptManagedEnvelope(rawKey, envelope, route)
	})
}

func ReadServerReadableEnvelopeWithKeyRing(activeKey, previousKeys string, maxKeys int, envelope string, route RouteContext) (ServerReadableEnvelope, error) {
	return readServerReadableEnvelope(envelope, func() (Payload, error) {
		return DecryptManagedEnvelopeWithKeyRing(activeKey, previousKeys, maxKeys, envelope, route)
	})
}

func readServerReadableEnvelope(envelope string, decrypt func() (Payload, error)) (ServerReadableEnvelope, error) {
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
		payload, err := decrypt()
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
