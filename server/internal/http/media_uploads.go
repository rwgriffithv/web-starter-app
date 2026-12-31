package http

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	mediamodel "github.com/rwgriffithv/web-starter-app/server/internal/media"
)

const (
	// Upload capabilities must outlive the 24h upload session plus the 30m
	// finish budget and the 5m create-time retry window enforced by media.
	mediaUploadMinTTL      = 24*60*60 + 30*60 + 5*60
	mediaUploadDefaultTTL  = 90000
	mediaUploadMaxTTL      = 172800
	mediaUploadMaxWindow   = 10000
	mediaUploadBatchMaxIDs = 256
)

const (
	gifRejected       = "GIF is not supported. Use PNG, JPEG, WebP, or AVIF for images, or MP4, WebM, or MOV for video."
	svgRejected       = "SVG is not supported. Use PNG, JPEG, WebP, or AVIF for images, or MP4, WebM, or MOV for video."
	unsupportedType   = "Unsupported media type. Use JPEG, PNG, WebP, or AVIF for images, or MP4, WebM, or MOV for video."
	onlyMediaKindsMsg = "only images and videos are allowed"
)

func uploadErrorMessage(err error) (int, string) {
	se, ok := clients.IsServiceError(err)
	if !ok {
		return http.StatusBadGateway, "upload_failed"
	}
	switch se.Status {
	case 0:
		if se.TimedOut {
			return http.StatusBadGateway, "The media service did not respond in time. The upload may have completed; refresh to check."
		}
		return http.StatusBadGateway, "The media service is unavailable. Try again shortly."
	case 400:
		if mediaErrCode(err) == "validation_error" {
			return http.StatusBadRequest, "The upload request was rejected. Check the file and try again."
		}
		return http.StatusBadRequest, "The media service rejected the upload."
	case 401, 403, 404:
		return http.StatusServiceUnavailable, "Media upload authentication is unavailable. Try again shortly."
	case 409:
		return http.StatusConflict, "The upload could not be completed. Start a new upload."
	case 411:
		return http.StatusLengthRequired, "The file size is required."
	case 413:
		return http.StatusRequestEntityTooLarge, "The file is too large."
	case 415:
		return http.StatusUnsupportedMediaType, unsupportedType
	case 422:
		switch mediaErrCode(err) {
		case "chunk_hash_mismatch":
			return http.StatusBadGateway, "The upload could not be verified. Try again."
		case "media_upload_failed":
			return http.StatusUnprocessableEntity, "The media file could not be processed."
		case "image_too_large":
			return http.StatusUnprocessableEntity, "The image dimensions are too large."
		case "video_too_long":
			return http.StatusUnprocessableEntity, "The video is longer than the configured duration limit."
		case "video_too_large":
			return http.StatusUnprocessableEntity, "The video dimensions are larger than the configured limit."
		case "video_hdr_unsupported":
			return http.StatusUnprocessableEntity, "This HDR video needs tone-mapping support that is unavailable on the server."
		case "video_decode_failed":
			return http.StatusUnprocessableEntity, "The video could not be processed. Check that it plays correctly and try again."
		case "audio_too_long":
			return http.StatusUnprocessableEntity, "The audio is longer than the configured duration limit."
		case "audio_decode_failed":
			return http.StatusUnprocessableEntity, "The audio could not be processed. Check that it plays correctly and try again."
		default:
			return http.StatusUnprocessableEntity, "The media file could not be processed."
		}
	case 429:
		return http.StatusTooManyRequests, "Too many uploads. Try again later."
	case 503:
		code := mediaErrCode(err)
		if code == "video_transcode_queue_full" || code == "audio_transcode_queue_full" || code == "transform_queue_full" {
			return http.StatusServiceUnavailable, "Media processing queue is full. Try again later."
		}
		if code == "storage_unavailable" || code == "lock_busy" || code == "auth_unavailable" {
			return http.StatusServiceUnavailable, "Media upload storage is busy. Try again later."
		}
		return http.StatusServiceUnavailable, "Media processing is unavailable. Try again later."
	case 504:
		return http.StatusGatewayTimeout, "The media service did not finish the upload in time. Refresh to check before retrying."
	case 507:
		return http.StatusInsufficientStorage, "Media storage is full."
	default:
		if se.Status >= 400 && se.Status < 500 {
			return se.Status, "The media service rejected the upload."
		}
		return http.StatusBadGateway, "The media service rejected the upload."
	}
}

func (s *Server) handleAdminMediaUpload(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	policy, ok := pickerTargetPolicyFor(r.URL.Query().Get("target"))
	if !ok {
		writePlainError(w, http.StatusBadRequest, "invalid_target")
		return
	}
	rawType := strings.TrimSpace(r.Header.Get("Content-Type"))
	if rawType == "" {
		rawType = "application/octet-stream"
	}
	contentType := strings.ToLower(strings.TrimSpace(strings.Split(rawType, ";")[0]))
	if contentType == "image/gif" {
		writePlainError(w, http.StatusUnsupportedMediaType, gifRejected)
		return
	}
	if contentType == "image/svg+xml" {
		writePlainError(w, http.StatusUnsupportedMediaType, svgRejected)
		return
	}
	if !strings.HasPrefix(contentType, "image/") && !strings.HasPrefix(contentType, "video/") {
		writePlainError(w, http.StatusUnsupportedMediaType, onlyMediaKindsMsg)
		return
	}
	if r.Body == nil || r.ContentLength == 0 {
		writePlainError(w, http.StatusBadRequest, "missing_body")
		return
	}
	if r.ContentLength < 0 {
		writePlainError(w, http.StatusLengthRequired, "length_required")
		return
	}
	filename := r.URL.Query().Get("filename")
	if filename == "" {
		filename = "background"
	}
	visibility := policy.UploadVisibility
	timeout := s.Cfg.MediaUploadTimeout
	deadline := time.Now().Add(timeout + 30*time.Second)
	controller := http.NewResponseController(w)
	if err := controller.SetReadDeadline(deadline); err != nil && !errors.Is(err, http.ErrNotSupported) {
		s.Logger.Warn("media upload deadline extension failed", "direction", "read", "err", err)
	}
	if err := controller.SetWriteDeadline(deadline); err != nil && !errors.Is(err, http.ErrNotSupported) {
		s.Logger.Warn("media upload deadline extension failed", "direction", "write", "err", err)
	}
	raw, err := s.Media.UploadMedia(r.Context(), r.Body, r.ContentLength, filename, visibility, "", timeout)
	if err != nil {
		status, message := uploadErrorMessage(err)
		writePlainError(w, status, message)
		return
	}
	var parsed struct {
		ID   string `json:"id"`
		Kind string `json:"kind"`
		Mime string `json:"mime"`
	}
	if json.Unmarshal(raw, &parsed) != nil || !validateAssetID(parsed.ID) {
		writePlainError(w, http.StatusBadGateway, "upload_failed")
		return
	}
	if parsed.Kind != "image" && parsed.Kind != "video" {
		_ = s.Media.DeleteMedia(r.Context(), parsed.ID)
		writePlainError(w, http.StatusUnsupportedMediaType, onlyMediaKindsMsg)
		return
	}
	if parsed.Kind == "image" && parsed.Mime == "image/gif" {
		_ = s.Media.DeleteMedia(r.Context(), parsed.ID)
		writePlainError(w, http.StatusUnsupportedMediaType, gifRejected)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"assetId": parsed.ID})
}

func parseUploadCapabilityBody(raw any) (maxBytes *int64, visibility string, kind *string, ttl *int, ok bool) {
	record, isMap := asJSONMap(raw)
	if !isMap {
		return nil, "", nil, nil, false
	}
	for key := range record {
		switch key {
		case "visibility", "maxBytes", "kind", "ttl":
		default:
			return nil, "", nil, nil, false
		}
	}
	vis, _ := record["visibility"].(string)
	if vis != "public" && vis != "private" {
		return nil, "", nil, nil, false
	}
	visibility = vis
	if rawMax, present := record["maxBytes"]; present {
		value, isNum := strictJSONNumber(rawMax)
		if !isNum || value < 1 || value != float64(int64(value)) {
			return nil, "", nil, nil, false
		}
		parsed := int64(value)
		maxBytes = &parsed
	}
	if rawKind, present := record["kind"]; present {
		value, isStr := rawKind.(string)
		if !isStr || !mediamodel.IsKind(value) {
			return nil, "", nil, nil, false
		}
		kind = &value
	}
	if rawTTL, present := record["ttl"]; present {
		value, isNum := strictJSONNumber(rawTTL)
		if !isNum || value < mediaUploadMinTTL || value > mediaUploadMaxTTL || value != float64(int64(value)) {
			return nil, "", nil, nil, false
		}
		parsed := int(value)
		ttl = &parsed
	}
	return maxBytes, visibility, kind, ttl, true
}

func (s *Server) handleAdminMediaUploadCapability(w http.ResponseWriter, r *http.Request) {
	user, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	raw, ok := readJSONAny(r, 16<<10)
	if !ok {
		writePlainError(w, http.StatusBadRequest, "invalid_request_body")
		return
	}
	maxBytesReq, visibility, kind, ttl, ok := parseUploadCapabilityBody(raw)
	if !ok {
		writePlainError(w, http.StatusBadRequest, "invalid_request_body")
		return
	}
	settings, err := s.getMediaSettings(r.Context())
	if err != nil {
		s.Logger.Warn("upload capability settings read failed")
		writePlainError(w, http.StatusServiceUnavailable, "upload_capability_failed")
		return
	}
	maxMB, hasMax := settings.Settings["max_upload_mb"]
	if !hasMax || maxMB < 1 {
		s.Logger.Warn("upload capability settings invalid")
		writePlainError(w, http.StatusServiceUnavailable, "upload_capability_failed")
		return
	}
	sessionToken := SessionTokenFrom(r)
	if sessionToken == "" {
		writePlainError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	limit, err := s.Store.HitUploadCapabilityLimit(r.Context(), user.Sub,
		s.Cfg.MediaUploadCapabilitiesPerUser, s.Cfg.MediaUploadWindowMillis)
	if err != nil {
		s.Logger.Warn("upload capability limiter unavailable")
		writePlainError(w, http.StatusServiceUnavailable, "upload_capability_failed")
		return
	}
	if !limit.Allowed {
		w.Header().Set("Retry-After", strconv.Itoa(limit.RetryAfterSeconds))
		writePlainError(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	maxBytes := int64(maxMB * 1024 * 1024)
	if maxBytesReq != nil && *maxBytesReq < maxBytes {
		maxBytes = *maxBytesReq
	}
	ttlSeconds := mediaUploadDefaultTTL
	if ttl != nil {
		ttlSeconds = *ttl
	}
	claims := map[string]any{"max_bytes": maxBytes, "visibility": visibility}
	if kind != nil {
		claims["kind"] = *kind
	}
	capability, err := s.Auth.MintCapability(r.Context(), sessionToken, mediamodel.PurposeUpload, claims, ttlSeconds, 8*time.Second)
	if err != nil {
		s.Logger.Warn("upload capability mint failed")
		status := 502
		code := "upload_capability_failed"
		if se, isErr := clients.IsServiceError(err); isErr {
			if se.Status == http.StatusUnauthorized {
				status = 401
				code = "unauthorized"
			} else if se.Status == http.StatusTooManyRequests {
				status = 429
				code = "rate_limited"
			} else if se.Status == 0 || se.Status >= 500 {
				status = 503
			}
		}
		writePlainError(w, status, code)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{
		"token": capability.Token, "maxBytes": maxBytes, "exp": capability.ExpiresAt, "uploadUrl": "/media/uploads",
	})
}

func parseFinalizeBody(raw any) (assetID, target, visibility string, tagIDs []string, code string) {
	record, isMap := asJSONMap(raw)
	if !isMap {
		return "", "", "", nil, "invalid_request_body"
	}
	assetID, _ = record["assetId"].(string)
	if !validateAssetID(assetID) {
		return "", "", "", nil, "invalid_request_body"
	}
	tagIDs, tagCode := parseOptionalTagIDsInput(record)
	if tagCode != "" {
		return "", "", "", nil, tagCode
	}
	rawTarget, _ := record["target"].(string)
	switch rawTarget {
	case "library":
		vis, _ := record["visibility"].(string)
		if vis != "public" && vis != "private" {
			return "", "", "", nil, "invalid_request_body"
		}
		return assetID, "library", vis, tagIDs, ""
	case "home", "admin":
		return assetID, rawTarget, "", tagIDs, ""
	default:
		return "", "", "", nil, "invalid_request_body"
	}
}

func mediaErrorResponseStatus(err error) (int, string) {
	se, isErr := clients.IsServiceError(err)
	if !isErr {
		return http.StatusBadGateway, "finalize_failed"
	}
	if se.TimedOut {
		return http.StatusGatewayTimeout, "finalize_timeout"
	}
	code := mediaErrCode(err)
	switch code {
	case "invalid_tags", "invalid_tag_id", "too_many_tags", "invalid_visibility":
		return http.StatusBadRequest, code
	case "asset_already_referenced", "asset_referenced":
		return http.StatusConflict, "asset_already_referenced"
	case "asset_not_found", "reference_not_found":
		return http.StatusNotFound, "asset_not_found"
	case "rate_limited":
		return http.StatusTooManyRequests, "rate_limited"
	}
	if se.Status == http.StatusTooManyRequests {
		return http.StatusTooManyRequests, "rate_limited"
	}
	return http.StatusBadGateway, "finalize_failed"
}

func (s *Server) handleAdminMediaFinalize(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, maxJSONBody)
	if !ok {
		writePlainError(w, http.StatusBadRequest, "invalid_request_body")
		return
	}
	assetID, target, visibility, tagIDs, code := parseFinalizeBody(raw)
	if code != "" {
		writePlainError(w, http.StatusBadRequest, code)
		return
	}
	ctx := r.Context()
	asset, err := s.getMediaAsset(ctx, assetID)
	if err != nil {
		if serviceStatus(err) == http.StatusNotFound {
			writePlainError(w, http.StatusNotFound, "asset_not_found")
			return
		}
		status, code := mediaErrorResponseStatus(err)
		writePlainError(w, status, code)
		return
	}
	namespace := s.mediaNamespace()
	libraryKey := mediamodel.LibraryReferencePrefix + asset.ID
	if target == "library" {
		if asset.Visibility != visibility || (asset.Kind != "image" && asset.Kind != "video" && asset.Kind != "audio") {
			writePlainError(w, http.StatusUnprocessableEntity, "invalid_asset")
			return
		}
		existing, readErr := s.getMediaReference(ctx, namespace, libraryKey)
		if readErr != nil && serviceStatus(readErr) != http.StatusNotFound {
			status, code := mediaErrorResponseStatus(readErr)
			writePlainError(w, status, code)
			return
		}
		allowedKinds := []string{"image", "video", "audio"}
		allowedVisibilities := []string{visibility}
		if mediaReferencePointsAt(existing, namespace, libraryKey, asset.ID, allowedVisibilities, allowedKinds) &&
			sameTagIDs(existing.Ref.Tags, tagIDs) {
			WriteJSON(w, http.StatusOK, map[string]any{"success": true, "key": libraryKey})
			return
		}
		if asset.Referenced {
			writePlainError(w, http.StatusConflict, "asset_already_referenced")
			return
		}
		if _, putErr := s.Media.PutReference(ctx, namespace, libraryKey, asset.ID, map[string]any{}, tagIDs); putErr != nil {
			if serviceTimedOut(putErr) || serviceStatus(putErr) == 0 {
				committedRef, readErr := s.getMediaReference(ctx, namespace, libraryKey)
				if readErr == nil && committedRef != nil &&
					mediaReferencePointsAt(committedRef, namespace, libraryKey, asset.ID, allowedVisibilities, allowedKinds) &&
					sameTagIDs(committedRef.Ref.Tags, tagIDs) {
					WriteJSON(w, http.StatusOK, map[string]any{"success": true, "key": libraryKey})
					return
				}
				if readErr == nil && committedRef == nil {
					_ = s.Media.DeleteMedia(ctx, asset.ID)
				}
				writePlainError(w, http.StatusGatewayTimeout, "finalize_timeout")
				return
			}
			_ = s.Media.DeleteMedia(ctx, asset.ID)
			status, code := mediaErrorResponseStatus(putErr)
			writePlainError(w, status, code)
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{"success": true, "key": libraryKey})
		return
	}
	policy, ok := pickerTargetPolicyFor(target)
	if !ok {
		writePlainError(w, http.StatusBadRequest, "invalid_request_body")
		return
	}
	pickerVisibility := policy.UploadVisibility
	if asset.Visibility != pickerVisibility || (asset.Kind != "image" && asset.Kind != "video") {
		writePlainError(w, http.StatusUnprocessableEntity, "invalid_asset")
		return
	}
	targetKey := policy.Key
	allowedKinds := []string{"image", "video"}
	allowedVisibilities := []string{pickerVisibility}
	libraryRef, libraryErr := s.getMediaReference(ctx, namespace, libraryKey)
	targetRef, targetErr := s.getMediaReference(ctx, namespace, targetKey)
	for _, readErr := range []error{libraryErr, targetErr} {
		if readErr != nil && serviceStatus(readErr) != http.StatusNotFound {
			status, code := mediaErrorResponseStatus(readErr)
			writePlainError(w, status, code)
			return
		}
	}
	if mediaReferencePointsAt(libraryRef, namespace, libraryKey, asset.ID, allowedVisibilities, allowedKinds) &&
		mediaReferencePointsAt(targetRef, namespace, targetKey, asset.ID, allowedVisibilities, allowedKinds) &&
		libraryRef.Asset.Kind == targetRef.Asset.Kind &&
		libraryRef.Asset.Visibility == targetRef.Asset.Visibility &&
		sameTagIDs(libraryRef.Ref.Tags, tagIDs) {
		WriteJSON(w, http.StatusOK, map[string]any{"success": true, "key": targetKey})
		return
	}
	if asset.Referenced {
		writePlainError(w, http.StatusConflict, "asset_already_referenced")
		return
	}
	if _, putErr := s.Media.PutReference(ctx, namespace, libraryKey, asset.ID, map[string]any{}, tagIDs); putErr != nil {
		if serviceTimedOut(putErr) || serviceStatus(putErr) == 0 {
			committedRef, readErr := s.getMediaReference(ctx, namespace, libraryKey)
			if readErr == nil && committedRef != nil &&
				mediaReferencePointsAt(committedRef, namespace, libraryKey, asset.ID, allowedVisibilities, allowedKinds) &&
				sameTagIDs(committedRef.Ref.Tags, tagIDs) {
				// The timed-out library write committed; continue with the target write.
			} else {
				if readErr == nil && committedRef == nil {
					_ = s.Media.DeleteMedia(ctx, asset.ID)
				}
				writePlainError(w, http.StatusGatewayTimeout, "finalize_timeout")
				return
			}
		} else {
			_ = s.Media.DeleteMedia(ctx, asset.ID)
			status, code := mediaErrorResponseStatus(putErr)
			writePlainError(w, status, code)
			return
		}
	}
	if _, putErr := s.Media.PutReference(ctx, namespace, targetKey, asset.ID, map[string]any{}, []string{}); putErr != nil {
		if serviceTimedOut(putErr) {
			writePlainError(w, http.StatusGatewayTimeout, "finalize_timeout")
			return
		}
		removed := false
		if delErr := s.Media.DeleteReference(ctx, namespace, libraryKey); delErr == nil {
			removed = true
		} else {
			s.Logger.Warn("background finalize cleanup failed")
		}
		if removed {
			_ = s.Media.DeleteMedia(ctx, asset.ID)
		}
		status, code := mediaErrorResponseStatus(putErr)
		writePlainError(w, status, code)
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"success": true, "key": targetKey})
}

func (s *Server) handleAdminMediaDerivativeStatus(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, maxJSONBody)
	if !ok {
		writePlainError(w, http.StatusBadRequest, "invalid_request_body")
		return
	}
	record, isMap := asJSONMap(raw)
	if !isMap {
		writePlainError(w, http.StatusBadRequest, "invalid_request_body")
		return
	}
	list, isList := record["assetIds"].([]any)
	if !isList || len(list) == 0 || len(list) > mediaUploadBatchMaxIDs {
		writePlainError(w, http.StatusBadRequest, "invalid_request_body")
		return
	}
	ids := make([]string, 0, len(list))
	seen := map[string]bool{}
	for _, item := range list {
		id, isStr := item.(string)
		if !isStr || !validateAssetID(id) {
			writePlainError(w, http.StatusBadRequest, "invalid_request_body")
			return
		}
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	rawBatch, err := s.Media.GetManifests(r.Context(), ids)
	if err != nil {
		s.Logger.Warn("media derivative status failed")
		writePlainError(w, http.StatusBadGateway, "media_service_unavailable")
		return
	}
	var batch struct {
		Items []json.RawMessage `json:"items"`
	}
	if json.Unmarshal(rawBatch, &batch) != nil {
		writePlainError(w, http.StatusBadGateway, "media_service_unavailable")
		return
	}
	manifests := make([]mediamodel.Manifest, 0, len(batch.Items))
	for _, item := range batch.Items {
		manifest, ok := mediamodel.ParseManifest(item)
		if !ok {
			writePlainError(w, http.StatusBadGateway, "media_service_unavailable")
			return
		}
		manifests = append(manifests, manifest)
	}
	WriteJSON(w, http.StatusOK, map[string]any{"items": manifests})
}

func (s *Server) handleMediaBackgroundStatus(w http.ResponseWriter, r *http.Request) {
	assetID := r.URL.Query().Get("assetId")
	if !validateAssetID(assetID) {
		writePlainError(w, http.StatusBadRequest, "invalid_request")
		return
	}
	ctx := r.Context()
	ref, err := s.getMediaReference(ctx, s.mediaNamespace(), homeBackgroundKey)
	if err != nil || ref == nil || ref.Ref.AssetID != assetID || !ref.Asset.Referenced || ref.Asset.Visibility != "public" {
		writePlainError(w, http.StatusNotFound, "not_found")
		return
	}
	manifest, err := s.getMediaManifest(ctx, assetID)
	if err != nil || manifest.Kind != "video" {
		writePlainError(w, http.StatusNotFound, "not_found")
		return
	}
	WriteJSON(w, http.StatusOK, map[string]any{"items": []mediamodel.Manifest{manifest}})
}
