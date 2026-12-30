package http

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/speech"
)

const (
	speechMintTimeout    = 8 * time.Second
	speechProfileTimeout = 2 * time.Second
)

func (s *Server) registerSpeechRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/admin/speech", s.handleAdminSpeech)
	mux.HandleFunc("PATCH /api/admin/speech/settings", s.handleAdminSpeechSettings)
	mux.HandleFunc("PUT /api/admin/speech/active-profile", s.handleAdminSpeechActiveProfile)
	mux.HandleFunc("PUT /api/admin/speech/profiles/{id}", s.handleAdminSpeechProfileSave)
	mux.HandleFunc("DELETE /api/admin/speech/profiles/{id}", s.handleAdminSpeechProfileDelete)
	mux.HandleFunc("POST /api/speech/capability", s.handleSpeechCapability)
}

func speechStatus(err error) int {
	if se, ok := clients.IsServiceError(err); ok {
		return se.Status
	}
	var sc *clients.ServiceError
	if errors.As(err, &sc) {
		return sc.Status
	}
	return 0
}

func speechErrorCode(err error) string {
	if se, ok := clients.IsServiceError(err); ok {
		return se.Code
	}
	return ""
}

func writeSpeechEnvelopeError(w http.ResponseWriter, r *http.Request, err error, operation string, notFound bool) {
	status := speechStatus(err)
	switch {
	case status == http.StatusBadRequest:
		WriteError(w, r, http.StatusBadRequest, "invalid_request")
	case status == http.StatusNotFound && notFound:
		WriteError(w, r, http.StatusNotFound, "not_found")
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		WriteError(w, r, http.StatusBadGateway, "speech_management_unavailable")
	case status == http.StatusTooManyRequests:
		WriteError(w, r, http.StatusTooManyRequests, "rate_limited")
	case status == 0 || status >= 500:
		if se, ok := clients.IsServiceError(err); ok && se.TimedOut {
			WriteError(w, r, http.StatusGatewayTimeout, "speech_unavailable")
		} else {
			WriteError(w, r, http.StatusBadGateway, "speech_unavailable")
		}
	default:
		WriteError(w, r, http.StatusBadGateway, "speech_action_failed")
	}
}

func (s *Server) handleAdminSpeech(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, id := s.activeInterruptProfile(r)
	active := map[string]any{"raw": nullableString(raw), "id": nullableString(id)}
	if !s.Speech.IsManagementConfigured() {
		WriteSuccess(w, http.StatusOK, map[string]any{
			"managementConfigured": false,
			"active":               active,
			"activeAvailable":      true,
			"settings":             nil,
			"profiles":             nil,
		})
		return
	}
	activeAvailable := true
	// Re-read to detect database failure separately from an empty selection.
	if _, _, err := s.Store.SiteConfig(r.Context(), speech.ActiveInterruptProfileKey); err != nil {
		activeAvailable = false
		raw, id = "", ""
		active = map[string]any{"raw": nil, "id": nil}
	}
	var settings any
	if value, err := s.Speech.GetSettings(r.Context()); err == nil {
		settings = value
	} else {
		s.Logger.Warn("speech settings read failed", "status", speechStatus(err))
	}
	var profiles any
	if value, err := s.Speech.ListPhraseProfiles(r.Context()); err == nil {
		profiles = value
	} else {
		s.Logger.Warn("speech profile list failed", "status", speechStatus(err))
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"managementConfigured": true,
		"active":               active,
		"activeAvailable":      activeAvailable,
		"settings":             settings,
		"profiles":             profiles,
	})
}

func (s *Server) handleAdminSpeechSettings(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, 64<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Every setting needs a finite number.")
		return
	}
	record, isMap := asJSONMap(raw)
	if !isMap || len(record) == 0 {
		WriteError(w, r, http.StatusBadRequest, "No settings were submitted.")
		return
	}
	patch := make(map[string]float64, len(record))
	for key, value := range record {
		name := strings.TrimPrefix(key, "setting_")
		number, isNum := jsonNumber(value)
		if name == "" || !isNum {
			WriteError(w, r, http.StatusBadRequest, "Every setting needs a finite number.")
			return
		}
		patch[name] = number
	}
	if _, err := s.Speech.UpdateSettings(r.Context(), patch); err != nil {
		s.Logger.Warn("speech settings save failed", "status", speechStatus(err))
		writeSpeechEnvelopeError(w, r, err, "speech settings save", false)
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminSpeechActiveProfile(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, 8<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Choose a profile or None.")
		return
	}
	record, isMap := asJSONMap(raw)
	if !isMap {
		WriteError(w, r, http.StatusBadRequest, "Choose a profile or None.")
		return
	}
	rawID, present := record["profile_id"]
	if !present {
		WriteError(w, r, http.StatusBadRequest, "Choose a profile or None.")
		return
	}
	id, isStr := rawID.(string)
	if !isStr {
		WriteError(w, r, http.StatusBadRequest, "Choose a profile or None.")
		return
	}
	id = strings.TrimSpace(id)
	if id == "" {
		if err := s.Store.SetSiteConfig(r.Context(), speech.ActiveInterruptProfileKey, ""); err != nil {
			WriteError(w, r, http.StatusInternalServerError, "speech_active_profile_failed")
			return
		}
		WriteSuccess(w, http.StatusOK, map[string]any{})
		return
	}
	if !clients.IsSpeechProfileID(id) {
		WriteError(w, r, http.StatusBadRequest, "The selected profile ID is invalid.")
		return
	}
	profile, err := s.Speech.GetPhraseProfileWithTimeout(r.Context(), id, speechProfileTimeout)
	if err != nil {
		s.Logger.Warn("speech active profile verification failed", "status", speechStatus(err))
		writeSpeechEnvelopeError(w, r, err, "speech active profile verification", true)
		return
	}
	if !profile.Enabled {
		WriteError(w, r, http.StatusBadRequest, "The selected profile is disabled. Enable it before selecting it.")
		return
	}
	if err := s.Store.SetSiteConfig(r.Context(), speech.ActiveInterruptProfileKey, id); err != nil {
		WriteError(w, r, http.StatusInternalServerError, "speech_active_profile_failed")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func parseSpeechProfileInput(raw any) (clients.SpeechPhraseProfileInput, string) {
	var out clients.SpeechPhraseProfileInput
	record, isMap := asJSONMap(raw)
	if !isMap {
		return out, "The profile was rejected. Check the label, ID, and phrases."
	}
	labelRaw, hasLabel := record["label"]
	enabledRaw, hasEnabled := record["enabled"]
	phrasesRaw, hasPhrases := record["phrases"]
	label, labelOK := labelRaw.(string)
	enabled, enabledOK := enabledRaw.(bool)
	phraseList, phrasesOK := phrasesRaw.([]any)
	if !hasLabel || !hasEnabled || !hasPhrases || !labelOK || !enabledOK || !phrasesOK {
		return out, "The profile was rejected. Check the label, ID, and phrases."
	}
	phrases := make([]string, 0, len(phraseList))
	for _, item := range phraseList {
		phrase, isStr := item.(string)
		if !isStr {
			return out, "The profile was rejected. Check the label, ID, and phrases."
		}
		phrases = append(phrases, phrase)
	}
	input, message, ok := speech.NormalizeProfileInput(label, enabled, phrases)
	if !ok {
		return out, message
	}
	return input, ""
}

func (s *Server) handleAdminSpeechProfileSave(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	id := r.PathValue("id")
	if !clients.IsSpeechProfileID(id) {
		WriteError(w, r, http.StatusBadRequest, "invalid_profile_id")
		return
	}
	raw, ok := readJSONAny(r, 64<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "The profile was rejected. Check the label, ID, and phrases.")
		return
	}
	input, message := parseSpeechProfileInput(raw)
	if message != "" {
		WriteError(w, r, http.StatusBadRequest, message)
		return
	}
	profile, err := s.Speech.PutPhraseProfile(r.Context(), id, input)
	if err != nil {
		s.Logger.Warn("speech profile save failed", "status", speechStatus(err))
		writeSpeechEnvelopeError(w, r, err, "speech profile save", false)
		return
	}
	WriteSuccess(w, http.StatusOK, profile)
}

func (s *Server) handleAdminSpeechProfileDelete(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	id := r.PathValue("id")
	if !clients.IsSpeechProfileID(id) {
		WriteError(w, r, http.StatusBadRequest, "invalid_profile_id")
		return
	}
	if err := s.Speech.DeletePhraseProfile(r.Context(), id); err != nil {
		if speechStatus(err) != http.StatusNotFound {
			s.Logger.Warn("speech profile delete failed", "status", speechStatus(err))
			writeSpeechEnvelopeError(w, r, err, "speech profile delete", true)
			return
		}
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func isJSONMediaType(value string) bool {
	if value == "" {
		return false
	}
	mediaType := strings.ToLower(strings.TrimSpace(strings.Split(value, ";")[0]))
	return mediaType == "application/json"
}

func speechCapabilityProfileFromBody(r *http.Request) (profile string, hasProfile bool, ok bool) {
	data, err := readBoundedBytes(r, speech.CapabilityMaxBodyBytes)
	if err != nil {
		return "", false, false
	}
	if len(data) == 0 {
		return "", false, true
	}
	if !isJSONMediaType(r.Header.Get("Content-Type")) {
		return "", false, false
	}
	if !utf8.Valid(data) {
		return "", false, false
	}
	if hasDuplicateTopLevelJSONKeys(data) {
		return "", false, false
	}
	var parsed any
	if err := json.Unmarshal(data, &parsed); err != nil {
		return "", false, false
	}
	record, isMap := parsed.(map[string]any)
	if !isMap {
		return "", false, false
	}
	if len(record) == 0 {
		return "", false, true
	}
	if len(record) != 1 {
		return "", false, false
	}
	raw, present := record["phrasesProfile"]
	if !present {
		return "", false, false
	}
	value, isStr := raw.(string)
	if !isStr || !clients.IsSpeechProfileID(value) {
		return "", false, false
	}
	return value, true, true
}

// hasDuplicateTopLevelJSONKeys rejects duplicate JSON object keys at the top
// level because encoding/json silently keeps the last value.
func hasDuplicateTopLevelJSONKeys(data []byte) bool {
	decoder := json.NewDecoder(strings.NewReader(string(data)))
	token, err := decoder.Token()
	if err != nil {
		return false
	}
	delim, isDelim := token.(json.Delim)
	if !isDelim || delim != '{' {
		return false
	}
	seen := map[string]bool{}
	for decoder.More() {
		keyToken, err := decoder.Token()
		if err != nil {
			return false
		}
		key, isStr := keyToken.(string)
		if !isStr {
			return false
		}
		if seen[key] {
			return true
		}
		seen[key] = true
		var skipped json.RawMessage
		if err := decoder.Decode(&skipped); err != nil {
			return false
		}
	}
	return false
}

func speechCapabilityStatus(err error) int {
	status := speechStatus(err)
	if status == http.StatusUnauthorized {
		return http.StatusUnauthorized
	}
	if status == http.StatusTooManyRequests {
		return http.StatusTooManyRequests
	}
	if status == 0 || status >= 500 {
		return http.StatusServiceUnavailable
	}
	return http.StatusBadGateway
}

type speechOptionalCapability struct {
	capability    clients.CapabilityResult
	phraseProfile string
}

func (s *Server) verifyAndMintSpeechOptional(ctx context.Context, sessionToken, purpose, profile string) *speechOptionalCapability {
	if err := s.Speech.VerifyPhraseProfileWithTimeout(ctx, profile, speechProfileTimeout); err != nil {
		s.Logger.Warn("speech optional profile verification failed", "purpose", purpose, "status", speechStatus(err))
		return nil
	}
	capability, err := s.Auth.MintCapability(ctx, sessionToken, purpose,
		map[string]any{"phrase_profile": profile, "max_session_seconds": speech.CapabilityTTLSeconds},
		speech.CapabilityTTLSeconds, speechMintTimeout)
	if err != nil {
		s.Logger.Warn("speech optional capability skipped", "purpose", purpose, "status", speechStatus(err))
		return nil
	}
	return &speechOptionalCapability{capability: capability, phraseProfile: profile}
}

func speechOptionalPayload(result *speechOptionalCapability) map[string]any {
	return map[string]any{
		"token": result.capability.Token, "expiresAt": result.capability.ExpiresAt,
		"phraseProfile": result.phraseProfile, "maxSessionSeconds": speech.CapabilityTTLSeconds,
	}
}

func (s *Server) handleSpeechCapability(w http.ResponseWriter, r *http.Request) {
	resolution := authResolutionFrom(r)
	if resolution.state == authResolutionUnavailable {
		writePlainError(w, http.StatusServiceUnavailable, "auth_unavailable")
		return
	}
	if resolution.state != authResolutionAuthenticated || resolution.user == nil {
		writePlainError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	sessionToken := SessionTokenFrom(r)
	if sessionToken == "" {
		writePlainError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	phrasesProfile, hasPhrases, ok := speechCapabilityProfileFromBody(r)
	if !ok {
		writePlainError(w, http.StatusBadRequest, "invalid_request")
		return
	}
	if !s.Speech.IsConfigured() {
		WriteJSON(w, http.StatusOK, map[string]any{"modes": []string{}})
		return
	}
	rawActive, activeID := s.activeInterruptProfile(r)
	_ = rawActive
	ctx := r.Context()
	var sttResult, ttsResult clients.CapabilityResult
	var sttErr, ttsErr error
	var interruptResult, phrasesResult *speechOptionalCapability
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		sttResult, sttErr = s.Auth.MintCapability(ctx, sessionToken, clients.SpeechPurposeSTT,
			map[string]any{"max_session_seconds": speech.CapabilityTTLSeconds}, speech.CapabilityTTLSeconds, speechMintTimeout)
	}()
	go func() {
		defer wg.Done()
		ttsResult, ttsErr = s.Auth.MintCapability(ctx, sessionToken, clients.SpeechPurposeTTS,
			map[string]any{"max_chars": 1000, "max_requests": 100}, speech.CapabilityTTLSeconds, speechMintTimeout)
	}()
	if activeID != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			interruptResult = s.verifyAndMintSpeechOptional(ctx, sessionToken, clients.SpeechPurposeInterrupt, activeID)
		}()
	}
	if hasPhrases && phrasesProfile != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			phrasesResult = s.verifyAndMintSpeechOptional(ctx, sessionToken, clients.SpeechPurposePhrases, phrasesProfile)
		}()
	}
	wg.Wait()
	if sttErr != nil || ttsErr != nil {
		failures := []error{}
		if sttErr != nil {
			failures = append(failures, sttErr)
		}
		if ttsErr != nil {
			failures = append(failures, ttsErr)
		}
		status := http.StatusBadGateway
		for _, err := range failures {
			candidate := speechCapabilityStatus(err)
			if candidate == http.StatusUnauthorized {
				status = http.StatusUnauthorized
				break
			}
			if candidate == http.StatusTooManyRequests {
				status = http.StatusTooManyRequests
			} else if candidate == http.StatusServiceUnavailable && status != http.StatusUnauthorized && status != http.StatusTooManyRequests {
				status = http.StatusServiceUnavailable
			}
		}
		writePlainError(w, status, "speech_capability_failed")
		return
	}
	modes := []string{"stt"}
	payload := map[string]any{
		"stt": map[string]any{
			"token": sttResult.Token, "expiresAt": sttResult.ExpiresAt,
			"maxSessionSeconds": speech.CapabilityTTLSeconds,
		},
		"tts": map[string]any{
			"token": ttsResult.Token, "expiresAt": ttsResult.ExpiresAt,
			"maxChars": 1000, "maxRequests": 100,
		},
	}
	if interruptResult != nil {
		modes = append(modes, "interrupt")
		payload["interrupt"] = speechOptionalPayload(interruptResult)
	}
	if phrasesResult != nil {
		modes = append(modes, "phrases")
		payload["phrases"] = speechOptionalPayload(phrasesResult)
	}
	payload["modes"] = modes
	WriteJSON(w, http.StatusOK, payload)
}
