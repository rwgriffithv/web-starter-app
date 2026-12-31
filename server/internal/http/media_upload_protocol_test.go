package http

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

func uploadTestJSON(value any) string {
	raw, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return string(raw)
}

type uploadProtocolTestState struct {
	mu        sync.Mutex
	uploadID  string
	assetID   string
	length    int64
	chunkSize int64
	offset    int64
	state     string
}

// uploadProtocolTestHandler serves the first-party chunk upload protocol for
// app-server upload tests. It rejects any legacy direct media upload shape.
func uploadProtocolTestHandler(assetID string, chunkSize int64) mediaTestHandler {
	state := &uploadProtocolTestState{
		uploadID:  strings.Repeat("c", 32),
		assetID:   assetID,
		chunkSize: chunkSize,
		state:     "active",
	}
	writeStatus := func(w http.ResponseWriter, status int, extra map[string]any) {
		payload := map[string]any{
			"uploadId": state.uploadID, "state": state.state, "offset": state.offset,
			"length": state.length, "chunkSize": state.chunkSize,
			"expiresAt": "2026-12-31T12:00:00.000Z",
		}
		for key, value := range extra {
			payload[key] = value
		}
		writeJSONBody(w, status, uploadTestJSON(payload))
	}
	return func(call mediaTestCall, w http.ResponseWriter, r *http.Request) {
		switch {
		case call.Method == http.MethodPost && call.Path == "/media/uploads":
			if r.Header.Get("Authorization") != "Bearer media-token" || r.Header.Get("Idempotency-Key") == "" {
				writeJSONBody(w, http.StatusBadRequest, `{"error":"validation_error"}`)
				return
			}
			var created struct {
				Length int64 `json:"length"`
			}
			if err := json.Unmarshal([]byte(call.Body), &created); err != nil || created.Length <= 0 {
				writeJSONBody(w, http.StatusBadRequest, `{"error":"validation_error"}`)
				return
			}
			state.mu.Lock()
			state.length = created.Length
			state.mu.Unlock()
			writeStatus(w, http.StatusCreated, nil)
		case call.Method == http.MethodPut && strings.HasPrefix(call.Path, "/media/uploads/"+state.uploadID+"/chunks/"):
			offsetText := strings.TrimPrefix(call.Path, "/media/uploads/"+state.uploadID+"/chunks/")
			offset, err := strconv.ParseInt(offsetText, 10, 64)
			if err != nil || r.Header.Get("Authorization") != "Bearer media-token" ||
				r.Header.Get("Content-Type") != "application/octet-stream" {
				writeJSONBody(w, http.StatusBadRequest, `{"error":"validation_error"}`)
				return
			}
			sum := sha256.Sum256([]byte(call.Body))
			if r.Header.Get("Upload-Chunk-SHA256") != hex.EncodeToString(sum[:]) {
				writeJSONBody(w, http.StatusUnprocessableEntity, `{"error":"chunk_hash_mismatch"}`)
				return
			}
			state.mu.Lock()
			if offset != state.offset || state.offset+int64(len(call.Body)) > state.length || int64(len(call.Body)) > state.chunkSize {
				offsetNow := state.offset
				state.mu.Unlock()
				writeJSONBody(w, http.StatusConflict, uploadTestJSON(map[string]any{"error": "offset_mismatch", "offset": offsetNow}))
				return
			}
			state.offset += int64(len(call.Body))
			state.mu.Unlock()
			writeStatus(w, http.StatusOK, nil)
		case call.Method == http.MethodPost && call.Path == "/media/uploads/"+state.uploadID+"/complete":
			state.mu.Lock()
			if state.offset != state.length {
				offsetNow := state.offset
				state.mu.Unlock()
				writeJSONBody(w, http.StatusConflict, uploadTestJSON(map[string]any{"error": "upload_incomplete", "offset": offsetNow}))
				return
			}
			state.state = "finishing"
			state.mu.Unlock()
			w.Header().Set("Retry-After", "0")
			writeStatus(w, http.StatusAccepted, nil)
		case call.Method == http.MethodGet && call.Path == "/media/uploads/"+state.uploadID:
			state.mu.Lock()
			if state.state == "finishing" {
				state.state = "completed"
			}
			extra := map[string]any{}
			if state.state == "completed" {
				extra["assetId"] = state.assetID
			}
			state.mu.Unlock()
			writeStatus(w, http.StatusOK, extra)
		case call.Method == http.MethodDelete && call.Path == "/media/uploads/"+state.uploadID:
			state.mu.Lock()
			state.state = "aborted"
			state.mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		case call.Method == http.MethodGet && call.Path == "/media/api/v1/media/"+assetID:
			writeJSONBody(w, http.StatusOK, uploadTestJSON(map[string]any{
				"id": assetID, "kind": "image", "mime": "image/png", "visibility": "public",
			}))
		default:
			writeJSONBody(w, http.StatusNotFound, `{"error":"not_found"}`)
		}
	}
}
