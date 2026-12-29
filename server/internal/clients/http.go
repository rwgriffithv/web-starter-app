package clients

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

type ServiceError struct {
	Source      string
	Status      int
	Code        string
	Message     string
	TimedOut    bool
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
	return &HTTPClient{baseURL: strings.TrimRight(baseURL, "/"), client: &http.Client{}}
}

type RequestOptions struct {
	Method      string
	Path        string
	Body        any
	RawBody     io.Reader
	ContentType string
	Bearer      string
	ClientIP    string
	Timeout     time.Duration
	NoStore     bool
}

// Do sends a bounded HTTP request and returns the raw response body for a 2xx
// status. Non-2xx statuses are converted to *ServiceError with the service
// error code parsed from JSON when present.
func (c *HTTPClient) Do(ctx context.Context, source string, opts RequestOptions) ([]byte, int, error) {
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
			return nil, 0, err
		}
		body = bytes.NewReader(raw)
	} else if opts.RawBody != nil {
		body = opts.RawBody
	}
	req, err := http.NewRequestWithContext(reqCtx, opts.Method, c.baseURL+opts.Path, body)
	if err != nil {
		return nil, 0, err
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
	if opts.NoStore {
		req.Header.Set("Cache-Control", "no-store")
	}
	resp, err := c.client.Do(req)
	if err != nil {
		timedOut := errors.Is(err, context.DeadlineExceeded) || strings.Contains(err.Error(), "Client.Timeout")
		return nil, 0, &ServiceError{Source: source, TimedOut: timedOut, Message: source + " service unavailable"}
	}
	defer resp.Body.Close()
	data, readErr := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if readErr != nil {
		return nil, resp.StatusCode, &ServiceError{Source: source, Status: resp.StatusCode, Message: source + " service unavailable"}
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
		se := &ServiceError{Source: source, Status: resp.StatusCode, Code: code, Message: code, BannedUntil: parsed.BannedUntil}
		if resp.StatusCode == http.StatusTooManyRequests {
			se.Message = "rate_limited"
		}
		return data, resp.StatusCode, se
	}
	return data, resp.StatusCode, nil
}
