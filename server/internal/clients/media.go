package clients

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	MediaReadTimeout     = 3 * time.Second
	MediaMutationTimeout = 10 * time.Second
	MediaUploadTimeout   = 10 * time.Minute
	MediaUploadMin       = 256 * 1024
)

type MediaClient struct {
	ServiceURL string
	APIToken   string
	Namespace  string
	http       *HTTPClient
}

func NewMediaClient(serviceURL, apiToken string) *MediaClient {
	return &MediaClient{ServiceURL: strings.TrimRight(serviceURL, "/"), APIToken: apiToken, Namespace: envOr("MEDIA_REF_NAMESPACE", "web-starter-app"), http: NewHTTPClient(serviceURL)}
}

func envOr(key, fallback string) string {
	if value := strings.TrimSpace(getenv(key)); value != "" {
		return value
	}
	return fallback
}

func (m *MediaClient) Do(ctx context.Context, method, path string, body any, timeout time.Duration) (json.RawMessage, error) {
	if m.APIToken == "" {
		return nil, &ServiceError{Source: "media", Status: 0, Message: "MEDIA_API_TOKEN is not configured"}
	}
	if timeout <= 0 {
		timeout = MediaMutationTimeout
	}
	data, _, err := m.http.Do(ctx, "media", RequestOptions{
		Method: method, Path: path, Body: body, Bearer: m.APIToken, Timeout: timeout,
	})
	if err != nil {
		return nil, err
	}
	return json.RawMessage(data), nil
}

func (m *MediaClient) DoRaw(ctx context.Context, opts RequestOptions) (json.RawMessage, error) {
	if m.APIToken == "" {
		return nil, &ServiceError{Source: "media", Status: 0, Message: "MEDIA_API_TOKEN is not configured"}
	}
	opts.Bearer = m.APIToken
	data, _, err := m.http.Do(ctx, "media", opts)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(data), nil
}

// UploadMedia streams the request body to the media service without buffering.
func (m *MediaClient) UploadMedia(ctx context.Context, body io.Reader, filename, contentType, visibility string, allowedKinds []string, timeout time.Duration) (json.RawMessage, error) {
	if m.APIToken == "" {
		return nil, &ServiceError{Source: "media", Status: 0, Message: "MEDIA_API_TOKEN is not configured"}
	}
	if timeout <= 0 {
		timeout = MediaUploadTimeout
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.ServiceURL+"/media/api/v1/media", body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+m.APIToken)
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("X-Filename-B64", base64.RawURLEncoding.EncodeToString([]byte(filename)))
	req.Header.Set("X-Visibility", visibility)
	if len(allowedKinds) > 0 {
		req.Header.Set("X-Allowed-Kinds", strings.Join(allowedKinds, ","))
	}
	client := &http.Client{Timeout: timeout}
	resp, err := client.Do(req)
	if err != nil {
		timedOut := errors.Is(err, context.DeadlineExceeded)
		var netErr net.Error
		if errors.As(err, &netErr) && netErr.Timeout() {
			timedOut = true
		}
		message := "media service unavailable"
		if timedOut {
			message = "media service timeout"
		}
		return nil, &ServiceError{Source: "media", TimedOut: timedOut, Message: message}
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		code := strings.TrimSpace(string(data))
		var parsed struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(data, &parsed) == nil && parsed.Error != "" {
			code = parsed.Error
		}
		return nil, &ServiceError{Source: "media", Status: resp.StatusCode, Code: code, Message: code}
	}
	return json.RawMessage(data), nil
}

func (m *MediaClient) GetAsset(ctx context.Context, id string) (json.RawMessage, error) {
	return m.Do(ctx, http.MethodGet, "/media/api/v1/media/"+url.PathEscape(id), nil, MediaReadTimeout)
}
func (m *MediaClient) GetManifest(ctx context.Context, id string) (json.RawMessage, error) {
	return m.Do(ctx, http.MethodGet, "/media/api/v1/manifests/"+url.PathEscape(id), nil, MediaReadTimeout)
}
func (m *MediaClient) GetManifests(ctx context.Context, ids []string) (json.RawMessage, error) {
	return m.Do(ctx, http.MethodPost, "/media/api/v1/manifests", map[string]any{"assetIds": ids}, MediaReadTimeout)
}
func (m *MediaClient) GetReference(ctx context.Context, namespace, key string) (json.RawMessage, error) {
	path := "/media/api/v1/refs/" + url.PathEscape(namespace) + "/" + url.PathEscape(key)
	return m.Do(ctx, http.MethodGet, path, nil, MediaReadTimeout)
}
func (m *MediaClient) PutReference(ctx context.Context, namespace, key, assetID string, payload any, tags []string) (json.RawMessage, error) {
	path := "/media/api/v1/refs/" + url.PathEscape(namespace) + "/" + url.PathEscape(key)
	body := map[string]any{"assetId": assetID, "payload": payload}
	if tags != nil {
		body["tags"] = tags
	}
	return m.Do(ctx, http.MethodPut, path, body, MediaMutationTimeout)
}
func (m *MediaClient) ReplaceReferenceTags(ctx context.Context, namespace, key string, tagIDs, tagNames []string) (json.RawMessage, error) {
	path := "/media/api/v1/refs/" + url.PathEscape(namespace) + "/" + url.PathEscape(key) + "/tags"
	if tagIDs == nil {
		tagIDs = []string{}
	}
	if tagNames == nil {
		tagNames = []string{}
	}
	return m.Do(ctx, http.MethodPut, path, map[string]any{"tagIds": tagIDs, "tagNames": tagNames}, MediaMutationTimeout)
}
func (m *MediaClient) DeleteReference(ctx context.Context, namespace, key string) error {
	path := "/media/api/v1/refs/" + url.PathEscape(namespace) + "/" + url.PathEscape(key)
	_, err := m.Do(ctx, http.MethodDelete, path, nil, MediaMutationTimeout)
	if se, ok := err.(*ServiceError); ok && se.Status == 404 {
		return nil
	}
	return err
}
func (m *MediaClient) DeleteMedia(ctx context.Context, id string) error {
	_, err := m.Do(ctx, http.MethodDelete, "/media/api/v1/media/"+url.PathEscape(id), nil, MediaMutationTimeout)
	if se, ok := err.(*ServiceError); ok && se.Status == 404 {
		return nil
	}
	return err
}
func (m *MediaClient) ListReferences(ctx context.Context, namespace, prefix, tag, q, visibility string, kinds []string, limit, offset int) (json.RawMessage, error) {
	params := url.Values{"namespace": {namespace}}
	if prefix != "" {
		params.Set("prefix", prefix)
	}
	if tag != "" {
		params.Set("tag", tag)
	}
	if q != "" {
		params.Set("q", q)
	}
	if visibility != "" {
		params.Set("visibility", visibility)
	}
	for _, kind := range kinds {
		params.Add("kind", kind)
	}
	if limit > 0 {
		params.Set("limit", strconv.Itoa(limit))
	}
	if offset > 0 {
		params.Set("offset", strconv.Itoa(offset))
	}
	return m.Do(ctx, http.MethodGet, "/media/api/v1/refs?"+params.Encode(), nil, MediaReadTimeout)
}
func (m *MediaClient) ListTags(ctx context.Context, namespace, q string, limit, offset int) (json.RawMessage, error) {
	params := url.Values{"namespace": {namespace}}
	if q != "" {
		params.Set("q", q)
	}
	if limit > 0 {
		params.Set("limit", strconv.Itoa(limit))
	}
	if offset > 0 {
		params.Set("offset", strconv.Itoa(offset))
	}
	return m.Do(ctx, http.MethodGet, "/media/api/v1/tags?"+params.Encode(), nil, MediaReadTimeout)
}
func (m *MediaClient) GetTag(ctx context.Context, id string) (json.RawMessage, error) {
	return m.Do(ctx, http.MethodGet, "/media/api/v1/tags/"+url.PathEscape(id), nil, MediaReadTimeout)
}
func (m *MediaClient) CreateTag(ctx context.Context, namespace, name string) (json.RawMessage, error) {
	return m.Do(ctx, http.MethodPost, "/media/api/v1/tags", map[string]any{"namespace": namespace, "name": name}, MediaMutationTimeout)
}
func (m *MediaClient) RenameTag(ctx context.Context, id, name string) (json.RawMessage, error) {
	return m.Do(ctx, http.MethodPatch, "/media/api/v1/tags/"+url.PathEscape(id), map[string]any{"name": name}, MediaMutationTimeout)
}
func (m *MediaClient) DeleteTag(ctx context.Context, id string) error {
	_, err := m.Do(ctx, http.MethodDelete, "/media/api/v1/tags/"+url.PathEscape(id), nil, MediaMutationTimeout)
	return err
}
func (m *MediaClient) GetSettings(ctx context.Context) (json.RawMessage, error) {
	return m.Do(ctx, http.MethodGet, "/media/api/v1/settings", nil, MediaReadTimeout)
}
func (m *MediaClient) UpdateSettings(ctx context.Context, patch map[string]float64) (json.RawMessage, error) {
	return m.Do(ctx, http.MethodPatch, "/media/api/v1/settings", patch, MediaMutationTimeout)
}
func (m *MediaClient) GetStats(ctx context.Context) (json.RawMessage, error) {
	return m.Do(ctx, http.MethodGet, "/media/api/v1/stats", nil, MediaReadTimeout)
}

// MediaErrorCode extracts the first code token from a media service error body.
func MediaErrorCode(err error) string {
	se, ok := err.(*ServiceError)
	if !ok {
		return ""
	}
	code := strings.TrimSpace(se.Code)
	if idx := strings.IndexAny(code, " :"); idx >= 0 {
		code = code[:idx]
	}
	return code
}

func MustJSONMap(raw json.RawMessage) map[string]any {
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	if out == nil {
		out = map[string]any{}
	}
	return out
}

func EncodePathPart(s string) string { return url.PathEscape(s) }

var _ = fmt.Sprintf
