package clients

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type ServiceError struct {
	Source      string
	Status      int
	Code        string
	Message     string
	TimedOut    bool
	RetryAfter  int
	BannedUntil *int64
}

func (e *ServiceError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	if e.Code != "" {
		return e.Code
	}
	return fmt.Sprintf("%s service request failed (%d)", e.Source, e.Status)
}

func IsServiceError(err error) (*ServiceError, bool) {
	var se *ServiceError
	ok := errors.As(err, &se)
	return se, ok
}

type HTTPClient struct {
	baseURL string
	client  *http.Client
}

func NewHTTPClient(baseURL string) *HTTPClient {
	return &HTTPClient{baseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"), client: &http.Client{}}
}

type RequestOptions struct {
	Method      string
	Path        string
	Body        any
	RawBody     io.Reader
	ContentType string
	Bearer      string
	ClientIP    string
	Headers     map[string]string
	Timeout     time.Duration
	NoStore     bool
}

// Do sends a bounded HTTP request and returns the raw response body for a 2xx
// status. Non-2xx statuses are converted to *ServiceError with the service
// error code parsed from JSON when present.
func (c *HTTPClient) Do(ctx context.Context, source string, opts RequestOptions) ([]byte, int, error) {
	data, status, _, err := c.DoResponse(ctx, source, opts)
	return data, status, err
}

// DoResponse is Do with the response headers exposed to callers that need
// protocol metadata such as Retry-After on accepted responses.
func (c *HTTPClient) DoResponse(ctx context.Context, source string, opts RequestOptions) ([]byte, int, http.Header, error) {
	if c == nil || strings.TrimSpace(c.baseURL) == "" {
		return nil, 0, nil, &ServiceError{Source: source, Status: 0, Code: "not_configured", Message: source + " service URL is not configured"}
	}
	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	var body io.Reader
	if opts.Body != nil {
		raw, err := json.Marshal(opts.Body)
		if err != nil {
			return nil, 0, nil, err
		}
		body = bytes.NewReader(raw)
	} else if opts.RawBody != nil {
		body = opts.RawBody
	}
	req, err := http.NewRequestWithContext(reqCtx, opts.Method, c.baseURL+opts.Path, body)
	if err != nil {
		return nil, 0, nil, err
	}
	if opts.Body != nil {
		req.Header.Set("Content-Type", "application/json")
	} else if opts.ContentType != "" {
		req.Header.Set("Content-Type", opts.ContentType)
	}
	if opts.Bearer != "" {
		req.Header.Set("Authorization", "Bearer "+opts.Bearer)
	}
	if opts.ClientIP != "" {
		req.Header.Set("X-Client-IP", opts.ClientIP)
	}
	for key, value := range opts.Headers {
		req.Header.Set(key, value)
	}
	if opts.NoStore {
		req.Header.Set("Cache-Control", "no-store")
	}
	resp, err := c.client.Do(req)
	if err != nil {
		timedOut := errors.Is(err, context.DeadlineExceeded) || strings.Contains(err.Error(), "Client.Timeout")
		return nil, 0, nil, &ServiceError{Source: source, TimedOut: timedOut, Message: source + " service unavailable"}
	}
	defer resp.Body.Close()
	data, readErr := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if readErr != nil {
		return nil, resp.StatusCode, resp.Header, &ServiceError{Source: source, Status: resp.StatusCode, Message: source + " service unavailable"}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		code := strings.TrimSpace(string(data))
		var parsed struct {
			Error       string `json:"error"`
			BannedUntil *int64 `json:"bannedUntil"`
		}
		if json.Unmarshal(data, &parsed) == nil && parsed.Error != "" {
			code = parsed.Error
		}
		retryAfter, _ := strconv.Atoi(strings.TrimSpace(resp.Header.Get("Retry-After")))
		se := &ServiceError{Source: source, Status: resp.StatusCode, Code: code, Message: code, RetryAfter: retryAfter, BannedUntil: parsed.BannedUntil}
		if resp.StatusCode == http.StatusTooManyRequests {
			se.Message = "rate_limited"
		}
		return data, resp.StatusCode, resp.Header, se
	}
	return data, resp.StatusCode, resp.Header, nil
}
