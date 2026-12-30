package http

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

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
	if _, err := s.Store.DeleteCryptoGroupWraps(ctx, groupId); err != nil {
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
