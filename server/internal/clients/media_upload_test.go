package clients

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type uploadCall struct {
	Method        string
	Path          string
	Auth          string
	Idempotency   string
	ChunkHash     string
	ContentType   string
	ContentLength int64
	Body          string
}

type mockUploadServer struct {
	mu                sync.Mutex
	uploadID          string
	assetID           string
	length            int64
	chunkSize         int64
	offset            int64
	state             string
	chunks            map[int64][]byte
	statusPolls       int
	finishPolls       int
	failReason        string
	completeImmediate bool
	dropCreate        bool
	dropChunkOnce     bool
	chunkDropped      bool
	createdOnce       bool
	createCount       int
	putOffsetZero     int
	putCount          int
	completeCount     int
	deleteCount       int
	assetCount        int
	calls             []uploadCall
}

func newMockUploadServer(t *testing.T, length, chunkSize int64) (*mockUploadServer, *httptest.Server) {
	t.Helper()
	m := &mockUploadServer{
		uploadID:  strings.Repeat("a", 32),
		assetID:   strings.Repeat("b", 64),
		length:    length,
		chunkSize: chunkSize,
		state:     "active",
		chunks:    map[int64][]byte{},
	}
	server := httptest.NewServer(http.HandlerFunc(m.serve))
	t.Cleanup(server.Close)
	return m, server
}

func (m *mockUploadServer) statusLocked() map[string]any {
	return map[string]any{
		"uploadId": m.uploadID, "state": m.state, "offset": m.offset, "length": m.length,
		"chunkSize": m.chunkSize, "expiresAt": "2026-12-31T12:00:00.000Z",
	}
}

func (m *mockUploadServer) writeStatus(w http.ResponseWriter, status int, payload map[string]any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func (m *mockUploadServer) serve(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	call := uploadCall{
		Method: r.Method, Path: r.URL.Path, Auth: r.Header.Get("Authorization"),
		Idempotency: r.Header.Get("Idempotency-Key"), ChunkHash: r.Header.Get("Upload-Chunk-SHA256"),
		ContentType: r.Header.Get("Content-Type"), ContentLength: r.ContentLength, Body: string(body),
	}
	m.mu.Lock()
	m.calls = append(m.calls, call)
	m.mu.Unlock()

	switch {
	case r.Method == http.MethodPost && r.URL.Path == "/media/uploads":
		if call.Auth != "Bearer media-token" || call.Idempotency == "" || len(call.Idempotency) > 200 {
			m.writeStatus(w, http.StatusBadRequest, map[string]any{"error": "validation_error"})
			return
		}
		var created struct {
			Length     int64  `json:"length"`
			Filename   string `json:"filename"`
			Visibility string `json:"visibility"`
			Kind       string `json:"kind"`
		}
		if err := json.Unmarshal(body, &created); err != nil || created.Length != m.length ||
			created.Filename != "photo.png" || created.Visibility != "private" || created.Kind != "image" {
			m.writeStatus(w, http.StatusBadRequest, map[string]any{"error": "validation_error"})
			return
		}
		m.mu.Lock()
		m.createCount++
		already := m.createdOnce
		m.createdOnce = true
		drop := m.dropCreate && !already
		m.mu.Unlock()
		if drop {
			m.writeStatus(w, http.StatusServiceUnavailable, map[string]any{"error": "storage_unavailable"})
			return
		}
		status := http.StatusCreated
		if already {
			status = http.StatusOK
		}
		m.mu.Lock()
		payload := m.statusLocked()
		m.mu.Unlock()
		m.writeStatus(w, status, payload)
		return
	case strings.HasPrefix(r.URL.Path, "/media/uploads/") && strings.HasSuffix(r.URL.Path, "/complete") && r.Method == http.MethodPost:
		m.mu.Lock()
		m.completeCount++
		if m.offset != m.length {
			offset := m.offset
			m.mu.Unlock()
			m.writeStatus(w, http.StatusConflict, map[string]any{"error": "upload_incomplete", "offset": offset})
			return
		}
		if m.completeImmediate {
			m.state = "completed"
			payload := m.statusLocked()
			payload["assetId"] = m.assetID
			m.mu.Unlock()
			m.writeStatus(w, http.StatusOK, payload)
			return
		}
		m.state = "finishing"
		payload := m.statusLocked()
		m.mu.Unlock()
		w.Header().Set("Retry-After", "0")
		m.writeStatus(w, http.StatusAccepted, payload)
		return
	case strings.HasPrefix(r.URL.Path, "/media/uploads/") && strings.Contains(r.URL.Path, "/chunks/"):
		if r.Method != http.MethodPut || call.Auth != "Bearer media-token" || r.ContentLength != int64(len(body)) ||
			call.ContentType != "application/octet-stream" || len(r.TransferEncoding) != 0 {
			m.writeStatus(w, http.StatusBadRequest, map[string]any{"error": "validation_error"})
			return
		}
		offset, err := strconv.ParseInt(r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:], 10, 64)
		if err != nil {
			m.writeStatus(w, http.StatusBadRequest, map[string]any{"error": "validation_error"})
			return
		}
		sum := sha256.Sum256(body)
		hash := hex.EncodeToString(sum[:])
		if call.ChunkHash != hash {
			m.writeStatus(w, http.StatusUnprocessableEntity, map[string]any{"error": "chunk_hash_mismatch"})
			return
		}
		m.mu.Lock()
		m.putCount++
		if offset == 0 {
			m.putOffsetZero++
		}
		drop := false
		if offset < m.offset {
			committed, ok := m.chunks[offset]
			if !ok || string(committed) != string(body) {
				m.mu.Unlock()
				m.writeStatus(w, http.StatusUnprocessableEntity, map[string]any{"error": "chunk_hash_mismatch"})
				return
			}
			payload := m.statusLocked()
			m.mu.Unlock()
			m.writeStatus(w, http.StatusOK, payload)
			return
		}
		if offset != m.offset || int64(len(body)) > m.chunkSize || m.offset+int64(len(body)) > m.length {
			m.mu.Unlock()
			m.writeStatus(w, http.StatusConflict, map[string]any{"error": "offset_mismatch", "offset": m.offset})
			return
		}
		if m.dropChunkOnce && !m.chunkDropped {
			m.chunkDropped = true
			drop = true
		}
		m.chunks[offset] = append([]byte(nil), body...)
		m.offset += int64(len(body))
		payload := m.statusLocked()
		m.mu.Unlock()
		if drop {
			m.writeStatus(w, http.StatusServiceUnavailable, map[string]any{"error": "storage_unavailable"})
			return
		}
		m.writeStatus(w, http.StatusOK, payload)
		return
	case strings.HasPrefix(r.URL.Path, "/media/uploads/") && r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:] == "delete":
		// unreachable; DELETE is handled below by exact upload path
		return
	case r.Method == http.MethodDelete && r.URL.Path == "/media/uploads/"+m.uploadID:
		m.mu.Lock()
		m.deleteCount++
		if m.state == "active" || m.state == "expired" {
			m.state = "aborted"
		}
		m.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
		return
	case r.Method == http.MethodGet && r.URL.Path == "/media/uploads/"+m.uploadID:
		m.mu.Lock()
		m.statusPolls++
		payload := m.statusLocked()
		if m.state == "finishing" {
			if m.failReason != "" && m.statusPolls == 1 {
				m.state = "failed"
				payload = m.statusLocked()
				payload["error"] = m.failReason
				m.mu.Unlock()
				m.writeStatus(w, http.StatusOK, payload)
				return
			}
			if m.finishPolls > 0 {
				m.finishPolls--
			} else {
				m.state = "completed"
				payload = m.statusLocked()
				payload["assetId"] = m.assetID
			}
		}
		m.mu.Unlock()
		m.writeStatus(w, http.StatusOK, payload)
		return
	case r.Method == http.MethodGet && r.URL.Path == "/media/api/v1/media/"+m.assetID:
		if call.Auth != "Bearer media-token" {
			m.writeStatus(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized"})
			return
		}
		m.mu.Lock()
		m.assetCount++
		m.mu.Unlock()
		m.writeStatus(w, http.StatusOK, map[string]any{
			"id": m.assetID, "kind": "image", "mime": "image/png", "visibility": "private",
		})
		return
	default:
		m.writeStatus(w, http.StatusNotFound, map[string]any{"error": "not_found"})
	}
}

func TestMediaClientUploadMediaChunkProtocol(t *testing.T) {
	mock, server := newMockUploadServer(t, 6, 4)
	mock.finishPolls = 1
	client := NewMediaClient(server.URL, "media-token")
	raw, err := client.UploadMedia(context.Background(), strings.NewReader("abcdef"), 6, "photo.png", "private", "image", 3*time.Second)
	if err != nil {
		t.Fatalf("UploadMedia: %v", err)
	}
	var asset map[string]any
	if err := json.Unmarshal(raw, &asset); err != nil || asset["id"] != mock.assetID || asset["kind"] != "image" {
		t.Fatalf("asset = %s err=%v", raw, err)
	}

	mock.mu.Lock()
	defer mock.mu.Unlock()
	if mock.offset != 6 || mock.completeCount != 1 || mock.statusPolls < 2 || mock.assetCount != 1 || mock.deleteCount != 0 {
		t.Fatalf("mock state offset=%d complete=%d polls=%d asset=%d delete=%d",
			mock.offset, mock.completeCount, mock.statusPolls, mock.assetCount, mock.deleteCount)
	}
	if mock.putCount != 2 || mock.putOffsetZero != 1 {
		t.Fatalf("putCount=%d putOffsetZero=%d", mock.putCount, mock.putOffsetZero)
	}
	wantMethods := []string{http.MethodPost, http.MethodPut, http.MethodPut, http.MethodPost, http.MethodGet, http.MethodGet, http.MethodGet}
	if len(mock.calls) != len(wantMethods) {
		t.Fatalf("calls = %+v", mock.calls)
	}
	for i, want := range wantMethods {
		if mock.calls[i].Method != want {
			t.Fatalf("call[%d] = %+v want method %s", i, mock.calls[i], want)
		}
		if mock.calls[i].Auth != "Bearer media-token" {
			t.Fatalf("call[%d] auth = %q", i, mock.calls[i].Auth)
		}
	}
	if len(mock.calls[0].Idempotency) != 32 {
		t.Fatalf("create idempotency = %q", mock.calls[0].Idempotency)
	}
	firstSum := sha256.Sum256([]byte("abcd"))
	secondSum := sha256.Sum256([]byte("ef"))
	if mock.calls[1].ChunkHash != hex.EncodeToString(firstSum[:]) ||
		mock.calls[2].ChunkHash != hex.EncodeToString(secondSum[:]) {
		t.Fatalf("chunk hashes = %q %q", mock.calls[1].ChunkHash, mock.calls[2].ChunkHash)
	}
	if mock.calls[1].Body != "abcd" || mock.calls[2].Body != "ef" {
		t.Fatalf("chunk bodies = %q %q", mock.calls[1].Body, mock.calls[2].Body)
	}
}

func TestMediaClientUploadMediaRetriesWithSameIdentity(t *testing.T) {
	mock, server := newMockUploadServer(t, 6, 4)
	mock.dropCreate = true
	mock.dropChunkOnce = true
	mock.completeImmediate = true
	mock.finishPolls = 0
	client := NewMediaClient(server.URL, "media-token")
	raw, err := client.UploadMedia(context.Background(), strings.NewReader("abcdef"), 6, "photo.png", "private", "image", 5*time.Second)
	if err != nil {
		t.Fatalf("UploadMedia retry: %v", err)
	}
	if !strings.Contains(string(raw), mock.assetID) {
		t.Fatalf("asset = %s", raw)
	}
	mock.mu.Lock()
	defer mock.mu.Unlock()
	if mock.createCount != 2 || mock.putOffsetZero != 2 || mock.offset != 6 || mock.completeCount != 1 {
		t.Fatalf("state create=%d put0=%d offset=%d complete=%d",
			mock.createCount, mock.putOffsetZero, mock.offset, mock.completeCount)
	}
	var createKeys []string
	for _, call := range mock.calls {
		if call.Method == http.MethodPost && call.Path == "/media/uploads" {
			createKeys = append(createKeys, call.Idempotency)
		}
	}
	if len(createKeys) != 2 || createKeys[0] == "" || createKeys[0] != createKeys[1] {
		t.Fatalf("create idempotency keys = %v", createKeys)
	}
}

func TestMediaClientUploadMediaCleanupAndFailureMapping(t *testing.T) {
	t.Run("chunk hash mismatch cleans up and does not retry", func(t *testing.T) {
		mock, server := newMockUploadServer(t, 4, 4)
		// Corrupt the expected hash by returning 422 for the first chunk.
		server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.Contains(r.URL.Path, "/chunks/") {
				mock.mu.Lock()
				mock.calls = append(mock.calls, uploadCall{Method: r.Method, Path: r.URL.Path,
					Auth: r.Header.Get("Authorization"), Body: "mismatch"})
				mock.mu.Unlock()
				mock.writeStatus(w, http.StatusUnprocessableEntity, map[string]any{"error": "chunk_hash_mismatch"})
				return
			}
			mock.serve(w, r)
		})
		client := NewMediaClient(server.URL, "media-token")
		_, err := client.UploadMedia(context.Background(), strings.NewReader("abcd"), 4, "photo.png", "private", "image", 2*time.Second)
		if err == nil || MediaErrorCode(err) != "chunk_hash_mismatch" {
			t.Fatalf("err = %v", err)
		}
		mock.mu.Lock()
		defer mock.mu.Unlock()
		if mock.putCount != 0 {
			t.Fatalf("mismatch was retried: putCount=%d", mock.putCount)
		}
		if mock.deleteCount != 1 {
			t.Fatalf("deleteCount=%d, want 1", mock.deleteCount)
		}
	})

	t.Run("finish failure returns terminal error", func(t *testing.T) {
		mock, server := newMockUploadServer(t, 4, 4)
		mock.failReason = "video_decode_failed"
		client := NewMediaClient(server.URL, "media-token")
		_, err := client.UploadMedia(context.Background(), strings.NewReader("abcd"), 4, "photo.png", "private", "image", 3*time.Second)
		se, ok := IsServiceError(err)
		if !ok || se.Status != http.StatusUnprocessableEntity || se.Code != "video_decode_failed" {
			t.Fatalf("err = %#v", err)
		}
		mock.mu.Lock()
		defer mock.mu.Unlock()
		if mock.deleteCount != 0 {
			t.Fatalf("terminal failed upload cleanup delete = %d", mock.deleteCount)
		}
	})

	t.Run("short body cleans up", func(t *testing.T) {
		mock, server := newMockUploadServer(t, 4, 4)
		client := NewMediaClient(server.URL, "media-token")
		_, err := client.UploadMedia(context.Background(), strings.NewReader("ab"), 4, "photo.png", "private", "image", 2*time.Second)
		if err == nil || !strings.Contains(err.Error(), "ended early") {
			t.Fatalf("err = %v", err)
		}
		mock.mu.Lock()
		defer mock.mu.Unlock()
		if mock.deleteCount != 1 {
			t.Fatalf("deleteCount=%d, want 1", mock.deleteCount)
		}
	})
}

func TestMediaUploadStatusValidationAndFailureMapping(t *testing.T) {
	valid := `{"uploadId":"` + strings.Repeat("a", 32) + `","state":"active","offset":0,"length":4,"chunkSize":4,"expiresAt":"2026-12-31T12:00:00.000Z"}`
	if _, err := parseMediaUploadStatus([]byte(valid)); err != nil {
		t.Fatalf("valid status rejected: %v", err)
	}
	bad := []string{
		`not-json`,
		strings.Replace(valid, strings.Repeat("a", 32), "short", 1),
		strings.Replace(valid, `"offset":0`, `"offset":5`, 1),
		strings.Replace(valid, `"chunkSize":4`, `"chunkSize":0`, 1),
		strings.Replace(valid, `"chunkSize":4`, `"chunkSize":999999999`, 1),
		strings.Replace(valid, `"expiresAt":"2026-12-31T12:00:00.000Z"`, `"expiresAt":""`, 1),
		strings.Replace(valid, `"state":"active"`, `"state":"unknown"`, 1),
	}
	for _, raw := range bad {
		if _, err := parseMediaUploadStatus([]byte(raw)); err == nil {
			t.Fatalf("invalid status accepted: %s", raw)
		}
	}
	cases := []struct {
		state string
		err   string
		code  string
		want  int
	}{
		{"failed", "unsupported_media_kind: audio", "unsupported_media_kind", http.StatusUnsupportedMediaType},
		{"failed", "storage_quota_exceeded", "storage_quota_exceeded", http.StatusInsufficientStorage},
		{"failed", "video_pipeline_unavailable", "video_pipeline_unavailable", http.StatusServiceUnavailable},
		{"failed", "finish_timeout", "finish_timeout", http.StatusGatewayTimeout},
		{"expired", "", "upload_expired", http.StatusConflict},
		{"failed", "", "media_upload_failed", http.StatusUnprocessableEntity},
	}
	for _, tc := range cases {
		err := mediaUploadFailureError(MediaUploadStatus{State: tc.state, Error: tc.err})
		se, ok := IsServiceError(err)
		if !ok || se.Status != tc.want || MediaErrorCode(err) != tc.code {
			t.Fatalf("failure mapping %+v = %#v", tc, err)
		}
	}
	delay, backoff := nextUploadPollDelay(http.Header{"Retry-After": []string{"2"}}, mediaUploadInitialPollDelay)
	if delay != 2*time.Second || backoff != mediaUploadInitialPollDelay {
		t.Fatalf("retry-after delay=%s backoff=%s", delay, backoff)
	}
	delay, backoff = nextUploadPollDelay(nil, mediaUploadInitialPollDelay)
	if delay != mediaUploadInitialPollDelay || backoff != 500*time.Millisecond {
		t.Fatalf("default delay=%s backoff=%s", delay, backoff)
	}
	for i := 0; i < 5; i++ {
		delay, backoff = nextUploadPollDelay(nil, backoff)
		if delay > mediaUploadMaxPollDelay || backoff > mediaUploadMaxPollDelay {
			t.Fatalf("unbounded poll delay=%s backoff=%s", delay, backoff)
		}
	}
	if got := headerRetryAfter(http.Header{"Retry-After": []string{"-1"}}); got != 0 {
		t.Fatalf("negative retry-after = %d", got)
	}
	if got := headerRetryAfter(http.Header{"Retry-After": []string{"later"}}); got != 0 {
		t.Fatalf("non-numeric retry-after = %d", got)
	}
}
