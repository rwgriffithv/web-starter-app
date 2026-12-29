package http

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	mediamodel "github.com/rwgriffithv/web-starter-app/server/internal/media"
)

var (
	mediaNamespacePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
	mediaKeyPattern       = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)
	mediaPrefixPattern    = regexp.MustCompile(`^[A-Za-z0-9._:-]{0,127}$`)
	mediaFilePattern      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
)

const (
	mediaReadTimeout             = clients.MediaReadTimeout
	mediaUploadMinBytesPerSecond = 256 * 1024
	maxMediaUploadMB             = 100
)

func writePlainError(w http.ResponseWriter, status int, code string) {
	WriteJSON(w, status, map[string]any{"error": code})
}

func serviceStatus(err error) int {
	if se, ok := clients.IsServiceError(err); ok {
		return se.Status
	}
	return 0
}

func serviceTimedOut(err error) bool {
	if se, ok := clients.IsServiceError(err); ok {
		return se.TimedOut
	}
	return false
}

func mediaErrCode(err error) string {
	return clients.MediaErrorCode(err)
}

func readBoundedBytes(r *http.Request, maxBytes int64) ([]byte, error) {
	if r.Body == nil {
		return nil, errors.New("missing body")
	}
	reader := io.LimitReader(r.Body, maxBytes+1)
	data, err := io.ReadAll(reader)
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, errors.New("body too large")
	}
	return data, nil
}

// readJSONAny parses one JSON value without enforcing a content type. It
// returns false on empty, oversized, or malformed bodies.
func readJSONAny(r *http.Request, maxBytes int64) (any, bool) {
	data, err := readBoundedBytes(r, maxBytes)
	if err != nil || len(strings.TrimSpace(string(data))) == 0 {
		return nil, false
	}
	var out any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, false
	}
	return out, true
}

func asJSONMap(value any) (map[string]any, bool) {
	out, ok := value.(map[string]any)
	return out, ok
}

func jsonNumber(value any) (float64, bool) {
	switch v := value.(type) {
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return 0, false
		}
		return v, true
	case json.Number:
		f, err := v.Float64()
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	case string:
		trimmed := strings.TrimSpace(v)
		if trimmed == "" {
			return 0, false
		}
		f, err := strconv.ParseFloat(trimmed, 64)
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	}
	return 0, false
}

// parseSettingsPatch accepts either { "settings": {"key": number} } or form
// field names { "setting_key": number }. Invalid values are returned by key.
func parseSettingsPatch(raw any) (map[string]float64, []string, bool) {
	record, ok := asJSONMap(raw)
	if !ok {
		return nil, nil, false
	}
	patch := map[string]float64{}
	invalid := []string{}
	add := func(key string, value any) {
		if key == "" {
			invalid = append(invalid, key)
			return
		}
		parsed, ok := jsonNumber(value)
		if !ok {
			invalid = append(invalid, key)
			return
		}
		patch[key] = parsed
	}
	if nestedRaw, hasNested := record["settings"]; hasNested {
		if nested, ok := asJSONMap(nestedRaw); ok {
			for key, value := range nested {
				add(key, value)
			}
			return patch, invalid, true
		}
		invalid = append(invalid, "settings")
		return patch, invalid, true
	}
	for key, value := range record {
		if !strings.HasPrefix(key, "setting_") {
			continue
		}
		add(strings.TrimPrefix(key, "setting_"), value)
	}
	return patch, invalid, true
}

func (s *Server) mediaNamespace() string {
	if s.Media != nil && s.Media.Namespace != "" {
		return s.Media.Namespace
	}
	return "web-starter-app"
}

func mediaServiceUnavailable(err error) error {
	if err == nil {
		return nil
	}
	if _, ok := clients.IsServiceError(err); ok {
		return err
	}
	return &clients.ServiceError{Source: "media", Message: "media service unavailable"}
}

func (s *Server) getMediaAsset(ctx context.Context, id string) (mediamodel.Metadata, error) {
	raw, err := s.Media.GetAsset(ctx, id)
	if err != nil {
		return mediamodel.Metadata{}, mediaServiceUnavailable(err)
	}
	out, ok := mediamodel.ParseMetadata(raw)
	if !ok {
		return mediamodel.Metadata{}, &clients.ServiceError{Source: "media", Message: "invalid media service response"}
	}
	return out, nil
}

func (s *Server) getMediaManifestRaw(ctx context.Context, id string) (json.RawMessage, mediamodel.Manifest, error) {
	raw, err := s.Media.GetManifest(ctx, id)
	if err != nil {
		return nil, mediamodel.Manifest{}, mediaServiceUnavailable(err)
	}
	m, ok := mediamodel.ParseManifest(raw)
	if !ok {
		return nil, mediamodel.Manifest{}, &clients.ServiceError{Source: "media", Message: "invalid media service response"}
	}
	return json.RawMessage(raw), m, nil
}

func (s *Server) getMediaManifest(ctx context.Context, id string) (mediamodel.Manifest, error) {
	_, m, err := s.getMediaManifestRaw(ctx, id)
	return m, err
}

func (s *Server) getMediaReference(ctx context.Context, namespace, key string) (*mediamodel.ReferenceResponse, error) {
	raw, err := s.Media.GetReference(ctx, namespace, key)
	if err != nil {
		if serviceStatus(err) == http.StatusNotFound {
			return nil, nil
		}
		return nil, mediaServiceUnavailable(err)
	}
	out, ok := mediamodel.ParseReferenceResponse(raw)
	if !ok {
		return nil, &clients.ServiceError{Source: "media", Message: "invalid media service response"}
	}
	return &out, nil
}

func (s *Server) fetchManifests(ctx context.Context, ids []string) ([]mediamodel.Manifest, error) {
	if len(ids) == 0 {
		return []mediamodel.Manifest{}, nil
	}
	items := make([]mediamodel.Manifest, 0, len(ids))
	for offset := 0; offset < len(ids); offset += mediamodel.MaxManifestBatchIDs {
		end := offset + mediamodel.MaxManifestBatchIDs
		if end > len(ids) {
			end = len(ids)
		}
		raw, err := s.Media.GetManifests(ctx, ids[offset:end])
		if err != nil {
			return nil, mediaServiceUnavailable(err)
		}
		var batch struct {
			Items []json.RawMessage `json:"items"`
		}
		if err := json.Unmarshal(raw, &batch); err != nil || batch.Items == nil {
			return nil, &clients.ServiceError{Source: "media", Message: "invalid media service response"}
		}
		for _, item := range batch.Items {
			manifest, ok := mediamodel.ParseManifest(item)
			if !ok {
				return nil, &clients.ServiceError{Source: "media", Message: "invalid media service response"}
			}
			items = append(items, manifest)
		}
	}
	return items, nil
}

func (s *Server) getMediaSettings(ctx context.Context) (mediamodel.Settings, error) {
	raw, err := s.Media.GetSettings(ctx)
	if err != nil {
		return mediamodel.Settings{}, mediaServiceUnavailable(err)
	}
	out, ok := mediamodel.ParseSettings(raw)
	if !ok {
		return mediamodel.Settings{}, &clients.ServiceError{Source: "media", Message: "invalid media service response"}
	}
	return out, nil
}

func (s *Server) privateReadTTL(ctx context.Context) (int, error) {
	settings, err := s.getMediaSettings(ctx)
	if err != nil {
		return 0, err
	}
	configured, ok := settings.Settings["private_url_ttl"]
	if !ok || math.IsNaN(configured) || math.IsInf(configured, 0) || configured < 1 {
		return 0, &clients.ServiceError{Source: "media", Message: "private_url_ttl is missing or invalid"}
	}
	ttl := int(math.Floor(configured))
	if ttl < 60 {
		ttl = 60
	}
	if ttl > 600 {
		ttl = 600
	}
	return ttl, nil
}

func validateAssetID(id string) bool { return mediamodel.IsAssetID(id) }

func validMediaNamespace(v string) bool { return mediaNamespacePattern.MatchString(v) }
func validMediaKey(v string) bool       { return mediaKeyPattern.MatchString(v) }
func validMediaPrefix(v string) bool    { return mediaPrefixPattern.MatchString(v) }
func validMediaFile(v string) bool      { return mediaFilePattern.MatchString(v) }

func (s *Server) mintReadCapability(ctx context.Context, sessionToken, purpose string, claims map[string]any, ttlSeconds int) (clients.CapabilityResult, error) {
	return s.Auth.MintCapability(ctx, sessionToken, purpose, claims, ttlSeconds, 3*time.Second)
}

func (s *Server) privateAssetCapability(ctx context.Context, sessionToken, assetID string) (string, bool) {
	if sessionToken == "" || !validateAssetID(assetID) {
		return "", false
	}
	ttl, err := s.privateReadTTL(ctx)
	if err != nil {
		s.Logger.Warn("private media settings read failed")
		return "", false
	}
	capability, err := s.mintReadCapability(ctx, sessionToken, mediamodel.PurposeReadAsset,
		map[string]any{"asset_id": assetID}, ttl)
	if err != nil {
		s.Logger.Warn("asset capability mint failed")
		return "", false
	}
	return capability.Token, true
}

func (s *Server) privateLibraryCapability(ctx context.Context, sessionToken string) (string, bool) {
	if sessionToken == "" {
		return "", false
	}
	namespace := s.mediaNamespace()
	if !validMediaNamespace(namespace) {
		return "", false
	}
	ttl, err := s.privateReadTTL(ctx)
	if err != nil {
		s.Logger.Warn("private media settings read failed")
		return "", false
	}
	capability, err := s.mintReadCapability(ctx, sessionToken, mediamodel.PurposeReadNamespace,
		map[string]any{"namespace": namespace, "prefix": mediamodel.LibraryReferencePrefix}, ttl)
	if err != nil {
		s.Logger.Warn("library capability mint failed")
		return "", false
	}
	return capability.Token, true
}

func (s *Server) privateReferenceCapability(ctx context.Context, sessionToken, key string) (string, bool) {
	if sessionToken == "" {
		return "", false
	}
	namespace := s.mediaNamespace()
	if !validMediaNamespace(namespace) || !validMediaKey(key) {
		return "", false
	}
	ttl, err := s.privateReadTTL(ctx)
	if err != nil {
		s.Logger.Warn("private media settings read failed")
		return "", false
	}
	capability, err := s.mintReadCapability(ctx, sessionToken, mediamodel.PurposeReadReference,
		map[string]any{"namespace": namespace, "key": key}, ttl)
	if err != nil {
		s.Logger.Warn("reference capability mint failed")
		return "", false
	}
	return capability.Token, true
}

func (s *Server) privateBackgroundDelivery(ctx context.Context, sessionToken, key string) map[string]any {
	if sessionToken == "" {
		return nil
	}
	reference, err := s.getMediaReference(ctx, s.mediaNamespace(), key)
	if err != nil || reference == nil || !validateAssetID(reference.Ref.AssetID) {
		return nil
	}
	rawManifest, manifest, err := s.getMediaManifestRaw(ctx, reference.Ref.AssetID)
	if err != nil {
		return nil
	}
	if manifest.Kind != "image" && manifest.Kind != "video" {
		s.Logger.Warn("admin background capability", "error", "unsupported background kind")
		return nil
	}
	capability, ok := s.privateReferenceCapability(ctx, sessionToken, key)
	if !ok {
		return nil
	}
	view := mediamodel.BackgroundDeliveryView(manifest, func(file string) string {
		return mediamodel.PrivateMediaURL(reference.Ref.AssetID, file, capability)
	})
	if view == nil {
		s.Logger.Warn("admin background capability", "error", "background manifest has no deliveryable image/video view")
		return nil
	}
	return map[string]any{
		"mediaId":    reference.Ref.AssetID,
		"manifest":   rawManifest,
		"capability": capability,
		"view":       view,
		"urlScope":   map[string]any{"visibility": "private", "capability": capability},
	}
}

func (s *Server) publicBackground(ctx context.Context, key string) (map[string]any, string) {
	reference, err := s.getMediaReference(ctx, s.mediaNamespace(), key)
	if err != nil || reference == nil || !validateAssetID(reference.Ref.AssetID) {
		if err != nil && serviceStatus(err) != http.StatusNotFound {
			s.Logger.Warn("background read failed")
		}
		return nil, ""
	}
	assetID := reference.Ref.AssetID
	rawManifest, manifest, err := s.getMediaManifestRaw(ctx, assetID)
	if err != nil {
		if serviceStatus(err) != http.StatusNotFound {
			s.Logger.Warn("background manifest read failed")
		}
		return map[string]any{"mediaId": assetID, "manifest": nil, "view": nil}, assetID
	}
	view := mediamodel.BackgroundDeliveryView(manifest, func(file string) string {
		return mediamodel.PublicMediaURL(assetID, file)
	})
	return map[string]any{
		"mediaId":  assetID,
		"manifest": rawManifest,
		"view":     view,
		"urlScope": map[string]any{"visibility": "public"},
	}, assetID
}

func (s *Server) getMediaTag(ctx context.Context, tagID string) (*mediamodel.Tag, error) {
	if !mediamodel.IsTagID(tagID) {
		return nil, nil
	}
	raw, err := s.Media.GetTag(ctx, tagID)
	if err != nil {
		if serviceStatus(err) == http.StatusNotFound {
			return nil, nil
		}
		return nil, mediaServiceUnavailable(err)
	}
	tag, ok := mediamodel.ParseTag(raw)
	if !ok {
		return nil, &clients.ServiceError{Source: "media", Message: "invalid media service response"}
	}
	if tag.Namespace != s.mediaNamespace() {
		return nil, nil
	}
	return &tag, nil
}

func (s *Server) listLibraryTags(ctx context.Context, q string, limit, offset int) (mediamodel.TagList, error) {
	if limit < 1 {
		limit = mediamodel.TagPageSize
	}
	if limit > mediamodel.TagPageMax {
		limit = mediamodel.TagPageMax
	}
	if offset < 0 {
		offset = 0
	}
	raw, err := s.Media.ListTags(ctx, s.mediaNamespace(), q, limit, offset)
	if err != nil {
		return mediamodel.TagList{}, mediaServiceUnavailable(err)
	}
	out, ok := mediamodel.ParseTagList(raw)
	if !ok {
		return mediamodel.TagList{}, &clients.ServiceError{Source: "media", Message: "invalid media service response"}
	}
	return out, nil
}

func mediaUUIDPattern(s string) bool { return mediamodel.IsAssetID(s) || mediamodel.IsTagID(s) }

func clampMediaOffset(value int) int {
	const maxOffset = 2147483647
	if value < 0 {
		return 0
	}
	if value > maxOffset {
		return maxOffset
	}
	return value
}

func mediaUploadTimeout(maxUploadMB float64) time.Duration {
	if maxUploadMB < 1 || math.IsNaN(maxUploadMB) {
		maxUploadMB = 1
	}
	bytes := maxUploadMB * 1024 * 1024
	derivedMs := math.Ceil((bytes / mediaUploadMinBytesPerSecond) * 1000)
	if derivedMs < float64(clients.MediaUploadTimeout/time.Millisecond) {
		return clients.MediaUploadTimeout
	}
	return time.Duration(derivedMs) * time.Millisecond
}

func pickerKindsMatchTarget(asset mediamodel.Metadata, target string) bool {
	expectedVisibility := "public"
	if target == "admin" {
		expectedVisibility = "private"
	}
	return asset.Visibility == expectedVisibility && (asset.Kind == "image" || asset.Kind == "video")
}

func mediaReferencePointsAt(response *mediamodel.ReferenceResponse, namespace, key, assetID, visibility string, allowedKinds []string) bool {
	if response == nil {
		return false
	}
	if response.Ref.Namespace != namespace || response.Ref.Key != key || response.Ref.AssetID != assetID || response.Asset.ID != assetID {
		return false
	}
	if response.Asset.Visibility != visibility {
		return false
	}
	for _, kind := range allowedKinds {
		if response.Asset.Kind == kind {
			return true
		}
	}
	return false
}

func sameTagIDs(current []mediamodel.ReferenceTag, desired []string) bool {
	if len(current) != len(desired) {
		return false
	}
	seen := make(map[string]bool, len(current))
	for _, tag := range current {
		seen[tag.ID] = true
	}
	for _, id := range desired {
		if !seen[id] {
			return false
		}
	}
	return true
}
