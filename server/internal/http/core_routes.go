package http

import (
	"net/http"
	"strings"

	"github.com/rwgriffithv/web-starter-app/server/internal/auth"
	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
)

func (s *Server) registerCoreRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/health", s.handleHealth)
	mux.HandleFunc("GET /api/auth/session", s.handleAuthSession)
	mux.HandleFunc("GET /api/auth/me", s.handleAuthMe)
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/auth/logout", s.handleLogout)
	mux.HandleFunc("POST /api/auth/verify", s.handleVerify)
	mux.HandleFunc("GET /api/site/config", s.handleSiteConfig)
	mux.HandleFunc("GET /api/site/backgrounds", s.handleSiteBackgrounds)
	mux.HandleFunc("GET /api/site/speech", s.handleSiteSpeech)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if err := s.Store.Ping(r.Context()); err != nil {
		WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"status": "error", "database": "disconnected"})
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"status": "ok", "database": "connected"})
}

func (s *Server) handleAuthSession(w http.ResponseWriter, r *http.Request) {
	resolution := authResolutionFrom(r)
	switch resolution.state {
	case authResolutionUnavailable:
		WriteError(w, r, http.StatusServiceUnavailable, "auth_unavailable")
		return
	case authResolutionUnauthenticated:
		WriteJSON(w, http.StatusOK, map[string]any{"authenticated": false})
		return
	case authResolutionAuthenticated:
		if resolution.user == nil {
			WriteError(w, r, http.StatusServiceUnavailable, "auth_unavailable")
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{
			"authenticated": true, "username": resolution.user.Username, "isAdmin": resolution.user.Role == "admin",
		})
		return
	default:
		WriteError(w, r, http.StatusServiceUnavailable, "auth_unavailable")
	}
}

func (s *Server) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	resolution := authResolutionFrom(r)
	switch resolution.state {
	case authResolutionUnavailable:
		WriteError(w, r, http.StatusServiceUnavailable, "auth_unavailable")
		return
	case authResolutionUnauthenticated:
		WriteSuccess(w, http.StatusOK, map[string]any{"user": nil})
		return
	case authResolutionAuthenticated:
		if resolution.user == nil {
			WriteError(w, r, http.StatusServiceUnavailable, "auth_unavailable")
			return
		}
		WriteSuccess(w, http.StatusOK, map[string]any{"user": resolution.user})
		return
	default:
		WriteError(w, r, http.StatusServiceUnavailable, "auth_unavailable")
	}
}

type loginBody struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func bannedLoginMessage(bannedUntil *int64) string {
	if bannedUntil == nil {
		return "This account is banned. Please contact an administrator."
	}
	const layout = "2006-01-02"
	return "This account is banned until " + timeUnix(bannedUntil).UTC().Format(layout) + ". Please contact an administrator."
}

func timeUnix(v *int64) timeTime {
	if v == nil {
		return timeTime{}
	}
	return unixTime(*v)
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var body loginBody
	if !DecodeJSON(w, r, &body, 8<<10) {
		return
	}
	if strings.TrimSpace(body.Username) == "" || body.Password == "" {
		WriteError(w, r, http.StatusBadRequest, "Invalid username or password.")
		return
	}
	result, err := s.Auth.Login(r.Context(), body.Username, body.Password, ClientIPFrom(r))
	if err != nil {
		var se *clients.ServiceError
		if asServiceError(err, &se) {
			switch {
			case se.Status == http.StatusTooManyRequests:
				WriteError(w, r, http.StatusTooManyRequests, "Too many sign-in attempts. Please try again shortly.")
			case se.Status == 503 && se.Code == "password_busy":
				WriteError(w, r, http.StatusServiceUnavailable, "Sign-in is busy right now. Please try again shortly.")
			case se.Status == 400 && se.Code == "password_too_long":
				WriteError(w, r, http.StatusBadRequest, "That password is too long. Please enter a shorter password.")
			case se.Status == 403 && se.Code == "account_banned":
				bannedUntil := bannedUntilFromError(err)
				WriteError(w, r, http.StatusForbidden, bannedLoginMessage(bannedUntil))
			case se.Status == 403:
				WriteError(w, r, http.StatusForbidden, "This account is disabled.")
			case se.Status == 401 && se.Code == "invalid_client":
				WriteError(w, r, http.StatusUnauthorized, "Sign-in is not configured for this app. Contact an administrator.")
			case se.Status == 401:
				WriteError(w, r, http.StatusUnauthorized, "Invalid username or password.")
			default:
				WriteError(w, r, http.StatusServiceUnavailable, "Sign-in is unavailable right now. Please try again later.")
			}
			return
		}
		WriteError(w, r, http.StatusServiceUnavailable, "Sign-in is unavailable right now. Please try again later.")
		return
	}
	auth.SetSessionCookie(w, result.SessionToken, result.Session.AbsoluteExpiresAt)
	role, err := s.Store.UserRole(r.Context(), result.User.Sub)
	if err != nil {
		WriteError(w, r, http.StatusInternalServerError, "Failed to resolve role.")
		return
	}
	redirect := "/"
	if role == "admin" {
		redirect = "/admin"
	}
	WriteSuccess(w, http.StatusOK, map[string]any{"redirect": redirect})
}

func bannedUntilFromError(err error) *int64 {
	if se, ok := clients.IsServiceError(err); ok {
		return se.BannedUntil
	}
	return nil
}
