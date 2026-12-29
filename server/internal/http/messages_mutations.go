package http

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

const (
	msgConvSubjectBodyError  = "Add a subject (1–200 UTF-8 bytes) and a message (1–16,384 UTF-8 bytes)."
	msgConvKeyError          = "The request was rejected. Check the values and try again."
	msgConvProtectionError   = "Choose an explicit content protection mode (E2EE, managed, or plaintext)."
	msgThreadCreateFailed    = "The thread could not be created."
	msgThreadReplyEncrypted  = "Encrypted thread reply needs an encrypted envelope."
	msgThreadInvalidEnvelope = "The encrypted message envelope is invalid."
	msgGroupMembersRequired  = "Conversation and usernames are required."
	msgGroupNameRequired     = "Conversation name is required."
	msgNoChanges             = "No changes were provided."
	msgOnlyOwnersSettings    = "Only conversation owners can change settings."
	msgOnlyMembersSend       = "Only conversation members can send messages."
	msgConversationDeleted   = "This conversation has been deleted."
	msgConversationRequired  = "Conversation is required."
	msgFanoutUnavailable     = "This fan-out job is not available."
)

var digitsPattern = regexp.MustCompile(`^\d+$`)

func writeMessageFailure(w http.ResponseWriter, err error, context string, extra map[string]any) {
	writeActionFailure(w, err, context, extra)
}

func writeMessageError(w http.ResponseWriter, message string, extra map[string]any) {
	writeActionError(w, message, extra)
}

func messageSendFailureExtra(err error) map[string]any {
	if me, ok := clients.IsMessageError(err); ok {
		if me.Code == "idempotency_conflict" || me.Code == "idempotency_expired" {
			return map[string]any{"regenerateKey": true}
		}
	}
	return nil
}

func mapString(m map[string]any, key string) (string, bool) {
	value, ok := m[key]
	if !ok {
		return "", false
	}
	s, ok := value.(string)
	return s, ok
}

func mapOptionalString(m map[string]any, key string) (string, bool, bool) {
	value, present := m[key]
	if !present {
		return "", false, true
	}
	s, ok := value.(string)
	if !ok {
		return "", false, false
	}
	return s, true, true
}

func mapOptionalInt(m map[string]any, key string) (int, bool, bool) {
	value, present := m[key]
	if !present {
		return 0, false, true
	}
	n, ok := parseIntegerValue(value)
	if !ok || n < -1_000_000_000 || n > 1_000_000_000 {
		return 0, false, false
	}
	return int(n), true, true
}

func mapBool(m map[string]any, key string) (bool, bool) {
	value, present := m[key]
	if !present {
		return false, false
	}
	b, ok := value.(bool)
	return b, ok
}

func (s *Server) mutationBody(w http.ResponseWriter, r *http.Request) (map[string]any, bool) {
	raw, ok := readJSONAny(r, 2<<20)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, msgRequestRejected)
		return nil, false
	}
	m, ok := asJSONMap(raw)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, msgRequestRejected)
		return nil, false
	}
	return m, true
}

func (s *Server) messageRuntimeState(ctx context.Context) (messages.RuntimeLimits, messageCatalogState, error) {
	limits, err := s.messageLimits(ctx)
	if err != nil {
		return messages.RuntimeLimits{}, messageCatalogState{}, err
	}
	return limits, s.loadMessageCatalog(ctx), nil
}

func groupGrant(role string, limits messages.RuntimeLimits, catalog messageCatalogState) clients.GroupManageGrant {
	return clients.GroupManageGrant{
		Scope:      "owned",
		MaxMembers: messages.GroupManageGrantSpec(role, limits, catalog.NonAdminCap),
	}
}

type conversationContent struct {
	Payload           messages.Payload
	ContentProtection string
	IdempotencyKey    string
	RawEnvelope       string
	HasEnvelope       bool
}

func parseConversationContent(m map[string]any) (conversationContent, string) {
	subject, ok := mapString(m, "subject")
	if !ok {
		return conversationContent{}, msgConvSubjectBodyError
	}
	body, ok := mapString(m, "body")
	if !ok {
		return conversationContent{}, msgConvSubjectBodyError
	}
	payload, err := messages.ValidatePayload(map[string]any{
		"kind": "demo_note", "subject": subject, "body": body,
	})
	if err != nil {
		if pe, ok := messages.AsProtocolError(err); ok && pe.Code == "payload_too_large" {
			return conversationContent{}, "Message content exceeds the 65,536-byte payload limit."
		}
		return conversationContent{}, msgConvSubjectBodyError
	}
	key, ok := mapString(m, "idempotencyKey")
	if !ok || !messages.IsVisibleIdempotencyKey(key) {
		return conversationContent{}, msgConvKeyError
	}
	protection, ok := mapString(m, "contentProtection")
	if !ok || !messages.IsContentProtection(protection) {
		return conversationContent{}, msgConvProtectionError
	}
	rawEnv, hasEnv, validEnv := mapOptionalString(m, "contentEnvelope")
	if !validEnv {
		return conversationContent{}, msgRequestRejected
	}
	return conversationContent{
		Payload: payload, ContentProtection: protection, IdempotencyKey: key,
		RawEnvelope: rawEnv, HasEnvelope: hasEnv,
	}, ""
}

func (s *Server) e2eeReadinessMessage(ctx context.Context, viewerSub string, roster []string) string {
	readiness := s.e2eeRecipientReadiness(ctx, roster)
	if readiness.Ready {
		return ""
	}
	if s.viewerCryptoReady(ctx, viewerSub) && len(readiness.MissingAuthSubs) > 0 {
		return msgE2EERecipientNotReady
	}
	return msgE2EESetupRequired
}

func (s *Server) resolveUsernames(ctx context.Context, raw string, allowSelfSub string, requireEligible bool, maxCount int, allowEmpty bool) ([]string, string) {
	usernames := messages.ParseUsernameList(raw)
	if len(usernames) == 0 {
		if allowEmpty {
			return []string{}, ""
		}
		return nil, "Enter at least one username."
	}
	if maxCount > 0 && len(usernames) > maxCount {
		return nil, "Too many usernames for one batch."
	}
	resolved, rejected := s.resolveRecipientUsernames(ctx, usernames, allowSelfSub, requireEligible)
	if len(rejected) > 0 {
		return nil, "Some usernames are not available."
	}
	subs := make([]string, 0, len(resolved))
	for _, item := range resolved {
		subs = append(subs, item.AuthSub)
	}
	return subs, ""
}

func (s *Server) handleMessageCreateConversation(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	label, labelOK := mapString(body, "label")
	displayName, displayNameOK := mapString(body, "displayName")
	protection, protectionOK := mapString(body, "contentProtection")
	if !labelOK || !displayNameOK || !protectionOK {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	clientKey, hasClientKey, validClientKey := mapOptionalString(body, "clientKey")
	if !validClientKey || (hasClientKey && !messages.IsVisibleIdempotencyKey(clientKey)) {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	rawInitial, hasInitial, validInitial := mapOptionalString(body, "initialMembers")
	if !validInitial {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	if !hasInitial {
		rawInitial = ""
	}
	rawLimit, hasLimit, validLimit := mapOptionalInt(body, "memberLimit")
	if !validLimit {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	ctx := r.Context()
	limits, catalog, err := s.messageRuntimeState(ctx)
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	config := messages.FindGroupLabelConfig(catalog.Catalog, label)
	if config == nil {
		writeMessageError(w, "Choose a configured conversation label.", nil)
		return
	}
	initialMembers, resolveErr := s.resolveUsernames(ctx, rawInitial, "", true, limits.MaxGroupBatchRecipients, true)
	if resolveErr != "" {
		writeMessageError(w, resolveErr, nil)
		return
	}
	memberLimit := 0
	if hasLimit {
		memberLimit = rawLimit
	} else if config.MemberLimit != nil {
		memberLimit = *config.MemberLimit
	} else {
		memberLimit = messages.GroupMemberLimitCap(user.Role, limits, catalog.NonAdminCap)
	}
	validated, validationErr := messages.ValidateGroupCreate(messages.GroupCreateInput{
		Role: user.Role, Label: label, DisplayName: displayName, ContentProtection: protection,
		PostPolicy: config.PostPolicy, MemberVisibility: config.MemberVisibility,
		MemberLimit: memberLimit, InitialMembers: initialMembers, ViewerSub: user.Sub,
		Limits: limits, Catalog: catalog.Catalog, NonAdminCap: catalog.NonAdminCap,
	})
	if validationErr != "" {
		writeMessageError(w, validationErr, nil)
		return
	}
	if validated.ContentProtection == "e2ee" {
		roster := append([]string{user.Sub}, validated.InitialMembers...)
		if readinessErr := s.e2eeReadinessMessage(ctx, user.Sub, roster); readinessErr != "" {
			writeMessageError(w, readinessErr, nil)
			return
		}
	}
	input := clients.GroupCreateInput{
		Label: validated.Label, DisplayName: validated.DisplayName,
		ContentProtection: validated.ContentProtection, PostPolicy: validated.PostPolicy,
		MemberVisibility: validated.MemberVisibility, MemberLimit: validated.MemberLimit,
		InitialMembers: validated.InitialMembers,
	}
	if hasClientKey {
		key := clientKey
		input.ClientKey = &key
	}
	result, err := s.Message.CreateGroup(ctx, token, groupGrant(user.Role, limits, catalog), input)
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	redirectTo := "/messages/" + result.Group.ID
	if validated.ContentProtection == "e2ee" {
		redirectTo += "?setup=1"
	}
	writeActionSuccess(w, map[string]any{"groupId": result.Group.ID, "redirectTo": redirectTo, "message": "Conversation created."})
}

func (s *Server) handleMessageUpdateConversation(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	groupId := r.PathValue("id")
	if groupId == "" {
		writeMessageError(w, msgConversationRequired, nil)
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	limits, catalog, err := s.messageRuntimeState(ctx)
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	currentResult, err := s.Message.GetGroup(ctx, token, "member", groupId)
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	current := currentResult.Group
	if derefString(current.Role) != "owner" {
		writeMessageError(w, msgOnlyOwnersSettings, nil)
		return
	}
	patch := clients.GroupPatchInput{}
	if rawName, present, valid := mapOptionalString(body, "displayName"); !valid {
		writeMessageError(w, msgRequestRejected, nil)
		return
	} else if present {
		if messages.IsReservedGroupLabel(current.Label) {
			total := 2
			if current.MemberCount != nil {
				total = *current.MemberCount
			}
			ownerName := ""
			if dn := senderDisplayName(user); dn != nil {
				ownerName = *dn
			}
			if messages.TrimASCIISpaces(rawName) == "" {
				value := messages.DefaultDirectGroupDisplayName(total, ownerName)
				patch.DisplayName = &value
			} else {
				value, errText := messages.ValidateGroupDisplayName(rawName)
				if errText != "" {
					writeMessageError(w, errText, nil)
					return
				}
				patch.DisplayName = &value
			}
		} else {
			value, errText := messages.ValidateGroupDisplayName(rawName)
			if errText != "" {
				if messages.TrimASCIISpaces(rawName) == "" {
					writeMessageError(w, msgGroupNameRequired, nil)
				} else {
					writeMessageError(w, errText, nil)
				}
				return
			}
			patch.DisplayName = &value
		}
	}
	if rawPolicy, present, valid := mapOptionalString(body, "postPolicy"); !valid {
		writeMessageError(w, msgRequestRejected, nil)
		return
	} else if present && rawPolicy != "" {
		if rawPolicy != "members" && rawPolicy != "owners" {
			writeMessageError(w, "Posting policy must be members or owners.", nil)
			return
		}
		config := messages.FindGroupLabelConfig(catalog.Catalog, current.Label)
		if config != nil && rawPolicy != config.PostPolicy {
			writeMessageError(w, "Posting policy must match the configured label.", nil)
			return
		}
		value := rawPolicy
		patch.PostPolicy = &value
	}
	if rawLimit, present, valid := mapOptionalString(body, "memberLimit"); !valid {
		writeMessageError(w, msgRequestRejected, nil)
		return
	} else if present && strings.TrimSpace(rawLimit) != "" {
		trimmed := strings.TrimSpace(rawLimit)
		if !digitsPattern.MatchString(trimmed) {
			writeMessageError(w, "Member limit must be an integer.", nil)
			return
		}
		parsed, parseErr := strconv.Atoi(trimmed)
		capValue := messages.GroupMemberLimitCap(user.Role, limits, catalog.NonAdminCap)
		if parseErr != nil || parsed < 1 || parsed > 1_000_000 || parsed > capValue {
			writeMessageError(w, "Member limit must be between 1 and "+strconv.Itoa(capValue)+".", nil)
			return
		}
		patch.MemberLimit = &parsed
	} else if present {
		// Frontend may send memberLimit as a number; accept it as well.
		if rawNumber, hasNumber := body["memberLimit"]; hasNumber {
			if parsedI, parseOK := parseIntegerValue(rawNumber); parseOK {
				capValue := messages.GroupMemberLimitCap(user.Role, limits, catalog.NonAdminCap)
				if parsedI < 1 || parsedI > 1_000_000 || parsedI > int64(capValue) {
					writeMessageError(w, "Member limit must be between 1 and "+strconv.Itoa(capValue)+".", nil)
					return
				}
				v := int(parsedI)
				patch.MemberLimit = &v
			} else {
				writeMessageError(w, "Member limit must be an integer.", nil)
				return
			}
		} else {
			writeMessageError(w, "Member limit must be an integer.", nil)
			return
		}
	}
	// Accept numeric memberLimit directly when frontend sends JSON numbers.
	if rawNumber, present := body["memberLimit"]; present {
		if _, isStr := rawNumber.(string); !isStr {
			parsedI, parseOK := parseIntegerValue(rawNumber)
			capValue := messages.GroupMemberLimitCap(user.Role, limits, catalog.NonAdminCap)
			if !parseOK || parsedI < 1 || parsedI > 1_000_000 || parsedI > int64(capValue) {
				writeMessageError(w, "Member limit must be an integer.", nil)
				return
			}
			v := int(parsedI)
			patch.MemberLimit = &v
		}
	}
	if patch.DisplayName == nil && patch.PostPolicy == nil && patch.MemberLimit == nil {
		writeMessageError(w, msgNoChanges, nil)
		return
	}
	if _, err := s.Message.PatchGroup(ctx, token, groupGrant(user.Role, limits, catalog), groupId, patch); err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	writeActionSuccess(w, map[string]any{"message": "Conversation settings updated."})
}

func (s *Server) handleMessageDeleteConversation(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	groupId := r.PathValue("id")
	ctx := r.Context()
	limits, catalog, err := s.messageRuntimeState(ctx)
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	if _, err := s.Message.DeleteGroup(ctx, token, groupGrant(user.Role, limits, catalog), groupId); err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	writeActionSuccess(w, map[string]any{"redirectTo": "/messages", "message": "Conversation deleted."})
}

func (s *Server) handleMessageAddMembers(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	groupId := r.PathValue("id")
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	raw, rawOK := mapString(body, "usernames")
	if groupId == "" || !rawOK {
		writeMessageError(w, msgGroupMembersRequired, nil)
		return
	}
	ctx := r.Context()
	limits, catalog, err := s.messageRuntimeState(ctx)
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	groupResult, err := s.Message.GetGroup(ctx, token, "member", groupId)
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	if groupResult.Group.ContentProtection == "e2ee" {
		writeMessageError(w, msgGroupMembersImmutable, nil)
		return
	}
	subs, resolveErr := s.resolveUsernames(ctx, raw, "", true, limits.MaxGroupBatchRecipients, false)
	if resolveErr != "" {
		writeMessageError(w, resolveErr, nil)
		return
	}
	result, err := s.Message.BatchGroupMembers(ctx, token, groupGrant(user.Role, limits, catalog), groupId,
		clients.MembershipBatchInput{Add: subs})
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	writeActionSuccess(w, map[string]any{
		"message": "Added " + strconv.Itoa(result.Added) + "; unchanged " + strconv.Itoa(result.Unchanged) +
			". Member count " + strconv.Itoa(result.MemberCount) + ".",
	})
}

func (s *Server) handleMessageRemoveMembers(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	groupId := r.PathValue("id")
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	raw, rawOK := mapString(body, "usernames")
	if groupId == "" || !rawOK || len(messages.ParseUsernameList(raw)) == 0 {
		writeMessageError(w, msgGroupMembersRequired, nil)
		return
	}
	ctx := r.Context()
	limits, catalog, err := s.messageRuntimeState(ctx)
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	groupResult, err := s.Message.GetGroup(ctx, token, "member", groupId)
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	if groupResult.Group.ContentProtection == "e2ee" {
		writeMessageError(w, msgGroupMembersImmutable, nil)
		return
	}
	resolved, rejected := s.resolveRecipientUsernames(ctx, messages.ParseUsernameList(raw), user.Sub, false)
	if len(rejected) > 0 {
		writeMessageError(w, "Some usernames are not available.", nil)
		return
	}
	remove := make([]string, 0, len(resolved))
	for _, item := range resolved {
		if item.AuthSub == user.Sub {
			writeMessageError(w, "Some usernames are not available.", nil)
			return
		}
		remove = append(remove, item.AuthSub)
	}
	result, err := s.Message.BatchGroupMembers(ctx, token, groupGrant(user.Role, limits, catalog), groupId,
		clients.MembershipBatchInput{Remove: remove})
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	writeActionSuccess(w, map[string]any{
		"message": "Removed " + strconv.Itoa(result.Removed) + "; unchanged " + strconv.Itoa(result.Unchanged) +
			". Member count " + strconv.Itoa(result.MemberCount) + ".",
	})
}

func (s *Server) handleMessageSetMemberRole(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	groupId := r.PathValue("id")
	targetSub := r.PathValue("sub")
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	role, roleOK := mapString(body, "role")
	if groupId == "" || targetSub == "" || !roleOK || (role != "owner" && role != "member") {
		writeMessageError(w, "Conversation, username, and role are required.", nil)
		return
	}
	ctx := r.Context()
	limits, catalog, err := s.messageRuntimeState(ctx)
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	inputSub := targetSub
	if !messages.IsVisibleRef(inputSub) {
		writeMessageError(w, "That username is not available.", nil)
		return
	}
	// The frontend passes a resolved auth subject in the path. Accept plain
	// usernames as a fallback for parity with the legacy action.
	if !strings.HasPrefix(inputSub, "auth|") && !strings.HasPrefix(inputSub, "sub_") {
		if resolved, rejected := s.resolveRecipientUsernames(ctx, []string{inputSub}, user.Sub, false); len(rejected) == 0 && len(resolved) == 1 {
			// Only remap when lookup succeeds; otherwise use the path verbatim.
			if resolved[0].AuthSub != inputSub {
				inputSub = resolved[0].AuthSub
			}
		}
	}
	if _, err := s.Message.UpdateGroupMemberRole(ctx, token, groupGrant(user.Role, limits, catalog), groupId, inputSub, role); err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	writeActionSuccess(w, map[string]any{"message": "Member role updated."})
}

func (s *Server) handleMessageSendConversation(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	groupId := r.PathValue("id")
	if groupId == "" {
		writeMessageError(w, msgConversationRequired, nil)
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	parsed, parseErr := parseConversationContent(body)
	if parseErr != "" {
		writeMessageError(w, parseErr, nil)
		return
	}
	ctx := r.Context()
	limits, err := s.messageLimits(ctx)
	if err != nil {
		writeMessageFailure(w, err, "send", nil)
		return
	}
	groupResult, err := s.Message.GetGroup(ctx, token, "member", groupId)
	if err != nil {
		writeMessageFailure(w, err, "send", nil)
		return
	}
	group := groupResult.Group
	if group.DeletedAt != nil {
		writeMessageError(w, msgConversationDeleted, nil)
		return
	}
	if group.Role == nil {
		writeMessageError(w, msgOnlyMembersSend, nil)
		return
	}
	if !messages.CanPostInGroup(*group.Role, group.PostPolicy) {
		writeMessageError(w, "Only conversation owners can post in this conversation.", nil)
		return
	}
	if parsed.ContentProtection != group.ContentProtection {
		writeMessageError(w, msgProtectionMismatch, nil)
		return
	}
	protection := group.ContentProtection
	var envelope string
	var moderationText *string
	if protection == "e2ee" {
		if !parsed.HasEnvelope || parsed.RawEnvelope == "" {
			writeMessageError(w, msgE2EELocked, nil)
			return
		}
		if !messages.IsValidEnvelopeForProtection(parsed.RawEnvelope, "e2ee") {
			writeMessageError(w, "The encrypted message envelope is invalid.", nil)
			return
		}
		envelope = parsed.RawEnvelope
		roster, rosterErr := s.listAllGroupMembers(ctx, token, "member", groupId)
		if rosterErr != nil {
			writeMessageFailure(w, rosterErr, "send", nil)
			return
		}
		coverage, covErr := s.Store.CryptoGroupWrapCoverage(ctx, groupId, roster)
		if covErr != nil || !coverage.Complete {
			writeMessageError(w, msgE2EEWrapsIncomplete, nil)
			return
		}
	} else {
		if parsed.HasEnvelope {
			writeMessageError(w, msgRequestRejected, nil)
			return
		}
		composed, composeErr := s.composeServerEnvelope(protection, map[string]any{
			"kind": parsed.Payload.Kind, "subject": parsed.Payload.Subject, "body": parsed.Payload.Body,
		}, groupId, "")
		if composeErr != nil {
			writeMessageFailure(w, composeErr, "send", nil)
			return
		}
		envelope = composed
		text := messages.ModerationTextForPayload(parsed.Payload)
		moderationText = &text
	}
	notificationPath, err := messages.ConversationNotificationPath(groupId)
	if err != nil {
		writeMessageError(w, "The notification link is invalid.", nil)
		return
	}
	groupIDCopy := groupId
	prepared, prepareMsg, err := s.reservePreparedMessage(ctx, user.Sub, "message.group.send", parsed.IdempotencyKey,
		protection, envelope, &notificationPath, messages.SendHashInput{GroupID: &groupIDCopy})
	if err != nil {
		extra := messageSendFailureExtra(err)
		if extra != nil {
			writeMessageError(w, prepareMsg, extra)
		} else {
			writeMessageFailure(w, err, "send", nil)
		}
		return
	}
	budget := messages.GroupSendBudget(limits)
	input := prepared.Input
	input.ModerationText = moderationText
	input.NotificationPath = &notificationPath
	input.SenderDisplayName = senderDisplayName(user)
	if _, err := s.Message.SendGroupMessage(ctx, token, budget, groupId, input); err != nil {
		extra := messageSendFailureExtra(err)
		writeMessageFailure(w, err, "send", extra)
		return
	}
	writeActionSuccess(w, map[string]any{"message": "Message sent."})
}

func (s *Server) handleMessageSendDirect(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	recipientsRaw, ok := mapString(body, "recipients")
	if !ok || len(messages.ParseUsernameList(recipientsRaw)) == 0 {
		writeMessageError(w, "Enter at least one recipient.", nil)
		return
	}
	parsed, parseErr := parseConversationContent(body)
	if parseErr != "" {
		writeMessageError(w, parseErr, nil)
		return
	}
	displayName, hasDisplayName, validDisplayName := mapOptionalString(body, "displayName")
	if !validDisplayName {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	clientKey, hasClientKey, validClientKey := mapOptionalString(body, "clientKey")
	if !validClientKey {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	if !hasClientKey || clientKey == "" {
		clientKey = randomUUIDString()
	} else if !messages.IsVisibleIdempotencyKey(clientKey) {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	ctx := r.Context()
	limits, catalog, err := s.messageRuntimeState(ctx)
	if err != nil {
		writeMessageFailure(w, err, "send", nil)
		return
	}
	resolved, rejected := s.resolveRecipientUsernames(ctx, messages.ParseUsernameList(recipientsRaw), "", true)
	if len(rejected) > 0 || len(resolved) == 0 {
		writeMessageError(w, "Some recipients are not available.", nil)
		return
	}
	recipientSubs := make([]string, 0, len(resolved))
	for _, item := range resolved {
		recipientSubs = append(recipientSubs, item.AuthSub)
	}
	var displayPtr *string
	if hasDisplayName {
		displayPtr = &displayName
	}
	ownerName := ""
	if dn := senderDisplayName(user); dn != nil {
		ownerName = *dn
	}
	validated, validationErr := messages.ValidateDirectGroupCreate(messages.DirectCreateInput{
		Recipients: recipientSubs, DisplayName: displayPtr, ContentProtection: parsed.ContentProtection,
		ViewerSub: user.Sub, OwnerDisplayName: ownerName, Role: user.Role,
		Limits: limits, NonAdminCap: catalog.NonAdminCap,
	})
	if validationErr != "" {
		writeMessageError(w, validationErr, nil)
		return
	}
	protection := validated.ContentProtection
	if protection == "e2ee" {
		roster := append([]string{user.Sub}, validated.InitialMembers...)
		if readinessErr := s.e2eeReadinessMessage(ctx, user.Sub, roster); readinessErr != "" {
			writeMessageError(w, readinessErr, nil)
			return
		}
	}
	budget := messages.GroupSendBudget(limits)
	keyCopy := clientKey
	groupResult, err := s.Message.CreateDirectGroup(ctx, token, budget, clients.DirectGroupCreateInput{
		Recipients: validated.InitialMembers, DisplayName: validated.DisplayName,
		ContentProtection: protection, ClientKey: &keyCopy,
	})
	if err != nil {
		writeMessageFailure(w, err, "send", messageSendFailureExtra(err))
		return
	}
	groupId := groupResult.Group.ID
	if protection == "e2ee" {
		writeActionSuccess(w, map[string]any{
			"groupId": groupId, "redirectTo": "/messages/" + groupId + "?setup=1",
		})
		return
	}
	composed, composeErr := s.composeServerEnvelope(protection, map[string]any{
		"kind": parsed.Payload.Kind, "subject": parsed.Payload.Subject, "body": parsed.Payload.Body,
	}, groupId, "")
	if composeErr != nil {
		writeMessageFailure(w, composeErr, "send", nil)
		return
	}
	notificationPath, err := messages.ConversationNotificationPath(groupId)
	if err != nil {
		writeMessageError(w, "The notification link is invalid.", nil)
		return
	}
	groupIDCopy := groupId
	prepared, prepareMsg, err := s.reservePreparedMessage(ctx, user.Sub, "message.direct.create", parsed.IdempotencyKey,
		protection, composed, &notificationPath, messages.SendHashInput{GroupID: &groupIDCopy})
	if err != nil {
		if extra := messageSendFailureExtra(err); extra != nil {
			writeMessageError(w, prepareMsg, extra)
		} else {
			writeMessageFailure(w, err, "send", nil)
		}
		return
	}
	input := prepared.Input
	text := messages.ModerationTextForPayload(parsed.Payload)
	input.ModerationText = &text
	input.NotificationPath = &notificationPath
	input.SenderDisplayName = senderDisplayName(user)
	if _, err := s.Message.SendGroupMessage(ctx, token, budget, groupId, input); err != nil {
		writeMessageFailure(w, err, "send", messageSendFailureExtra(err))
		return
	}
	writeActionSuccess(w, map[string]any{
		"groupId": groupId, "redirectTo": "/messages/" + groupId, "message": "Message sent.",
	})
}

func (s *Server) handleMessageInboxPatch(w http.ResponseWriter, r *http.Request) {
	_, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	if !messages.IsUUID(id) {
		writeMessageError(w, msgNotFound, nil)
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	state, stateOK := mapString(body, "state")
	if !stateOK || (state != "read" && state != "unread" && state != "archived") {
		writeMessageError(w, msgInvalidState, nil)
		return
	}
	if _, err := s.Message.UpdateInboxState(r.Context(), token, id, state); err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	writeActionSuccess(w, map[string]any{})
}

func (s *Server) handleMessageInboxDelete(w http.ResponseWriter, r *http.Request) {
	_, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	if !messages.IsUUID(id) {
		writeMessageError(w, msgNotFound, nil)
		return
	}
	if _, err := s.Message.DeleteInboxItem(r.Context(), token, id); err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	writeActionSuccess(w, map[string]any{"redirectTo": "/messages/inbox"})
}

func (s *Server) handleMessageDismissWarning(w http.ResponseWriter, r *http.Request) {
	_, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	warningID := r.PathValue("id")
	if warningID == "" || len(warningID) > 128 {
		writeMessageError(w, msgWarningNotActive, nil)
		return
	}
	if _, err := s.Message.AcknowledgeModerationWarning(r.Context(), token, warningID); err != nil {
		if me, ok := clients.IsMessageError(err); ok && me.Code == "not_found" {
			writeMessageError(w, msgWarningNotActive, nil)
			return
		}
		writeMessageFailure(w, err, "default", nil)
		return
	}
	writeActionSuccess(w, map[string]any{})
}

func (s *Server) handleMessageRetryFanout(w http.ResponseWriter, r *http.Request) {
	_, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	messageID := r.PathValue("id")
	if messageID == "" || len(messageID) > 128 || !messages.IsPrintableNoSpace(messageID) {
		writeMessageError(w, msgFanoutUnavailable, nil)
		return
	}
	result, err := s.Message.RetryOutboxFanout(r.Context(), token, messageID)
	if err != nil {
		writeMessageFailure(w, err, "default", nil)
		return
	}
	writeActionSuccess(w, map[string]any{
		"message": "Retry queued; job state is " + result.Job.State + ".",
	})
}

func (s *Server) handleMessageSubmitWraps(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	groupId := r.PathValue("id")
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	rawWraps, hasWraps := body["wraps"]
	wrapsList, listOK := rawWraps.([]any)
	if groupId == "" || !hasWraps || !listOK {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	ctx := r.Context()
	groupResult, err := s.Message.GetGroup(ctx, token, "member", groupId)
	if err != nil {
		writeMessageError(w, "Encryption key setup could not be saved right now.", nil)
		return
	}
	group := groupResult.Group
	if group.ContentProtection != "e2ee" {
		writeMessageError(w, msgProtectionUnsupported, nil)
		return
	}
	if derefString(group.Role) != "owner" {
		writeMessageError(w, "Only a conversation owner can finish initial encryption setup.", nil)
		return
	}
	roster, err := s.listAllGroupMembers(ctx, token, "member", groupId)
	if err != nil {
		writeMessageError(w, "Encryption key setup could not be saved right now.", nil)
		return
	}
	if readiness := s.e2eeRecipientReadiness(ctx, roster); !readiness.Ready {
		writeMessageError(w, msgE2EERecipientNotReady, nil)
		return
	}
	validated := make([]messages.WrapFields, 0, len(wrapsList))
	for _, raw := range wrapsList {
		fields, wrapErr := messages.ValidateWrapFields(raw)
		if wrapErr != nil {
			writeMessageError(w, wrapErr.Error(), nil)
			return
		}
		validated = append(validated, fields)
	}
	result, err := s.Store.WriteInitialCryptoGroupWraps(ctx, groupId, user.Sub, user.Sub, roster, validated, time.Now().Unix())
	if err != nil {
		writeMessageError(w, storeCryptoErrorMessage(err), nil)
		return
	}
	writeActionSuccess(w, map[string]any{"ok": true, "inserted": result.Inserted, "unchanged": result.Unchanged})
}

func (s *Server) handleMessageSubmitWrapRepairs(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	groupId := r.PathValue("id")
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	rawWraps, hasWraps := body["wraps"]
	wrapsList, listOK := rawWraps.([]any)
	if groupId == "" || !hasWraps || !listOK {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	ctx := r.Context()
	groupResult, err := s.Message.GetGroup(ctx, token, "member", groupId)
	if err != nil {
		writeMessageError(w, "Encryption key repair could not be saved right now.", nil)
		return
	}
	group := groupResult.Group
	if group.ContentProtection != "e2ee" {
		writeMessageError(w, msgProtectionUnsupported, nil)
		return
	}
	if group.Role == nil {
		writeMessageError(w, "Active membership is required.", nil)
		return
	}
	roster, err := s.listAllGroupMembers(ctx, token, "member", groupId)
	if err != nil {
		writeMessageError(w, "Encryption key repair could not be saved right now.", nil)
		return
	}
	created, unchanged := 0, 0
	for _, raw := range wrapsList {
		wrap, wrapErr := messages.ValidateWrapFields(raw)
		if wrapErr != nil {
			writeMessageError(w, wrapErr.Error(), nil)
			return
		}
		result, repairErr := s.Store.CreateCryptoGroupWrapRepair(ctx, groupId, user.Sub, wrap.RecipientAuthSub, wrap,
			roster, group.Role != nil, group.CreatedAt, time.Now().Unix())
		if repairErr != nil {
			writeMessageError(w, storeCryptoErrorMessage(repairErr), nil)
			return
		}
		if result.Status == "created" {
			created++
		} else {
			unchanged++
		}
	}
	writeActionSuccess(w, map[string]any{"ok": true, "created": created, "unchanged": unchanged})
}

func storeCryptoErrorMessage(err error) string {
	if err == nil {
		return msgCryptoBadInput
	}
	if msg := err.Error(); strings.TrimSpace(msg) != "" {
		return msg
	}
	return msgCryptoBadInput
}

func (s *Server) handleMessageCreateThread(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	rootMessageID, rootOK := mapString(body, "rootMessageId")
	surface, surfaceOK := mapString(body, "surface")
	reference, refOK := mapString(body, "reference")
	if !rootOK || rootMessageID == "" || !refOK || reference == "" ||
		!surfaceOK || (surface != "conversation" && surface != "inbox" && surface != "outbox") {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	catalog := s.loadMessageCatalog(r.Context())
	label, hasLabel, validLabel := mapOptionalString(body, "label")
	var threadLabel *string
	if !validLabel {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	if hasLabel && strings.TrimSpace(label) != "" {
		candidate := strings.TrimSpace(label)
		found := false
		for _, config := range catalog.Catalog.Threads {
			if config.Label == candidate {
				found = true
				break
			}
		}
		if !found {
			writeMessageError(w, "Choose a configured thread label.", nil)
			return
		}
		threadLabel = &candidate
	}
	replyTo, hasReplyTo, validReplyTo := mapOptionalString(body, "replyToMessageId")
	if !validReplyTo {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	var replyToID *string
	if hasReplyTo && strings.TrimSpace(replyTo) != "" {
		trimmed := strings.TrimSpace(replyTo)
		replyToID = &trimmed
	}
	parsed, parseErr := parseConversationContent(body)
	if parseErr != "" {
		writeMessageError(w, parseErr, nil)
		return
	}
	ctx := r.Context()
	limits, err := s.messageLimits(ctx)
	if err != nil {
		writeMessageFailure(w, err, "send", nil)
		return
	}
	var rootMessage clients.Message
	var groupID *string
	var effectiveProtection string
	var groupRole *string
	threadExistsState := func(threadID *string) {
		extra := map[string]any{"error": "This message already has a thread."}
		if threadID != nil {
			extra["threadId"] = *threadID
		}
		writeActionError(w, "This message already has a thread.", map[string]any{"threadId": derefString(threadID)})
		_ = extra
	}
	_ = groupRole
	lookupGroup := func(id string) (*clients.MessageGroup, error) {
		result, err := s.Message.GetGroup(ctx, token, "member", id)
		if err != nil {
			return nil, err
		}
		group := result.Group
		if group.DeletedAt != nil {
			return nil, errors.New(msgThreadUnavailable)
		}
		if group.Role == nil || !messages.CanPostInGroup(*group.Role, group.PostPolicy) {
			return nil, errors.New("You cannot post in this conversation.")
		}
		return &group, nil
	}
	switch surface {
	case "conversation":
		groupID = &reference
		group, err := lookupGroup(reference)
		if err != nil {
			if err.Error() == msgThreadUnavailable {
				writeMessageError(w, msgThreadUnavailable, nil)
			} else if _, isMessage := clients.IsMessageError(err); isMessage {
				writeMessageFailure(w, err, "send", nil)
			} else {
				writeMessageError(w, err.Error(), nil)
			}
			return
		}
		item, itemErr := s.findGroupRootItem(ctx, token, "member", reference, rootMessageID)
		if itemErr != nil {
			writeMessageFailure(w, itemErr, "send", nil)
			return
		}
		if item == nil {
			writeMessageError(w, msgThreadUnavailable, nil)
			return
		}
		if item.Thread != nil && item.Thread.ID != "" {
			threadExistsState(&item.Thread.ID)
			return
		}
		if item.Message.ThreadID != nil {
			writeMessageError(w, msgThreadUnavailable, nil)
			return
		}
		rootMessage = item.Message
		effectiveProtection = group.ContentProtection
	case "inbox":
		detail, detailErr := s.Message.GetInboxItem(ctx, token, reference)
		if detailErr != nil {
			writeMessageFailure(w, detailErr, "send", nil)
			return
		}
		if detail.Message.ID != rootMessageID {
			writeMessageError(w, msgRequestRejected, nil)
			return
		}
		if detail.Message.ThreadID != nil {
			writeMessageError(w, msgThreadUnavailable, nil)
			return
		}
		rootMessage = detail.Message
		groupID = detail.Message.GroupID
		if groupID != nil {
			group, groupErr := lookupGroup(*groupID)
			if groupErr != nil {
				if groupErr.Error() == msgThreadUnavailable {
					writeMessageError(w, msgThreadUnavailable, nil)
				} else if _, isMessage := clients.IsMessageError(groupErr); isMessage {
					writeMessageFailure(w, groupErr, "send", nil)
				} else {
					writeMessageError(w, groupErr.Error(), nil)
				}
				return
			}
			item, itemErr := s.findGroupRootItem(ctx, token, "member", *groupID, rootMessageID)
			if itemErr != nil {
				writeMessageFailure(w, itemErr, "send", nil)
				return
			}
			if item == nil {
				writeMessageError(w, msgThreadUnavailable, nil)
				return
			}
			if item.Thread != nil && item.Thread.ID != "" {
				threadExistsState(&item.Thread.ID)
				return
			}
			effectiveProtection = group.ContentProtection
		} else {
			effectiveProtection = rootMessage.ContentProtection
		}
	case "outbox":
		detail, detailErr := s.Message.GetOutboxItem(ctx, token, reference, clients.OutboxDetailOptions{})
		if detailErr != nil {
			writeMessageFailure(w, detailErr, "send", nil)
			return
		}
		if detail.Message.ID != rootMessageID {
			writeMessageError(w, msgRequestRejected, nil)
			return
		}
		if detail.Message.ThreadID != nil {
			writeMessageError(w, msgThreadUnavailable, nil)
			return
		}
		rootMessage = detail.Message
		groupID = detail.Message.GroupID
		if groupID != nil {
			group, groupErr := lookupGroup(*groupID)
			if groupErr != nil {
				if groupErr.Error() == msgThreadUnavailable {
					writeMessageError(w, msgThreadUnavailable, nil)
				} else if _, isMessage := clients.IsMessageError(groupErr); isMessage {
					writeMessageFailure(w, groupErr, "send", nil)
				} else {
					writeMessageError(w, groupErr.Error(), nil)
				}
				return
			}
			item, itemErr := s.findGroupRootItem(ctx, token, "member", *groupID, rootMessageID)
			if itemErr != nil {
				writeMessageFailure(w, itemErr, "send", nil)
				return
			}
			if item == nil {
				writeMessageError(w, msgThreadUnavailable, nil)
				return
			}
			if item.Thread != nil && item.Thread.ID != "" {
				threadExistsState(&item.Thread.ID)
				return
			}
			effectiveProtection = group.ContentProtection
		} else {
			if detail.Fanout != nil && detail.Fanout.AudienceKind == "explicit" {
				writeMessageError(w, "Thread replies are not available for this broadcast message.", nil)
				return
			}
			effectiveProtection = rootMessage.ContentProtection
		}
	}
	if effectiveProtection == "" {
		writeMessageError(w, msgProtectionUnsupported, nil)
		return
	}
	if parsed.ContentProtection != effectiveProtection {
		writeMessageError(w, msgProtectionMismatch, nil)
		return
	}
	if effectiveProtection == "e2ee" && groupID == nil {
		writeMessageError(w, msgProtectionUnsupported, nil)
		return
	}
	var envelope string
	var moderationText *string
	if effectiveProtection == "e2ee" {
		if !parsed.HasEnvelope || parsed.RawEnvelope == "" {
			writeMessageError(w, msgThreadReplyEncrypted, nil)
			return
		}
		if !messages.IsValidEnvelopeForProtection(parsed.RawEnvelope, "e2ee") {
			writeMessageError(w, msgThreadInvalidEnvelope, nil)
			return
		}
		envelope = parsed.RawEnvelope
		roster, rosterErr := s.listAllGroupMembers(ctx, token, "member", *groupID)
		if rosterErr != nil {
			writeMessageFailure(w, rosterErr, "send", nil)
			return
		}
		coverage, covErr := s.Store.CryptoGroupWrapCoverage(ctx, *groupID, roster)
		if covErr != nil || !coverage.Complete {
			writeMessageError(w, msgE2EEWrapsIncomplete, nil)
			return
		}
	} else {
		if parsed.HasEnvelope {
			writeMessageError(w, msgRequestRejected, nil)
			return
		}
		composed, composeErr := s.composeServerEnvelope(effectiveProtection, map[string]any{
			"kind": parsed.Payload.Kind, "subject": parsed.Payload.Subject, "body": parsed.Payload.Body,
		}, derefString(groupID), rootMessage.ID)
		if composeErr != nil {
			writeMessageFailure(w, composeErr, "send", nil)
			return
		}
		envelope = composed
		text := messages.ModerationTextForPayload(parsed.Payload)
		moderationText = &text
	}
	var notificationPath *string
	if groupID != nil {
		if path, pathErr := messages.ConversationNotificationPath(*groupID); pathErr == nil {
			notificationPath = &path
		}
	}
	rootID := rootMessage.ID
	hash := messages.SendHashInput{RootMessageID: &rootID, ReplyToMessageID: replyToID}
	if groupID != nil {
		hash.GroupID = groupID
	}
	prepared, prepareMsg, err := s.reservePreparedMessage(ctx, user.Sub, "message.thread.create", parsed.IdempotencyKey,
		effectiveProtection, envelope, notificationPath, hash)
	if err != nil {
		if extra := messageSendFailureExtra(err); extra != nil {
			writeMessageError(w, prepareMsg, extra)
		} else {
			writeMessageFailure(w, err, "send", nil)
		}
		return
	}
	input := clients.CreateThreadInput{
		MessageEnvelopeInput: prepared.Input,
		RootMessageID:        rootMessage.ID,
		Label:                threadLabel,
		ReplyToMessageID:     replyToID,
	}
	input.ModerationText = moderationText
	input.NotificationPath = notificationPath
	input.SenderDisplayName = senderDisplayName(user)
	result, err := s.Message.CreateThread(ctx, token, messages.GroupSendBudget(limits), input)
	if err != nil {
		if me, ok := clients.IsMessageError(err); ok && me.Code == "thread_exists" {
			var existing *string
			if surface == "conversation" {
				if item, lookupErr := s.findGroupRootItem(ctx, token, "member", reference, rootMessageID); lookupErr == nil && item != nil && item.Thread != nil {
					id := item.Thread.ID
					existing = &id
				}
			}
			payload := map[string]any{"error": "This message already has a thread."}
			if existing != nil {
				payload["threadId"] = *existing
			}
			WriteSuccess(w, http.StatusOK, map[string]any{"success": false, "error": payload["error"], "threadId": payload["threadId"]})
			return
		}
		writeMessageFailure(w, err, "send", messageSendFailureExtra(err))
		return
	}
	threadID := result.Thread.ID
	writeActionSuccess(w, map[string]any{
		"threadId": threadID, "redirectTo": "/messages/threads/" + threadID, "message": "Thread created.",
	})
}

func (s *Server) handleMessageReplyThread(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	threadID := r.PathValue("id")
	if threadID == "" {
		writeMessageError(w, "Thread is required.", nil)
		return
	}
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	replyTo, hasReplyTo, validReplyTo := mapOptionalString(body, "replyToMessageId")
	if !validReplyTo {
		writeMessageError(w, msgRequestRejected, nil)
		return
	}
	var replyToID *string
	if hasReplyTo && strings.TrimSpace(replyTo) != "" {
		trimmed := strings.TrimSpace(replyTo)
		replyToID = &trimmed
	}
	parsed, parseErr := parseConversationContent(body)
	if parseErr != "" {
		writeMessageError(w, parseErr, nil)
		return
	}
	ctx := r.Context()
	limits, err := s.messageLimits(ctx)
	if err != nil {
		writeMessageFailure(w, err, "send", nil)
		return
	}
	threadResult, err := s.Message.GetThread(ctx, token, "member", threadID)
	if err != nil {
		if me, ok := clients.IsMessageError(err); ok && (me.Status == http.StatusNotFound || me.Code == "not_found") {
			writeMessageError(w, msgThreadUnavailable, nil)
			return
		}
		writeMessageFailure(w, err, "send", nil)
		return
	}
	thread := threadResult.Thread
	effectiveProtection := derefString(thread.ContentProtection)
	if thread.GroupID != nil {
		groupResult, groupErr := s.Message.GetGroup(ctx, token, "member", *thread.GroupID)
		if groupErr != nil {
			writeMessageFailure(w, groupErr, "send", nil)
			return
		}
		group := groupResult.Group
		if group.DeletedAt != nil {
			writeMessageError(w, msgConversationDeleted, nil)
			return
		}
		if group.Role == nil || !messages.CanPostInGroup(*group.Role, group.PostPolicy) {
			writeMessageError(w, "You cannot post in this conversation.", nil)
			return
		}
		effectiveProtection = group.ContentProtection
	}
	if effectiveProtection == "" {
		writeMessageError(w, msgThreadUnavailable, nil)
		return
	}
	if parsed.ContentProtection != effectiveProtection {
		writeMessageError(w, msgProtectionMismatch, nil)
		return
	}
	if effectiveProtection == "e2ee" && thread.GroupID == nil {
		writeMessageError(w, msgProtectionUnsupported, nil)
		return
	}
	var envelope string
	var moderationText *string
	if effectiveProtection == "e2ee" {
		if !parsed.HasEnvelope || parsed.RawEnvelope == "" {
			writeMessageError(w, msgThreadReplyEncrypted, nil)
			return
		}
		if !messages.IsValidEnvelopeForProtection(parsed.RawEnvelope, "e2ee") {
			writeMessageError(w, msgThreadInvalidEnvelope, nil)
			return
		}
		envelope = parsed.RawEnvelope
		roster, rosterErr := s.listAllGroupMembers(ctx, token, "member", *thread.GroupID)
		if rosterErr != nil {
			writeMessageFailure(w, rosterErr, "send", nil)
			return
		}
		coverage, covErr := s.Store.CryptoGroupWrapCoverage(ctx, *thread.GroupID, roster)
		if covErr != nil || !coverage.Complete {
			writeMessageError(w, msgE2EEWrapsIncomplete, nil)
			return
		}
	} else {
		if parsed.HasEnvelope {
			writeMessageError(w, msgRequestRejected, nil)
			return
		}
		composed, composeErr := s.composeServerEnvelope(effectiveProtection, map[string]any{
			"kind": parsed.Payload.Kind, "subject": parsed.Payload.Subject, "body": parsed.Payload.Body,
		}, derefString(thread.GroupID), thread.RootMessageID)
		if composeErr != nil {
			writeMessageFailure(w, composeErr, "send", nil)
			return
		}
		envelope = composed
		text := messages.ModerationTextForPayload(parsed.Payload)
		moderationText = &text
	}
	notificationPath, pathErr := messages.ThreadNotificationPath(thread.ID)
	if pathErr != nil {
		writeMessageError(w, "The notification link is invalid.", nil)
		return
	}
	threadIDCopy := thread.ID
	rootIDCopy := thread.RootMessageID
	hash := messages.SendHashInput{
		GroupID: thread.GroupID, RootMessageID: &rootIDCopy, ThreadID: &threadIDCopy, ReplyToMessageID: replyToID,
	}
	prepared, prepareMsg, err := s.reservePreparedMessage(ctx, user.Sub, "message.thread.reply", parsed.IdempotencyKey,
		effectiveProtection, envelope, &notificationPath, hash)
	if err != nil {
		if extra := messageSendFailureExtra(err); extra != nil {
			writeMessageError(w, prepareMsg, extra)
		} else {
			writeMessageFailure(w, err, "send", nil)
		}
		return
	}
	input := clients.SendThreadReplyInput{
		MessageEnvelopeInput: prepared.Input, ReplyToMessageID: replyToID,
	}
	input.ModerationText = moderationText
	input.NotificationPath = &notificationPath
	input.SenderDisplayName = senderDisplayName(user)
	if _, err := s.Message.SendThreadReply(ctx, token, messages.GroupSendBudget(limits), thread.ID, input); err != nil {
		if me, ok := clients.IsMessageError(err); ok && (me.Status == http.StatusNotFound || me.Code == "not_found") {
			writeMessageError(w, msgThreadUnavailable, nil)
			return
		}
		writeMessageFailure(w, err, "send", messageSendFailureExtra(err))
		return
	}
	writeActionSuccess(w, map[string]any{"message": "Reply sent."})
}

func randomUUIDString() string {
	// RFC 4122 v4 UUID without external dependencies.
	nonce, err := messages.RandomNonce()
	if err == nil && len(nonce) == 12 {
		b := make([]byte, 16)
		copy(b, nonce)
		// Mix in current time bytes for extra entropy.
		now := time.Now().UnixNano()
		for i := 0; i < 4; i++ {
			b[i] ^= byte(now >> (8 * i))
		}
		b[6] = (b[6] & 0x0f) | 0x40
		b[8] = (b[8] & 0x3f) | 0x80
		hexDigits := "0123456789abcdef"
		out := make([]byte, 0, 36)
		for i := 0; i < 16; i++ {
			if i == 4 || i == 6 || i == 8 || i == 10 {
				out = append(out, '-')
			}
			out = append(out, hexDigits[b[i]>>4], hexDigits[b[i]&0x0f])
		}
		return string(out)
	}
	return strconv.FormatInt(time.Now().UnixNano(), 16)
}

var _ = json.Marshal
var _ = store.ErrConflict
