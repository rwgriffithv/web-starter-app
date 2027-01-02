package clients

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	MediaReadTimeout     = 3 * time.Second
	MediaMutationTimeout = 10 * time.Second
)

type MediaClient struct {
	ServiceURL string
	APIToken   string
	Namespace  string
	http       *HTTPClient
}

func NewMediaClient(serviceURL, apiToken string) *MediaClient {
	return &MediaClient{ServiceURL: strings.TrimRight(strings.TrimSpace(serviceURL), "/"), APIToken: apiToken, Namespace: envOr("MEDIA_REF_NAMESPACE", "web-starter-app"), http: NewHTTPClient(serviceURL)}
}

func envOr(key, fallback string) string {
	if value := strings.TrimSpace(getenv(key)); value != "" {
		return value
	}
	return fallback
}

func (m *MediaClient) IsConfigured() bool {
	return m != nil && strings.TrimSpace(m.ServiceURL) != ""
}

func (m *MediaClient) requireServiceURL() error {
	if m == nil || strings.TrimSpace(m.ServiceURL) == "" {
		return &ServiceError{Source: "media", Status: 0, Code: "not_configured", Message: "MEDIA_SERVICE_URL is not configured"}
	}
	return nil
}

func (m *MediaClient) Do(ctx context.Context, method, path string, body any, timeout time.Duration) (json.RawMessage, error) {
	if err := m.requireServiceURL(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(m.APIToken) == "" {
		return nil, &ServiceError{Source: "media", Status: 0, Code: "not_configured", Message: "MEDIA_API_TOKEN is not configured"}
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
	if err := m.requireServiceURL(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(m.APIToken) == "" {
		return nil, &ServiceError{Source: "media", Status: 0, Code: "not_configured", Message: "MEDIA_API_TOKEN is not configured"}
	}
	opts.Bearer = m.APIToken
	data, _, err := m.http.Do(ctx, "media", opts)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(data), nil
}

// MediaUploadStatus is the media service status response for one upload
// session. Both service-principal and capability callers share this shape.
type MediaUploadStatus struct {
	UploadID  string `json:"uploadId"`
	State     string `json:"state"`
	Offset    int64  `json:"offset"`
	Length    int64  `json:"length"`
	ChunkSize int64  `json:"chunkSize"`
	ExpiresAt string `json:"expiresAt"`
	AssetID   string `json:"assetId,omitempty"`
	Error     string `json:"error,omitempty"`
}

var mediaUploadIDPattern = regexp.MustCompile(`^[a-f0-9]{32}$`)

const (
	mediaUploadMaxChunkSize     = 32 * 1024 * 1024
	mediaUploadMaxAttempts      = 5
	mediaUploadInitialPollDelay = 250 * time.Millisecond
	mediaUploadMaxPollDelay     = 2 * time.Second
)

func invalidMediaUploadResponse() error {
	return &ServiceError{Source: "media", Status: 0, Message: "invalid media upload response"}
}

func mediaUploadContextError(err error) error {
	return &ServiceError{
		Source:   "media",
		TimedOut: errors.Is(err, context.DeadlineExceeded),
		Message:  "media service unavailable",
	}
}

func parseMediaUploadStatus(data []byte) (MediaUploadStatus, error) {
	var status MediaUploadStatus
	if err := json.Unmarshal(data, &status); err != nil {
		return MediaUploadStatus{}, invalidMediaUploadResponse()
	}
	if !mediaUploadIDPattern.MatchString(status.UploadID) || status.State == "" ||
		status.Offset < 0 || status.Length <= 0 || status.Offset > status.Length ||
		status.ChunkSize <= 0 || status.ChunkSize > mediaUploadMaxChunkSize ||
		strings.TrimSpace(status.ExpiresAt) == "" {
		return MediaUploadStatus{}, invalidMediaUploadResponse()
	}
	switch status.State {
	case "active", "finishing", "completed", "failed", "aborted", "expired":
	default:
		return MediaUploadStatus{}, invalidMediaUploadResponse()
	}
	return status, nil
}

func validateMediaUploadProgress(status MediaUploadStatus, uploadID string, length, chunkSize int64) error {
	if status.UploadID != uploadID || status.Length != length || status.ChunkSize != chunkSize {
		return invalidMediaUploadResponse()
	}
	return nil
}

func newUploadIdempotencyKey() (string, error) {
	buffer := make([]byte, 16)
	if _, err := rand.Read(buffer); err != nil {
		return "", err
	}
	return hex.EncodeToString(buffer), nil
}

func (m *MediaClient) uploadHTTP(
	ctx context.Context,
	method, path string,
	body any,
	rawBody io.Reader,
	contentType string,
	headers map[string]string,
	timeout time.Duration,
) ([]byte, int, http.Header, error) {
	if err := m.requireServiceURL(); err != nil {
		return nil, 0, nil, err
	}
	if strings.TrimSpace(m.APIToken) == "" {
		return nil, 0, nil, &ServiceError{Source: "media", Status: 0, Code: "not_configured", Message: "MEDIA_API_TOKEN is not configured"}
	}
	return m.http.DoResponse(ctx, "media", RequestOptions{
		Method:      method,
		Path:        path,
		Body:        body,
		RawBody:     rawBody,
		ContentType: contentType,
		Bearer:      m.APIToken,
		Headers:     headers,
		Timeout:     timeout,
	})
}

func (m *MediaClient) uploadStatus(ctx context.Context, uploadID string, timeout time.Duration) (MediaUploadStatus, http.Header, error) {
	data, _, headers, err := m.uploadHTTP(ctx, http.MethodGet,
		"/media/uploads/"+uploadID, nil, nil, "", nil, timeout)
	if err != nil {
		return MediaUploadStatus{}, headers, err
	}
	status, err := parseMediaUploadStatus(data)
	return status, headers, err
}

func (m *MediaClient) deleteUpload(ctx context.Context, uploadID string) {
	if !mediaUploadIDPattern.MatchString(uploadID) {
		return
	}
	_, _, _, _ = m.uploadHTTP(ctx, http.MethodDelete, "/media/uploads/"+uploadID, nil, nil, "", nil, 2*time.Second)
}

func uploadRetryable(err error) bool {
	se, ok := IsServiceError(err)
	if !ok {
		return true
	}
	if se.Status == 0 {
		return !se.TimedOut
	}
	switch se.Status {
	case http.StatusTooManyRequests, http.StatusServiceUnavailable, http.StatusInsufficientStorage:
		return true
	default:
		return false
	}
}

func retryAfterDelay(err error, attempt int) time.Duration {
	if se, ok := IsServiceError(err); ok && se.RetryAfter > 0 {
		return time.Duration(se.RetryAfter) * time.Second
	}
	shift := attempt - 1
	if shift < 0 {
		shift = 0
	}
	if shift > 4 {
		shift = 4
	}
	delay := 250 * time.Millisecond * time.Duration(1<<shift)
	if delay > 3*time.Second {
		delay = 3 * time.Second
	}
	return delay
}

func sleepWithContext(ctx context.Context, delay time.Duration) error {
	if delay <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func retryUploadRequest(
	ctx context.Context,
	request func() ([]byte, http.Header, error),
) ([]byte, http.Header, error) {
	var headers http.Header
	for attempt := 1; attempt <= mediaUploadMaxAttempts; attempt++ {
		data, responseHeaders, err := request()
		headers = responseHeaders
		if err == nil {
			return data, headers, nil
		}
		if !uploadRetryable(err) || attempt == mediaUploadMaxAttempts {
			return nil, headers, err
		}
		if sleepErr := sleepWithContext(ctx, retryAfterDelay(err, attempt)); sleepErr != nil {
			return nil, headers, mediaUploadContextError(sleepErr)
		}
	}
	return nil, headers, invalidMediaUploadResponse()
}

func mediaUploadFailureError(status MediaUploadStatus) error {
	code := strings.TrimSpace(status.Error)
	if code == "" {
		switch status.State {
		case "failed":
			code = "media_upload_failed"
		case "aborted":
			code = "upload_aborted"
		case "expired":
			code = "upload_expired"
		default:
			code = "upload_terminal"
		}
	}
	httpStatus := http.StatusUnprocessableEntity
	token := MediaErrorCode(&ServiceError{Code: code})
	switch token {
	case "unsupported_media_type", "unsupported_media_kind", "invalid_image", "unsupported_image":
		httpStatus = http.StatusUnsupportedMediaType
	case "storage_quota_exceeded":
		httpStatus = http.StatusInsufficientStorage
	case "audio_pipeline_unavailable", "video_pipeline_unavailable", "image_pipeline_unavailable",
		"audio_transcode_queue_full", "video_transcode_queue_full", "transform_queue_full",
		"storage_unavailable", "lock_busy", "auth_unavailable":
		httpStatus = http.StatusServiceUnavailable
	case "finish_timeout":
		httpStatus = http.StatusGatewayTimeout
	case "upload_expired":
		httpStatus = http.StatusConflict
	}
	return &ServiceError{Source: "media", Status: httpStatus, Code: code, Message: code}
}

// UploadMedia streams the request body through the first-party chunk upload
// protocol as the internal service principal. Every operation uses one
// caller-generated Idempotency-Key so lost responses are retried safely.
func (m *MediaClient) UploadMedia(
	ctx context.Context,
	body io.Reader,
	length int64,
	filename, visibility, kind string,
	timeout time.Duration,
) (json.RawMessage, error) {
	if err := m.requireServiceURL(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(m.APIToken) == "" {
		return nil, &ServiceError{Source: "media", Status: 0, Code: "not_configured", Message: "MEDIA_API_TOKEN is not configured"}
	}
	if timeout <= 0 {
		return nil, errors.New("media upload timeout must be positive")
	}
	if body == nil || length <= 0 {
		return nil, &ServiceError{Source: "media", Status: http.StatusBadRequest, Code: "validation_error", Message: "validation_error"}
	}
	uploadCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	idempotencyKey, err := newUploadIdempotencyKey()
	if err != nil {
		return nil, err
	}
	createBody := map[string]any{
		"length":     length,
		"filename":   filename,
		"visibility": visibility,
	}
	if kind != "" {
		createBody["kind"] = kind
	}
	createHeaders := map[string]string{"Idempotency-Key": idempotencyKey}
	createData, _, err := retryUploadRequest(uploadCtx, func() ([]byte, http.Header, error) {
		data, _, headers, err := m.uploadHTTP(uploadCtx, http.MethodPost, "/media/uploads",
			createBody, nil, "", createHeaders, timeout)
		return data, headers, err
	})
	if err != nil {
		return nil, err
	}
	status, err := parseMediaUploadStatus(createData)
	if err != nil {
		return nil, err
	}
	uploadID := status.UploadID
	chunkSize := status.ChunkSize
	if err := validateMediaUploadProgress(status, uploadID, length, chunkSize); err != nil {
		return nil, err
	}

	cleanup := func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cleanupCancel()
		m.deleteUpload(cleanupCtx, uploadID)
	}

	if status.State == "active" && status.Offset > 0 {
		if _, err := io.CopyN(io.Discard, body, status.Offset); err != nil {
			cleanup()
			return nil, &ServiceError{Source: "media", Status: 0, Message: "media upload body ended early"}
		}
	}
	offset := status.Offset
	for status.State == "active" && offset < length {
		chunkLength := chunkSize
		if remaining := length - offset; chunkLength > remaining {
			chunkLength = remaining
		}
		chunk := make([]byte, chunkLength)
		if _, err := io.ReadFull(body, chunk); err != nil {
			cleanup()
			return nil, &ServiceError{Source: "media", Status: 0, Message: "media upload body ended early"}
		}
		sum := sha256.Sum256(chunk)
		headers := map[string]string{"Upload-Chunk-SHA256": hex.EncodeToString(sum[:])}
		path := "/media/uploads/" + uploadID + "/chunks/" + strconv.FormatInt(offset, 10)
		putData, _, err := retryUploadRequest(uploadCtx, func() ([]byte, http.Header, error) {
			data, _, responseHeaders, err := m.uploadHTTP(uploadCtx, http.MethodPut, path, nil,
				bytes.NewReader(chunk), "application/octet-stream", headers, timeout)
			return data, responseHeaders, err
		})
		if err != nil {
			cleanup()
			return nil, err
		}
		next, err := parseMediaUploadStatus(putData)
		if err != nil {
			cleanup()
			return nil, err
		}
		if err := validateMediaUploadProgress(next, uploadID, length, chunkSize); err != nil {
			cleanup()
			return nil, err
		}
		status = next
		if status.State != "active" {
			break
		}
		if status.Offset != offset+chunkLength {
			cleanup()
			return nil, invalidMediaUploadResponse()
		}
		offset = status.Offset
	}
	if status.State == "active" {
		if offset != length {
			cleanup()
			return nil, invalidMediaUploadResponse()
		}
		completeData, completeHeaders, err := retryUploadRequest(uploadCtx, func() ([]byte, http.Header, error) {
			data, _, responseHeaders, err := m.uploadHTTP(uploadCtx, http.MethodPost,
				"/media/uploads/"+uploadID+"/complete", nil, nil, "", nil, timeout)
			return data, responseHeaders, err
		})
		if err != nil {
			cleanup()
			return nil, err
		}
		status, err = parseMediaUploadStatus(completeData)
		if err != nil {
			cleanup()
			return nil, err
		}
		if err := validateMediaUploadProgress(status, uploadID, length, chunkSize); err != nil {
			cleanup()
			return nil, err
		}
		if status.State == "finishing" {
			status, err = m.pollUploadCompletion(uploadCtx, uploadID, length, chunkSize, timeout, completeHeaders)
			if err != nil {
				return nil, err
			}
		}
	}
	if status.State == "finishing" {
		polled, err := m.pollUploadCompletion(uploadCtx, uploadID, length, chunkSize, timeout, nil)
		if err != nil {
			return nil, err
		}
		status = polled
	}
	if status.State == "failed" || status.State == "aborted" || status.State == "expired" {
		return nil, mediaUploadFailureError(status)
	}
	if status.State != "completed" || strings.TrimSpace(status.AssetID) == "" {
		cleanup()
		return nil, invalidMediaUploadResponse()
	}
	raw, err := m.Do(uploadCtx, http.MethodGet, "/media/api/v1/media/"+url.PathEscape(status.AssetID), nil, timeout)
	if err != nil {
		return nil, err
	}
	return raw, nil
}

func nextUploadPollDelay(headers http.Header, backoff time.Duration) (time.Duration, time.Duration) {
	if retryAfter := headerRetryAfter(headers); retryAfter > 0 {
		return time.Duration(retryAfter) * time.Second, backoff
	}
	if backoff < mediaUploadInitialPollDelay {
		backoff = mediaUploadInitialPollDelay
	}
	delay := backoff
	backoff *= 2
	if backoff > mediaUploadMaxPollDelay {
		backoff = mediaUploadMaxPollDelay
	}
	return delay, backoff
}

func (m *MediaClient) pollUploadCompletion(
	ctx context.Context,
	uploadID string,
	length, chunkSize int64,
	timeout time.Duration,
	headers http.Header,
) (MediaUploadStatus, error) {
	delay, backoff := nextUploadPollDelay(headers, mediaUploadInitialPollDelay)
	for {
		if delay > 0 {
			if err := sleepWithContext(ctx, delay); err != nil {
				return MediaUploadStatus{}, mediaUploadContextError(err)
			}
		}
		status, responseHeaders, err := m.uploadStatus(ctx, uploadID, timeout)
		if err != nil {
			if uploadRetryable(err) {
				delay = retryAfterDelay(err, 1)
				backoff = mediaUploadMaxPollDelay
				continue
			}
			return MediaUploadStatus{}, err
		}
		if err := validateMediaUploadProgress(status, uploadID, length, chunkSize); err != nil {
			return MediaUploadStatus{}, err
		}
		switch status.State {
		case "completed":
			return status, nil
		case "failed", "aborted", "expired":
			return MediaUploadStatus{}, mediaUploadFailureError(status)
		}
		delay, backoff = nextUploadPollDelay(responseHeaders, backoff)
	}
}

func headerRetryAfter(headers http.Header) int {
	if headers == nil {
		return 0
	}
	value, err := strconv.Atoi(strings.TrimSpace(headers.Get("Retry-After")))
	if err != nil || value < 0 {
		return 0
	}
	return value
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
func (m *MediaClient) PutReference(ctx context.Context, namespace, key, assetID string, payload any, tagIDs []string) (json.RawMessage, error) {
	path := "/media/api/v1/refs/" + url.PathEscape(namespace) + "/" + url.PathEscape(key)
	if tagIDs == nil {
		tagIDs = []string{}
	}
	return m.Do(ctx, http.MethodPut, path, map[string]any{"assetId": assetID, "payload": payload, "tagIds": tagIDs}, MediaMutationTimeout)
}
func (m *MediaClient) ReplaceReferenceTags(ctx context.Context, namespace, key string, tagIDs []string) (json.RawMessage, error) {
	path := "/media/api/v1/refs/" + url.PathEscape(namespace) + "/" + url.PathEscape(key) + "/tags"
	if tagIDs == nil {
		tagIDs = []string{}
	}
	return m.Do(ctx, http.MethodPut, path, map[string]any{"tagIds": tagIDs}, MediaMutationTimeout)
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
func (m *MediaClient) EnsureTag(ctx context.Context, namespace, name string) (json.RawMessage, error) {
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
