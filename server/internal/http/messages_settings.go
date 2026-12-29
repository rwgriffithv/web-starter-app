package http

import (
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

var (
	addressForbiddenPattern = regexp.MustCompile(`[\s\x00-\x1f\x7f-\x9f\x{2028}\x{2029}]`)
	fingerprintPattern      = messages.FingerprintPattern
)

const (
	msgDisplayNameSaved       = "Display name saved."
	msgEncryptionSaved        = "Encryption identity and backup saved."
	msgEncryptedBackupUpdated = "Encrypted backup updated."
	msgEncryptionReset        = "Encryption identity reset. Old encrypted content is no longer readable by this identity; start a new encrypted conversation."
	msgPreferencesSaved       = "Notification preferences saved."
	msgSenderMuted            = "Sender muted for this category."
	msgSenderUnmuted          = "Sender unmuted for this category."
	msgMutedFull              = "The mute list is full (500 senders maximum)."
	msgMutedGone              = "That muted sender is no longer present."
	msgCandidateGone          = "That sender is no longer available."
)

type cryptoActionFailure struct {
	Code    string
	Message string
}

func cryptoFailureFromError(err error) cryptoActionFailure {
	if err != nil {
		if code := store.CryptoErrorCode(err); code == "conflict" {
			return cryptoActionFailure{Code: "conflict", Message: msgCryptoConflict}
		}
		if strings.Contains(err.Error(), "idempotency_conflict") || strings.Contains(err.Error(), "conflict") {
			return cryptoActionFailure{Code: "conflict", Message: msgCryptoConflict}
		}
	}
	return cryptoActionFailure{Code: "invalid", Message: msgCryptoBadInput}
}

func writeCryptoFailure(w http.ResponseWriter, failure cryptoActionFailure) {
	writeActionError(w, failure.Message, map[string]any{"code": failure.Code})
}

func parseBackupMetadata(body map[string]any) (iterations int, salt, nonce, ciphertext string, ok bool) {
	rawIterations, present := body["kdfIterations"]
	if !present {
		return 0, "", "", "", false
	}
	parsed, valid := parseIntegerValue(rawIterations)
	if !valid || parsed < 100_000 || parsed > 99_999_999 {
		return 0, "", "", "", false
	}
	salt, saltOK := mapString(body, "salt")
	nonce, nonceOK := mapString(body, "nonce")
	ciphertext, ciphertextOK := mapString(body, "ciphertext")
	if !saltOK || !nonceOK || !ciphertextOK {
		return 0, "", "", "", false
	}
	return int(parsed), salt, nonce, ciphertext, true
}

func parseExpectedBackupVersion(body map[string]any) (int, bool) {
	raw, present := body["expectedBackupVersion"]
	if !present {
		return 0, false
	}
	parsed, valid := parseIntegerValue(raw)
	if !valid || parsed < 1 || parsed > 9_999_999_999 {
		return 0, false
	}
	return int(parsed), true
}

func parseExpectedFingerprint(body map[string]any) (string, bool) {
	value, ok := mapString(body, "expectedFingerprint")
	if !ok || !fingerprintPattern.MatchString(value) {
		return "", false
	}
	return value, true
}

func (s *Server) handleMessageSaveDisplayName(w http.ResponseWriter, r *http.Request) {
	_, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	raw, rawOK := mapString(body, "name")
	if !rawOK {
		writeActionError(w, msgDisplayNameError, nil)
		return
	}
	name := strings.TrimSpace(raw)
	bytes := messages.UTF8ByteLength(name)
	if bytes < 1 || bytes > 128 {
		writeActionError(w, msgDisplayNameError, nil)
		return
	}
	updated, err := s.Auth.UpdateOwnProfile(r.Context(), token, name, ClientIPFrom(r))
	if err != nil {
		writeActionFailure(w, err, "settings", nil)
		return
	}
	resultName := updated.Name
	if resultName == "" {
		resultName = name
	}
	writeActionSuccess(w, map[string]any{"data": map[string]any{"name": resultName}, "name": resultName, "message": msgDisplayNameSaved})
}

func normalizeNotificationAddress(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", false
	}
	if addressForbiddenPattern.MatchString(trimmed) {
		return "", false
	}
	bytes := messages.UTF8ByteLength(trimmed)
	if bytes < 3 || bytes > 254 {
		return "", false
	}
	return trimmed, true
}

func (s *Server) handleMessageSaveAddress(w http.ResponseWriter, r *http.Request) {
	_, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	raw, rawOK := mapString(body, "address")
	if !rawOK {
		writeActionError(w, msgAddressError, nil)
		return
	}
	address, valid := normalizeNotificationAddress(raw)
	if !valid {
		writeActionError(w, msgAddressError, nil)
		return
	}
	origin := strings.TrimSpace(s.Cfg.PublicOrigin)
	if origin == "" {
		writeActionError(w, msgVerificationLink, nil)
		return
	}
	if _, err := s.Message.PutAddress(r.Context(), token, clients.PutAddressInput{
		Address: address, VerificationURL: origin + "/messages/settings/confirm",
	}); err != nil {
		writeActionFailure(w, err, "settings", nil)
		return
	}
	writeActionSuccess(w, map[string]any{})
}

func (s *Server) handleMessageRemoveAddress(w http.ResponseWriter, r *http.Request) {
	_, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	if _, err := s.Message.DeleteAddress(r.Context(), token); err != nil {
		writeActionFailure(w, err, "settings", nil)
		return
	}
	writeActionSuccess(w, map[string]any{})
}

func (s *Server) handleMessageConfirmAddress(w http.ResponseWriter, r *http.Request) {
	_, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	verificationToken, tokenOK := mapString(body, "token")
	if !tokenOK || len(verificationToken) < 1 || len(verificationToken) > 1024 {
		writeActionError(w, msgInvalidVerification, nil)
		return
	}
	ctx := r.Context()
	if _, err := s.Message.ConfirmAddress(ctx, token, verificationToken); err != nil {
		invalidOrTimeout := false
		if me, isMessage := clients.IsMessageError(err); isMessage {
			invalidOrTimeout = me.Code == "invalid_verification" || me.TimedOut
		}
		if invalidOrTimeout {
			verified := false
			if state, stateErr := s.Message.GetAddress(ctx, token); stateErr == nil {
				verified = state.Verified
			}
			if verified {
				writeActionSuccess(w, map[string]any{
					"message": "Email address verified.", "redirectTo": "/messages/settings?verified=1",
				})
				return
			}
			writeActionError(w, msgInvalidVerification, nil)
			return
		}
		writeActionFailure(w, err, "confirm", nil)
		return
	}
	writeActionSuccess(w, map[string]any{
		"message": "Email address verified.", "redirectTo": "/messages/settings?verified=1",
	})
}

func preferencesCandidatesMap(loaded map[string][]muteCandidate) map[string]any {
	return map[string]any{
		"direct": publicCandidates(loaded["direct"]),
		"group":  publicCandidates(loaded["group"]),
		"thread": publicCandidates(loaded["thread"]),
	}
}

func parsePreferenceToggle(body map[string]any, key string) (bool, bool) {
	raw, present := body[key]
	if !present {
		return false, true
	}
	switch value := raw.(type) {
	case bool:
		return value, true
	case string:
		switch strings.TrimSpace(value) {
		case "true", "1":
			return true, true
		case "false", "0":
			return false, true
		}
	}
	return false, false
}

func (s *Server) handleMessageSavePreferences(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	present, presentOK := mapString(body, "preferencesPresent")
	if !presentOK || present != "1" {
		writeActionError(w, msgRequestRejected, nil)
		return
	}
	direct, directOK := parsePreferenceToggle(body, "direct")
	group, groupOK := parsePreferenceToggle(body, "group")
	thread, threadOK := parsePreferenceToggle(body, "thread")
	if !directOK || !groupOK || !threadOK {
		writeActionError(w, msgRequestRejected, nil)
		return
	}
	ctx := r.Context()
	current, err := s.Message.GetPreferences(ctx, token)
	if err != nil {
		writeActionFailure(w, err, "settings", nil)
		return
	}
	loaded := s.loadMuteCandidates(r, token, user)
	next := current.Preferences
	next.Direct, next.Group, next.Thread = direct, group, thread
	result, err := s.Message.PutPreferences(ctx, token, next)
	if err != nil {
		writeActionFailure(w, err, "settings", nil)
		return
	}
	writeActionSuccess(w, map[string]any{
		"message": msgPreferencesSaved, "preferences": result.Preferences,
		"candidates": preferencesCandidatesMap(loaded),
	})
}

func mutePreferenceKey(category string) (string, bool) {
	switch category {
	case "direct":
		return "mutedDirect", true
	case "group":
		return "mutedGroup", true
	case "thread":
		return "mutedThread", true
	}
	return "", false
}

func preferencesMuteList(prefs clients.NotificationPreferences, key string) []string {
	switch key {
	case "mutedDirect":
		return append([]string{}, prefs.MutedDirect...)
	case "mutedGroup":
		return append([]string{}, prefs.MutedGroup...)
	case "mutedThread":
		return append([]string{}, prefs.MutedThread...)
	}
	return []string{}
}

func setPreferencesMuteList(prefs *clients.NotificationPreferences, key string, values []string) {
	switch key {
	case "mutedDirect":
		prefs.MutedDirect = values
	case "mutedGroup":
		prefs.MutedGroup = values
	case "mutedThread":
		prefs.MutedThread = values
	}
}

func (s *Server) handleMessageAddMute(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	category, categoryOK := mapString(body, "category")
	key, keyOK := mutePreferenceKey(category)
	rawIndex, hasIndex := body["candidateIndex"]
	parsedIndex, indexOK := parseIntegerValue(rawIndex)
	if !categoryOK || !keyOK || !hasIndex || !indexOK || parsedIndex < 0 || parsedIndex > 1_000_000 {
		writeActionError(w, msgRequestRejected, nil)
		return
	}
	ctx := r.Context()
	current, err := s.Message.GetPreferences(ctx, token)
	if err != nil {
		writeActionFailure(w, err, "settings", nil)
		return
	}
	loaded := s.loadMuteCandidates(r, token, user)
	candidates := loaded[category]
	if int(parsedIndex) >= len(candidates) {
		writeActionError(w, msgCandidateGone, nil)
		return
	}
	candidate := candidates[int(parsedIndex)]
	currentList := preferencesMuteList(current.Preferences, key)
	hasCandidate := false
	for _, sub := range currentList {
		if sub == candidate.AuthSub {
			hasCandidate = true
			break
		}
	}
	if len(currentList) >= clients.MessagePreferencesMaxMutes && !hasCandidate {
		writeActionError(w, msgMutedFull, nil)
		return
	}
	next := current.Preferences
	setPreferencesMuteList(&next, key, messages.CanonicalStringArray(append(currentList, candidate.AuthSub)))
	result, err := s.Message.PutPreferences(ctx, token, next)
	if err != nil {
		writeActionFailure(w, err, "settings", nil)
		return
	}
	writeActionSuccess(w, map[string]any{
		"message": msgSenderMuted, "preferences": result.Preferences,
		"candidates": preferencesCandidatesMap(loaded),
	})
}

func (s *Server) handleMessageRemoveMute(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	_ = r.PathValue("sub")
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	category, categoryOK := mapString(body, "category")
	key, keyOK := mutePreferenceKey(category)
	rawIndex, hasIndex := body["muteIndex"]
	parsedIndex, indexOK := parseIntegerValue(rawIndex)
	if !categoryOK || !keyOK || !hasIndex || !indexOK || parsedIndex < 0 || parsedIndex > 1_000_000 {
		writeActionError(w, msgRequestRejected, nil)
		return
	}
	ctx := r.Context()
	current, err := s.Message.GetPreferences(ctx, token)
	if err != nil {
		writeActionFailure(w, err, "settings", nil)
		return
	}
	loaded := s.loadMuteCandidates(r, token, user)
	currentList := preferencesMuteList(current.Preferences, key)
	if int(parsedIndex) >= len(currentList) {
		writeActionError(w, msgMutedGone, nil)
		return
	}
	nextList := make([]string, 0, len(currentList)-1)
	for index, sub := range currentList {
		if index == int(parsedIndex) {
			continue
		}
		nextList = append(nextList, sub)
	}
	next := current.Preferences
	setPreferencesMuteList(&next, key, nextList)
	result, err := s.Message.PutPreferences(ctx, token, next)
	if err != nil {
		writeActionFailure(w, err, "settings", nil)
		return
	}
	writeActionSuccess(w, map[string]any{
		"message": msgSenderUnmuted, "preferences": result.Preferences,
		"candidates": preferencesCandidatesMap(loaded),
	})
}

func (s *Server) handleMessageRegisterCryptoIdentity(w http.ResponseWriter, r *http.Request) {
	user, _, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	publicIdentityJSON, publicOK := mapString(body, "publicIdentityJson")
	fingerprint, fingerprintOK := mapString(body, "fingerprint")
	iterations, salt, nonce, ciphertext, metadataOK := parseBackupMetadata(body)
	if !publicOK || !fingerprintOK || !fingerprintPattern.MatchString(fingerprint) || !metadataOK {
		writeCryptoFailure(w, cryptoActionFailure{Code: "invalid", Message: msgCryptoBadInput})
		return
	}
	normalized, err := store.NormalizePublicIdentity(publicIdentityJSON, fingerprint, true)
	if err != nil {
		writeCryptoFailure(w, cryptoFailureFromError(err))
		return
	}
	ctx := r.Context()
	identity, err := s.Store.CreateCryptoIdentity(ctx, store.CryptoIdentity{
		AuthSub: user.Sub, PublicIdentityJSON: normalized.PublicIdentityJSON, Fingerprint: normalized.Fingerprint,
	})
	if err != nil {
		if store.CryptoErrorCode(err) == "conflict" {
			if identity.Fingerprint != normalized.Fingerprint || identity.PublicIdentityJSON != normalized.PublicIdentityJSON {
				writeCryptoFailure(w, cryptoActionFailure{Code: "identity_exists", Message: msgCryptoIdentityExists})
				return
			}
		} else {
			writeCryptoFailure(w, cryptoFailureFromError(err))
			return
		}
	}
	backup, err := s.Store.CreateInitialCryptoBackup(ctx, store.CryptoBackup{
		AuthSub: user.Sub, IdentityFingerprint: normalized.Fingerprint, KDF: messages.BackupKDF,
		KDFIterations: iterations, Salt: salt, Nonce: nonce, Ciphertext: ciphertext,
	})
	if err != nil {
		switch store.CryptoErrorCode(err) {
		case "conflict":
			if backup.IdentityFingerprint == normalized.Fingerprint &&
				backup.KDF == messages.BackupKDF && backup.KDFIterations == iterations &&
				backup.Salt == salt && backup.Nonce == nonce && backup.Ciphertext == ciphertext {
				writeActionSuccess(w, map[string]any{"message": msgEncryptionSaved})
				return
			}
			writeCryptoFailure(w, cryptoActionFailure{Code: "backup_exists", Message: msgCryptoBackupExists})
			return
		case "identity_missing", "fingerprint_mismatch", "invalid_input", "invalid_backup":
			writeCryptoFailure(w, cryptoActionFailure{Code: "invalid", Message: msgCryptoBadInput})
			return
		default:
			writeCryptoFailure(w, cryptoFailureFromError(err))
			return
		}
	}
	writeActionSuccess(w, map[string]any{"message": msgEncryptionSaved})
}

func (s *Server) handleMessageUpdateCryptoBackup(w http.ResponseWriter, r *http.Request) {
	user, _, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	expectedVersion, versionOK := parseExpectedBackupVersion(body)
	fingerprint, fingerprintOK := mapString(body, "fingerprint")
	iterations, salt, nonce, ciphertext, metadataOK := parseBackupMetadata(body)
	if !versionOK || !fingerprintOK || !fingerprintPattern.MatchString(fingerprint) || !metadataOK {
		writeCryptoFailure(w, cryptoActionFailure{Code: "invalid", Message: msgCryptoBadInput})
		return
	}
	updated, err := s.Store.UpdateCryptoBackup(r.Context(), store.CryptoBackup{
		AuthSub: user.Sub, ExpectedVersion: expectedVersion, IdentityFingerprint: fingerprint,
		KDF: messages.BackupKDF, KDFIterations: iterations, Salt: salt, Nonce: nonce,
		Ciphertext: ciphertext, UpdatedAt: time.Now().Unix(),
	})
	if err != nil {
		switch store.CryptoErrorCode(err) {
		case "identity_missing", "fingerprint_mismatch", "invalid_input", "invalid_backup":
			writeCryptoFailure(w, cryptoActionFailure{Code: "invalid", Message: msgCryptoBadInput})
		default:
			writeCryptoFailure(w, cryptoFailureFromError(err))
		}
		return
	}
	if !updated {
		writeCryptoFailure(w, cryptoActionFailure{Code: "conflict", Message: msgCryptoConflict})
		return
	}
	writeActionSuccess(w, map[string]any{"message": msgEncryptedBackupUpdated})
}

func (s *Server) handleMessageResetCryptoIdentity(w http.ResponseWriter, r *http.Request) {
	user, _, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	confirm, confirmOK := mapString(body, "confirmReset")
	if !confirmOK || confirm != "RESET" {
		writeCryptoFailure(w, cryptoActionFailure{Code: "invalid", Message: "Confirm the identity reset by typing RESET."})
		return
	}
	expectedFingerprint, expectedFingerprintOK := parseExpectedFingerprint(body)
	expectedBackupVersion, expectedVersionOK := parseExpectedBackupVersion(body)
	publicIdentityJSON, publicOK := mapString(body, "publicIdentityJson")
	fingerprint, fingerprintOK := mapString(body, "fingerprint")
	iterations, salt, nonce, ciphertext, metadataOK := parseBackupMetadata(body)
	if !expectedFingerprintOK || !expectedVersionOK || !publicOK || !fingerprintOK ||
		!fingerprintPattern.MatchString(fingerprint) || !metadataOK {
		writeCryptoFailure(w, cryptoActionFailure{Code: "invalid", Message: msgCryptoBadInput})
		return
	}
	result, err := s.Store.ResetCryptoIdentity(r.Context(), store.ResetCryptoIdentityInput{
		AuthSub: user.Sub, ExpectedFingerprint: expectedFingerprint,
		ExpectedBackupVersion: expectedBackupVersion, PublicIdentityJSON: publicIdentityJSON,
		Fingerprint: fingerprint, FingerprintPresent: true, KDF: messages.BackupKDF,
		KDFIterations: iterations, Salt: salt, Nonce: nonce, Ciphertext: ciphertext,
		Now: time.Now().Unix(),
	})
	if err != nil {
		writeCryptoFailure(w, cryptoFailureFromError(err))
		return
	}
	if result.Status == "conflict" {
		writeCryptoFailure(w, cryptoActionFailure{Code: "conflict", Message: msgCryptoConflict})
		return
	}
	writeActionSuccess(w, map[string]any{"message": msgEncryptionReset})
}

var _ = errors.Is
