package http

import (
	"net/http"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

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
