package seed

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"reflect"
	"strconv"
	"strings"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/speech"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

const contractTimeout = 10 * time.Second

var (
	contractAttempts = 10
	contractDelay    = time.Second
)

type contractError struct {
	message   string
	retryable bool
}

func (e *contractError) Error() string { return e.message }

type capabilityPurpose struct {
	Name                 string
	Description          *string
	Audience             string
	DefaultTTLSeconds    float64
	MaxTTLSeconds        float64
	ClaimSchema          json.RawMessage
	Revocable            bool
	RequireIntrospection bool
	MaxMintsPerMinute    float64
}

type capabilityContract struct {
	Version  float64
	Audience string
	Purposes []capabilityPurpose
}

type contractRegistration struct {
	kind                 string
	version              float64
	expectedAudience     string
	appClientID          string
	additionalSession    []string
	additionalService    []string
	verifierClientSecret string
	requiredPurposes     []string
	auth                 *clients.AuthClient
	fetch                func(context.Context) ([]byte, error)
}

type contractRegistrationResult struct {
	created  []string
	existing []string
}

func mediaContractFetcher(media *clients.MediaClient, cfg seedEnvConfig) func(context.Context) ([]byte, error) {
	return func(ctx context.Context) ([]byte, error) {
		if cfg.MediaAPIToken == "" {
			return nil, &contractError{message: "MEDIA_API_TOKEN is not configured"}
		}
		raw, err := media.Do(ctx, http.MethodGet, "/media/api/v1/capability-contract", nil, contractTimeout)
		if err != nil {
			return nil, contractTransportError("media", err, true)
		}
		return []byte(raw), nil
	}
}

func speechContractFetcher(speech *clients.SpeechClient, cfg seedEnvConfig) func(context.Context) ([]byte, error) {
	return func(ctx context.Context) ([]byte, error) {
		if cfg.SpeechAPIToken == "" {
			return nil, &contractError{message: "SPEECH_API_TOKEN is not configured"}
		}
		raw, err := speech.Do(ctx, http.MethodGet, "/speech/api/v1/capability-contract", nil, contractTimeout)
		if err != nil {
			return nil, contractTransportError("speech", err, false)
		}
		return raw, nil
	}
}

func messageContractFetcher(message *clients.MessageClient, cfg seedEnvConfig) func(context.Context) ([]byte, error) {
	return func(ctx context.Context) ([]byte, error) {
		if cfg.MessageAPIToken == "" {
			return nil, &contractError{message: "MESSAGE_API_TOKEN is not configured"}
		}
		raw, err := message.Do(ctx, http.MethodGet, "/message/api/v1/capability-contract", nil, "", contractTimeout)
		if err != nil {
			return nil, contractTransportError("message", err, true)
		}
		return []byte(raw), nil
	}
}

func contractTransportError(kind string, err error, includeBody bool) error {
	var se *clients.ServiceError
	if !errors.As(err, &se) {
		return &contractError{message: kind + " service unavailable", retryable: true}
	}
	if se.Status == 0 {
		return &contractError{message: kind + " service unavailable", retryable: true}
	}
	message := fmt.Sprintf("%s capability contract request failed (%d)", kind, se.Status)
	if includeBody {
		body := strings.TrimSpace(se.Code)
		if body == "" {
			body = "response body unreadable"
		}
		message += ": " + body
	}
	return &contractError{
		message:   message,
		retryable: se.Status == http.StatusTooManyRequests || se.Status >= 500,
	}
}

func parseContract(raw []byte, kind string, expectedVersion float64, strictAudience bool) (*capabilityContract, error) {
	invalid := &contractError{message: "invalid " + kind + " capability contract response"}
	var root map[string]json.RawMessage
	if err := json.Unmarshal(raw, &root); err != nil || root == nil {
		return nil, invalid
	}
	if versionRaw, ok := root["version"]; ok {
		if version, ok := decodeNumber(versionRaw); ok && version != expectedVersion {
			return nil, &contractError{message: fmt.Sprintf("unsupported %s capability contract version %s; this app supports version %s", kind, formatNumber(version), formatNumber(expectedVersion))}
		}
	}
	if audienceRaw, ok := root["audience"]; ok {
		if audience, ok := decodeString(audienceRaw); ok && strictAudience && audience != kind {
			return nil, &contractError{message: fmt.Sprintf("%s capability contract audience %q is not %q", kind, audience, kind)}
		}
	}
	versionRaw, ok := root["version"]
	if !ok {
		return nil, invalid
	}
	version, ok := decodeNumber(versionRaw)
	if !ok || version != expectedVersion {
		return nil, invalid
	}
	audienceRaw, ok := root["audience"]
	if !ok {
		return nil, invalid
	}
	audience, ok := decodeString(audienceRaw)
	if !ok || audience == "" {
		return nil, invalid
	}
	purposesRaw, ok := root["purposes"]
	if !ok {
		return nil, invalid
	}
	var rawPurposes []json.RawMessage
	if err := json.Unmarshal(purposesRaw, &rawPurposes); err != nil || len(rawPurposes) == 0 {
		return nil, invalid
	}
	seen := map[string]bool{}
	purposes := make([]capabilityPurpose, 0, len(rawPurposes))
	for _, item := range rawPurposes {
		purpose, err := parsePurpose(item)
		if err != nil {
			return nil, invalid
		}
		if seen[purpose.Name] {
			return nil, invalid
		}
		seen[purpose.Name] = true
		purposes = append(purposes, purpose)
	}
	return &capabilityContract{Version: version, Audience: audience, Purposes: purposes}, nil
}

func parsePurpose(raw json.RawMessage) (capabilityPurpose, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	purpose := capabilityPurpose{}
	nameRaw, ok := fields["name"]
	if !ok {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	name, ok := decodeString(nameRaw)
	if !ok || name == "" {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	purpose.Name = name
	if descriptionRaw, ok := fields["description"]; ok {
		description, ok := decodeString(descriptionRaw)
		if !ok {
			return capabilityPurpose{}, errors.New("invalid purpose")
		}
		purpose.Description = &description
	}
	audienceRaw, ok := fields["audience"]
	if !ok {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	audience, ok := decodeString(audienceRaw)
	if !ok || audience == "" {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	purpose.Audience = audience
	defaultTTL, ok := requiredNumber(fields, "defaultTtlSeconds")
	if !ok || defaultTTL < 1 {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	purpose.DefaultTTLSeconds = defaultTTL
	maxTTL, ok := requiredNumber(fields, "maxTtlSeconds")
	if !ok || maxTTL < defaultTTL {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	purpose.MaxTTLSeconds = maxTTL
	schemaRaw, ok := fields["claimSchema"]
	if !ok {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	if err := validateClaimSchema(schemaRaw); err != nil {
		return capabilityPurpose{}, err
	}
	purpose.ClaimSchema = append(json.RawMessage(nil), schemaRaw...)
	revocableRaw, ok := fields["revocable"]
	if !ok {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	revocable, ok := decodeBool(revocableRaw)
	if !ok {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	purpose.Revocable = revocable
	introspectionRaw, ok := fields["requireIntrospection"]
	if !ok {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	requireIntrospection, ok := decodeBool(introspectionRaw)
	if !ok {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	purpose.RequireIntrospection = requireIntrospection
	maxMints, ok := requiredNumber(fields, "maxMintsPerMinute")
	if !ok || maxMints < 1 {
		return capabilityPurpose{}, errors.New("invalid purpose")
	}
	purpose.MaxMintsPerMinute = maxMints
	return purpose, nil
}

var allowedClaimKeys = map[string]bool{
	"type": true, "enum": true, "minimum": true, "maximum": true,
	"minLength": true, "maxLength": true, "pattern": true, "format": true,
}

func validateClaimSchema(raw json.RawMessage) error {
	var schema map[string]json.RawMessage
	if err := json.Unmarshal(raw, &schema); err != nil || schema == nil {
		return errors.New("invalid claim schema")
	}
	for key := range schema {
		if key != "required" && key != "properties" {
			return errors.New("invalid claim schema")
		}
	}
	if requiredRaw, ok := schema["required"]; ok {
		var required []json.RawMessage
		if err := json.Unmarshal(requiredRaw, &required); err != nil {
			return errors.New("invalid required")
		}
		for _, item := range required {
			if _, ok := decodeString(item); !ok {
				return errors.New("invalid required")
			}
		}
	}
	propertiesRaw, ok := schema["properties"]
	if !ok {
		return errors.New("missing properties")
	}
	var properties map[string]json.RawMessage
	if err := json.Unmarshal(propertiesRaw, &properties); err != nil || len(properties) == 0 {
		return errors.New("invalid properties")
	}
	for _, propRaw := range properties {
		var prop map[string]json.RawMessage
		if err := json.Unmarshal(propRaw, &prop); err != nil || prop == nil {
			return errors.New("invalid property")
		}
		for key := range prop {
			if !allowedClaimKeys[key] {
				return errors.New("invalid property key")
			}
		}
		typeRaw, ok := prop["type"]
		if !ok {
			return errors.New("missing type")
		}
		if _, ok := decodeString(typeRaw); !ok {
			return errors.New("invalid type")
		}
		if enumRaw, ok := prop["enum"]; ok {
			var enum []json.RawMessage
			if err := json.Unmarshal(enumRaw, &enum); err != nil {
				return errors.New("invalid enum")
			}
		}
		for _, key := range []string{"minimum", "maximum", "minLength", "maxLength"} {
			if valueRaw, ok := prop[key]; ok {
				if _, ok := decodeNumber(valueRaw); !ok {
					return errors.New("invalid number bound")
				}
			}
		}
		for _, key := range []string{"pattern", "format"} {
			if valueRaw, ok := prop[key]; ok {
				if _, ok := decodeString(valueRaw); !ok {
					return errors.New("invalid string constraint")
				}
			}
		}
	}
	return nil
}

func requiredNumber(fields map[string]json.RawMessage, key string) (float64, bool) {
	raw, ok := fields[key]
	if !ok {
		return 0, false
	}
	return decodeNumber(raw)
}

func decodeNumber(raw json.RawMessage) (float64, bool) {
	var value float64
	if err := json.Unmarshal(raw, &value); err != nil {
		return 0, false
	}
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return 0, false
	}
	return value, true
}

func decodeString(raw json.RawMessage) (string, bool) {
	var value string
	if err := json.Unmarshal(raw, &value); err != nil {
		return "", false
	}
	return value, true
}

func decodeBool(raw json.RawMessage) (bool, bool) {
	var value bool
	if err := json.Unmarshal(raw, &value); err != nil {
		return false, false
	}
	return value, true
}

func formatNumber(value float64) string {
	return strconv.FormatFloat(value, 'f', -1, 64)
}

func uniqueStrings(values []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(values))
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" || seen[trimmed] {
			continue
		}
		seen[trimmed] = true
		out = append(out, trimmed)
	}
	return out
}

func (p capabilityPurpose) input(sessionMinters, serviceMinters []string) clients.CapabilityPurposeInput {
	if sessionMinters == nil {
		sessionMinters = []string{}
	}
	if serviceMinters == nil {
		serviceMinters = []string{}
	}
	return clients.CapabilityPurposeInput{
		Audience:             p.Audience,
		Description:          p.Description,
		DefaultTTLSeconds:    p.DefaultTTLSeconds,
		MaxTTLSeconds:        p.MaxTTLSeconds,
		ClaimSchema:          append(json.RawMessage(nil), p.ClaimSchema...),
		Revocable:            p.Revocable,
		RequireIntrospection: p.RequireIntrospection,
		MaxMintsPerMinute:    p.MaxMintsPerMinute,
		Enabled:              true,
		ServiceMinters:       append([]string{}, serviceMinters...),
		SessionMinters:       append([]string{}, sessionMinters...),
	}
}

type contractDrift struct {
	field    string
	expected string
	actual   string
}

func displayJSON(value any) string {
	raw, err := json.Marshal(value)
	if err != nil {
		return fmt.Sprintf("%v", value)
	}
	return string(raw)
}

func purposeDrift(expected capabilityPurpose, registered clients.CapabilityPurpose) []contractDrift {
	drift := []contractDrift{}
	check := func(field string, want, got any) {
		if !reflect.DeepEqual(want, got) {
			drift = append(drift, contractDrift{field: field, expected: displayJSON(want), actual: displayJSON(got)})
		}
	}
	check("audience", expected.Audience, registered.Audience)
	check("enabled", true, registered.Enabled)
	check("defaultTtlSeconds", expected.DefaultTTLSeconds, registered.DefaultTTLSeconds)
	check("maxTtlSeconds", expected.MaxTTLSeconds, registered.MaxTTLSeconds)
	check("revocable", expected.Revocable, registered.Revocable)
	check("requireIntrospection", expected.RequireIntrospection, registered.RequireIntrospection)
	check("maxMintsPerMinute", expected.MaxMintsPerMinute, registered.MaxMintsPerMinute)

	var expectedSchema any
	expectedOK := json.Unmarshal(expected.ClaimSchema, &expectedSchema) == nil
	var storedSchema any
	storedOK := json.Unmarshal(registered.ClaimSchema, &storedSchema) == nil && strings.TrimSpace(string(registered.ClaimSchema)) != ""
	if !expectedOK || !storedOK || !reflect.DeepEqual(expectedSchema, storedSchema) {
		actual := displayJSON(registered.ClaimSchema)
		if storedOK {
			actual = displayJSON(storedSchema)
		} else if len(registered.ClaimSchema) > 0 {
			actual = string(registered.ClaimSchema)
		}
		drift = append(drift, contractDrift{
			field:    "claimSchema",
			expected: displayJSON(expectedSchema),
			actual:   actual,
		})
	}
	return drift
}

func driftMessage(kind, purpose string, drift []contractDrift) string {
	parts := make([]string, 0, len(drift))
	for _, item := range drift {
		parts = append(parts, fmt.Sprintf("%s expected %s, got %s", item.field, item.expected, item.actual))
	}
	return fmt.Sprintf("%s purpose %q drifts from the %s contract: %s", kind, purpose, kind, strings.Join(parts, "; "))
}

func isRetryableContractError(err error) bool {
	var ce *contractError
	if errors.As(err, &ce) {
		return ce.retryable
	}
	if se, ok := clients.IsServiceError(err); ok {
		return se.Status == 0 || se.Status == http.StatusTooManyRequests || se.Status >= 500
	}
	return false
}

func registerContract(ctx context.Context, opts contractRegistration) (contractRegistrationResult, error) {
	attempts := contractAttempts
	if attempts < 1 {
		attempts = 1
	}
	var lastErr error
	for attempt := 1; attempt <= attempts; attempt++ {
		result, err := registerContractOnce(ctx, opts)
		if err == nil {
			return result, nil
		}
		lastErr = err
		if !isRetryableContractError(err) || attempt == attempts {
			break
		}
		warnLine("[%s-contract] Registration attempt %d/%d failed; retrying: %v", opts.kind, attempt, attempts, err)
		if !sleepContext(ctx, contractDelay) {
			break
		}
	}
	return contractRegistrationResult{}, lastErr
}

func registerContractOnce(ctx context.Context, opts contractRegistration) (contractRegistrationResult, error) {
	appClientID := strings.TrimSpace(opts.appClientID)
	if appClientID == "" {
		return contractRegistrationResult{}, fmt.Errorf("the app client id is required for %s contract registration", opts.kind)
	}
	raw, err := opts.fetch(ctx)
	if err != nil {
		return contractRegistrationResult{}, err
	}
	contract, err := parseContract(raw, opts.kind, opts.version, opts.kind != "media")
	if err != nil {
		return contractRegistrationResult{}, err
	}
	if opts.expectedAudience != "" && contract.Audience != opts.expectedAudience {
		return contractRegistrationResult{}, fmt.Errorf("%s contract audience %q does not match expected %q", opts.kind, contract.Audience, opts.expectedAudience)
	}
	present := map[string]bool{}
	for _, purpose := range contract.Purposes {
		present[purpose.Name] = true
	}
	missing := []string{}
	for _, required := range opts.requiredPurposes {
		if !present[required] {
			missing = append(missing, required)
		}
	}
	if len(missing) > 0 {
		return contractRegistrationResult{}, fmt.Errorf("%s contract is missing required purpose(s): %s", opts.kind, strings.Join(missing, ", "))
	}
	if opts.kind == "media" {
		for _, purpose := range contract.Purposes {
			if purpose.RequireIntrospection && strings.TrimSpace(opts.verifierClientSecret) == "" {
				return contractRegistrationResult{}, errors.New("the media contract requires introspection but AUTH_VERIFIER_CLIENT_SECRET is not configured for the verifier and seed")
			}
		}
	}

	sessionAdditions := uniqueStrings(append(append([]string{}, opts.additionalSession...), appClientID))
	serviceAdditions := uniqueStrings(opts.additionalService)
	created := []string{}
	existing := []string{}
	for _, purpose := range contract.Purposes {
		registered, err := opts.auth.GetCapabilityPurpose(ctx, purpose.Name)
		if err != nil {
			return contractRegistrationResult{}, err
		}
		if registered == nil {
			if _, err := opts.auth.UpsertCapabilityPurpose(ctx, purpose.Name, purpose.input(sessionAdditions, serviceAdditions)); err != nil {
				return contractRegistrationResult{}, err
			}
			created = append(created, purpose.Name)
			logLine("[%s-contract] Registered purpose %q.", opts.kind, purpose.Name)
			continue
		}
		drift := purposeDrift(purpose, *registered)
		if len(drift) > 0 {
			return contractRegistrationResult{}, errors.New(driftMessage(opts.kind, purpose.Name, drift))
		}
		if _, err := opts.auth.AddCapabilityPurposeMinters(ctx, purpose.Name, sessionAdditions, serviceAdditions); err != nil {
			return contractRegistrationResult{}, err
		}
		existing = append(existing, purpose.Name)
	}
	createdText := "none"
	if len(created) > 0 {
		createdText = strings.Join(created, ", ")
	}
	compatibleText := "none"
	if len(existing) > 0 {
		compatibleText = strings.Join(existing, ", ")
	}
	logLine("[%s-contract] Contract v%s is registered (created: %s; compatible: %s).", opts.kind, formatNumber(contract.Version), createdText, compatibleText)
	return contractRegistrationResult{created: created, existing: existing}, nil
}

const (
	defaultInterruptProfileID    = "interrupt"
	defaultInterruptProfileLabel = "Interrupt"
)

type activeProfileResult struct {
	status  string
	profile string
}

func storedActiveProfile(raw string, found bool) string {
	if !found {
		return ""
	}
	return speech.ParseActiveProfile(raw).ID
}

func defaultInterruptProfileInput() clients.SpeechPhraseProfileInput {
	return clients.SpeechPhraseProfileInput{
		Label:   defaultInterruptProfileLabel,
		Enabled: true,
		Phrases: []string{"stop", "cancel"},
	}
}

func ensureDefaultInterruptProfile(ctx context.Context, speechClient *clients.SpeechClient) error {
	if _, err := speechClient.GetPhraseProfile(ctx, defaultInterruptProfileID); err == nil {
		return nil
	} else if se, ok := clients.IsServiceError(err); !ok || se.Status != http.StatusNotFound {
		return err
	}
	_, err := speechClient.PutPhraseProfile(ctx, defaultInterruptProfileID, defaultInterruptProfileInput())
	return err
}

func seedActiveInterruptProfile(ctx context.Context, st *store.Store, speechClient *clients.SpeechClient, envValue string) (activeProfileResult, error) {
	stored, found, err := st.SiteConfig(ctx, speech.ActiveInterruptProfileKey)
	if err != nil {
		return activeProfileResult{}, err
	}
	if found {
		return activeProfileResult{status: "existing", profile: storedActiveProfile(stored, true)}, nil
	}
	value := strings.TrimSpace(envValue)
	if value == "" {
		value = defaultInterruptProfileID
	}
	if !clients.IsSpeechProfileID(value) {
		return activeProfileResult{}, errors.New("invalid SPEECH_INTERRUPT_PROFILE value")
	}
	if value == defaultInterruptProfileID {
		if err := ensureDefaultInterruptProfile(ctx, speechClient); err != nil {
			return activeProfileResult{}, err
		}
	}
	if err := speechClient.VerifyPhraseProfile(ctx, value); err != nil {
		return activeProfileResult{}, err
	}
	inserted, err := st.InsertSiteConfigIfAbsent(ctx, speech.ActiveInterruptProfileKey, value)
	if err != nil {
		return activeProfileResult{}, err
	}
	if inserted {
		return activeProfileResult{status: "seeded", profile: value}, nil
	}
	current, currentFound, err := st.SiteConfig(ctx, speech.ActiveInterruptProfileKey)
	if err != nil {
		return activeProfileResult{}, err
	}
	return activeProfileResult{status: "existing", profile: storedActiveProfile(current, currentFound)}, nil
}
