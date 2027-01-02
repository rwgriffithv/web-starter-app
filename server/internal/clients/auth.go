package clients

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	AuthRequestTimeout    = 15 * time.Second
	AuthOptionalTimeout   = 3 * time.Second
	AuthHealthTimeout     = 10 * time.Second
	AuthUserSearchMax     = 100
	AuthUserSearchMaxByte = 128
)

type IdentityUser struct {
	Sub         string  `json:"sub"`
	Username    string  `json:"username"`
	BannedUntil *int64  `json:"bannedUntil"`
	BanReason   *string `json:"banReason"`
	Name        string  `json:"name"`
	IsActive    bool    `json:"isActive"`
	CreatedAt   string  `json:"createdAt"`
	UpdatedAt   string  `json:"updatedAt"`
	DeletedAt   *string `json:"deletedAt"`
}

type SessionInfo struct {
	ID                string  `json:"id"`
	CreatedAt         string  `json:"createdAt"`
	LastSeenAt        string  `json:"lastSeenAt"`
	IdleExpiresAt     int64   `json:"idleExpiresAt"`
	AbsoluteExpiresAt int64   `json:"absoluteExpiresAt"`
	ClientID          string  `json:"clientId"`
	UserAgent         *string `json:"userAgent"`
	ClientIP          *string `json:"clientIp"`
}

type SessionSummary struct {
	SessionInfo
	RevokedAt    *string `json:"revokedAt"`
	RevokeReason *string `json:"revokeReason"`
	Current      bool    `json:"current"`
}

type LoginResult struct {
	SessionToken string       `json:"sessionToken"`
	Session      SessionInfo  `json:"session"`
	User         IdentityUser `json:"user"`
}

type CurrentSession struct {
	Session SessionInfo  `json:"session"`
	User    IdentityUser `json:"user"`
}

type SessionList struct {
	Items  []SessionSummary `json:"items"`
	Total  int              `json:"total"`
	Limit  int              `json:"limit"`
	Offset int              `json:"offset"`
}

type IdentityList struct {
	Items      []IdentityUser `json:"items"`
	Total      int            `json:"total"`
	Limit      int            `json:"limit"`
	Offset     int            `json:"offset"`
	NextCursor *string        `json:"nextCursor,omitempty"`
}

type IdentitySearchResult struct {
	Items     []IdentityUser `json:"items"`
	Total     int            `json:"total"`
	Limit     int            `json:"limit"`
	Truncated bool           `json:"truncated"`
}

type AuthConfig struct {
	PasswordMinLength         int    `json:"passwordMinLength"`
	SessionIdleTTLSeconds     int    `json:"sessionIdleTtlSeconds"`
	SessionAbsoluteTTLSeconds int    `json:"sessionAbsoluteTtlSeconds"`
	AccessTTLSeconds          int    `json:"accessTtlSeconds"`
	TokenTTLSeconds           int    `json:"tokenTtlSeconds"`
	Issuer                    string `json:"issuer"`
	JWKSURL                   string `json:"jwksUrl"`
}

type SettingDefinition struct {
	Key     string `json:"key"`
	Label   string `json:"label"`
	Default int    `json:"default"`
	Min     int    `json:"min"`
	Max     int    `json:"max"`
	Unit    string `json:"unit,omitempty"`
}

type AuthSettings struct {
	Settings    map[string]float64  `json:"settings"`
	Definitions []SettingDefinition `json:"definitions"`
}

type AuthStats struct {
	UptimeSeconds float64            `json:"uptimeSeconds"`
	Counters      map[string]float64 `json:"counters"`
	Users         map[string]float64 `json:"users"`
	Sessions      map[string]float64 `json:"sessions"`
	Clients       map[string]float64 `json:"clients"`
	Purposes      map[string]float64 `json:"purposes"`
	Settings      map[string]float64 `json:"settings"`
}

type CapabilityResult struct {
	Token     string `json:"token"`
	JTI       string `json:"jti"`
	ExpiresAt int64  `json:"expiresAt"`
	Purpose   string `json:"purpose"`
	Audience  string `json:"audience"`
	Sub       string `json:"sub"`
}

type IssuedAccountToken struct {
	Token     string `json:"token"`
	ExpiresAt int64  `json:"expiresAt"`
	Purpose   string `json:"purpose"`
}

type ConfirmedAccountToken struct {
	Sub      string `json:"sub"`
	Username string `json:"username"`
	Purpose  string `json:"purpose"`
}

type AuthClient struct {
	ServiceURL string
	APIToken   string
	ClientID   string
	http       *HTTPClient
}

func NewAuthClient(serviceURL, apiToken, clientID string) *AuthClient {
	trimmedURL := strings.TrimRight(strings.TrimSpace(serviceURL), "/")
	return &AuthClient{ServiceURL: trimmedURL, APIToken: apiToken, ClientID: clientID, http: NewHTTPClient(serviceURL)}
}

func (a *AuthClient) serviceBearer() (string, error) {
	if a.APIToken == "" {
		return "", &ServiceError{Source: "auth", Status: 0, Message: "AUTH_API_TOKEN is not configured"}
	}
	return a.APIToken, nil
}

func (a *AuthClient) serviceRequest(ctx context.Context, method, path string, body any, clientIP string, timeout time.Duration) ([]byte, error) {
	bearer, err := a.serviceBearer()
	if err != nil {
		return nil, err
	}
	data, _, err := a.http.Do(ctx, "auth", RequestOptions{
		Method: method, Path: path, Body: body, Bearer: bearer, ClientIP: clientIP, Timeout: timeout,
	})
	return data, err
}

func (a *AuthClient) Health(ctx context.Context) error {
	_, _, err := a.http.Do(ctx, "auth", RequestOptions{Method: http.MethodGet, Path: "/healthz", Timeout: AuthHealthTimeout})
	return err
}

func (a *AuthClient) Login(ctx context.Context, identifier, password, clientIP string) (LoginResult, error) {
	data, _, err := a.http.Do(ctx, "auth", RequestOptions{
		Method: http.MethodPost, Path: "/auth/api/v1/sessions",
		Body:     map[string]any{"identifier": identifier, "password": password, "clientId": a.ClientID},
		ClientIP: clientIP, Timeout: AuthRequestTimeout,
	})
	if err != nil {
		return LoginResult{}, err
	}
	var out LoginResult
	if err := json.Unmarshal(data, &out); err != nil || out.SessionToken == "" || out.User.Sub == "" {
		return LoginResult{}, &ServiceError{Source: "auth", Status: 0, Message: "invalid auth service response"}
	}
	return out, nil
}

func (a *AuthClient) Logout(ctx context.Context, sessionToken string) error {
	_, _, err := a.http.Do(ctx, "auth", RequestOptions{
		Method: http.MethodDelete, Path: "/auth/api/v1/sessions/current",
		Bearer: sessionToken, Timeout: AuthRequestTimeout,
	})
	return err
}

func (a *AuthClient) CurrentSession(ctx context.Context, sessionToken string) (CurrentSession, error) {
	data, _, err := a.http.Do(ctx, "auth", RequestOptions{
		Method: http.MethodGet, Path: "/auth/api/v1/sessions/current",
		Bearer: sessionToken, Timeout: AuthRequestTimeout,
	})
	if err != nil {
		return CurrentSession{}, err
	}
	var out CurrentSession
	if err := json.Unmarshal(data, &out); err != nil || out.User.Sub == "" {
		return CurrentSession{}, &ServiceError{Source: "auth", Status: 0, Message: "invalid auth service response"}
	}
	return out, nil
}

func (a *AuthClient) UpdateOwnProfile(ctx context.Context, sessionToken, name, clientIP string) (IdentityUser, error) {
	data, _, err := a.http.Do(ctx, "auth", RequestOptions{
		Method: http.MethodPatch, Path: "/auth/api/v1/me",
		Body: map[string]any{"name": name}, Bearer: sessionToken, ClientIP: clientIP, Timeout: AuthOptionalTimeout,
	})
	if err != nil {
		return IdentityUser{}, err
	}
	var out IdentityUser
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) ListSessions(ctx context.Context, sessionToken string, limit, offset int) (SessionList, error) {
	data, _, err := a.http.Do(ctx, "auth", RequestOptions{
		Method: http.MethodGet, Path: fmt.Sprintf("/auth/api/v1/sessions?limit=%d&offset=%d", limit, offset),
		Bearer: sessionToken, Timeout: AuthRequestTimeout,
	})
	if err != nil {
		return SessionList{}, err
	}
	var out SessionList
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) RevokeSession(ctx context.Context, sessionToken, sessionID string) error {
	_, _, err := a.http.Do(ctx, "auth", RequestOptions{
		Method: http.MethodDelete, Path: "/auth/api/v1/sessions/" + url.PathEscape(sessionID),
		Bearer: sessionToken, Timeout: AuthRequestTimeout,
	})
	return err
}

func (a *AuthClient) RevokeOtherSessions(ctx context.Context, sessionToken string) error {
	_, _, err := a.http.Do(ctx, "auth", RequestOptions{
		Method: http.MethodPost, Path: "/auth/api/v1/sessions/revoke-others",
		Body: map[string]any{}, Bearer: sessionToken, Timeout: AuthRequestTimeout,
	})
	return err
}

func (a *AuthClient) MintCapability(ctx context.Context, sessionToken, purpose string, claims map[string]any, ttlSeconds int, timeout time.Duration) (CapabilityResult, error) {
	body := map[string]any{"purpose": purpose, "claims": claims}
	if ttlSeconds > 0 {
		body["ttlSeconds"] = ttlSeconds
	}
	if timeout <= 0 {
		timeout = 8 * time.Second
	}
	data, _, err := a.http.Do(ctx, "auth", RequestOptions{
		Method: http.MethodPost, Path: "/auth/api/v1/capabilities",
		Body: body, Bearer: sessionToken, Timeout: timeout,
	})
	if err != nil {
		return CapabilityResult{}, err
	}
	var out CapabilityResult
	if err := json.Unmarshal(data, &out); err != nil || out.Token == "" {
		return CapabilityResult{}, &ServiceError{Source: "auth", Status: 0, Message: "invalid auth service response"}
	}
	return out, nil
}

func (a *AuthClient) GetAuthConfig(ctx context.Context) (AuthConfig, error) {
	data, _, err := a.http.Do(ctx, "auth", RequestOptions{
		Method: http.MethodGet, Path: "/config", Timeout: AuthOptionalTimeout,
	})
	if err != nil {
		return AuthConfig{}, err
	}
	var out AuthConfig
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) GetAuthSettings(ctx context.Context) (AuthSettings, error) {
	data, err := a.serviceRequest(ctx, http.MethodGet, "/auth/api/v1/admin/settings", nil, "", AuthOptionalTimeout)
	if err != nil {
		return AuthSettings{}, err
	}
	var out AuthSettings
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) UpdateAuthSettings(ctx context.Context, patch map[string]float64) error {
	_, err := a.serviceRequest(ctx, http.MethodPatch, "/auth/api/v1/admin/settings", patch, "", AuthRequestTimeout)
	return err
}

func (a *AuthClient) ListUsers(ctx context.Context, limit, offset int) (IdentityList, error) {
	data, err := a.serviceRequest(ctx, http.MethodGet,
		fmt.Sprintf("/auth/api/v1/admin/users?limit=%d&offset=%d", limit, offset), nil, "", AuthRequestTimeout)
	if err != nil {
		return IdentityList{}, err
	}
	var out IdentityList
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) ListUsersParams(ctx context.Context, params url.Values) (IdentityList, error) {
	data, err := a.serviceRequest(ctx, http.MethodGet, "/auth/api/v1/admin/users?"+params.Encode(), nil, "", AuthRequestTimeout)
	if err != nil {
		return IdentityList{}, err
	}
	var out IdentityList
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) ListDeletedUsers(ctx context.Context, limit, offset int) (IdentityList, error) {
	data, err := a.serviceRequest(ctx, http.MethodGet,
		fmt.Sprintf("/auth/api/v1/admin/users?deleted=true&limit=%d&offset=%d", limit, offset), nil, "", AuthRequestTimeout)
	if err != nil {
		return IdentityList{}, err
	}
	var out IdentityList
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) FindUserByUsername(ctx context.Context, username string, deleted bool, timeout time.Duration) (*IdentityUser, error) {
	q := url.Values{}
	if deleted {
		q.Set("deleted", "true")
	}
	q.Set("username", username)
	q.Set("limit", "1")
	if timeout <= 0 {
		timeout = AuthOptionalTimeout
	}
	data, err := a.serviceRequest(ctx, http.MethodGet, "/auth/api/v1/admin/users?"+q.Encode(), nil, "", timeout)
	if err != nil {
		return nil, err
	}
	var out IdentityList
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, &ServiceError{Source: "auth", Message: "invalid auth service response"}
	}
	if len(out.Items) == 0 {
		return nil, nil
	}
	return &out.Items[0], nil
}

func (a *AuthClient) SearchUsers(ctx context.Context, query string, limit int) (IdentitySearchResult, error) {
	trimmed := strings.TrimSpace(query)
	if trimmed == "" || len([]byte(trimmed)) > AuthUserSearchMaxByte {
		return IdentitySearchResult{}, &ServiceError{Source: "auth", Status: 0, Message: "invalid auth user search query"}
	}
	if limit == 0 {
		limit = AuthUserSearchMax
	}
	if limit < 1 || limit > AuthUserSearchMax {
		return IdentitySearchResult{}, &ServiceError{Source: "auth", Status: 0, Message: "invalid auth user limit"}
	}
	q := url.Values{}
	q.Set("q", trimmed)
	q.Set("limit", strconv.Itoa(limit))
	page, err := a.ListUsersParams(ctx, q)
	if err != nil {
		return IdentitySearchResult{}, err
	}
	return IdentitySearchResult{
		Items: page.Items, Total: page.Total, Limit: page.Limit,
		Truncated: page.Total > len(page.Items) || page.NextCursor != nil,
	}, nil
}

func (a *AuthClient) GetUser(ctx context.Context, sub string) (IdentityUser, error) {
	data, err := a.serviceRequest(ctx, http.MethodGet, "/auth/api/v1/admin/users/"+url.PathEscape(sub), nil, "", AuthRequestTimeout)
	if err != nil {
		return IdentityUser{}, err
	}
	var out IdentityUser
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) CreateUser(ctx context.Context, username, name, password string) (IdentityUser, error) {
	data, err := a.serviceRequest(ctx, http.MethodPost, "/auth/api/v1/admin/users",
		map[string]any{"username": username, "name": name, "password": password}, "", AuthRequestTimeout)
	if err != nil {
		return IdentityUser{}, err
	}
	var out IdentityUser
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) DeleteUser(ctx context.Context, sub string) error {
	_, err := a.serviceRequest(ctx, http.MethodDelete, "/auth/api/v1/admin/users/"+url.PathEscape(sub), nil, "", AuthRequestTimeout)
	return err
}

func (a *AuthClient) PurgeUser(ctx context.Context, sub string) error {
	_, err := a.serviceRequest(ctx, http.MethodDelete, "/auth/api/v1/admin/users/"+url.PathEscape(sub)+"?purge=true", nil, "", AuthRequestTimeout)
	return err
}

func (a *AuthClient) ResetUserPassword(ctx context.Context, sub, password string) (bool, error) {
	data, err := a.serviceRequest(ctx, http.MethodPost, "/auth/api/v1/admin/users/"+url.PathEscape(sub)+"/password",
		map[string]any{"password": password}, "", AuthRequestTimeout)
	if err != nil {
		return false, err
	}
	var out struct {
		Success bool `json:"success"`
		Changed bool `json:"changed"`
	}
	return out.Changed, json.Unmarshal(data, &out)
}

func (a *AuthClient) SetUserActive(ctx context.Context, sub string, active bool) error {
	_, err := a.serviceRequest(ctx, http.MethodPatch, "/auth/api/v1/admin/users/"+url.PathEscape(sub),
		map[string]any{"isActive": active}, "", AuthRequestTimeout)
	return err
}

func (a *AuthClient) BanUser(ctx context.Context, sub string, durationSeconds int64, reason string) error {
	body := map[string]any{"durationSeconds": durationSeconds}
	if reason != "" {
		body["reason"] = reason
	}
	_, err := a.serviceRequest(ctx, http.MethodPost, "/auth/api/v1/admin/users/"+url.PathEscape(sub)+"/ban", body, "", AuthRequestTimeout)
	return err
}

func (a *AuthClient) UnbanUser(ctx context.Context, sub string) error {
	_, err := a.serviceRequest(ctx, http.MethodPost, "/auth/api/v1/admin/users/"+url.PathEscape(sub)+"/unban", map[string]any{}, "", AuthRequestTimeout)
	return err
}

func (a *AuthClient) ListUserSessions(ctx context.Context, sub string, limit, offset int) (SessionList, error) {
	data, err := a.serviceRequest(ctx, http.MethodGet,
		fmt.Sprintf("/auth/api/v1/admin/users/%s/sessions?limit=%d&offset=%d", url.PathEscape(sub), limit, offset),
		nil, "", AuthRequestTimeout)
	if err != nil {
		return SessionList{}, err
	}
	var out SessionList
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) RevokeUserSession(ctx context.Context, sub, sessionID string) error {
	_, err := a.serviceRequest(ctx, http.MethodDelete,
		"/auth/api/v1/admin/users/"+url.PathEscape(sub)+"/sessions/"+url.PathEscape(sessionID), nil, "", AuthRequestTimeout)
	return err
}

func (a *AuthClient) RevokeUserSessions(ctx context.Context, sub string) error {
	_, err := a.serviceRequest(ctx, http.MethodPost,
		"/auth/api/v1/admin/users/"+url.PathEscape(sub)+"/sessions/revoke-all", map[string]any{}, "", AuthRequestTimeout)
	return err
}

func (a *AuthClient) IssueAccountToken(ctx context.Context, sub, purpose string, ttlSeconds int) (IssuedAccountToken, error) {
	body := map[string]any{"purpose": purpose}
	if ttlSeconds > 0 {
		body["ttlSeconds"] = ttlSeconds
	}
	data, err := a.serviceRequest(ctx, http.MethodPost,
		"/auth/api/v1/admin/users/"+url.PathEscape(sub)+"/account-tokens", body, "", AuthRequestTimeout)
	if err != nil {
		return IssuedAccountToken{}, err
	}
	var out IssuedAccountToken
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) ConfirmAccountToken(ctx context.Context, token, purpose, clientIP string) (ConfirmedAccountToken, error) {
	data, err := a.serviceRequest(ctx, http.MethodPost, "/auth/api/v1/admin/account-tokens/confirm",
		map[string]any{"token": token, "purpose": purpose}, clientIP, AuthRequestTimeout)
	if err != nil {
		return ConfirmedAccountToken{}, err
	}
	var out ConfirmedAccountToken
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) GetStats(ctx context.Context) (AuthStats, error) {
	data, err := a.serviceRequest(ctx, http.MethodGet, "/auth/api/v1/admin/stats", nil, "", AuthRequestTimeout)
	if err != nil {
		return AuthStats{}, err
	}
	var out AuthStats
	return out, json.Unmarshal(data, &out)
}

func (a *AuthClient) EnsureFirstPartyClient(ctx context.Context, name string, audiences []string) error {
	existing, err := a.findClient(ctx, a.ClientID)
	if err != nil {
		return err
	}
	if existing != nil {
		return nil
	}
	body := map[string]any{
		"name": name, "kind": "first_party", "enabled": true,
		"audiences": audiences, "scopes": map[string]any{},
	}
	_, err = a.serviceRequest(ctx, http.MethodPut, "/auth/api/v1/admin/clients/"+url.PathEscape(a.ClientID), body, "", AuthRequestTimeout)
	return err
}

func (a *AuthClient) findClient(ctx context.Context, clientID string) (map[string]any, error) {
	data, err := a.serviceRequest(ctx, http.MethodGet, "/auth/api/v1/admin/clients/"+url.PathEscape(clientID), nil, "", AuthRequestTimeout)
	if err != nil {
		if se, ok := IsServiceError(err); ok && se.Status == 404 {
			return nil, nil
		}
		return nil, err
	}
	var out map[string]any
	return out, json.Unmarshal(data, &out)
}

type AuthClientInfo struct {
	ClientID      string              `json:"clientId"`
	Name          string              `json:"name"`
	Kind          string              `json:"kind"`
	Enabled       bool                `json:"enabled"`
	CanIntrospect bool                `json:"canIntrospect"`
	CreatedAt     string              `json:"createdAt"`
	UpdatedAt     string              `json:"updatedAt"`
	Audiences     []string            `json:"audiences"`
	Scopes        map[string][]string `json:"scopes"`
}

type UpsertClientInput struct {
	Name      string              `json:"name"`
	Kind      string              `json:"kind"`
	Enabled   bool                `json:"enabled"`
	Audiences []string            `json:"audiences"`
	Scopes    map[string][]string `json:"scopes"`
}

// FindClient reads a client row and returns nil when it does not exist.
func (a *AuthClient) FindClient(ctx context.Context, clientID string) (*AuthClientInfo, error) {
	data, err := a.serviceRequest(ctx, http.MethodGet, "/auth/api/v1/admin/clients/"+url.PathEscape(clientID), nil, "", AuthRequestTimeout)
	if err != nil {
		if se, ok := IsServiceError(err); ok && se.Status == http.StatusNotFound {
			return nil, nil
		}
		return nil, err
	}
	var out AuthClientInfo
	if err := json.Unmarshal(data, &out); err != nil || out.ClientID == "" {
		return nil, &ServiceError{Source: "auth", Status: 0, Message: "invalid auth service response"}
	}
	if out.Audiences == nil {
		out.Audiences = []string{}
	}
	if out.Scopes == nil {
		out.Scopes = map[string][]string{}
	}
	return &out, nil
}

func (a *AuthClient) UpsertClient(ctx context.Context, clientID string, input UpsertClientInput) (AuthClientInfo, error) {
	data, err := a.serviceRequest(ctx, http.MethodPut, "/auth/api/v1/admin/clients/"+url.PathEscape(clientID), input, "", AuthRequestTimeout)
	if err != nil {
		return AuthClientInfo{}, err
	}
	var out AuthClientInfo
	if err := json.Unmarshal(data, &out); err != nil || out.ClientID == "" {
		return AuthClientInfo{}, &ServiceError{Source: "auth", Status: 0, Message: "invalid auth service response"}
	}
	if out.Audiences == nil {
		out.Audiences = []string{}
	}
	if out.Scopes == nil {
		out.Scopes = map[string][]string{}
	}
	return out, nil
}

type CapabilityPurpose struct {
	Name                 string          `json:"name"`
	Audience             string          `json:"audience"`
	Description          string          `json:"description"`
	DefaultTTLSeconds    float64         `json:"defaultTtlSeconds"`
	MaxTTLSeconds        float64         `json:"maxTtlSeconds"`
	ClaimSchema          json.RawMessage `json:"claimSchema"`
	Revocable            bool            `json:"revocable"`
	RequireIntrospection bool            `json:"requireIntrospection"`
	MaxMintsPerMinute    float64         `json:"maxMintsPerMinute"`
	Enabled              bool            `json:"enabled"`
	CreatedAt            string          `json:"createdAt"`
	UpdatedAt            string          `json:"updatedAt"`
	ServiceMinters       []string        `json:"serviceMinters"`
	SessionMinters       []string        `json:"sessionMinters"`
}

type CapabilityPurposeInput struct {
	Audience             string          `json:"audience"`
	Description          *string         `json:"description,omitempty"`
	DefaultTTLSeconds    float64         `json:"defaultTtlSeconds"`
	MaxTTLSeconds        float64         `json:"maxTtlSeconds"`
	ClaimSchema          json.RawMessage `json:"claimSchema"`
	Revocable            bool            `json:"revocable"`
	RequireIntrospection bool            `json:"requireIntrospection"`
	MaxMintsPerMinute    float64         `json:"maxMintsPerMinute"`
	Enabled              bool            `json:"enabled"`
	ServiceMinters       []string        `json:"serviceMinters"`
	SessionMinters       []string        `json:"sessionMinters"`
}

func parseCapabilityPurpose(data []byte) (CapabilityPurpose, error) {
	var out CapabilityPurpose
	if err := json.Unmarshal(data, &out); err != nil {
		return CapabilityPurpose{}, &ServiceError{Source: "auth", Status: 0, Message: "invalid auth service response"}
	}
	if out.Name == "" || out.Audience == "" {
		return CapabilityPurpose{}, &ServiceError{Source: "auth", Status: 0, Message: "invalid auth service response"}
	}
	schema := strings.TrimSpace(string(out.ClaimSchema))
	if schema == "" {
		return CapabilityPurpose{}, &ServiceError{Source: "auth", Status: 0, Message: "invalid auth service response"}
	}
	if schema[0] == '"' {
		var encoded string
		if err := json.Unmarshal(out.ClaimSchema, &encoded); err != nil || !json.Valid([]byte(encoded)) {
			return CapabilityPurpose{}, &ServiceError{Source: "auth", Status: 0, Message: "invalid auth service response"}
		}
		out.ClaimSchema = json.RawMessage(encoded)
	} else if !json.Valid(out.ClaimSchema) {
		return CapabilityPurpose{}, &ServiceError{Source: "auth", Status: 0, Message: "invalid auth service response"}
	}
	if out.ServiceMinters == nil {
		out.ServiceMinters = []string{}
	}
	if out.SessionMinters == nil {
		out.SessionMinters = []string{}
	}
	return out, nil
}

func (a *AuthClient) GetCapabilityPurpose(ctx context.Context, name string) (*CapabilityPurpose, error) {
	data, err := a.serviceRequest(ctx, http.MethodGet, "/auth/api/v1/admin/capability-purposes/"+url.PathEscape(name), nil, "", AuthRequestTimeout)
	if err != nil {
		if se, ok := IsServiceError(err); ok && se.Status == http.StatusNotFound {
			return nil, nil
		}
		return nil, err
	}
	out, err := parseCapabilityPurpose(data)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

func (a *AuthClient) UpsertCapabilityPurpose(ctx context.Context, name string, input CapabilityPurposeInput) (CapabilityPurpose, error) {
	data, err := a.serviceRequest(ctx, http.MethodPut, "/auth/api/v1/admin/capability-purposes/"+url.PathEscape(name), input, "", AuthRequestTimeout)
	if err != nil {
		return CapabilityPurpose{}, err
	}
	return parseCapabilityPurpose(data)
}

func (a *AuthClient) AddCapabilityPurposeMinters(ctx context.Context, name string, sessionAdditions, serviceAdditions []string) (CapabilityPurpose, error) {
	current, err := a.GetCapabilityPurpose(ctx, name)
	if err != nil {
		return CapabilityPurpose{}, err
	}
	if current == nil {
		return CapabilityPurpose{}, &ServiceError{Source: "auth", Status: http.StatusNotFound, Code: "not_found", Message: "not_found"}
	}
	union := func(existing, additions []string) []string {
		out := make([]string, 0, len(existing)+len(additions))
		seen := map[string]bool{}
		for _, value := range existing {
			if !seen[value] {
				seen[value] = true
				out = append(out, value)
			}
		}
		for _, value := range additions {
			if !seen[value] {
				seen[value] = true
				out = append(out, value)
			}
		}
		return out
	}
	serviceMinters := union(current.ServiceMinters, serviceAdditions)
	sessionMinters := union(current.SessionMinters, sessionAdditions)
	if len(serviceMinters) == len(current.ServiceMinters) && len(sessionMinters) == len(current.SessionMinters) {
		return *current, nil
	}
	data, err := a.serviceRequest(ctx, http.MethodPut, "/auth/api/v1/admin/capability-purposes/"+url.PathEscape(name)+"/minters",
		map[string]any{"serviceMinters": serviceMinters, "sessionMinters": sessionMinters}, "", AuthRequestTimeout)
	if err != nil {
		return CapabilityPurpose{}, err
	}
	return parseCapabilityPurpose(data)
}
