package http

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/auth"
	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/config"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

const maxJSONBody = 1 << 20

type contextKey string

const (
	ctxKeyAuthResolution contextKey = "authResolution"
	ctxKeyIP             contextKey = "clientIp"
	ctxKeyToken          contextKey = "sessionToken"
)

type authResolutionState int

const (
	// The zero/unset state fails closed as unavailable.
	authResolutionUnavailable authResolutionState = iota
	authResolutionUnauthenticated
	authResolutionAuthenticated
)

type authResolution struct {
	state authResolutionState
	user  *AppUser
}

type AppUser struct {
	Sub         string  `json:"sub"`
	Username    string  `json:"username"`
	Name        string  `json:"name"`
	BannedUntil *int64  `json:"bannedUntil"`
	BanReason   *string `json:"banReason"`
	Role        string  `json:"role"`
	CreatedAt   string  `json:"createdAt"`
}

type Server struct {
	Cfg           config.Config
	Store         *store.Store
	Auth          *clients.AuthClient
	Media         *clients.MediaClient
	Speech        *clients.SpeechClient
	Message       *clients.MessageClient
	mux           *http.ServeMux
	Logger        *slog.Logger
	uploadLimiter *uploadLimiter

	maintenanceMu            sync.Mutex
	maintenance              *maintenanceHandle
	maintenanceTickMu        sync.Mutex
	maintenancePoll          time.Duration
	maintenanceMaxBatches    int
	maintenanceNow           func() time.Time
	maintenancePurge         func(context.Context, int64, int) (int64, error)
	maintenanceFailureLogged bool
}

func New(cfg config.Config, st *store.Store, authClient *clients.AuthClient, mediaClient *clients.MediaClient, speechClient *clients.SpeechClient, messageClient *clients.MessageClient) *Server {
	if authClient == nil {
		authClient = clients.NewAuthClient(cfg.AuthServiceURL, cfg.AuthAPIToken, cfg.AuthClientID)
	}
	if mediaClient == nil {
		mediaClient = clients.NewMediaClient(cfg.MediaServiceURL, cfg.MediaAPIToken)
	}
	if speechClient == nil {
		speechClient = clients.NewSpeechClient(cfg.SpeechServiceURL, cfg.SpeechAPIToken)
	}
	if messageClient == nil {
		messageClient = clients.NewMessageClient(cfg.MessageServiceURL, cfg.MessageAPIToken, authClient)
	} else if messageClient.Auth == nil {
		messageClient.Auth = authClient
	}
	s := &Server{
		Cfg: config.ApplyTimeoutDefaults(cfg), Store: st, Auth: authClient, Media: mediaClient, Speech: speechClient, Message: messageClient,
		mux: http.NewServeMux(), Logger: slog.New(slog.NewTextHandler(io.Discard, nil)), uploadLimiter: newUploadLimiter(),
	}
	s.registerRoutes()
	return s
}

// NewHTTPServer constructs the app HTTP server with the single configured
// timeout owner. Zero-valued programmatic configs use documented defaults.
func NewHTTPServer(cfg config.Config, handler http.Handler) *http.Server {
	cfg = config.ApplyTimeoutDefaults(cfg)
	return &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           handler,
		ReadHeaderTimeout: cfg.HTTPReadHeaderTimeout,
		ReadTimeout:       cfg.HTTPReadTimeout,
		WriteTimeout:      cfg.HTTPWriteTimeout,
		IdleTimeout:       cfg.HTTPIdleTimeout,
	}
}

func (s *Server) SetLogger(logger *slog.Logger) {
	if logger != nil {
		s.Logger = logger
	}
}

func (s *Server) registerRoutes() {
	s.registerCoreRoutes(s.mux)
	s.registerAdminRoutes(s.mux)
	s.registerMediaRoutes(s.mux)
	s.registerSpeechRoutes(s.mux)
	s.registerMessageRoutes(s.mux)
	s.mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		WriteError(w, r, http.StatusNotFound, "not_found")
	})
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		w.Header().Set("Cache-Control", "no-store")
		if auth.IsStateChanging(r.Method) && auth.IsCrossOrigin(r) {
			s.Logger.Warn("rejected cross-origin request", "method", r.Method, "path", r.URL.Path,
				"origin", sanitizeLog(r.Header.Get("Origin")), "host", sanitizeLog(r.Host),
				"forwarded_host", sanitizeLog(r.Header.Get("X-Forwarded-Host")))
			WriteError(w, r, http.StatusForbidden, "cross_origin_request")
			return
		}
		clientIP := s.ResolveClientIP(r)
		r = r.WithContext(context.WithValue(r.Context(), ctxKeyIP, clientIP))
		token := auth.SessionToken(r)
		if token != "" {
			r = r.WithContext(context.WithValue(r.Context(), ctxKeyToken, token))
		}
		if !skipsSessionResolution(r) {
			resolution := authResolution{state: authResolutionUnavailable}
			if token == "" {
				resolution.state = authResolutionUnauthenticated
			} else {
				user, err := s.resolveUser(r.Context(), token)
				switch {
				case err != nil:
					if r.Context().Err() == nil {
						s.logAuthResolutionFailure(err)
					}
				case user != nil:
					resolution = authResolution{state: authResolutionAuthenticated, user: user}
				default:
					resolution.state = authResolutionUnauthenticated
				}
			}
			r = r.WithContext(context.WithValue(r.Context(), ctxKeyAuthResolution, resolution))
		}
	}
	s.mux.ServeHTTP(w, r)
}

func skipsSessionResolution(r *http.Request) bool {
	switch r.URL.Path {
	case "/api/health":
		return r.Method == http.MethodGet
	case "/api/auth/login", "/api/auth/verify":
		return r.Method == http.MethodPost
	default:
		return false
	}
}

func authResolutionFrom(r *http.Request) authResolution {
	resolution, ok := r.Context().Value(ctxKeyAuthResolution).(authResolution)
	if !ok {
		return authResolution{state: authResolutionUnavailable}
	}
	return resolution
}

func (s *Server) resolveUser(ctx context.Context, token string) (*AppUser, error) {
	current, err := s.Auth.CurrentSession(ctx, token)
	if err != nil {
		var se *clients.ServiceError
		if errors.As(err, &se) && se.Status == http.StatusUnauthorized {
			return nil, nil
		}
		return nil, err
	}
	role, err := s.Store.UserRole(ctx, current.User.Sub)
	if err != nil {
		return nil, err
	}
	return &AppUser{
		Sub: current.User.Sub, Username: current.User.Username, Name: current.User.Name,
		BannedUntil: current.User.BannedUntil, BanReason: current.User.BanReason,
		Role: string(role), CreatedAt: current.User.CreatedAt,
	}, nil
}

func (s *Server) logAuthResolutionFailure(err error) {
	var se *clients.ServiceError
	if errors.As(err, &se) && se.Status > 0 {
		s.Logger.Warn("session lookup failed", "status", se.Status)
		return
	}
	s.Logger.Warn("session lookup failed", "err", err)
}

func UserFrom(r *http.Request) *AppUser {
	resolution := authResolutionFrom(r)
	if resolution.state != authResolutionAuthenticated {
		return nil
	}
	return resolution.user
}

func ClientIPFrom(r *http.Request) string {
	ip, _ := r.Context().Value(ctxKeyIP).(string)
	return ip
}

func SessionTokenFrom(r *http.Request) string {
	token, _ := r.Context().Value(ctxKeyToken).(string)
	return token
}

// ResolveClientIP trusts CF-Connecting-IP first token only when the direct
// socket peer is loopback/private, validates it as an IP literal, and never
// reads X-Forwarded-For or inbound X-Client-IP.
func (s *Server) ResolveClientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer := net.ParseIP(host)
	if peer == nil || !(peer.IsLoopback() || peer.IsPrivate()) {
		return ""
	}
	raw := r.Header.Get("CF-Connecting-IP")
	if raw == "" {
		return ""
	}
	first := strings.TrimSpace(strings.Split(raw, ",")[0])
	if first == "" || net.ParseIP(first) == nil {
		return ""
	}
	return first
}

func sanitizeLog(value string) string {
	if value == "" {
		return "missing"
	}
	var b strings.Builder
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			b.WriteByte('?')
		} else {
			b.WriteRune(r)
		}
	}
	out := b.String()
	if len(out) > 200 {
		return out[:200] + "..."
	}
	return out
}

func WriteJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func WriteSuccess(w http.ResponseWriter, status int, data any) {
	WriteJSON(w, status, map[string]any{"success": true, "data": data})
}

func WriteError(w http.ResponseWriter, _ *http.Request, status int, code string) {
	WriteJSON(w, status, map[string]any{"success": false, "error": code})
}

func DecodeJSON(w http.ResponseWriter, r *http.Request, dst any, maxBytes int64) bool {
	if maxBytes <= 0 {
		maxBytes = maxJSONBody
	}
	if ct := r.Header.Get("Content-Type"); ct != "" {
		mediaType := strings.ToLower(strings.TrimSpace(strings.Split(ct, ";")[0]))
		if mediaType != "application/json" {
			WriteError(w, r, http.StatusBadRequest, "invalid_content_type")
			return false
		}
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBytes))
	if err != nil {
		WriteError(w, r, http.StatusBadRequest, "invalid_request_body")
		return false
	}
	if len(strings.TrimSpace(string(body))) == 0 {
		WriteError(w, r, http.StatusBadRequest, "invalid_request_body")
		return false
	}
	if err := json.Unmarshal(body, dst); err != nil {
		WriteError(w, r, http.StatusBadRequest, "invalid_request_body")
		return false
	}
	return true
}

func (s *Server) requireUser(w http.ResponseWriter, r *http.Request) (*AppUser, bool) {
	resolution := authResolutionFrom(r)
	if resolution.state == authResolutionUnavailable {
		WriteError(w, r, http.StatusServiceUnavailable, "auth_unavailable")
		return nil, false
	}
	if resolution.state != authResolutionAuthenticated || resolution.user == nil {
		if resolution.state == authResolutionAuthenticated {
			WriteError(w, r, http.StatusServiceUnavailable, "auth_unavailable")
			return nil, false
		}
		WriteError(w, r, http.StatusUnauthorized, "unauthorized")
		return nil, false
	}
	return resolution.user, true
}

func (s *Server) requireAdmin(w http.ResponseWriter, r *http.Request) (*AppUser, bool) {
	user, ok := s.requireUser(w, r)
	if !ok {
		return nil, false
	}
	if user.Role != "admin" {
		WriteError(w, r, http.StatusForbidden, "forbidden")
		return nil, false
	}
	return user, true
}
