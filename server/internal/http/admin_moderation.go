package http

import (
	"net/http"
	"strings"
)

func adminModerationTarget(r *http.Request) (string, bool) {
	sub := pathSub(r)
	if !isValidModerationSub(sub) {
		return "", false
	}
	return sub, true
}

func (s *Server) handleAdminModerationWarning(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	sub, valid := adminModerationTarget(r)
	if !valid {
		WriteError(w, r, http.StatusBadRequest, "Missing user.")
		return
	}
	if actor.Sub == sub {
		WriteError(w, r, http.StatusBadRequest, "You cannot issue a messaging moderation warning to your own account.")
		return
	}
	raw, ok := readJSONAny(r, 8<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, messageModerationError)
		return
	}
	record, isMap := asJSONMap(raw)
	if !isMap {
		WriteError(w, r, http.StatusBadRequest, messageModerationError)
		return
	}
	reasonRaw, _ := record["warningReason"].(string)
	reason, validReason := parseModerationReason(reasonRaw)
	if !validReason {
		WriteError(w, r, http.StatusBadRequest, messageModerationError)
		return
	}
	if _, err := s.Message.CreateModerationWarning(r.Context(), sub, reason, &actor.Sub); err != nil {
		writeModerationFailure(w, r, err)
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminModerationBan(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	sub, valid := adminModerationTarget(r)
	if !valid {
		WriteError(w, r, http.StatusBadRequest, "Missing user.")
		return
	}
	if actor.Sub == sub {
		WriteError(w, r, http.StatusBadRequest, "You cannot ban your own account from messaging.")
		return
	}
	raw, ok := readJSONAny(r, 8<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, invalidBanDurationText)
		return
	}
	record, isMap := asJSONMap(raw)
	if !isMap {
		WriteError(w, r, http.StatusBadRequest, invalidBanDurationText)
		return
	}
	duration, validDuration := parseModerationDuration(record["messagingBanDurationSeconds"])
	if !validDuration {
		WriteError(w, r, http.StatusBadRequest, invalidBanDurationText)
		return
	}
	var reason *string
	if rawReason, present := record["messagingBanReason"]; present {
		if value, isStr := rawReason.(string); isStr && strings.TrimSpace(value) != "" {
			parsed, validReason := parseModerationReason(value)
			if !validReason {
				WriteError(w, r, http.StatusBadRequest, messageModerationError)
				return
			}
			reason = &parsed
		} else if !isStr {
			WriteError(w, r, http.StatusBadRequest, messageModerationError)
			return
		}
	}
	if _, err := s.Message.BanUserFromMessaging(r.Context(), sub, duration, reason, &actor.Sub); err != nil {
		writeModerationFailure(w, r, err)
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminModerationUnban(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	sub, valid := adminModerationTarget(r)
	if !valid {
		WriteError(w, r, http.StatusBadRequest, "Missing user.")
		return
	}
	if _, err := s.Message.UnbanUserFromMessaging(r.Context(), sub, &actor.Sub); err != nil {
		writeModerationFailure(w, r, err)
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}
