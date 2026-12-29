package clients

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	MessageReadTimeout     = 3 * time.Second
	MessageMutationTimeout = 10 * time.Second
	MessageGCTimeout       = 12 * time.Second
)

var safeMessageCode = regexp.MustCompile(`^[a-z0-9_]+$`)

// MessageError is the normalized message-client error (source, status, safe
// code, retry-after, timeout flag).
type MessageError struct {
	Source            string
	Status            int
	Code              string
	Message           string
	RetryAfterSeconds *int
	TimedOut          bool
}

func (e *MessageError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return fmt.Sprintf("message request failed (%s:%d:%s)", e.Source, e.Status, e.Code)
}

func (e *MessageError) ErrCode() string { return e.Code }

func IsMessageError(err error) (*MessageError, bool) {
	var me *MessageError
	ok := errors.As(err, &me)
	return me, ok
}

func messageCodeError(source string, status int, code string) *MessageError {
	return &MessageError{Source: source, Status: status, Code: code}
}

func normalizeAuthError(err error, operation string) *MessageError {
	var me *MessageError
	if errors.As(err, &me) {
		return me
	}
	var se *ServiceError
	if !errors.As(err, &se) {
		return messageCodeError("auth", 0, "auth_unavailable")
	}
	status := se.Status
	switch operation {
	case "mint":
		if status == http.StatusUnauthorized {
			return messageCodeError("auth", status, "session_invalid")
		}
		if status == http.StatusBadRequest || status == http.StatusForbidden {
			return messageCodeError("auth", status, "auth_contract_error")
		}
		if status == http.StatusTooManyRequests {
			return messageCodeError("auth", status, "rate_limited")
		}
		return messageCodeError("auth", status, "auth_unavailable")
	case "lookup":
		if status == http.StatusNotFound {
			return messageCodeError("auth", status, "not_found")
		}
		if status == http.StatusUnauthorized || status == http.StatusForbidden {
			return messageCodeError("auth", status, "auth_contract_error")
		}
		if status == http.StatusTooManyRequests {
			return messageCodeError("auth", status, "rate_limited")
		}
		return messageCodeError("auth", status, "auth_unavailable")
	default:
		if status == http.StatusUnauthorized || status == http.StatusForbidden {
			return messageCodeError("auth", status, "session_invalid")
		}
		if status == http.StatusBadRequest {
			code := se.Code
			if !safeMessageCode.MatchString(code) {
				code = "http_400"
			}
			return messageCodeError("auth", status, code)
		}
		if status == http.StatusTooManyRequests {
			return messageCodeError("auth", status, "rate_limited")
		}
		return messageCodeError("auth", status, "auth_unavailable")
	}
}

type MessageClient struct {
	ServiceURL string
	APIToken   string
	Auth       *AuthClient
	http       *HTTPClient
}

func NewMessageClient(serviceURL, apiToken string, auth *AuthClient) *MessageClient {
	return &MessageClient{
		ServiceURL: strings.TrimRight(serviceURL, "/"),
		APIToken:   apiToken,
		Auth:       auth,
		http:       NewHTTPClient(serviceURL),
	}
}

func (m *MessageClient) requireService() error {
	if m.ServiceURL == "" {
		return &MessageError{Source: "config", Code: "not_configured"}
	}
	if m.APIToken == "" {
		return &MessageError{Source: "config", Code: "not_configured"}
	}
	return nil
}

func (m *MessageClient) Do(ctx context.Context, method, path string, body any, bearer string, timeout time.Duration) (json.RawMessage, error) {
	if bearer == "" {
		bearer = m.APIToken
	}
	if bearer == "" {
		return nil, &ServiceError{Source: "message", Message: "MESSAGE_API_TOKEN is not configured"}
	}
	if timeout <= 0 {
		timeout = MessageMutationTimeout
	}
	data, _, err := m.http.Do(ctx, "message", RequestOptions{
		Method: method, Path: path, Body: body, Bearer: bearer, Timeout: timeout,
	})
	if err != nil {
		return nil, err
	}
	return json.RawMessage(data), nil
}

func parseRetryAfter(value string) *int {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	if !regexp.MustCompile(`^\d+$`).MatchString(trimmed) {
		return nil
	}
	seconds, err := strconv.Atoi(trimmed)
	if err != nil || seconds < 1 {
		return nil
	}
	return &seconds
}

func errorCodeFromBody(body []byte, status int) string {
	var parsed map[string]any
	if err := json.Unmarshal(body, &parsed); err != nil {
		if status == http.StatusTooManyRequests {
			return "rate_limited"
		}
		return "http_" + strconv.Itoa(status)
	}
	if raw, ok := parsed["error"].(string); ok && safeMessageCode.MatchString(raw) {
		if status == http.StatusTooManyRequests {
			if raw == "fanout_backlog_full" || raw == "audience_limit" {
				return raw
			}
			return "rate_limited"
		}
		return raw
	}
	if status == http.StatusTooManyRequests {
		return "rate_limited"
	}
	return "http_" + strconv.Itoa(status)
}

func (m *MessageClient) messageRequest(ctx context.Context, method, path string, body any, authKind, token string, timeout time.Duration, guard func(any) bool) ([]byte, error) {
	if m.ServiceURL == "" {
		return nil, &MessageError{Source: "config", Code: "not_configured"}
	}
	if timeout <= 0 {
		timeout = MessageMutationTimeout
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, &MessageError{Source: "message", Code: "invalid_request"}
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(reqCtx, method, m.ServiceURL+path, reader)
	if err != nil {
		return nil, &MessageError{Source: "message", Code: "unavailable"}
	}
	req.Header.Set("Accept", "application/json")
	if authKind == "capability" {
		req.Header.Set("Authorization", "Capability "+token)
	} else {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Cache-Control", "no-store")
	resp, err := m.http.client.Do(req)
	if err != nil {
		timedOut := errors.Is(err, context.DeadlineExceeded) || errors.Is(reqCtx.Err(), context.DeadlineExceeded)
		if timedOut {
			return nil, &MessageError{Source: "message", Code: "timeout", TimedOut: true}
		}
		return nil, &MessageError{Source: "message", Code: "unavailable"}
	}
	defer resp.Body.Close()
	data, readErr := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if readErr != nil {
		return nil, &MessageError{Source: "message", Code: "unavailable"}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		me := &MessageError{
			Source: "message", Status: resp.StatusCode,
			Code:              errorCodeFromBody(data, resp.StatusCode),
			RetryAfterSeconds: parseRetryAfter(resp.Header.Get("Retry-After")),
		}
		return nil, me
	}
	var parsed any
	if err := json.Unmarshal(data, &parsed); err != nil {
		return nil, &MessageError{Source: "message", Status: 0, Code: "invalid_response"}
	}
	if guard != nil && !guard(parsed) {
		return nil, &MessageError{Source: "message", Status: 0, Code: "invalid_response"}
	}
	return data, nil
}

func (m *MessageClient) adminRequest(ctx context.Context, method, path string, body any, timeout time.Duration, guard func(any) bool) ([]byte, error) {
	if err := m.requireService(); err != nil {
		return nil, err
	}
	return m.messageRequest(ctx, method, path, body, "service", m.APIToken, timeout, guard)
}

func (m *MessageClient) capabilityRequest(ctx context.Context, method, path string, body any, sessionToken, purpose string, claims map[string]any, timeout time.Duration, guard func(any) bool) ([]byte, error) {
	if sessionToken == "" {
		return nil, &MessageError{Source: "auth", Code: "session_invalid"}
	}
	if m.Auth == nil {
		return nil, &MessageError{Source: "config", Code: "not_configured"}
	}
	capResult, err := m.Auth.MintCapability(ctx, sessionToken, purpose, claims, 0, timeout)
	if err != nil {
		return nil, normalizeAuthError(err, "mint")
	}
	if capResult.Token == "" {
		return nil, &MessageError{Source: "message", Status: 0, Code: "invalid_request"}
	}
	return m.messageRequest(ctx, method, path, body, "capability", capResult.Token, timeout, guard)
}
