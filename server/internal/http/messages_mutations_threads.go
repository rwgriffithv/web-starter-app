package http

import (
	"errors"
	"net/http"
	"strings"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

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
