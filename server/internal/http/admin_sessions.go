package http

import (
	"net/http"
	"strings"
)

func (s *Server) handleAdminUserSessions(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	sub := pathSub(r)
	if sub == "" {
		WriteError(w, r, http.StatusBadRequest, "Missing user.")
		return
	}
	ctx := r.Context()
	user, err := s.Auth.GetUser(ctx, sub)
	if err != nil {
		if serviceStatus(err) == http.StatusNotFound {
			WriteError(w, r, http.StatusNotFound, "User not found.")
			return
		}
		WriteError(w, r, http.StatusBadGateway, "The auth service is unavailable. Try again shortly.")
		return
	}
	requestedPage := parsePageParam(r)
	offset := offsetForPage(requestedPage, adminSessionsPageSize)
	list, err := s.Auth.ListUserSessions(ctx, sub, adminSessionsPageSize, offset)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, "Sessions could not be listed right now.")
		return
	}
	page := clampPage(requestedPage, list.Total, adminSessionsPageSize)
	if page != requestedPage {
		list, err = s.Auth.ListUserSessions(ctx, sub, adminSessionsPageSize, offsetForPage(page, adminSessionsPageSize))
		if err != nil {
			WriteError(w, r, http.StatusBadGateway, "Sessions could not be listed right now.")
			return
		}
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"username": user.Username,
		"sessions": list,
		"page":     page,
		"pageSize": adminSessionsPageSize,
		"total":    list.Total,
	})
}

func (s *Server) handleAdminRevokeUserSession(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	sub := pathSub(r)
	sessionID := strings.TrimSpace(r.PathValue("sessionId"))
	if sub == "" || sessionID == "" {
		WriteError(w, r, http.StatusBadRequest, "Missing session.")
		return
	}
	if err := s.Auth.RevokeUserSession(r.Context(), sub, sessionID); err != nil {
		if serviceStatus(err) == http.StatusNotFound {
			WriteError(w, r, http.StatusNotFound, "Session not found.")
			return
		}
		WriteError(w, r, http.StatusBadGateway, "Failed to revoke the session.")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminRevokeAllUserSessions(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	sub := pathSub(r)
	if sub == "" {
		WriteError(w, r, http.StatusBadRequest, "Missing user.")
		return
	}
	if err := s.Auth.RevokeUserSessions(r.Context(), sub); err != nil {
		if serviceStatus(err) == http.StatusNotFound {
			WriteError(w, r, http.StatusNotFound, "User not found.")
			return
		}
		WriteError(w, r, http.StatusBadGateway, "Failed to revoke the user's sessions.")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminSessions(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	token := SessionTokenFrom(r)
	if token == "" {
		WriteError(w, r, http.StatusUnauthorized, "Your session has expired. Sign in again.")
		return
	}
	requestedPage := parsePageParam(r)
	offset := offsetForPage(requestedPage, adminSessionsPageSize)
	list, err := s.Auth.ListSessions(r.Context(), token, adminSessionsPageSize, offset)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, "Auth service unavailable, or this session could not be listed.")
		return
	}
	page := clampPage(requestedPage, list.Total, adminSessionsPageSize)
	if page != requestedPage {
		list, err = s.Auth.ListSessions(r.Context(), token, adminSessionsPageSize, offsetForPage(page, adminSessionsPageSize))
		if err != nil {
			WriteError(w, r, http.StatusBadGateway, "Auth service unavailable, or this session could not be listed.")
			return
		}
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"sessions": list,
		"page":     page,
		"pageSize": adminSessionsPageSize,
		"total":    list.Total,
	})
}

func (s *Server) handleAdminRevokeSession(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	token := SessionTokenFrom(r)
	if token == "" {
		WriteError(w, r, http.StatusUnauthorized, "Your session has expired. Sign in again.")
		return
	}
	sessionID := strings.TrimSpace(r.PathValue("sessionId"))
	if sessionID == "" {
		WriteError(w, r, http.StatusBadRequest, "Missing session.")
		return
	}
	if err := s.Auth.RevokeSession(r.Context(), token, sessionID); err != nil {
		if serviceStatus(err) == http.StatusNotFound {
			WriteError(w, r, http.StatusNotFound, "Session not found.")
			return
		}
		WriteError(w, r, http.StatusBadGateway, "Failed to revoke the session.")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminRevokeOtherSessions(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	token := SessionTokenFrom(r)
	if token == "" {
		WriteError(w, r, http.StatusUnauthorized, "Your session has expired. Sign in again.")
		return
	}
	if err := s.Auth.RevokeOtherSessions(r.Context(), token); err != nil {
		WriteError(w, r, http.StatusBadGateway, "Failed to revoke the other sessions.")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}
