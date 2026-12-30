package http

import (
	"net/http"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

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
	if group.DeletedAt != nil {
		writeMessageError(w, msgConversationDeleted, nil)
		return
	}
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
	if group.DeletedAt != nil {
		writeMessageError(w, msgConversationDeleted, nil)
		return
	}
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
