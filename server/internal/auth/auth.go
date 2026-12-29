// Package auth owns the app session cookie and browser same-origin boundary.
package auth

import (
	"errors"
	"net/http"
	"strings"
	"time"
)

// SessionCookie is the app-owned session cookie name.
const SessionCookie = "__Host-app_session"

// SessionToken returns the raw session cookie value, or an empty string.
func SessionToken(r *http.Request) string {
	cookie, err := r.Cookie(SessionCookie)
	if err != nil {
		return ""
	}
	return cookie.Value
}

// SetSessionCookie writes the __Host- session cookie with an expiry bound to
// the auth session lifetime.
func SetSessionCookie(w http.ResponseWriter, token string, absoluteExpiresAt int64) {
	maxAge := int(absoluteExpiresAt - time.Now().Unix())
	if maxAge < 0 {
		maxAge = 0
	}
	http.SetCookie(w, &http.Cookie{
		Name: SessionCookie, Value: token, Path: "/", HttpOnly: true, Secure: true,
		SameSite: http.SameSiteLaxMode, MaxAge: maxAge,
	})
}

// ClearSessionCookie expires the app session cookie.
func ClearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name: SessionCookie, Value: "", Path: "/", HttpOnly: true, Secure: true,
		SameSite: http.SameSiteLaxMode, MaxAge: -1,
	})
}

// IsStateChanging reports whether the HTTP method mutates browser state.
func IsStateChanging(method string) bool {
	switch method {
	case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	}
	return false
}

// IsCrossOrigin rejects browser requests whose Origin host differs from the
// public request host. Missing Origin is allowed for non-browser clients.
// Scheme is deliberately not compared because TLS terminates at the edge.
func IsCrossOrigin(r *http.Request) bool {
	values, present := r.Header["Origin"]
	if !present {
		return false
	}
	origin := ""
	if len(values) > 0 {
		origin = values[0]
	}
	if origin == "" {
		return true
	}
	parsed, err := parseOriginHost(origin)
	if err != nil {
		return true
	}
	host := publicHost(r)
	return host == "" || strings.ToLower(parsed) != host
}

func publicHost(r *http.Request) string {
	if forwarded := r.Header.Get("X-Forwarded-Host"); forwarded != "" {
		first := strings.TrimSpace(strings.Split(forwarded, ",")[0])
		if first != "" {
			return strings.ToLower(first)
		}
	}
	if r.Host != "" {
		return strings.ToLower(strings.TrimSpace(r.Host))
	}
	return ""
}

func parseOriginHost(raw string) (string, error) {
	// Minimal absolute URL host parse that mirrors URL(origin).host.
	idx := strings.Index(raw, "://")
	if idx <= 0 {
		return "", errors.New("invalid origin")
	}
	rest := raw[idx+3:]
	if slash := strings.IndexAny(rest, "/?#"); slash >= 0 {
		rest = rest[:slash]
	}
	if at := strings.LastIndex(rest, "@"); at >= 0 {
		rest = rest[at+1:]
	}
	if rest == "" {
		return "", errors.New("empty host")
	}
	if strings.HasPrefix(rest, "[") {
		if end := strings.Index(rest, "]"); end > 0 {
			host := rest[:end+1]
			if end+1 < len(rest) {
				if rest[end+1] != ':' {
					return "", errors.New("invalid host")
				}
				host += rest[end+1:]
			}
			return host, nil
		}
		return "", errors.New("invalid host")
	}
	return rest, nil
}
