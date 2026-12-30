package http

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

const (
	msgSessionExpired        = "Your session expired. Sign in again."
	msgUnavailable           = "The message service is unavailable. Try again shortly."
	msgUnavailableRetry      = "The message service is unavailable right now. Try again shortly."
	msgAuthUnavailable       = "The sign-in service is unavailable. Try again shortly."
	msgAuthContract          = "The message service is unavailable right now. Try again shortly."
	msgNotConfigured         = "The message service is not configured."
	msgAdminCredentials      = "The message service rejected the app credentials."
	msgInvalidVerification   = "This verification link is invalid or has expired. Request a new one in message settings."
	msgInvalidState          = "That action is not available for this message's current state."
	msgRequestRejected       = "The request was rejected. Check the values and try again."
	msgInvalidSetting        = "Some settings were rejected. Check the values and try again."
	msgIdempotencyConflict   = "This message request changed. Submit again to send it as a new message."
	msgIdempotencyExpired    = "This message was already sent and its duplicate window expired. Submit again to create a new message."
	msgDisplayNameError      = "Display name must be 1–128 UTF-8 bytes (shorter for non-Latin text)."
	msgAddressError          = "Enter a valid email address."
	msgProtectionMismatch    = "The content protection mode does not match this conversation or thread."
	msgProtectionUnsupported = "That content protection mode is not supported for this message."
	msgInvalidEnvelope       = "The message content could not be validated. Reload and try again."
	msgGroupMembersImmutable = "Encrypted groups have a fixed membership and cannot add or remove members."
	msgVerificationLink      = "Could not build the verification link."
	msgNotFound              = "The message is no longer available."
	msgInvalidPageLink       = "This page link is invalid."
	msgGCPartial             = "The cleanup may have been partially applied. Refresh to check the result."
	msgMutationTimeout       = "The message service timed out. The change may have been applied; refresh to check."
	msgSendTimeout           = msgMutationTimeout + " Retrying the same message is safe because it is deduplicated."
	msgUnrecognized          = "The message action could not be completed."
	msgGroupOwnerRequired    = "A group must keep at least one owner."
	msgGroupMemberLimit      = "The group member limit would be exceeded."
	msgGroupPostForbidden    = "Only group owners can post in this group."
	msgNoRecipients          = "There are no recipients available for this message."
	msgThreadUnavailable     = "This thread or its root message is no longer available."
	msgE2EESetupRequired     = "Set up end-to-end encryption in Message settings before using encrypted conversations."
	msgE2EERecipientNotReady = "One or more recipients have not set up end-to-end encryption yet. No messages were sent."
	msgE2EEWrapsIncomplete   = "Encrypted conversation key setup is incomplete. Reload and finish encryption setup before sending."
	msgE2EELocked            = "No encryption key is available for this account on this device. Restore your encryption identity in Message settings."
	msgCryptoConflict        = "Your encryption identity or backup changed on another device or tab. Reload and verify before retrying."
	msgCryptoIdentityExists  = "An encryption identity is already registered for this account. Reload to verify it, restore from backup, or confirm an identity reset."
	msgCryptoBackupExists    = "An encryption backup already exists for this account. Restore with its recovery code or confirm an identity reset."
	msgCryptoBadInput        = "The encryption request could not be validated."
	msgContentBlocked        = "This message contains content blocked by the messaging moderation rules. Edit it and try again."
	msgMessagingBanned       = "Messaging is restricted for your account while the ban is active. You can still read messages and manage notification settings."
	msgInvalidLexicon        = "The blocked-word list is invalid. Check the entries and try again."
	msgLexiconConflict       = "The blocked-word list changed since it was loaded. Reload and review before saving."
	msgInvalidReason         = "Enter a moderation reason of 1–256 bytes with no control characters."
	msgInvalidDuration       = "Choose a valid messaging-ban duration."
	msgWarningNotActive      = "That warning is no longer active."
	msgUserNotBanned         = "That user does not have an active messaging ban."
	msgAudienceLimit         = "Too many open explicit audiences are waiting. Finish or clean up an existing broadcast, then try again."
)

func messageConfigured(s *Server) bool {
	return s.Message != nil && s.Message.ServiceURL != "" && s.Message.APIToken != ""
}

func rateLimitMessage(retryAfter *int) string {
	if retryAfter != nil {
		return "Too many requests. Try again in " + strconv.Itoa(*retryAfter) + " seconds."
	}
	return "Too many requests. Try again shortly."
}

func mutationTimeoutMessage(context string) string {
	if context == "send" {
		return msgSendTimeout
	}
	return msgMutationTimeout
}

// messageErrorText mirrors src/features/messages/errors.ts for server-side
// action states.
func messageErrorText(err error, context string) string {
	if err == nil {
		return ""
	}
	if me, ok := clients.IsMessageError(err); ok {
		if me.Source == "config" || me.Code == "not_configured" || me.Code == "message_not_configured" {
			return msgNotConfigured
		}
		code := me.Code
		if me.Source == "auth" {
			switch code {
			case "session_invalid", "session_expired":
				return msgSessionExpired
			case "auth_contract_error":
				return msgAuthContract
			case "rate_limited":
				return rateLimitMessage(me.RetryAfterSeconds)
			case "auth_unavailable":
				if context == "default" || context == "send" || context == "settings" {
					return msgAuthUnavailable
				}
				return msgUnavailableRetry
			case "name_required", "name_too_long", "no_fields_provided":
				return msgDisplayNameError
			case "not_found":
				return msgNotFound
			}
		}
		switch code {
		case "fanout_capacity_exhausted":
			return "The message service is at shared delivery capacity. Try again shortly."
		case "audience_limit":
			return msgAudienceLimit
		case "fanout_backlog_full":
			return "The message queue is busy. Try again shortly."
		case "content_blocked":
			return msgContentBlocked
		case "messaging_banned":
			return msgMessagingBanned
		case "invalid_lexicon":
			return msgInvalidLexicon
		case "lexicon_conflict":
			return msgLexiconConflict
		case "invalid_reason":
			return msgInvalidReason
		case "invalid_duration":
			return msgInvalidDuration
		case "warning_not_active":
			return msgWarningNotActive
		case "user_not_banned":
			return msgUserNotBanned
		case "rate_limited":
			return rateLimitMessage(me.RetryAfterSeconds)
		case "unauthorized":
			return msgAdminCredentials
		case "content_protection_mismatch":
			return msgProtectionMismatch
		case "content_protection_unsupported":
			return msgProtectionUnsupported
		case "group_members_immutable":
			return msgGroupMembersImmutable
		case "invalid_content_envelope", "invalid_envelope":
			return msgInvalidEnvelope
		case "group_label_taken":
			return "That group label is already in use."
		case "group_directory_forbidden":
			return "This group's member directory is hidden."
		case "group_owner_required":
			return msgGroupOwnerRequired
		case "group_member_limit":
			return msgGroupMemberLimit
		case "group_post_forbidden":
			return msgGroupPostForbidden
		case "recipient_not_member":
			return "All selected recipients must be current group members."
		case "recipient_limit":
			return "Too many recipients for this message."
		case "no_recipients":
			return msgNoRecipients
		case "thread_exists":
			return "This message already has a thread."
		case "thread_participant_limit":
			return "There are too many participants in this thread."
		case "fanout_not_retryable":
			return "This fan-out job cannot be retried."
		case "email_disabled":
			return "Email notifications are not configured for this deployment."
		case "invalid_verification":
			return msgInvalidVerification
		case "invalid_state":
			return msgInvalidState
		case "invalid_request", "invalid_json_body", "payload_too_large":
			return msgRequestRejected
		case "invalid_setting":
			return msgInvalidSetting
		case "idempotency_conflict":
			return msgIdempotencyConflict
		case "idempotency_expired":
			return msgIdempotencyExpired
		case "not_found":
			return msgNotFound
		case "invalid_cursor":
			return msgInvalidPageLink
		case "gc_partial":
			if context == "gc" {
				return msgGCPartial
			}
		case "timeout":
			return mutationTimeoutMessage(context)
		case "invalid_response", "network_error", "unavailable":
			return msgUnavailable
		}
		if me.Status == http.StatusTooManyRequests {
			return rateLimitMessage(me.RetryAfterSeconds)
		}
		if context == "admin" || context == "gc" {
			if me.Status == 401 || me.Status == 408 || me.Status == 403 {
				return msgAdminCredentials
			}
		}
		if me.Status == 401 || me.Status == 403 || code == "capability_required" || code == "invalid_capability" || code == "capability_scope" {
			if context == "admin" || context == "gc" {
				return msgAdminCredentials
			}
			if me.Status == 401 {
				return msgSessionExpired
			}
			return msgUnavailableRetry
		}
		if context == "gc" && (code == "gc_partial" || me.Status == 0) {
			return msgGCPartial
		}
		if me.TimedOut {
			return mutationTimeoutMessage(context)
		}
		if me.Status == 0 || me.Status >= 500 {
			return msgUnavailable
		}
	}
	var se *clients.ServiceError
	if errors.As(err, &se) {
		switch se.Source {
		case "auth":
			if se.Status == http.StatusTooManyRequests {
				return rateLimitMessage(nil)
			}
			if se.Status == 401 || se.Status == 403 {
				if context == "admin" || context == "gc" {
					return msgAdminCredentials
				}
				return msgSessionExpired
			}
			if se.Status == 0 || se.Status >= 500 {
				return msgUnavailableRetry
			}
		case "config":
			return msgNotConfigured
		}
		if se.TimedOut {
			return mutationTimeoutMessage(context)
		}
		if se.Status == 0 || se.Status >= 500 {
			return msgUnavailable
		}
	}
	if msg := err.Error(); strings.TrimSpace(msg) != "" {
		return msg
	}
	return msgUnrecognized
}

func writeActionSuccess(w http.ResponseWriter, data map[string]any) {
	if data == nil {
		data = map[string]any{}
	}
	data["success"] = true
	WriteSuccess(w, http.StatusOK, data)
}

// writeActionFailure returns an action-shaped failure in data. The outer
// envelope succeeds because the HTTP request was processed; callers map the
// inner success/error state just like the previous action return value.
func writeActionFailure(w http.ResponseWriter, err error, context string, extra map[string]any) {
	payload := map[string]any{
		"success": false,
		"error":   messageErrorText(err, context),
	}
	for k, v := range extra {
		payload[k] = v
	}
	WriteSuccess(w, http.StatusOK, payload)
}

func writeActionError(w http.ResponseWriter, message string, extra map[string]any) {
	payload := map[string]any{"success": false, "error": message}
	for k, v := range extra {
		payload[k] = v
	}
	WriteSuccess(w, http.StatusOK, payload)
}

func (s *Server) messageLimits(ctx context.Context) (messages.RuntimeLimits, error) {
	settings, err := s.Message.GetMessageSettings(ctx)
	if err != nil {
		return messages.RuntimeLimits{}, err
	}
	defs := map[string]clients.MessageSettingDefinition{}
	for _, d := range settings.Definitions {
		defs[d.Key] = d
	}
	keys := []string{"max_group_members", "max_group_recipients", "max_group_batch_recipients", "max_sync_recipients"}
	values := map[string]int{}
	for _, key := range keys {
		def, ok := defs[key]
		value, present := settings.Settings[key]
		if !ok || !present || value < 1 || value > 1_000_000 {
			return messages.RuntimeLimits{}, &messages.RuntimeLimitError{Message: "message setting " + key + " is unavailable or invalid"}
		}
		if value > def.Max || value < def.Min {
			return messages.RuntimeLimits{}, &messages.RuntimeLimitError{Message: "message setting " + key + " is out of range"}
		}
		values[key] = value
	}
	return messages.RuntimeLimits{
		MaxGroupMembers:         minInt(values["max_group_members"], messages.MaxGroupMembers),
		MaxGroupRecipients:      minInt(values["max_group_recipients"], messages.MaxRecipients),
		MaxGroupBatchRecipients: minInt(values["max_group_batch_recipients"], messages.GroupBatchMax),
		MaxSyncRecipients:       minInt(values["max_sync_recipients"], messages.GroupBatchMax),
	}, nil
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

type messageCatalogState struct {
	Catalog     messages.LabelCatalog
	Warnings    []string
	Readable    bool
	NonAdminCap int
}

func (s *Server) loadMessageCatalog(ctx context.Context) messageCatalogState {
	m, err := s.Store.SiteConfigMany(ctx, []string{messages.LabelsConfigKey, messages.GroupNonAdminCapKey})
	if err != nil {
		return messageCatalogState{
			Catalog:     messages.DefaultLabelCatalog(),
			Warnings:    []string{messages.StoredLabelCatalogFallbackWarning},
			Readable:    false,
			NonAdminCap: messages.GroupNonAdminCapDefault,
		}
	}
	raw, present := m[messages.LabelsConfigKey]
	state := messages.StoredLabelCatalogState(raw, present)
	capRaw, capPresent := m[messages.GroupNonAdminCapKey]
	return messageCatalogState{
		Catalog: state.Catalog, Warnings: state.Warnings, Readable: state.Readable,
		NonAdminCap: messages.GroupNonAdminCap(capRaw, capPresent),
	}
}

func messageCatalogPayload(state messageCatalogState) map[string]any {
	warnings := state.Warnings
	if warnings == nil {
		warnings = []string{}
	}
	return map[string]any{
		"catalog":  messages.LabelCatalogToMap(state.Catalog),
		"warnings": warnings,
		"readable": state.Readable,
	}
}

type resolvedRecipient struct {
	AuthSub     string
	Username    string
	DisplayName string
}

func usernameMatches(a, b string) bool {
	return strings.EqualFold(strings.TrimSpace(a), strings.TrimSpace(b))
}

func isMessageEligibleUser(user clients.IdentityUser, now int64) bool {
	if user.DeletedAt != nil {
		return false
	}
	return isUsableIdentity(user, now)
}

func (s *Server) resolveRecipientUsernames(ctx context.Context, rawUsernames []string, allowSelfSub string, requireEligible bool) ([]resolvedRecipient, []string) {
	now := time.Now().Unix()
	var order []string
	var rejected []string
	seen := map[string]bool{}
	for _, raw := range rawUsernames {
		normalized, ok := messages.NormalizeMessageUsername(raw)
		if !ok {
			rejected = append(rejected, raw)
			continue
		}
		key := strings.ToLower(normalized)
		if seen[key] {
			rejected = append(rejected, raw)
			continue
		}
		seen[key] = true
		order = append(order, normalized)
	}
	results := map[string]*resolvedRecipient{}
	for _, username := range order {
		lookupCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		user, err := s.Auth.FindUserByUsername(lookupCtx, username, false, 3*time.Second)
		cancel()
		if err != nil || user == nil {
			if !requireEligible && err == nil {
				delCtx, delCancel := context.WithTimeout(ctx, 3*time.Second)
				user, _ = s.Auth.FindUserByUsername(delCtx, username, true, 3*time.Second)
				delCancel()
			}
		}
		if user == nil || strings.TrimSpace(user.Username) == "" || !usernameMatches(user.Username, username) {
			continue
		}
		allowedSelf := allowSelfSub != "" && user.Sub == allowSelfSub
		if !allowedSelf && requireEligible && !isMessageEligibleUser(*user, now) {
			continue
		}
		display := strings.TrimSpace(user.Name)
		if display == "" {
			display = "App user"
		}
		copied := user
		results[username] = &resolvedRecipient{AuthSub: copied.Sub, Username: copied.Username, DisplayName: display}
	}
	var resolved []resolvedRecipient
	seenSubs := map[string]bool{}
	for _, username := range order {
		found := results[username]
		if found == nil || seenSubs[found.AuthSub] {
			rejected = append(rejected, username)
			continue
		}
		seenSubs[found.AuthSub] = true
		resolved = append(resolved, *found)
	}
	return resolved, rejected
}

func (s *Server) resolveUserLabels(ctx context.Context, subs []string, viewer *AppUser) map[string]any {
	labels := map[string]any{}
	unique := []string{}
	seen := map[string]bool{}
	for _, sub := range subs {
		if sub == "" || seen[sub] {
			continue
		}
		seen[sub] = true
		unique = append(unique, sub)
	}
	var others []string
	for _, sub := range unique {
		if viewer != nil && sub == viewer.Sub {
			labels[sub] = map[string]any{
				"label": "You", "admin": false, "canReply": true, "username": viewer.Username,
			}
			continue
		}
		others = append(others, sub)
	}
	liveNamed := []string{}
	now := time.Now().Unix()
	for _, sub := range others {
		lookupCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		user, err := s.Auth.GetUser(lookupCtx, sub)
		cancel()
		if err != nil {
			var se *clients.ServiceError
			if errors.As(err, &se) && se.Status == http.StatusNotFound {
				labels[sub] = map[string]any{"label": "Former user", "admin": false, "canReply": false}
			} else {
				labels[sub] = map[string]any{"label": "App user", "admin": false, "canReply": false}
			}
			continue
		}
		if user.DeletedAt != nil {
			labels[sub] = map[string]any{"label": "Former user", "admin": false, "canReply": false}
			continue
		}
		canReply := isMessageEligibleUser(user, now)
		display := strings.TrimSpace(user.Name)
		if display == "" {
			labels[sub] = map[string]any{"label": "App user", "admin": false, "canReply": canReply, "username": user.Username}
			continue
		}
		labels[sub] = map[string]any{"label": user.Name, "admin": false, "canReply": canReply, "username": user.Username}
		liveNamed = append(liveNamed, sub)
	}
	if len(liveNamed) > 0 {
		roles, _ := s.Store.UserRoles(ctx, liveNamed)
		for _, sub := range liveNamed {
			entry, _ := labels[sub].(map[string]any)
			if entry != nil {
				entry["admin"] = string(roles[sub]) == "admin"
			}
		}
	}
	return labels
}

type e2eeReadyRecipient struct {
	AuthSub             string
	IdentityFingerprint string
	PublicIdentityJSON  string
}

type e2eeReadiness struct {
	Ready           bool
	ReadyRecipients []e2eeReadyRecipient
	MissingAuthSubs []string
}

func (s *Server) e2eeRecipientReadiness(ctx context.Context, authSubs []string) e2eeReadiness {
	seen := map[string]bool{}
	unique := []string{}
	for _, sub := range authSubs {
		if sub != "" && !seen[sub] {
			seen[sub] = true
			unique = append(unique, sub)
		}
	}
	var ready []e2eeReadyRecipient
	var missing []string
	for _, sub := range unique {
		identity, _, ok, err := s.Store.CryptoReadiness(ctx, sub)
		if err != nil || identity == nil || !ok {
			missing = append(missing, sub)
			continue
		}
		ready = append(ready, e2eeReadyRecipient{
			AuthSub: sub, IdentityFingerprint: identity.Fingerprint, PublicIdentityJSON: identity.PublicIdentityJSON,
		})
	}
	return e2eeReadiness{Ready: len(unique) > 0 && len(missing) == 0, ReadyRecipients: ready, MissingAuthSubs: missing}
}

func (s *Server) viewerCryptoReady(ctx context.Context, sub string) bool {
	identity, _, ok, err := s.Store.CryptoReadiness(ctx, sub)
	return err == nil && identity != nil && ok
}

func senderDisplayName(user *AppUser) *string {
	if user == nil {
		return nil
	}
	candidate := user.Name
	if strings.TrimSpace(candidate) == "" {
		candidate = user.Username
	}
	if sanitized, ok := messages.SanitizeSenderDisplayName(candidate); ok {
		return &sanitized
	}
	return nil
}

func (s *Server) messageSourceApp() string {
	if s.Cfg.AuthClientID != "" {
		return s.Cfg.AuthClientID
	}
	return "app"
}

func (s *Server) composeServerEnvelope(protection string, payload map[string]any, groupID, rootMessageID string) (string, error) {
	validated, err := messages.ValidatePayload(payload)
	if err != nil {
		return "", err
	}
	if protection == "plaintext" {
		return messages.EncryptPlaintextEnvelope(validated)
	}
	route := messages.RouteContext{SourceApp: s.messageSourceApp(), GroupID: groupID, RootMessageID: rootMessageID}
	return messages.EncryptManagedEnvelopeWithKeyRing(s.Cfg.MessageContentKey, s.Cfg.MessageContentPreviousKeys, s.Cfg.MessageContentMaxKeys, validated, route)
}

type preparedEnvelope struct {
	Input clients.MessageEnvelopeInput
}

func (s *Server) reservePreparedMessage(ctx context.Context, authSub, routeName, idempotencyKey, protection, envelope string, notificationPath *string, hash messages.SendHashInput) (preparedEnvelope, string, error) {
	if !messages.IsValidEnvelopeForProtection(envelope, protection) {
		return preparedEnvelope{}, msgInvalidEnvelope, errors.New("invalid_envelope")
	}
	if notificationPath != nil {
		validated, err := messages.ValidateNotificationPath(*notificationPath)
		if err != nil {
			return preparedEnvelope{}, "The notification link is invalid.", err
		}
		notificationPath = &validated
	}
	hash.SourceApp = s.messageSourceApp()
	hash.ContentProtection = protection
	hash.ContentEnvelope = envelope
	hash.NotificationPath = notificationPath
	requestHash, err := messages.MessageSendRequestHash(hash)
	if err != nil {
		return preparedEnvelope{}, msgInvalidEnvelope, err
	}
	result, err := s.Store.ReservePreparedSend(ctx, store.ReservePreparedSendInput{
		AuthSub: authSub, Route: routeName, IdempotencyKey: idempotencyKey, RequestHash: requestHash,
		ContentProtection: protection, ContentEnvelope: envelope, NotificationPath: notificationPath,
	})
	if err != nil {
		if code := store.CryptoErrorCode(err); code != "" {
			return preparedEnvelope{}, msgRequestRejected, err
		}
		return preparedEnvelope{}, msgUnavailable, err
	}
	if result.Status == "conflict" {
		return preparedEnvelope{}, "This message request changed in another tab or device. Reload and try again.", &clients.MessageError{Source: "message", Code: "idempotency_conflict"}
	}
	if result.Status == "expired" {
		return preparedEnvelope{}, "This draft request expired. Regenerate the message and try again.", &clients.MessageError{Source: "message", Code: "idempotency_expired"}
	}
	prepared := result.Prepared
	input := clients.MessageEnvelopeInput{
		IdempotencyKey: prepared.IdempotencyKey, ContentProtection: prepared.ContentProtection,
		ContentEnvelope: prepared.ContentEnvelope, NotificationPath: prepared.NotificationPath,
	}
	return preparedEnvelope{Input: input}, "", nil
}

func (s *Server) listAllGroupMembers(ctx context.Context, token, scope, groupID string) ([]string, error) {
	members := []string{}
	var cursor *string
	for page := 0; page < 100; page++ {
		result, err := s.Message.ListGroupMembers(ctx, token, scope, groupID, clients.GroupMemberListOptions{Limit: 200, Cursor: cursor})
		if err != nil {
			return nil, err
		}
		for _, member := range result.Members {
			members = append(members, member.AuthSub)
		}
		if result.NextCursor == nil {
			return members, nil
		}
		cursor = result.NextCursor
	}
	return nil, &clients.MessageError{Source: "message", Status: 0, Code: "invalid_response"}
}

func (s *Server) getConversationForViewer(ctx context.Context, token string, user *AppUser, groupID string) (*clients.MessageGroup, string, *string, string, bool, error) {
	var memberGroup *clients.MessageGroup
	result, err := s.Message.GetGroup(ctx, token, "member", groupID)
	if err == nil {
		group := result.Group
		memberGroup = &group
	} else if me, ok := clients.IsMessageError(err); !ok || (me.Status != http.StatusNotFound && me.Status != http.StatusForbidden) {
		return nil, "", nil, "", false, err
	}
	if memberGroup != nil && memberGroup.Role != nil {
		role := *memberGroup.Role
		mode := messages.GroupAccessMode(user.Role, role)
		return memberGroup, mode, memberGroup.Role, "member", true, nil
	}
	if user.Role == "admin" {
		allResult, allErr := s.Message.GetGroup(ctx, token, "all", groupID)
		if allErr == nil {
			group := allResult.Group
			mode := messages.GroupAccessMode(user.Role, derefString(group.Role))
			return &group, mode, group.Role, "all", true, nil
		}
		if me, ok := clients.IsMessageError(allErr); !ok || (me.Status != http.StatusNotFound && me.Status != http.StatusForbidden) {
			return nil, "", nil, "", false, allErr
		}
	}
	return nil, "", nil, "", false, nil
}

func derefString(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

func wrapToClient(wrap *store.CryptoGroupWrap) any {
	if wrap == nil {
		return nil
	}
	return map[string]any{
		"groupId": wrap.GroupID, "recipientAuthSub": wrap.RecipientAuthSub, "suite": wrap.Suite,
		"recipientFingerprint": wrap.RecipientFingerprint, "ephemeralPublicKey": wrap.EphemeralPublicKey,
		"nonce": wrap.Nonce, "wrappedKey": wrap.WrappedKey, "createdByAuthSub": wrap.CreatedByAuthSub,
	}
}

type decodedContent struct {
	Kind       string         `json:"kind"`
	Payload    map[string]any `json:"payload,omitempty"`
	Protection string         `json:"protection"`
	State      string         `json:"state"`
}

func (s *Server) decodeMessageForServerView(m clients.Message) map[string]any {
	raw, err := json.Marshal(m)
	if err != nil {
		return map[string]any{}
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return map[string]any{}
	}
	if m.ContentEnvelope == nil {
		return out
	}
	if m.ContentProtection == "e2ee" {
		return out
	}
	route := messages.RouteContext{SourceApp: m.SourceApp}
	if m.GroupID != nil {
		route.GroupID = *m.GroupID
	}
	readable, err := messages.ReadServerReadableEnvelopeWithKeyRing(s.Cfg.MessageContentKey, s.Cfg.MessageContentPreviousKeys, s.Cfg.MessageContentMaxKeys, *m.ContentEnvelope, route)
	if err != nil || readable.Payload == nil {
		return out
	}
	if readable.Protection != m.ContentProtection {
		return out
	}
	out["decoded"] = messages.PayloadToMap(*readable.Payload)
	return out
}

func (s *Server) messageListItems(items []clients.MessageListItem) []map[string]any {
	rows := make([]map[string]any, 0, len(items))
	for _, item := range items {
		row := map[string]any{"message": s.decodeMessageForServerView(item.Message)}
		if item.Delivery != nil {
			row["delivery"] = item.Delivery
		}
		if item.Thread != nil {
			row["thread"] = item.Thread
		}
		rows = append(rows, row)
	}
	return rows
}

func groupDisplayName(group clients.MessageGroup, catalog messages.LabelCatalog) string {
	if strings.TrimSpace(group.DisplayName) != "" {
		return group.DisplayName
	}
	if config := messages.FindGroupLabelConfig(catalog, group.Label); config != nil {
		return config.DisplayName
	}
	return group.Label
}

func groupMap(group clients.MessageGroup, catalog messages.LabelCatalog) map[string]any {
	copied := group
	if strings.TrimSpace(copied.DisplayName) == "" {
		copied.DisplayName = groupDisplayName(group, catalog)
	}
	raw, _ := json.Marshal(copied)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return out
}

func messageQueryValues(r *http.Request, key string) ([]string, bool) {
	values, ok := r.URL.Query()[key]
	if !ok {
		return nil, false
	}
	return values, true
}

func parseQueryCursorStack(r *http.Request) ([]string, bool) {
	values, present := messageQueryValues(r, "cursor")
	stack, ok := messages.ParseCursorStack(values, present)
	if !ok {
		return nil, false
	}
	return stack, true
}

func messageCursorParam(r *http.Request) (*string, bool) {
	raw := r.URL.Query().Get("cursor")
	if raw == "" && !r.URL.Query().Has("cursor") {
		return nil, true
	}
	return messages.ParseOpaqueCursor(raw, r.URL.Query().Has("cursor"), 1024)
}

func messageJSONBody(r *http.Request, max int64) (map[string]any, bool) {
	raw, ok := readJSONAny(r, max)
	if !ok {
		return nil, false
	}
	return asJSONMap(raw)
}

func optionalStringValue(m map[string]any, key string) (string, bool, bool) {
	raw, present := m[key]
	if !present {
		return "", false, true
	}
	value, ok := raw.(string)
	if !ok {
		return "", false, false
	}
	return value, true, true
}

func requiredSingleField(m map[string]any, key string) (string, bool) {
	value, ok := m[key]
	if !ok {
		return "", false
	}
	str, ok := value.(string)
	return str, ok
}

func intFieldValue(m map[string]any, key string) (int, bool, bool) {
	raw, present := m[key]
	if !present {
		return 0, false, true
	}
	parsed, ok := parseIntegerValue(raw)
	if !ok || parsed < -1_000_000_000 || parsed > 1_000_000_000 {
		return 0, false, false
	}
	return int(parsed), true, true
}

func boolFieldValue(m map[string]any, key string) (bool, bool, bool) {
	raw, present := m[key]
	if !present {
		return false, false, true
	}
	value, ok := raw.(bool)
	if !ok {
		return false, false, false
	}
	return value, true, true
}

func serializeGroups(groups []clients.MessageGroup, catalog messages.LabelCatalog) []map[string]any {
	rows := make([]map[string]any, 0, len(groups))
	for _, group := range groups {
		rows = append(rows, groupMap(group, catalog))
	}
	return rows
}

func messageActionError(err error, context string) map[string]any {
	return map[string]any{"success": false, "error": messageErrorText(err, context)}
}

func messageInternalFailure(w http.ResponseWriter, err error, context string) {
	writeActionFailure(w, err, context, nil)
}

func pageCursor(r *http.Request) *string {
	raw := r.URL.Query().Get("cursor")
	if raw == "" {
		return nil
	}
	return &raw
}

func (s *Server) isSessionUserOK(w http.ResponseWriter, r *http.Request) (*AppUser, string, bool) {
	user, ok := s.requireUser(w, r)
	if !ok {
		return nil, "", false
	}
	token := SessionTokenFrom(r)
	if token == "" {
		WriteError(w, r, http.StatusUnauthorized, msgSessionExpired)
		return nil, "", false
	}
	return user, token, true
}
