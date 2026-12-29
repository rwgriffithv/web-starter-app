// Package messages implements the canonical message content protocol,
// server-side content cryptography, and app-side message domain helpers.
package messages

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	ProtectionE2EE      = "e2ee"
	ProtectionManaged   = "managed"
	ProtectionPlaintext = "plaintext"

	E2EESuite    = "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256"
	ManagedSuite = "bcs1-aes256gcm"
	BackupKDF    = "PBKDF2-SHA-256"

	PayloadMaxBytes           = 65_536
	SubjectMaxBytes           = 200
	BodyMaxBytes              = 16_384
	DataMaxBytes              = 16_384
	ActionURLMaxBytes         = 2_048
	SourceRefMaxBytes         = 128
	EnvelopeDecodedMaxBytes   = 131_072
	EnvelopeEncodedMaxChars   = 174_763
	NotificationPathMaxBytes  = 2_048
	SenderDisplayNameMax      = 128
	GroupDisplayNameMaxPoints = 80
	GroupDisplayNameMaxBytes  = 320
	BackupSaltMinBytes        = 16
	BackupSaltMaxBytes        = 32
	BackupNonceBytes          = 12
	BackupCiphertextMaxBytes  = 4_096
	BackupCiphertextMaxChars  = 5_464
	BackupIterationsMin       = 600_000
	BackupIterationsMax       = 10_000_000
	BackupIterationsDefault   = 600_000
	IdentityKeyBytes          = 32
	IdentitySignatureBytes    = 64
	IdentityMaxBytes          = 1_024
	WrapEphemeralKeyBytes     = 32
	WrapNonceBytes            = 12
	WrapKeyBytes              = 48
	GroupKeyBytes             = 32
	ModerationTextMaxBytes    = 65_536
)

var (
	KindPattern          = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)
	FingerprintPattern   = regexp.MustCompile(`^[0-9a-f]{64}$`)
	VisibleRefPattern    = regexp.MustCompile(`^[^\s\x00-\x1f\x7f-\x9f]{1,128}$`)
	base64URLPattern     = regexp.MustCompile(`^[A-Za-z0-9_-]*$`)
	contentKeyPattern    = regexp.MustCompile(`^[0-9a-f]{64}$`)
	contentProtections   = map[string]bool{ProtectionE2EE: true, ProtectionManaged: true, ProtectionPlaintext: true}
	envelopeCharsPattern = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	payloadAllowedKeys   = map[string]bool{"kind": true, "subject": true, "body": true, "data": true, "actionUrl": true, "sourceRef": true}
	notificationRejected = regexp.MustCompile(`[\s\x00-\x1f\x7f-\x9f\x{2028}\x{2029}]`)
)

// ProtocolError is the typed error used by the canonical protocol.
type ProtocolError struct {
	Code    string
	Message string
}

func (e *ProtocolError) Error() string { return e.Message }

func protoErr(code, message string) *ProtocolError {
	return &ProtocolError{Code: code, Message: message}
}

// ContentKeyError indicates a missing or malformed MESSAGE_CONTENT_KEY.
type ContentKeyError struct{ Message string }

func (e *ContentKeyError) Error() string { return e.Message }

func IsContentProtection(value string) bool { return contentProtections[value] }

// Payload is a validated structured message payload. Presence flags preserve
// optional-field semantics (an absent field differs from an empty value only
// where the protocol permits it).
type Payload struct {
	Kind         string
	Subject      string
	Body         string
	Data         map[string]any
	HasData      bool
	ActionURL    string
	HasActionURL bool
	SourceRef    string
	HasSourceRef bool
}

// IsWellFormedUnicode reports whether s is valid UTF-8 and contains no
// replacement from an escaped lone surrogate (Go strings cannot hold UTF-16
// surrogates directly; raw JSON validation rejects escaped pairs).
func IsWellFormedUnicode(s string) bool {
	if !utf8.ValidString(s) {
		return false
	}
	return true
}

func UTF8ByteLength(s string) int {
	if !IsWellFormedUnicode(s) {
		return math.MaxInt
	}
	return len(s)
}

// CompareUTF8Bytes orders strings by their UTF-8 bytes (Go string comparison
// is byte-wise for UTF-8 strings).
func CompareUTF8Bytes(left, right string) int {
	return strings.Compare(left, right)
}

func CanonicalStringArray(values []string) []string {
	seen := make(map[string]bool, len(values))
	out := make([]string, 0, len(values))
	for _, v := range values {
		if !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

func EncodeBase64URL(data []byte) string {
	return base64.RawURLEncoding.EncodeToString(data)
}

func RegexEnvelopeChars(value string) bool {
	return envelopeCharsPattern.MatchString(value)
}

// DecodeBase64URLStrict rejects padding, whitespace, non-alphabet characters,
// and non-zero trailing bits.
func DecodeBase64URLStrict(value, errorCode string) ([]byte, error) {
	if len(value)%4 == 1 || !base64URLPattern.MatchString(value) {
		return nil, protoErr(errorCode, "invalid canonical base64url value")
	}
	bytes, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return nil, protoErr(errorCode, "invalid canonical base64url value")
	}
	if EncodeBase64URL(bytes) != value {
		return nil, protoErr(errorCode, "non-canonical base64url encoding")
	}
	return bytes, nil
}

// rejectEscapedSurrogates rejects lone UTF-16 surrogate escapes in raw JSON.
func rejectEscapedSurrogates(raw []byte) error {
	inString := false
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if !inString {
			if c == '"' {
				inString = true
			}
			continue
		}
		if c == '"' {
			inString = false
			continue
		}
		if c != '\\' {
			continue
		}
		i++
		if i >= len(raw) {
			break
		}
		if raw[i] != 'u' || i+4 >= len(raw) {
			continue
		}
		hexPart := string(raw[i+1 : i+5])
		v, err := strconv.ParseUint(hexPart, 16, 16)
		if err != nil {
			continue
		}
		i += 4
		if v >= 0xD800 && v <= 0xDBFF {
			if i+6 < len(raw) && raw[i+1] == '\\' && raw[i+2] == 'u' {
				lowHex := string(raw[i+3 : i+7])
				low, err := strconv.ParseUint(lowHex, 16, 16)
				if err == nil && low >= 0xDC00 && low <= 0xDFFF {
					i += 6
					continue
				}
			}
			return protoErr("invalid_payload", "text contains an invalid Unicode surrogate")
		}
		if v >= 0xDC00 && v <= 0xDFFF {
			return protoErr("invalid_payload", "text contains an invalid Unicode surrogate")
		}
	}
	return nil
}

// ParseJSONValue decodes one strict JSON value using json.Number so canonical
// number formatting can be applied. Escape sequences for lone surrogates and
// invalid UTF-8 are rejected.
func ParseJSONValue(raw []byte) (any, error) {
	if !utf8.Valid(raw) {
		return nil, protoErr("invalid_payload", "text contains an invalid Unicode surrogate")
	}
	if err := rejectEscapedSurrogates(raw); err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var value any
	if err := dec.Decode(&value); err != nil {
		return nil, protoErr("invalid_payload", "invalid JSON")
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return nil, protoErr("invalid_payload", "invalid JSON")
	}
	return value, nil
}

func ParseJSONValueWithCode(raw []byte, code, message string) (any, error) {
	value, err := ParseJSONValue(raw)
	if err != nil {
		var pe *ProtocolError
		if errors.As(err, &pe) {
			return nil, protoErr(code, message)
		}
		return nil, protoErr(code, message)
	}
	return value, nil
}

func escapeJSONString(value string) (string, error) {
	if !IsWellFormedUnicode(value) {
		return "", protoErr("invalid_payload", "text contains an invalid Unicode surrogate")
	}
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range value {
		switch r {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if r < 0x20 {
				b.WriteString(`\u`)
				const hexChars = "0123456789abcdef"
				b.WriteByte('0')
				b.WriteByte('0')
				b.WriteByte(hexChars[(r>>4)&0xf])
				b.WriteByte(hexChars[r&0xf])
			} else {
				b.WriteRune(r)
			}
		}
	}
	b.WriteByte('"')
	return b.String(), nil
}

func isPlainObject(v any) (map[string]any, bool) {
	switch m := v.(type) {
	case map[string]any:
		return m, true
	case map[string]string:
		out := make(map[string]any, len(m))
		for k, val := range m {
			out[k] = val
		}
		return out, true
	default:
		return nil, false
	}
}

func formatJSNumber(v any) (string, error) {
	var f float64
	switch n := v.(type) {
	case json.Number:
		parsed, err := strconv.ParseFloat(string(n), 64)
		if err != nil {
			return "", protoErr("invalid_payload", "data must contain only finite numbers")
		}
		f = parsed
	case float64:
		f = n
	case float32:
		f = float64(n)
	case int:
		f = float64(n)
	case int64:
		f = float64(n)
	case int32:
		f = float64(n)
	case uint:
		f = float64(n)
	case uint64:
		f = float64(n)
	default:
		return "", protoErr("invalid_payload", "data must contain only finite numbers")
	}
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return "", protoErr("invalid_payload", "data must contain only finite numbers")
	}
	if f == 0 {
		return "0", nil
	}
	negative := f < 0
	if negative {
		f = -f
	}
	// Obtain the shortest round-tripping decimal representation in scientific
	// form, then convert to ECMAScript Number::toString formatting rules.
	sci := strconv.FormatFloat(f, 'e', -1, 64)
	parts := strings.SplitN(sci, "e", 2)
	mantissa := parts[0]
	exp, _ := strconv.Atoi(parts[1])
	digits := strings.ReplaceAll(mantissa, ".", "")
	// trim trailing zeros that FormatFloat may include (not normally present with -1)
	digits = strings.TrimRight(digits, "0")
	if digits == "" {
		digits = "0"
	}
	// value = digits * 10^(exp - (len(digits)-1))
	pointPos := exp + 1
	var out string
	if f >= 1e-6 && f < 1e21 {
		if pointPos <= 0 {
			out = "0." + strings.Repeat("0", -pointPos) + digits
		} else if pointPos >= len(digits) {
			out = digits + strings.Repeat("0", pointPos-len(digits))
		} else {
			out = digits[:pointPos] + "." + digits[pointPos:]
		}
	} else {
		if len(digits) == 1 {
			out = digits
		} else {
			out = digits[:1] + "." + digits[1:]
		}
		out += "e"
		if exp >= 0 {
			out += "+"
		} else {
			out += "-"
		}
		out += strconv.Itoa(abs(exp))
	}
	if negative {
		out = "-" + out
	}
	return out, nil
}

func abs(n int) int {
	if n < 0 {
		return -n
	}
	return n
}

// WriteCanonicalJSONValue serializes a JSON value with recursively sorted
// object keys and the canonical escaping/number rules.
func WriteCanonicalJSONValue(value any) (string, error) {
	switch v := value.(type) {
	case nil:
		return "null", nil
	case string:
		return escapeJSONString(v)
	case bool:
		if v {
			return "true", nil
		}
		return "false", nil
	case json.Number, float64, float32, int, int64, int32, uint, uint64:
		return formatJSNumber(v)
	case []any:
		parts := make([]string, len(v))
		for i, item := range v {
			s, err := WriteCanonicalJSONValue(item)
			if err != nil {
				return "", err
			}
			parts[i] = s
		}
		return "[" + strings.Join(parts, ",") + "]", nil
	case []string:
		arr := make([]any, len(v))
		for i, s := range v {
			arr[i] = s
		}
		return WriteCanonicalJSONValue(arr)
	default:
		m, ok := isPlainObject(v)
		if !ok {
			return "", protoErr("invalid_payload", "data must contain only JSON values")
		}
		keys := make([]string, 0, len(m))
		for k := range m {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
		parts := make([]string, 0, len(keys))
		for _, k := range keys {
			ks, err := escapeJSONString(k)
			if err != nil {
				return "", err
			}
			vs, err := WriteCanonicalJSONValue(m[k])
			if err != nil {
				return "", err
			}
			parts = append(parts, ks+":"+vs)
		}
		return "{" + strings.Join(parts, ",") + "}", nil
	}
}

func assertPlainObjectKeys(value any, allowed map[string]bool, label, code string) (map[string]any, error) {
	m, ok := isPlainObject(value)
	if !ok {
		return nil, protoErr(code, label+" must be a JSON object")
	}
	for k := range m {
		if !allowed[k] {
			return nil, protoErr(code, label+` contains unknown field "`+k+`"`)
		}
	}
	return m, nil
}

// IsValidActionURL checks the protocol actionUrl rules.
func IsValidActionURL(value string) bool {
	if len(value) == 0 {
		return false
	}
	bytes := UTF8ByteLength(value)
	if bytes > ActionURLMaxBytes {
		return false
	}
	if notificationRejected.MatchString(value) {
		return false
	}
	if !regexp.MustCompile(`(?i)^https?://`).MatchString(value) {
		return false
	}
	u, err := url.Parse(value)
	if err != nil {
		return false
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return false
	}
	if u.Hostname() == "" || u.User != nil {
		return false
	}
	return true
}

// ValidatePayload validates a decoded JSON payload object.
func ValidatePayload(input any) (Payload, error) {
	record, err := assertPlainObjectKeys(input, payloadAllowedKeys, "payload", "invalid_payload")
	if err != nil {
		return Payload{}, err
	}
	kind, ok := record["kind"].(string)
	if !ok || !KindPattern.MatchString(kind) {
		return Payload{}, protoErr("invalid_payload", "kind must match the message kind grammar")
	}
	subject, ok := record["subject"].(string)
	if !ok {
		return Payload{}, protoErr("invalid_payload", "subject is required")
	}
	subjectBytes := UTF8ByteLength(subject)
	if subjectBytes < 1 || subjectBytes > SubjectMaxBytes {
		return Payload{}, protoErr("invalid_payload", "subject must be 1–200 UTF-8 bytes")
	}
	body, ok := record["body"].(string)
	if !ok {
		return Payload{}, protoErr("invalid_payload", "body is required")
	}
	bodyBytes := UTF8ByteLength(body)
	if bodyBytes < 1 || bodyBytes > BodyMaxBytes {
		return Payload{}, protoErr("invalid_payload", "body must be 1–16,384 UTF-8 bytes")
	}
	out := Payload{Kind: kind, Subject: subject, Body: body}
	if raw, present := record["data"]; present {
		data, ok := isPlainObject(raw)
		if !ok {
			return Payload{}, protoErr("invalid_payload", "data must be a JSON object")
		}
		dataJSON, err := WriteCanonicalJSONValue(data)
		if err != nil {
			return Payload{}, err
		}
		if len(dataJSON) > DataMaxBytes {
			return Payload{}, protoErr("payload_too_large", "data is too large")
		}
		out.Data, out.HasData = data, true
	}
	if raw, present := record["actionUrl"]; present {
		value, ok := raw.(string)
		if !ok || !IsValidActionURL(value) {
			return Payload{}, protoErr("invalid_payload", "actionUrl must be an absolute http(s) URL of at most 2,048 bytes")
		}
		out.ActionURL, out.HasActionURL = value, true
	}
	if raw, present := record["sourceRef"]; present {
		value, ok := raw.(string)
		if !ok {
			return Payload{}, protoErr("invalid_payload", "sourceRef must be a string")
		}
		bytes := UTF8ByteLength(value)
		if bytes < 1 || bytes > SourceRefMaxBytes {
			return Payload{}, protoErr("invalid_payload", "sourceRef must be 1–128 UTF-8 bytes")
		}
		out.SourceRef, out.HasSourceRef = value, true
	}
	canonical, err := WriteCanonicalPayloadJSON(out)
	if err != nil {
		return Payload{}, err
	}
	if len(canonical) > PayloadMaxBytes {
		return Payload{}, protoErr("payload_too_large", "message payload exceeds the 65,536-byte limit")
	}
	return out, nil
}

// WriteCanonicalPayloadJSON serializes the payload in fixed key order.
func WriteCanonicalPayloadJSON(p Payload) (string, error) {
	if !KindPattern.MatchString(p.Kind) {
		return "", protoErr("invalid_payload", "kind must match the message kind grammar")
	}
	if UTF8ByteLength(p.Subject) < 1 || UTF8ByteLength(p.Subject) > SubjectMaxBytes {
		return "", protoErr("invalid_payload", "subject must be 1–200 UTF-8 bytes")
	}
	if UTF8ByteLength(p.Body) < 1 || UTF8ByteLength(p.Body) > BodyMaxBytes {
		return "", protoErr("invalid_payload", "body must be 1–16,384 UTF-8 bytes")
	}
	ks, err := escapeJSONString(p.Kind)
	if err != nil {
		return "", err
	}
	ss, err := escapeJSONString(p.Subject)
	if err != nil {
		return "", err
	}
	bs, err := escapeJSONString(p.Body)
	if err != nil {
		return "", err
	}
	parts := []string{`"kind":` + ks, `"subject":` + ss, `"body":` + bs}
	if p.HasData {
		if p.Data == nil {
			return "", protoErr("invalid_payload", "data must be a JSON object")
		}
		if _, ok := isPlainObject(p.Data); !ok {
			return "", protoErr("invalid_payload", "data must be a JSON object")
		}
		dataJSON, err := WriteCanonicalJSONValue(p.Data)
		if err != nil {
			return "", err
		}
		if len(dataJSON) > DataMaxBytes {
			return "", protoErr("payload_too_large", "data is too large")
		}
		parts = append(parts, `"data":`+dataJSON)
	}
	if p.HasActionURL {
		if !IsValidActionURL(p.ActionURL) {
			return "", protoErr("invalid_payload", "actionUrl must be an absolute http(s) URL of at most 2,048 bytes")
		}
		au, err := escapeJSONString(p.ActionURL)
		if err != nil {
			return "", err
		}
		parts = append(parts, `"actionUrl":`+au)
	}
	if p.HasSourceRef {
		if UTF8ByteLength(p.SourceRef) < 1 || UTF8ByteLength(p.SourceRef) > SourceRefMaxBytes {
			return "", protoErr("invalid_payload", "sourceRef must be 1–128 UTF-8 bytes")
		}
		sr, err := escapeJSONString(p.SourceRef)
		if err != nil {
			return "", err
		}
		parts = append(parts, `"sourceRef":`+sr)
	}
	canonical := "{" + strings.Join(parts, ",") + "}"
	if len(canonical) > PayloadMaxBytes {
		return "", protoErr("payload_too_large", "message payload exceeds the 65,536-byte limit")
	}
	return canonical, nil
}

// PayloadToMap returns a map representation suitable for JSON responses.
func PayloadToMap(p Payload) map[string]any {
	out := map[string]any{"kind": p.Kind, "subject": p.Subject, "body": p.Body}
	if p.HasData {
		out["data"] = p.Data
	}
	if p.HasActionURL {
		out["actionUrl"] = p.ActionURL
	}
	if p.HasSourceRef {
		out["sourceRef"] = p.SourceRef
	}
	return out
}

// Envelope is a validated decoded content envelope.
type Envelope struct {
	Protection   string
	Suite        string
	Nonce        string
	Ciphertext   string
	Payload      Payload
	HasPayload   bool
	EncodedBytes int
	DecodedBytes int
}

func (e Envelope) canonicalJSON() (string, error) {
	if e.Protection == ProtectionPlaintext {
		payloadJSON, err := WriteCanonicalPayloadJSON(e.Payload)
		if err != nil {
			return "", err
		}
		return `{"v":1,"protection":"plaintext","payload":` + payloadJSON + `}`, nil
	}
	if e.Protection != ProtectionE2EE && e.Protection != ProtectionManaged {
		return "", protoErr("invalid_envelope", "invalid envelope protection")
	}
	if len(e.Suite) < 1 || len(e.Suite) > 64 {
		return "", protoErr("invalid_envelope", "invalid envelope suite")
	}
	nonce, err := DecodeBase64URLStrict(e.Nonce, "invalid_envelope")
	if err != nil {
		return "", err
	}
	if len(nonce) != BackupNonceBytes {
		return "", protoErr("invalid_envelope", "envelope nonce must be 12 bytes")
	}
	if _, err := DecodeBase64URLStrict(e.Ciphertext, "invalid_envelope"); err != nil {
		return "", err
	}
	ps, err := escapeJSONString(e.Protection)
	if err != nil {
		return "", err
	}
	ss, err := escapeJSONString(e.Suite)
	if err != nil {
		return "", err
	}
	ns, err := escapeJSONString(e.Nonce)
	if err != nil {
		return "", err
	}
	cs, err := escapeJSONString(e.Ciphertext)
	if err != nil {
		return "", err
	}
	return `{"v":1,"protection":` + ps + `,"suite":` + ss + `,"nonce":` + ns + `,"ciphertext":` + cs + `}`, nil
}

// EncodeContentEnvelope validates and base64url-encodes an envelope.
func EncodeContentEnvelope(body Envelope) (string, error) {
	canonical, err := body.canonicalJSON()
	if err != nil {
		return "", err
	}
	if len(canonical) > EnvelopeDecodedMaxBytes {
		return "", protoErr("envelope_too_large", "message envelope exceeds the 131,072-byte limit")
	}
	encoded := EncodeBase64URL([]byte(canonical))
	if len(encoded) > EnvelopeEncodedMaxChars {
		return "", protoErr("envelope_too_large", "message envelope exceeds the 174,763-character limit")
	}
	return encoded, nil
}

// BuildPlaintextEnvelope validates a payload and builds a plaintext envelope.
func BuildPlaintextEnvelope(payload Payload) (string, error) {
	validated, err := ValidatePayload(PayloadToMap(payload))
	if err != nil {
		return "", err
	}
	return EncodeContentEnvelope(Envelope{Protection: ProtectionPlaintext, Payload: validated, HasPayload: true})
}

// BuildEncryptedEnvelopeBody builds an encrypted envelope from raw nonce and
// ciphertext bytes.
func BuildEncryptedEnvelopeBody(protection, suite string, nonce, ciphertext []byte) (Envelope, error) {
	if protection != ProtectionE2EE && protection != ProtectionManaged {
		return Envelope{}, protoErr("invalid_envelope", "invalid envelope protection")
	}
	if len(nonce) != BackupNonceBytes {
		return Envelope{}, protoErr("invalid_envelope", "nonce must be 12 bytes")
	}
	return Envelope{
		Protection: protection,
		Suite:      suite,
		Nonce:      EncodeBase64URL(nonce),
		Ciphertext: EncodeBase64URL(ciphertext),
	}, nil
}

func validateEnvelopeValue(parsed any) (Envelope, error) {
	record, ok := isPlainObject(parsed)
	if !ok {
		return Envelope{}, protoErr("invalid_envelope", "envelope must be a JSON object")
	}
	protection, _ := record["protection"].(string)
	var allowed map[string]bool
	if protection == ProtectionPlaintext {
		allowed = map[string]bool{"v": true, "protection": true, "payload": true}
	} else {
		allowed = map[string]bool{"v": true, "protection": true, "suite": true, "nonce": true, "ciphertext": true}
	}
	for k := range record {
		if !allowed[k] {
			return Envelope{}, protoErr("invalid_envelope", `envelope contains unknown field "`+k+`"`)
		}
	}
	v, ok := record["v"].(json.Number)
	if !ok {
		if f, ok2 := record["v"].(float64); ok2 {
			if f != 1 {
				return Envelope{}, protoErr("invalid_envelope", "unsupported envelope version")
			}
		} else {
			return Envelope{}, protoErr("invalid_envelope", "unsupported envelope version")
		}
	} else if string(v) != "1" {
		return Envelope{}, protoErr("invalid_envelope", "unsupported envelope version")
	}
	if protection == ProtectionPlaintext {
		payload, err := ValidatePayload(record["payload"])
		if err != nil {
			var pe *ProtocolError
			if errors.As(err, &pe) {
				return Envelope{}, err
			}
			return Envelope{}, err
		}
		return Envelope{Protection: protection, Payload: payload, HasPayload: true}, nil
	}
	if protection != ProtectionE2EE && protection != ProtectionManaged {
		return Envelope{}, protoErr("invalid_envelope", "invalid envelope protection")
	}
	suite, ok := record["suite"].(string)
	if !ok || len(suite) < 1 || len(suite) > 64 {
		return Envelope{}, protoErr("invalid_envelope", "invalid envelope suite")
	}
	nonce, ok := record["nonce"].(string)
	if !ok {
		return Envelope{}, protoErr("invalid_envelope", "envelope nonce/ciphertext are required")
	}
	ciphertext, ok := record["ciphertext"].(string)
	if !ok {
		return Envelope{}, protoErr("invalid_envelope", "envelope nonce/ciphertext are required")
	}
	nonceBytes, err := DecodeBase64URLStrict(nonce, "invalid_envelope")
	if err != nil {
		return Envelope{}, err
	}
	if len(nonceBytes) != BackupNonceBytes {
		return Envelope{}, protoErr("invalid_envelope", "envelope nonce must be 12 bytes")
	}
	if _, err := DecodeBase64URLStrict(ciphertext, "invalid_envelope"); err != nil {
		return Envelope{}, err
	}
	return Envelope{Protection: protection, Suite: suite, Nonce: nonce, Ciphertext: ciphertext}, nil
}

// DecodeContentEnvelope decodes and strictly validates the canonical envelope.
func DecodeContentEnvelope(envelope string) (Envelope, error) {
	if envelope == "" {
		return Envelope{}, protoErr("envelope_too_large", "message envelope is required")
	}
	if len(envelope) > EnvelopeEncodedMaxChars {
		return Envelope{}, protoErr("envelope_too_large", "message envelope exceeds the 174,763-character limit")
	}
	raw, err := DecodeBase64URLStrict(envelope, "invalid_envelope")
	if err != nil {
		return Envelope{}, err
	}
	if len(raw) > EnvelopeDecodedMaxBytes {
		return Envelope{}, protoErr("envelope_too_large", "message envelope exceeds the 131,072-byte limit")
	}
	if !utf8.Valid(raw) {
		return Envelope{}, protoErr("invalid_envelope", "envelope is not valid UTF-8")
	}
	parsed, err := ParseJSONValue(raw)
	if err != nil {
		return Envelope{}, protoErr("invalid_envelope", "envelope JSON is invalid")
	}
	body, err := validateEnvelopeValue(parsed)
	if err != nil {
		return Envelope{}, err
	}
	canonical, err := body.canonicalJSON()
	if err != nil {
		return Envelope{}, err
	}
	if canonical != string(raw) {
		return Envelope{}, protoErr("invalid_envelope", "envelope JSON is not canonical")
	}
	body.EncodedBytes = len(envelope)
	body.DecodedBytes = len(raw)
	return body, nil
}

// ValidateNotificationPath enforces the safe relative notification path rules.
func ValidateNotificationPath(value string) (string, error) {
	if len(value) < 1 || UTF8ByteLength(value) > NotificationPathMaxBytes ||
		!strings.HasPrefix(value, "/") || strings.HasPrefix(value, "//") ||
		strings.ContainsAny(value, "\\?#") || notificationRejected.MatchString(value) ||
		!IsWellFormedUnicode(value) {
		return "", protoErr("invalid_notification_path", "notificationPath must be a relative path without query, fragment, controls, or a host")
	}
	return value, nil
}

// RouteContext is the payload AAD route context.
type RouteContext struct {
	SourceApp     string
	GroupID       string
	RootMessageID string
}

func WritePayloadAAD(protection, suite string, route RouteContext) (string, error) {
	if protection != ProtectionE2EE && protection != ProtectionManaged {
		return "", protoErr("invalid_envelope", "AAD protection must be encrypted")
	}
	p, _ := escapeJSONString(protection)
	s, _ := escapeJSONString(suite)
	sa, _ := escapeJSONString(route.SourceApp)
	g, _ := escapeJSONString(route.GroupID)
	r, _ := escapeJSONString(route.RootMessageID)
	return `{"v":1,"protection":` + p + `,"suite":` + s + `,"sourceApp":` + sa + `,"groupId":` + g + `,"rootMessageId":` + r + `}`, nil
}

// Identity document validation.
type PublicIdentityDocument struct {
	V                  int    `json:"v"`
	Suite              string `json:"suite"`
	AgreementPublicKey string `json:"agreementPublicKey"`
	SigningPublicKey   string `json:"signingPublicKey"`
	Signature          string `json:"signature"`
}

func WriteIdentityUnsignedJSON(doc PublicIdentityDocument) (string, error) {
	suite, err := escapeJSONString(doc.Suite)
	if err != nil {
		return "", err
	}
	agreement, err := escapeJSONString(doc.AgreementPublicKey)
	if err != nil {
		return "", err
	}
	signing, err := escapeJSONString(doc.SigningPublicKey)
	if err != nil {
		return "", err
	}
	return `{"v":1,"suite":` + suite + `,"agreementPublicKey":` + agreement + `,"signingPublicKey":` + signing + `}`, nil
}

func WritePublicIdentityJSON(doc PublicIdentityDocument) (string, error) {
	suite, err := escapeJSONString(doc.Suite)
	if err != nil {
		return "", err
	}
	agreement, err := escapeJSONString(doc.AgreementPublicKey)
	if err != nil {
		return "", err
	}
	signing, err := escapeJSONString(doc.SigningPublicKey)
	if err != nil {
		return "", err
	}
	signature, err := escapeJSONString(doc.Signature)
	if err != nil {
		return "", err
	}
	return `{"v":1,"suite":` + suite + `,"agreementPublicKey":` + agreement + `,"signingPublicKey":` + signing + `,"signature":` + signature + `}`, nil
}

func ValidatePublicIdentityDocument(input any) (PublicIdentityDocument, error) {
	record, err := assertPlainObjectKeys(input, map[string]bool{
		"v": true, "suite": true, "agreementPublicKey": true, "signingPublicKey": true, "signature": true,
	}, "identity", "invalid_identity")
	if err != nil {
		return PublicIdentityDocument{}, err
	}
	if !jsonNumberIsInt(record["v"], 1) {
		return PublicIdentityDocument{}, protoErr("invalid_identity", "unsupported identity version")
	}
	suite, ok := record["suite"].(string)
	if !ok || suite != E2EESuite {
		return PublicIdentityDocument{}, protoErr("invalid_identity", "unsupported identity suite")
	}
	for _, field := range []string{"agreementPublicKey", "signingPublicKey"} {
		value, ok := record[field].(string)
		if !ok {
			return PublicIdentityDocument{}, protoErr("invalid_identity", field+" is required")
		}
		bytes, err := DecodeBase64URLStrict(value, "invalid_identity")
		if err != nil {
			return PublicIdentityDocument{}, err
		}
		if len(bytes) != IdentityKeyBytes {
			return PublicIdentityDocument{}, protoErr("invalid_identity", field+" must be 32 bytes")
		}
	}
	signature, ok := record["signature"].(string)
	if !ok {
		return PublicIdentityDocument{}, protoErr("invalid_identity", "signature is required")
	}
	sig, err := DecodeBase64URLStrict(signature, "invalid_identity")
	if err != nil {
		return PublicIdentityDocument{}, err
	}
	if len(sig) != IdentitySignatureBytes {
		return PublicIdentityDocument{}, protoErr("invalid_identity", "signature must be 64 bytes")
	}
	doc := PublicIdentityDocument{
		V: 1, Suite: suite,
		AgreementPublicKey: record["agreementPublicKey"].(string),
		SigningPublicKey:   record["signingPublicKey"].(string),
		Signature:          signature,
	}
	canonical, err := WritePublicIdentityJSON(doc)
	if err != nil {
		return PublicIdentityDocument{}, err
	}
	if len(canonical) > IdentityMaxBytes {
		return PublicIdentityDocument{}, protoErr("invalid_identity", "identity document is too large")
	}
	return doc, nil
}

func ComputeIdentityFingerprint(doc PublicIdentityDocument) (string, error) {
	unsigned, err := WriteIdentityUnsignedJSON(doc)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(unsigned))
	return hex.EncodeToString(sum[:]), nil
}

func jsonNumberIsInt(v any, want int) bool {
	switch n := v.(type) {
	case json.Number:
		i, err := strconv.ParseInt(string(n), 10, 64)
		return err == nil && i == int64(want)
	case int:
		return n == want
	case int64:
		return n == int64(want)
	case float64:
		return n == float64(want)
	default:
		return false
	}
}

func jsonNumberIsSafeInt(v any) (int64, bool) {
	switch n := v.(type) {
	case json.Number:
		s := string(n)
		if strings.ContainsAny(s, ".eE") {
			return 0, false
		}
		i, err := strconv.ParseInt(s, 10, 64)
		if err != nil || i < -(1<<53)+1 || i > (1<<53)-1 {
			return 0, false
		}
		return i, true
	case int:
		return int64(n), true
	case int64:
		return n, true
	case float64:
		if n != math.Trunc(n) || math.Abs(n) > 9007199254740991 {
			return 0, false
		}
		return int64(n), true
	default:
		return 0, false
	}
}

// BackupMetadata is validated encrypted backup metadata.
type BackupMetadata struct {
	AuthSub             string
	IdentityFingerprint string
	Suite               string
	KDF                 string
	KDFIterations       int
	Salt                string
	Nonce               string
	Ciphertext          string
	Version             int
}

func WriteBackupAAD(meta BackupMetadata) (string, error) {
	as, _ := escapeJSONString(meta.AuthSub)
	fp, _ := escapeJSONString(meta.IdentityFingerprint)
	suite, _ := escapeJSONString(meta.Suite)
	kdf, _ := escapeJSONString(meta.KDF)
	salt, _ := escapeJSONString(meta.Salt)
	return `{"v":1,"purpose":"backup","authSub":` + as + `,"identityFingerprint":` + fp +
		`,"suite":` + suite + `,"kdf":` + kdf + `,"kdfIterations":` + strconv.Itoa(meta.KDFIterations) +
		`,"salt":` + salt + `}`, nil
}

func ValidateBackupMetadata(input any) (BackupMetadata, error) {
	record, err := assertPlainObjectKeys(input, map[string]bool{
		"authSub": true, "identityFingerprint": true, "suite": true, "kdf": true,
		"kdfIterations": true, "salt": true, "nonce": true, "ciphertext": true, "version": true,
	}, "backup", "invalid_backup")
	if err != nil {
		return BackupMetadata{}, err
	}
	authSub, ok := record["authSub"].(string)
	if !ok || !VisibleRefPattern.MatchString(authSub) || UTF8ByteLength(authSub) > 128 {
		return BackupMetadata{}, protoErr("invalid_backup", "invalid backup auth subject")
	}
	fingerprint, ok := record["identityFingerprint"].(string)
	if !ok || !FingerprintPattern.MatchString(fingerprint) {
		return BackupMetadata{}, protoErr("invalid_backup", "invalid backup identity fingerprint")
	}
	if suite, _ := record["suite"].(string); suite != E2EESuite {
		return BackupMetadata{}, protoErr("invalid_backup", "invalid backup suite")
	}
	if kdf, _ := record["kdf"].(string); kdf != BackupKDF {
		return BackupMetadata{}, protoErr("invalid_backup", "invalid backup KDF")
	}
	iterations, ok := jsonNumberIsSafeInt(record["kdfIterations"])
	if !ok || iterations < BackupIterationsMin || iterations > BackupIterationsMax {
		return BackupMetadata{}, protoErr("invalid_backup", "invalid backup iterations")
	}
	salt, ok := record["salt"].(string)
	if !ok {
		return BackupMetadata{}, protoErr("invalid_backup", "backup salt is required")
	}
	saltBytes, err := DecodeBase64URLStrict(salt, "invalid_backup")
	if err != nil {
		return BackupMetadata{}, err
	}
	if len(saltBytes) < BackupSaltMinBytes || len(saltBytes) > BackupSaltMaxBytes {
		return BackupMetadata{}, protoErr("invalid_backup", "backup salt must be 16–32 bytes")
	}
	nonce, ok := record["nonce"].(string)
	if !ok {
		return BackupMetadata{}, protoErr("invalid_backup", "backup nonce is required")
	}
	nonceBytes, err := DecodeBase64URLStrict(nonce, "invalid_backup")
	if err != nil {
		return BackupMetadata{}, err
	}
	if len(nonceBytes) != BackupNonceBytes {
		return BackupMetadata{}, protoErr("invalid_backup", "backup nonce must be 12 bytes")
	}
	ciphertext, ok := record["ciphertext"].(string)
	if !ok {
		return BackupMetadata{}, protoErr("invalid_backup", "backup ciphertext is required")
	}
	if len(ciphertext) > BackupCiphertextMaxChars {
		return BackupMetadata{}, protoErr("invalid_backup", "backup ciphertext is too large")
	}
	ctBytes, err := DecodeBase64URLStrict(ciphertext, "invalid_backup")
	if err != nil {
		return BackupMetadata{}, err
	}
	if len(ctBytes) < 1 || len(ctBytes) > BackupCiphertextMaxBytes {
		return BackupMetadata{}, protoErr("invalid_backup", "backup ciphertext is too large")
	}
	version, ok := jsonNumberIsSafeInt(record["version"])
	if !ok || version < 1 {
		return BackupMetadata{}, protoErr("invalid_backup", "backup version must be positive")
	}
	return BackupMetadata{
		AuthSub: authSub, IdentityFingerprint: fingerprint, Suite: E2EESuite, KDF: BackupKDF,
		KDFIterations: int(iterations), Salt: salt, Nonce: nonce, Ciphertext: ciphertext,
		Version: int(version),
	}, nil
}

// WrapFields are validated per-group key wrap fields.
type WrapFields struct {
	GroupID              string
	RecipientAuthSub     string
	Suite                string
	RecipientFingerprint string
	EphemeralPublicKey   string
	Nonce                string
	WrappedKey           string
	CreatedByAuthSub     string
}

func WriteWrapAAD(w WrapFields) (string, error) {
	suite, _ := escapeJSONString(w.Suite)
	groupID, _ := escapeJSONString(w.GroupID)
	recipient, _ := escapeJSONString(w.RecipientAuthSub)
	fp, _ := escapeJSONString(w.RecipientFingerprint)
	return `{"v":1,"purpose":"wrap","suite":` + suite + `,"groupId":` + groupID +
		`,"recipientAuthSub":` + recipient + `,"recipientFingerprint":` + fp + `}`, nil
}

func ValidateWrapFields(input any) (WrapFields, error) {
	record, err := assertPlainObjectKeys(input, map[string]bool{
		"groupId": true, "recipientAuthSub": true, "suite": true, "recipientFingerprint": true,
		"ephemeralPublicKey": true, "nonce": true, "wrappedKey": true, "createdByAuthSub": true,
	}, "wrap", "invalid_wrap")
	if err != nil {
		return WrapFields{}, err
	}
	for _, field := range []string{"groupId", "recipientAuthSub", "createdByAuthSub"} {
		value, ok := record[field].(string)
		if !ok || !VisibleRefPattern.MatchString(value) || UTF8ByteLength(value) > 128 {
			return WrapFields{}, protoErr("invalid_wrap", "invalid wrap "+field)
		}
	}
	if suite, _ := record["suite"].(string); suite != E2EESuite {
		return WrapFields{}, protoErr("invalid_wrap", "invalid wrap suite")
	}
	fp, ok := record["recipientFingerprint"].(string)
	if !ok || !FingerprintPattern.MatchString(fp) {
		return WrapFields{}, protoErr("invalid_wrap", "invalid wrap fingerprint")
	}
	ephemeral, ok := record["ephemeralPublicKey"].(string)
	if !ok {
		return WrapFields{}, protoErr("invalid_wrap", "wrap ephemeral key is required")
	}
	epBytes, err := DecodeBase64URLStrict(ephemeral, "invalid_wrap")
	if err != nil {
		return WrapFields{}, err
	}
	if len(epBytes) != WrapEphemeralKeyBytes {
		return WrapFields{}, protoErr("invalid_wrap", "wrap ephemeral key must be 32 bytes")
	}
	nonce, ok := record["nonce"].(string)
	if !ok {
		return WrapFields{}, protoErr("invalid_wrap", "wrap nonce is required")
	}
	nonceBytes, err := DecodeBase64URLStrict(nonce, "invalid_wrap")
	if err != nil {
		return WrapFields{}, err
	}
	if len(nonceBytes) != WrapNonceBytes {
		return WrapFields{}, protoErr("invalid_wrap", "wrap nonce must be 12 bytes")
	}
	wrapped, ok := record["wrappedKey"].(string)
	if !ok {
		return WrapFields{}, protoErr("invalid_wrap", "wrap key is required")
	}
	wrappedBytes, err := DecodeBase64URLStrict(wrapped, "invalid_wrap")
	if err != nil {
		return WrapFields{}, err
	}
	if len(wrappedBytes) != WrapKeyBytes {
		return WrapFields{}, protoErr("invalid_wrap", "wrapped key must be 48 bytes")
	}
	return WrapFields{
		GroupID: record["groupId"].(string), RecipientAuthSub: record["recipientAuthSub"].(string),
		Suite: E2EESuite, RecipientFingerprint: fp, EphemeralPublicKey: ephemeral,
		Nonce: nonce, WrappedKey: wrapped, CreatedByAuthSub: record["createdByAuthSub"].(string),
	}, nil
}

// SendHashInput is the canonical idempotency hash input.
type SendHashInput struct {
	SourceApp         string
	GroupID           *string
	RootMessageID     *string
	ThreadID          *string
	ReplyToMessageID  *string
	Recipients        []string
	RecipientsPresent bool
	AudienceID        *string
	ContentProtection string
	ContentEnvelope   string
	NotificationPath  *string
}

func Sha256HexString(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func WriteMessageSendHashInput(input SendHashInput, envelopeSha256 string) (string, error) {
	if !FingerprintPattern.MatchString(envelopeSha256) {
		return "", protoErr("invalid_payload", "invalid envelope digest")
	}
	if !IsContentProtection(input.ContentProtection) {
		return "", protoErr("invalid_payload", "invalid content protection")
	}
	var notificationPath *string
	if input.NotificationPath != nil {
		validated, err := ValidateNotificationPath(*input.NotificationPath)
		if err != nil {
			return "", err
		}
		notificationPath = &validated
	}
	nullableString := func(s *string) (string, error) {
		if s == nil {
			return "null", nil
		}
		return escapeJSONString(*s)
	}
	sa, _ := escapeJSONString(input.SourceApp)
	groupID, _ := nullableString(input.GroupID)
	rootID, _ := nullableString(input.RootMessageID)
	threadID, _ := nullableString(input.ThreadID)
	replyID, _ := nullableString(input.ReplyToMessageID)
	recipients := "null"
	if input.RecipientsPresent {
		arr := make([]any, len(CanonicalStringArray(input.Recipients)))
		for i, v := range CanonicalStringArray(input.Recipients) {
			arr[i] = v
		}
		encoded, err := WriteCanonicalJSONValue(arr)
		if err != nil {
			return "", err
		}
		recipients = encoded
	}
	audienceID, _ := nullableString(input.AudienceID)
	protection, _ := escapeJSONString(input.ContentProtection)
	envelopeHash, _ := escapeJSONString(envelopeSha256)
	pathJSON, _ := nullableString(notificationPath)
	return `{"sourceApp":` + sa + `,"groupId":` + groupID + `,"rootMessageId":` + rootID +
		`,"threadId":` + threadID + `,"replyToMessageId":` + replyID + `,"recipients":` + recipients +
		`,"audienceId":` + audienceID + `,"contentProtection":` + protection +
		`,"envelopeSha256":` + envelopeHash + `,"notificationPath":` + pathJSON + `}`, nil
}

func MessageSendRequestHash(input SendHashInput) (string, error) {
	envelopeHash := Sha256HexString(input.ContentEnvelope)
	hashInput, err := WriteMessageSendHashInput(input, envelopeHash)
	if err != nil {
		return "", err
	}
	return Sha256HexString(hashInput), nil
}

// ModerationTextForPayload extracts searchable text deterministically.
func ModerationTextForPayload(p Payload) string {
	parts := []string{p.Subject, p.Body}
	if p.HasData {
		collectDataStrings(p.Data, &parts)
	}
	return strings.Join(parts, "\n")
}

func collectDataStrings(value any, parts *[]string) {
	switch v := value.(type) {
	case string:
		*parts = append(*parts, v)
	case []any:
		for _, item := range v {
			collectDataStrings(item, parts)
		}
	default:
		if m, ok := isPlainObject(v); ok {
			keys := make([]string, 0, len(m))
			for k := range m {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			for _, k := range keys {
				collectDataStrings(m[k], parts)
			}
		}
	}
}

func IsModerationText(value string) bool {
	return UTF8ByteLength(value) <= ModerationTextMaxBytes
}

// Sender/group display name helpers.
var rejectedCategory = regexp.MustCompile(`[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]`)

func TrimASCIISpaces(value string) string {
	start, end := 0, len(value)
	for start < end && value[start] == ' ' {
		start++
	}
	for end > start && value[end-1] == ' ' {
		end--
	}
	return value[start:end]
}

func SanitizeSenderDisplayName(value string) (string, bool) {
	if !IsWellFormedUnicode(value) {
		return "", false
	}
	trimmed := TrimASCIISpaces(value)
	if trimmed == "" {
		return "", false
	}
	if rejectedCategory.MatchString(trimmed) {
		return "", false
	}
	if utf8.RuneCountInString(trimmed) > SenderDisplayNameMax {
		return "", false
	}
	if len(trimmed) > SenderDisplayNameMax*4 {
		return "", false
	}
	return trimmed, true
}

func ValidateGroupDisplayName(raw string) (string, string) {
	if !IsWellFormedUnicode(raw) {
		return "", "Group name contains invalid text."
	}
	trimmed := TrimASCIISpaces(raw)
	if trimmed == "" {
		return "", "Enter a group name."
	}
	if rejectedCategory.MatchString(trimmed) {
		return "", "Group name cannot contain control or formatting characters."
	}
	if utf8.RuneCountInString(trimmed) > GroupDisplayNameMaxPoints {
		return "", "Group name must be at most 80 characters."
	}
	if len(trimmed) > GroupDisplayNameMaxBytes {
		return "", "Group name is too long (maximum 320 UTF-8 bytes)."
	}
	return trimmed, ""
}

func DefaultDirectGroupDisplayName(totalParticipants int, ownerDisplayName string) string {
	total := totalParticipants
	if total < 2 {
		total = 2
	}
	if total == 2 {
		return "Direct conversation"
	}
	title := "New Group (" + strconv.Itoa(total) + ")"
	if owner, ok := SanitizeSenderDisplayName(ownerDisplayName); ok {
		title = "New Group (" + strconv.Itoa(total) + ") by " + owner
	}
	return truncateGroupDisplayName(title)
}

func truncateGroupDisplayName(value string) string {
	cleaned := strings.TrimSpace(value)
	if cleaned == "" {
		cleaned = "Group"
	}
	runes := []rune(cleaned)
	if len(runes) > GroupDisplayNameMaxPoints {
		runes = runes[:GroupDisplayNameMaxPoints]
	}
	var b strings.Builder
	used := 0
	for _, r := range runes {
		n := utf8.RuneLen(r)
		if used+n > GroupDisplayNameMaxBytes {
			break
		}
		b.WriteRune(r)
		used += n
	}
	out := TrimASCIISpaces(b.String())
	if out == "" {
		return "Group"
	}
	return out
}

// RandomNonce returns 12 random bytes.
func RandomNonce() ([]byte, error) {
	nonce := make([]byte, BackupNonceBytes)
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return nonce, nil
}

// IsValidEnvelopeForProtection validates an envelope and checks protection.
func IsValidEnvelopeForProtection(envelope, protection string) bool {
	if len(envelope) < 1 || len(envelope) > EnvelopeEncodedMaxChars {
		return false
	}
	decoded, err := DecodeContentEnvelope(envelope)
	if err != nil {
		return false
	}
	return decoded.Protection == protection
}

// StringValue helpers for guards.
func IsVisibleRef(value string) bool {
	return VisibleRefPattern.MatchString(value)
}

func IsPrintableNoSpace(value string) bool {
	if value == "" || !utf8.ValidString(value) {
		return false
	}
	for _, r := range value {
		if unicode.IsSpace(r) || !unicode.IsPrint(r) {
			return false
		}
	}
	return true
}
