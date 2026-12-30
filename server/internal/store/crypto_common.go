package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

var ErrConflict = errors.New("conflict")

var ErrNotFound = errors.New("not found")

var ErrIdentityMissing = errors.New("identity_missing")

var ErrFingerprintMismatch = errors.New("fingerprint_mismatch")

var ErrStaleState = errors.New("stale_state")

var ErrWriteOnce = errors.New("write_once")

var ErrForbidden = errors.New("forbidden")

var ErrExpired = errors.New("expired")

var ErrInvalidInput = errors.New("invalid_input")

// CryptoStoreError carries the TS-equivalent typed code and message.
type CryptoStoreError struct {
	Code    string
	Message string
}

func cryptoErr(code, message string) *CryptoStoreError {
	return &CryptoStoreError{Code: code, Message: message}
}

func CryptoErrorCode(err error) string {
	var ce *CryptoStoreError
	if errors.As(err, &ce) {
		return ce.Code
	}
	switch {
	case errors.Is(err, ErrConflict):
		return "conflict"
	case errors.Is(err, ErrNotFound):
		return "not_found"
	case errors.Is(err, ErrIdentityMissing):
		return "identity_missing"
	case errors.Is(err, ErrFingerprintMismatch):
		return "fingerprint_mismatch"
	case errors.Is(err, ErrStaleState):
		return "stale_state"
	case errors.Is(err, ErrWriteOnce):
		return "write_once"
	case errors.Is(err, ErrForbidden):
		return "forbidden"
	case errors.Is(err, ErrExpired):
		return "expired"
	case errors.Is(err, ErrInvalidInput):
		return "invalid_input"
	default:
		return ""
	}
}

func nowOr(now int64) (int64, error) {
	if now == 0 {
		return time.Now().Unix(), nil
	}
	if now <= 0 {
		return 0, cryptoErr("invalid_input", "invalid timestamp")
	}
	return now, nil
}

func assertVisibleRef(value, field string) error {
	if !messages.IsVisibleRef(value) {
		return cryptoErr("invalid_input", "invalid "+field)
	}
	return nil
}

// NormalizedPublicIdentity mirrors normalizePublicIdentityInput.
type NormalizedPublicIdentity struct {
	Document           messages.PublicIdentityDocument
	PublicIdentityJSON string
	Fingerprint        string
	Suite              string
}

func NormalizePublicIdentity(publicIdentityJSON, fingerprint string, fingerprintPresent bool) (NormalizedPublicIdentity, error) {
	parsed, err := messages.ParseJSONValue([]byte(publicIdentityJSON))
	if err != nil {
		return NormalizedPublicIdentity{}, cryptoErr("invalid_input", "public identity is not valid JSON")
	}
	doc, err := messages.ValidatePublicIdentityDocument(parsed)
	if err != nil {
		return NormalizedPublicIdentity{}, cryptoErr("invalid_input", err.Error())
	}
	canonical, err := messages.WritePublicIdentityJSON(doc)
	if err != nil {
		return NormalizedPublicIdentity{}, cryptoErr("invalid_input", err.Error())
	}
	if canonical != publicIdentityJSON {
		return NormalizedPublicIdentity{}, cryptoErr("invalid_input", "public identity is not canonical JSON")
	}
	derived, err := messages.ComputeIdentityFingerprint(doc)
	if err != nil {
		return NormalizedPublicIdentity{}, cryptoErr("invalid_input", err.Error())
	}
	if fingerprintPresent && fingerprint != derived {
		return NormalizedPublicIdentity{}, cryptoErr("invalid_input", "identity fingerprint mismatch")
	}
	return NormalizedPublicIdentity{
		Document: doc, PublicIdentityJSON: canonical, Fingerprint: derived, Suite: messages.E2EESuite,
	}, nil
}

func firstErr(a, b error) error {
	if a != nil && a != sql.ErrNoRows {
		return a
	}
	return b
}

func (s *Store) SetUserIDKCols() {}

func MustJSON(v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(raw)
}
