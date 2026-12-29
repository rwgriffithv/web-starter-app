package http

import "net/http"

func (s *Server) registerAdminRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/admin/dashboard", s.handleAdminDashboard)
	mux.HandleFunc("GET /api/admin/backgrounds", s.handleAdminBackgrounds)
	mux.HandleFunc("GET /api/admin/auth/settings", s.handleAdminAuthSettingsGet)
	mux.HandleFunc("PATCH /api/admin/auth/settings", s.handleAdminAuthSettingsPatch)
	mux.HandleFunc("GET /api/admin/settings", s.handleAdminSettingsGet)
	mux.HandleFunc("PATCH /api/admin/settings", s.handleAdminSettingsPatch)
	mux.HandleFunc("GET /api/admin/users", s.handleAdminUsers)
	mux.HandleFunc("GET /api/admin/users/deleted", s.handleAdminDeletedUsers)
	mux.HandleFunc("POST /api/admin/users", s.handleAdminCreateUser)
	mux.HandleFunc("DELETE /api/admin/users/{sub}", s.handleAdminDeleteUser)
	mux.HandleFunc("POST /api/admin/users/{sub}/purge", s.handleAdminPurgeUser)
	mux.HandleFunc("POST /api/admin/users/{sub}/ban", s.handleAdminBanUser)
	mux.HandleFunc("POST /api/admin/users/{sub}/unban", s.handleAdminUnbanUser)
	mux.HandleFunc("POST /api/admin/users/{sub}/verification-link", s.handleAdminVerificationLink)
	mux.HandleFunc("POST /api/admin/users/{sub}/moderation/warnings", s.handleAdminModerationWarning)
	mux.HandleFunc("POST /api/admin/users/{sub}/moderation/ban", s.handleAdminModerationBan)
	mux.HandleFunc("POST /api/admin/users/{sub}/moderation/unban", s.handleAdminModerationUnban)
	mux.HandleFunc("GET /api/admin/users/{sub}/sessions", s.handleAdminUserSessions)
	mux.HandleFunc("DELETE /api/admin/users/{sub}/sessions/{sessionId}", s.handleAdminRevokeUserSession)
	mux.HandleFunc("POST /api/admin/users/{sub}/sessions/revoke-all", s.handleAdminRevokeAllUserSessions)
	mux.HandleFunc("GET /api/admin/sessions", s.handleAdminSessions)
	mux.HandleFunc("DELETE /api/admin/sessions/{sessionId}", s.handleAdminRevokeSession)
	mux.HandleFunc("POST /api/admin/sessions/revoke-others", s.handleAdminRevokeOtherSessions)
}
