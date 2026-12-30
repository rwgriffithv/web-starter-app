package http

import (
	"net/http"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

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
