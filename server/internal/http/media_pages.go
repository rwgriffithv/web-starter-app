package http

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	mediamodel "github.com/rwgriffithv/web-starter-app/server/internal/media"
)

const (
	libraryCardSizes = "(max-width: 640px) 100vw, 14rem"
	assetDetailSizes = "(max-width: 960px) 100vw, 960px"
)

type libraryItem struct {
	Key          string                    `json:"key"`
	MediaID      string                    `json:"mediaId"`
	OriginalName string                    `json:"originalName"`
	Ext          string                    `json:"ext"`
	Mime         string                    `json:"mime"`
	Kind         string                    `json:"kind"`
	Visibility   string                    `json:"visibility"`
	Tags         []mediamodel.ReferenceTag `json:"tags"`
	Width        *int                      `json:"width"`
	Height       *int                      `json:"height"`
	CreatedAt    string                    `json:"createdAt"`
}

type mediaTagView struct {
	ID             string `json:"id"`
	Namespace      string `json:"namespace"`
	Name           string `json:"name"`
	ReferenceCount int    `json:"referenceCount"`
	CreatedAt      string `json:"createdAt"`
	UpdatedAt      string `json:"updatedAt"`
}

func toTagView(tag mediamodel.Tag) mediaTagView {
	return mediaTagView{
		ID: tag.ID, Namespace: tag.Namespace, Name: tag.Name,
		ReferenceCount: tag.ReferenceCount, CreatedAt: tag.CreatedAt, UpdatedAt: tag.UpdatedAt,
	}
}

func toReferenceTagViews(tags []mediamodel.ReferenceTag) []mediamodel.ReferenceTag {
	out := make([]mediamodel.ReferenceTag, 0, len(tags))
	for _, tag := range tags {
		out = append(out, mediamodel.ReferenceTag{ID: tag.ID, Name: tag.Name})
	}
	return out
}

func toLibraryItem(entry mediamodel.ReferenceResponse) (libraryItem, bool) {
	if entry.Ref.AssetID != entry.Asset.ID {
		return libraryItem{}, false
	}
	tags := entry.Ref.Tags
	if tags == nil {
		tags = []mediamodel.ReferenceTag{}
	}
	return libraryItem{
		Key: entry.Ref.Key, MediaID: entry.Asset.ID, OriginalName: entry.Asset.OriginalName,
		Ext: entry.Asset.Ext, Mime: entry.Asset.Mime, Kind: entry.Asset.Kind,
		Visibility: entry.Asset.Visibility, Tags: tags, Width: entry.Asset.Width,
		Height: entry.Asset.Height, CreatedAt: entry.Asset.CreatedAt,
	}, true
}

type libraryPageResult struct {
	Items  []libraryItem `json:"items"`
	Total  int           `json:"total"`
	Limit  int           `json:"limit"`
	Offset int           `json:"offset"`
}

func (s *Server) listLibraryPage(ctx context.Context, visibility, q, tag string, kinds []string, limit, offset int) (libraryPageResult, error) {
	namespace := s.mediaNamespace()
	if limit < 1 {
		limit = mediamodel.LibraryPageSize
	}
	if limit > mediamodel.MaxLibraryPageSize {
		limit = mediamodel.MaxLibraryPageSize
	}
	offset = clampMediaOffset(offset)
	raw, err := s.Media.ListReferences(ctx, namespace, mediamodel.LibraryReferencePrefix, tag, q, visibility, kinds, limit, offset)
	if err != nil {
		return libraryPageResult{}, mediaServiceUnavailable(err)
	}
	parsed, ok := mediamodel.ParseReferenceList(raw)
	if !ok {
		return libraryPageResult{}, &clients.ServiceError{Source: "media", Message: "invalid media service response"}
	}
	items := make([]libraryItem, 0, len(parsed.Items))
	for _, entry := range parsed.Items {
		item, ok := toLibraryItem(entry)
		if !ok {
			s.Logger.Warn("library reference read", "code", "asset_mismatch")
			continue
		}
		if item.Visibility != visibility {
			s.Logger.Warn("library reference read", "code", "visibility_mismatch")
			continue
		}
		items = append(items, item)
	}
	return libraryPageResult{Items: items, Total: parsed.Total, Limit: parsed.Limit, Offset: parsed.Offset}, nil
}

func (s *Server) getLibraryTag(ctx context.Context, tagID string) (*mediamodel.Tag, error) {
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
	if !ok || tag.Namespace != s.mediaNamespace() {
		return nil, nil
	}
	return &tag, nil
}

func uploadMaxParallel() int {
	raw := strings.TrimSpace(os.Getenv("MEDIA_UPLOAD_MAX_PARALLEL"))
	if raw == "" {
		return 3
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < 1 {
		return 3
	}
	return value
}

func (s *Server) handleAdminBackgrounds(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	admin := s.privateBackgroundDelivery(r.Context(), SessionTokenFrom(r), adminBackgroundKey)
	WriteSuccess(w, http.StatusOK, map[string]any{"admin": admin})
}

type pickerPreload struct {
	Data        any  `json:"data"`
	Unavailable bool `json:"unavailable"`
}

func (s *Server) loadPickerBrowse(ctx context.Context, visibility string) pickerPreload {
	page, err := s.listLibraryPage(ctx, visibility, "", "", []string{"image", "video"}, mediamodel.PickerPageSize, 0)
	if err != nil {
		s.Logger.Warn("picker browse preload failed")
		return pickerPreload{Data: nil, Unavailable: true}
	}
	items := make([]map[string]any, 0, len(page.Items))
	for _, item := range page.Items {
		items = append(items, map[string]any{
			"key":          item.Key,
			"assetId":      item.MediaID,
			"originalName": item.OriginalName,
			"kind":         item.Kind,
			"visibility":   item.Visibility,
			"tags":         toReferenceTagViews(item.Tags),
		})
	}
	return pickerPreload{Data: map[string]any{
		"items": items, "total": page.Total, "limit": page.Limit, "offset": page.Offset,
	}, Unavailable: false}
}

func (s *Server) loadPickerTags(ctx context.Context) pickerPreload {
	page, err := s.listLibraryTags(ctx, "", mediamodel.TagPageSize, 0)
	if err != nil {
		s.Logger.Warn("picker tag preload failed")
		return pickerPreload{Data: nil, Unavailable: true}
	}
	items := make([]map[string]any, 0, len(page.Items))
	for _, tag := range page.Items {
		items = append(items, map[string]any{
			"id": tag.ID, "name": tag.Name, "referenceCount": tag.ReferenceCount,
		})
	}
	return pickerPreload{Data: map[string]any{
		"items": items, "total": page.Total, "limit": page.Limit, "offset": page.Offset,
	}, Unavailable: false}
}

func (s *Server) handleAdminMedia(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	ctx := r.Context()
	homeBackground, _ := s.publicBackground(ctx, homeBackgroundKey)
	adminDelivery := s.privateBackgroundDelivery(ctx, SessionTokenFrom(r), adminBackgroundKey)
	homePicker := s.loadPickerBrowse(ctx, "public")
	adminPicker := s.loadPickerBrowse(ctx, "private")
	pickerTags := s.loadPickerTags(ctx)
	var mediaSettings any
	if settings, err := s.getMediaSettings(ctx); err == nil {
		mediaSettings = settings
	} else {
		s.Logger.Warn("media settings read failed")
	}
	var homeView any
	if homeBackground != nil {
		homeView = homeBackground["view"]
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"homeBackground":    homeBackground,
		"homeView":          homeView,
		"adminBackground":   adminDelivery,
		"adminDelivery":     adminDelivery,
		"homePicker":        homePicker,
		"adminPicker":       adminPicker,
		"pickerTags":        pickerTags,
		"mediaSettings":     mediaSettings,
		"uploadMaxParallel": uploadMaxParallel(),
	})
}

type libraryURLState struct {
	Visibility string
	Q          string
	Tag        string
	Offset     int
	Limit      int
	Kinds      []string
}

func parseKindsParam(values []string) ([]string, bool) {
	if len(values) == 0 {
		return nil, true
	}
	out := []string{}
	seen := map[string]bool{}
	for _, value := range values {
		for _, part := range strings.Split(value, ",") {
			kind := strings.TrimSpace(part)
			if kind == "" {
				continue
			}
			if !mediamodel.IsKind(kind) {
				return nil, false
			}
			if !seen[kind] {
				seen[kind] = true
				out = append(out, kind)
			}
		}
	}
	if len(values) > 0 && len(out) == 0 {
		return nil, false
	}
	return out, true
}

func parseLibraryURLState(r *http.Request) libraryURLState {
	q := r.URL.Query()
	visibility := "private"
	if q.Get("visibility") == "public" {
		visibility = "public"
	}
	rawQuery := q.Get("q")
	qValue := ""
	if utf8.RuneCountInString(rawQuery) <= 128 {
		qValue = rawQuery
	}
	tag := q.Get("tag")
	if utf8.RuneCountInString(tag) > 128 {
		runes := []rune(tag)
		tag = string(runes[:128])
	}
	offset := 0
	if rawOffset := q.Get("offset"); rawOffset != "" {
		if parsed, err := strconv.Atoi(rawOffset); err == nil && parsed >= 0 {
			offset = clampMediaOffset(parsed)
		}
	} else if rawPage := q.Get("page"); rawPage != "" {
		if parsed, err := strconv.Atoi(rawPage); err == nil && parsed >= 1 {
			offset = clampMediaOffset((parsed - 1) * mediamodel.LibraryPageSize)
		}
	}
	kinds, _ := parseKindsParam(q["kinds"])
	return libraryURLState{Visibility: visibility, Q: qValue, Tag: tag, Offset: offset, Limit: mediamodel.LibraryPageSize, Kinds: kinds}
}

func (s *Server) handleAdminMediaLibrary(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	ctx := r.Context()
	state := parseLibraryURLState(r)
	if rawKinds, present := r.URL.Query()["kinds"]; present {
		kinds, ok := parseKindsParam(rawKinds)
		if !ok {
			WriteError(w, r, http.StatusBadRequest, "invalid_kind")
			return
		}
		state.Kinds = kinds
	}
	var activeTag *mediamodel.Tag
	tagFilterUnavailable := false
	if state.Tag != "" {
		if !mediamodel.IsTagID(state.Tag) {
			tagFilterUnavailable = true
		} else {
			tag, err := s.getLibraryTag(ctx, state.Tag)
			if err != nil {
				s.Logger.Warn("library tag filter failed")
				tagFilterUnavailable = true
			} else if tag == nil {
				tagFilterUnavailable = true
			} else {
				activeTag = tag
			}
		}
	}
	var libraryPage *libraryPageResult
	var listError *string
	if !tagFilterUnavailable {
		tagID := ""
		if activeTag != nil {
			tagID = activeTag.ID
		}
		page, err := s.listLibraryPage(ctx, state.Visibility, state.Q, tagID, state.Kinds, mediamodel.LibraryPageSize, state.Offset)
		if err != nil {
			code := mediaErrCode(err)
			if code == "invalid_query" {
				message := "The search query is invalid. Use at most 128 characters without control characters."
				listError = &message
			} else if code == "invalid_tag_id" {
				tagFilterUnavailable = true
			} else {
				s.Logger.Warn("library listing failed")
				message := "The media library is unavailable right now. Try again shortly."
				listError = &message
			}
		} else {
			libraryPage = &page
		}
	}

	var tagPage *mediamodel.TagList
	tagsUnavailable := false
	if page, err := s.listLibraryTags(ctx, "", mediamodel.TagPageSize, 0); err != nil {
		s.Logger.Warn("library tag listing failed")
		tagsUnavailable = true
	} else {
		tagPage = &page
	}

	items := []libraryItem{}
	total := 0
	offset := 0
	limit := mediamodel.LibraryPageSize
	if libraryPage != nil {
		items = libraryPage.Items
		total = libraryPage.Total
		offset = libraryPage.Offset
		limit = libraryPage.Limit
	}
	manifests := map[string]mediamodel.Manifest{}
	if len(items) > 0 {
		ids := make([]string, 0, len(items))
		for _, item := range items {
			ids = append(ids, item.MediaID)
		}
		if fetched, err := s.fetchManifests(ctx, ids); err == nil {
			for _, manifest := range fetched {
				manifests[manifest.AssetID] = manifest
			}
		} else {
			s.Logger.Warn("library manifest read failed")
		}
	}

	var scope map[string]any
	scopeCapability := ""
	if state.Visibility == "public" {
		scope = map[string]any{"visibility": "public"}
	} else if capability, ok := s.privateLibraryCapability(ctx, SessionTokenFrom(r)); ok {
		scope = map[string]any{"visibility": "private", "capability": capability}
		scopeCapability = capability
	}
	fileURLFn := func(assetID, file string) string {
		if state.Visibility == "public" {
			return mediamodel.PublicMediaURL(assetID, file)
		}
		return mediamodel.PrivateMediaURL(assetID, file, scopeCapability)
	}
	cards := make([]map[string]any, 0, len(items))
	for _, item := range items {
		manifest, hasManifest := manifests[item.MediaID]
		kindLabel := item.Ext
		var view any
		if hasManifest {
			kindLabel = manifest.Kind + " · " + manifest.Mime
			if scope != nil {
				view = mediamodel.BuildMediaDelivery(manifest, mediamodel.DeliveryOptions{
					FileURL: func(file string) string { return fileURLFn(item.MediaID, file) },
					Sizes:   libraryCardSizes,
					Alt:     item.OriginalName,
				})
			}
		}
		var badge *string
		if view != nil {
			badge = mediamodel.DerivativeBadge(view)
		}
		tags := toReferenceTagViews(item.Tags)
		cards = append(cards, map[string]any{
			"key": item.Key, "mediaId": item.MediaID, "originalName": item.OriginalName,
			"kindLabel": kindLabel, "badge": badge, "view": view,
			"visibility": item.Visibility, "tags": tags,
		})
	}

	from := 0
	if total != 0 {
		from = offset + 1
	}
	to := offset + len(items)
	if to > total {
		to = total
	}
	pastEnd := libraryPage != nil && len(items) == 0 && offset > 0
	var activeTagValue any
	if activeTag != nil {
		activeTagValue = activeTag
	}
	var tagPageValue any
	if tagPage != nil {
		items := make([]mediaTagView, 0, len(tagPage.Items))
		for _, tag := range tagPage.Items {
			items = append(items, toTagView(tag))
		}
		tagPageValue = map[string]any{
			"items": items, "total": tagPage.Total, "limit": tagPage.Limit, "offset": tagPage.Offset,
		}
	}
	var libraryPageValue any
	if libraryPage != nil {
		libraryPageValue = libraryPage
	}
	page := 1
	if offset > 0 {
		page = offset/mediamodel.LibraryPageSize + 1
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"visibility":           state.Visibility,
		"q":                    state.Q,
		"tag":                  state.Tag,
		"offset":               offset,
		"limit":                limit,
		"page":                 page,
		"items":                items,
		"libraryPage":          libraryPageValue,
		"manifests":            manifests,
		"cards":                cards,
		"activeTag":            activeTagValue,
		"tagFilterUnavailable": tagFilterUnavailable,
		"tagPage":              tagPageValue,
		"tagsUnavailable":      tagsUnavailable,
		"listError":            listError,
		"urlScope":             scope,
		"maxParallel":          uploadMaxParallel(),
		"total":                total,
		"from":                 from,
		"to":                   to,
		"hasPrevious":          offset > 0,
		"hasNext":              offset+limit < total,
		"pastEnd":              pastEnd,
	})
}

func (s *Server) handleAdminMediaAsset(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	ctx := r.Context()
	id := r.PathValue("id")
	if !validateAssetID(id) {
		WriteError(w, r, http.StatusNotFound, "not_found")
		return
	}
	reference, err := s.getMediaReference(ctx, s.mediaNamespace(), mediamodel.LibraryReferencePrefix+id)
	if err != nil {
		if serviceStatus(err) == http.StatusNotFound {
			WriteError(w, r, http.StatusNotFound, "not_found")
			return
		}
		s.Logger.Warn("asset detail reference failed")
		WriteSuccess(w, http.StatusOK, map[string]any{
			"assetId": id, "unavailable": true,
			"message": "The media service is unavailable. Try again shortly.",
		})
		return
	}
	if reference == nil || reference.Ref.AssetID != id || !reference.Asset.Referenced {
		WriteError(w, r, http.StatusNotFound, "not_found")
		return
	}
	rawManifest, manifest, err := s.getMediaManifestRaw(ctx, id)
	if err != nil {
		if serviceStatus(err) == http.StatusNotFound {
			WriteError(w, r, http.StatusNotFound, "not_found")
			return
		}
		s.Logger.Warn("asset detail manifest failed")
		WriteSuccess(w, http.StatusOK, map[string]any{
			"assetId": id, "reference": reference, "unavailable": true,
			"message": "The media service is unavailable. Try again shortly.",
		})
		return
	}
	visibility := reference.Asset.Visibility
	var urlScope map[string]any
	var view any
	if visibility == "public" {
		urlScope = map[string]any{"visibility": "public"}
		view = mediamodel.BuildMediaDelivery(manifest, mediamodel.DeliveryOptions{
			FileURL: func(file string) string { return mediamodel.PublicMediaURL(id, file) },
			Sizes:   assetDetailSizes, Alt: manifest.OriginalName, Loading: "eager",
		})
	} else if capability, ok := s.privateAssetCapability(ctx, SessionTokenFrom(r), id); ok {
		urlScope = map[string]any{"visibility": "private", "capability": capability}
		view = mediamodel.BuildMediaDelivery(manifest, mediamodel.DeliveryOptions{
			FileURL: func(file string) string { return mediamodel.PrivateMediaURL(id, file, capability) },
			Sizes:   assetDetailSizes, Alt: manifest.OriginalName, Loading: "eager",
		})
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"assetId":     id,
		"reference":   reference,
		"manifest":    rawManifest,
		"visibility":  visibility,
		"urlScope":    urlScope,
		"view":        view,
		"unavailable": false,
	})
}

// ---- media action handlers ----

func mediaActionFailureFor(s *Server, operation string, err error, fallback string, timeoutMessage string) string {
	if mediaErrCode(err) != "" || serviceStatus(err) != 0 || serviceTimedOut(err) {
		if serviceTimedOut(err) {
			return timeoutMessage
		}
		code := mediaErrCode(err)
		switch code {
		case "invalid_tag_name":
			return "Tag names must be 1–64 characters and cannot contain commas, semicolons, control, or line separator characters."
		case "tag_name_conflict":
			return "A tag with that name already exists."
		case "tag_not_found":
			return "That tag no longer exists."
		case "invalid_tag_id":
			return "One of the selected tags is invalid or no longer available."
		case "invalid_tags":
			return "The tag selection is invalid."
		case "too_many_tags":
			return "A reference can have at most 32 tags."
		case "invalid_query":
			return "Enter a search query of at most 128 characters without control characters."
		case "invalid_visibility":
			return "Invalid media visibility."
		case "invalid_kind":
			return "Invalid media kind."
		case "reference_not_found":
			return "That library item no longer exists."
		case "asset_not_found":
			return "That media asset no longer exists."
		case "asset_already_referenced", "asset_referenced":
			return "That media asset is already referenced."
		case "invalid_asset":
			return "The media asset does not match this target."
		case "rate_limited":
			return "The media service is busy. Try again later."
		}
		status := serviceStatus(err)
		if status == 0 {
			s.Logger.Warn("media action failed unavailable", "operation", operation)
			return "The media service is unavailable. Try again shortly."
		}
		if status == http.StatusRequestEntityTooLarge {
			return "The file is too large."
		}
		if status == http.StatusTooManyRequests {
			return "The media service is busy. Try again later."
		}
		if status == 507 {
			return "Media storage is full."
		}
		s.Logger.Warn("media action failed", "operation", operation, "status", status)
		return fallback
	}
	s.Logger.Warn("media action failed", "operation", operation)
	return fallback
}

const mediaAmbiguousTimeout = "The media service timed out. The change may have been applied; refresh to check."
const pickerSelectTimeout = "The media service timed out. The selection may have been applied; refresh to check."

func (s *Server) handleAdminMediaSettings(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, maxJSONBody)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "invalid_request_body")
		return
	}
	patch, invalid, ok := parseSettingsPatch(raw)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "invalid_request_body")
		return
	}
	if len(invalid) > 0 {
		sort.Strings(invalid)
		WriteError(w, r, http.StatusBadRequest, "Invalid value for: "+strings.Join(invalid, ", ")+".")
		return
	}
	if len(patch) == 0 {
		WriteError(w, r, http.StatusBadRequest, "No settings provided.")
		return
	}
	if _, err := s.Media.UpdateSettings(r.Context(), patch); err != nil {
		if serviceTimedOut(err) {
			if settings, readErr := s.getMediaSettings(r.Context()); readErr == nil {
				applied := true
				for key, value := range patch {
					if current, ok := settings.Settings[key]; !ok || current != value {
						applied = false
						break
					}
				}
				if applied {
					WriteSuccess(w, http.StatusOK, map[string]any{})
					return
				}
			}
		}
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "media settings update", err, "Failed to update media settings.", mediaAmbiguousTimeout))
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) setBackground(ctx context.Context, key, assetID string) error {
	namespace := s.mediaNamespace()
	if assetID == "" {
		if err := s.Media.DeleteReference(ctx, namespace, key); err != nil {
			if serviceTimedOut(err) {
				ref, readErr := s.getMediaReference(ctx, namespace, key)
				if readErr == nil && ref == nil {
					return nil
				}
			}
			return err
		}
		return nil
	}
	_, err := s.Media.PutReference(ctx, namespace, key, assetID, map[string]any{}, []string{})
	if err != nil && serviceTimedOut(err) {
		ref, readErr := s.getMediaReference(ctx, namespace, key)
		if readErr == nil && ref != nil && ref.Ref.AssetID == assetID {
			return nil
		}
	}
	return err
}

func (s *Server) handleAdminMediaClearBackground(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, maxJSONBody)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "invalid_request_body")
		return
	}
	record, ok := asJSONMap(raw)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "invalid_request_body")
		return
	}
	target, _ := record["target"].(string)
	if target != "home" && target != "admin" {
		WriteError(w, r, http.StatusBadRequest, "Invalid background target.")
		return
	}
	key := homeBackgroundKey
	if target == "admin" {
		key = adminBackgroundKey
	}
	if err := s.setBackground(r.Context(), key, ""); err != nil {
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "background clear", err, "Failed to remove the background.", mediaAmbiguousTimeout))
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func tagTimeoutReconciliationAllowed(tagNames []string) bool {
	return len(tagNames) == 0
}

func parseTagNameListInput(value any) ([]string, string) {
	if value == nil {
		return nil, "invalid_tags"
	}
	arr, ok := value.([]any)
	if !ok {
		return nil, "invalid_tags"
	}
	names := make([]string, 0, len(arr))
	for _, item := range arr {
		str, ok := item.(string)
		if !ok {
			return nil, "invalid_tags"
		}
		names = append(names, str)
	}
	return names, ""
}

func parseTagIDListInput(value any, required bool) ([]string, string) {
	if value == nil {
		if !required {
			return []string{}, ""
		}
		return nil, "invalid_tags"
	}
	arr, ok := value.([]any)
	if !ok {
		return nil, "invalid_tags"
	}
	distinct := []string{}
	seen := map[string]bool{}
	for _, item := range arr {
		str, ok := item.(string)
		if !ok {
			return nil, "invalid_tags"
		}
		if !mediamodel.IsTagID(str) {
			return nil, "invalid_tag_id"
		}
		if !seen[str] {
			seen[str] = true
			distinct = append(distinct, str)
		}
	}
	if len(distinct) > mediamodel.MaxReferenceTags {
		return nil, "too_many_tags"
	}
	return distinct, ""
}

func parseSearchQueryInput(value any) (string, bool) {
	if value == nil {
		return "", true
	}
	str, ok := value.(string)
	if !ok || utf8.RuneCountInString(str) > mediamodel.MaxQueryCodePoints {
		return "", false
	}
	return str, true
}

func queryStringValue(r *http.Request, key string) (string, bool) {
	values := r.URL.Query()[key]
	if len(values) == 0 {
		return "", true
	}
	// URL query values are always strings; a present value is accepted as-is.
	return values[0], true
}

func parseLimitQuery(raw string, present bool, fallback, max int) (int, bool) {
	if !present || raw == "" {
		if fallback > max {
			return max, true
		}
		return fallback, true
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < 1 {
		return 0, false
	}
	if value > max {
		value = max
	}
	return value, true
}

func parseOffsetQuery(raw string, present bool) (int, bool) {
	if !present || raw == "" {
		return 0, true
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < 0 {
		return 0, false
	}
	return clampMediaOffset(value), true
}

func (s *Server) handleAdminMediaLibraryDeleteItem(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	assetID := strings.TrimSpace(r.PathValue("assetId"))
	if assetID == "" {
		WriteError(w, r, http.StatusBadRequest, "Missing media item.")
		return
	}
	if !validateAssetID(assetID) {
		WriteError(w, r, http.StatusBadRequest, "Invalid media item.")
		return
	}
	ctx := r.Context()
	key := mediamodel.LibraryReferencePrefix + assetID
	namespace := s.mediaNamespace()
	if err := s.Media.DeleteReference(ctx, namespace, key); err != nil {
		if serviceTimedOut(err) {
			ref, readErr := s.getMediaReference(ctx, namespace, key)
			if readErr == nil && ref == nil {
				WriteSuccess(w, http.StatusOK, map[string]any{})
				return
			}
		}
		if serviceTimedOut(err) {
			WriteError(w, r, http.StatusGatewayTimeout, mediaAmbiguousTimeout)
			return
		}
		s.Logger.Warn("library delete failed")
		WriteError(w, r, http.StatusBadGateway, "Failed to delete the library item.")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminMediaLibrarySetTags(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	assetID := strings.TrimSpace(r.PathValue("assetId"))
	raw, ok := readJSONAny(r, maxJSONBody)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "invalid_request_body")
		return
	}
	record, ok := asJSONMap(raw)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid tag selection.")
		return
	}
	if !validateAssetID(assetID) {
		WriteError(w, r, http.StatusBadRequest, "Invalid media item.")
		return
	}
	tagValue, hasTagIDs := record["tagIds"]
	tagNamesValue, hasTagNames := record["tagNames"]
	if !hasTagIDs && !hasTagNames {
		WriteError(w, r, http.StatusBadRequest, "The tag selection is invalid.")
		return
	}
	tagIDs := []string{}
	if hasTagIDs {
		var code string
		tagIDs, code = parseTagIDListInput(tagValue, true)
		if code != "" {
			switch code {
			case "too_many_tags":
				WriteError(w, r, http.StatusBadRequest, "A reference can have at most 32 tags.")
			case "invalid_tag_id":
				WriteError(w, r, http.StatusBadRequest, "One of the selected tags is invalid or no longer available.")
			default:
				WriteError(w, r, http.StatusBadRequest, "The tag selection is invalid.")
			}
			return
		}
	}
	tagNames := []string{}
	if hasTagNames {
		var code string
		tagNames, code = parseTagNameListInput(tagNamesValue)
		if code != "" {
			WriteError(w, r, http.StatusBadRequest, "The tag selection is invalid.")
			return
		}
	}
	ctx := r.Context()
	namespace := s.mediaNamespace()
	key := mediamodel.LibraryReferencePrefix + assetID
	rawRef, err := s.Media.ReplaceReferenceTags(ctx, namespace, key, tagIDs, tagNames)
	if err != nil && serviceTimedOut(err) && tagTimeoutReconciliationAllowed(tagNames) {
		current, readErr := s.getMediaReference(ctx, namespace, key)
		if readErr == nil && current != nil && sameTagIDs(current.Ref.Tags, tagIDs) {
			WriteSuccess(w, http.StatusOK, map[string]any{"tags": toReferenceTagViews(current.Ref.Tags)})
			return
		}
	}
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "library tag assignment", err, "Failed to update the library item tags.", mediaAmbiguousTimeout))
		return
	}
	parsed, ok := mediamodel.ParseReferenceResponse(rawRef)
	if !ok {
		WriteError(w, r, http.StatusBadGateway, "Failed to update the library item tags.")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{"tags": toReferenceTagViews(parsed.Ref.Tags)})
}

func (s *Server) handleAdminMediaLibraryTags(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	query := r.URL.Query()
	q := query.Get("q")
	if utf8.RuneCountInString(q) > mediamodel.MaxQueryCodePoints {
		WriteError(w, r, http.StatusBadRequest, "Enter a search query of at most 128 characters without control characters.")
		return
	}
	limit, ok := parseLimitQuery(query.Get("limit"), query.Has("limit"), mediamodel.TagPageSize, mediamodel.TagPageMax)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid pagination.")
		return
	}
	offset, ok := parseOffsetQuery(query.Get("offset"), query.Has("offset"))
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid pagination.")
		return
	}
	page, err := s.listLibraryTags(r.Context(), q, limit, offset)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "library tag list", err, "Could not load tags.", mediaAmbiguousTimeout))
		return
	}
	items := make([]mediaTagView, 0, len(page.Items))
	for _, tag := range page.Items {
		items = append(items, toTagView(tag))
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"items": items, "total": page.Total, "limit": page.Limit, "offset": page.Offset,
	})
}

const invalidTagNameMessage = "Tag names must be 1–64 characters and cannot contain commas, semicolons, control, or line separator characters."
const maxTagInputCodePoints = 1024

func validTagNameInput(value any) (string, bool) {
	str, ok := value.(string)
	if !ok || str == "" || utf8.RuneCountInString(str) > maxTagInputCodePoints {
		return "", false
	}
	return str, true
}

func (s *Server) handleAdminMediaLibraryCreateTag(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, maxJSONBody)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "invalid_request_body")
		return
	}
	record, ok := asJSONMap(raw)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, invalidTagNameMessage)
		return
	}
	name, ok := validTagNameInput(record["name"])
	if !ok {
		WriteError(w, r, http.StatusBadRequest, invalidTagNameMessage)
		return
	}
	rawTag, err := s.Media.CreateTag(r.Context(), s.mediaNamespace(), name)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "library tag create", err, "Failed to create the tag.", mediaAmbiguousTimeout))
		return
	}
	tag, ok := mediamodel.ParseTag(rawTag)
	if !ok {
		WriteError(w, r, http.StatusBadGateway, "Failed to create the tag.")
		return
	}
	WriteSuccess(w, http.StatusOK, toTagView(tag))
}

func (s *Server) handleAdminMediaLibraryRenameTag(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	tagID := r.PathValue("tagId")
	if !mediamodel.IsTagID(tagID) {
		WriteError(w, r, http.StatusBadRequest, "Invalid tag.")
		return
	}
	raw, ok := readJSONAny(r, maxJSONBody)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "invalid_request_body")
		return
	}
	record, ok := asJSONMap(raw)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, invalidTagNameMessage)
		return
	}
	name, ok := validTagNameInput(record["name"])
	if !ok {
		WriteError(w, r, http.StatusBadRequest, invalidTagNameMessage)
		return
	}
	ctx := r.Context()
	tag, err := s.getLibraryTag(ctx, tagID)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "library tag rename", err, "Failed to rename the tag.", mediaAmbiguousTimeout))
		return
	}
	if tag == nil {
		WriteError(w, r, http.StatusNotFound, "That tag no longer exists.")
		return
	}
	rawTag, err := s.Media.RenameTag(ctx, tagID, name)
	if err != nil && serviceTimedOut(err) {
		if current, readErr := s.getLibraryTag(ctx, tagID); readErr == nil && current != nil && current.Name == name {
			WriteSuccess(w, http.StatusOK, toTagView(*current))
			return
		}
	}
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "library tag rename", err, "Failed to rename the tag.", mediaAmbiguousTimeout))
		return
	}
	renamed, ok := mediamodel.ParseTag(rawTag)
	if !ok {
		WriteError(w, r, http.StatusBadGateway, "Failed to rename the tag.")
		return
	}
	WriteSuccess(w, http.StatusOK, toTagView(renamed))
}

func (s *Server) handleAdminMediaLibraryDeleteTag(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	tagID := r.PathValue("tagId")
	if !mediamodel.IsTagID(tagID) {
		WriteError(w, r, http.StatusBadRequest, "Invalid tag.")
		return
	}
	ctx := r.Context()
	tag, err := s.getLibraryTag(ctx, tagID)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "library tag delete", err, "Failed to delete the tag.", mediaAmbiguousTimeout))
		return
	}
	if tag == nil {
		WriteSuccess(w, http.StatusOK, map[string]any{})
		return
	}
	if err := s.Media.DeleteTag(ctx, tagID); err != nil {
		if serviceTimedOut(err) {
			_, readErr := s.getLibraryTag(ctx, tagID)
			if readErr == nil || serviceStatus(readErr) == http.StatusNotFound {
				WriteSuccess(w, http.StatusOK, map[string]any{})
				return
			}
		}
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "library tag delete", err, "Failed to delete the tag.", mediaAmbiguousTimeout))
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

// ---- media picker handlers ----

func (s *Server) handleAdminMediaPicker(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	query := r.URL.Query()
	target := query.Get("target")
	if target != "home" && target != "admin" {
		WriteError(w, r, http.StatusBadRequest, "Invalid media picker target.")
		return
	}
	q := query.Get("q")
	if utf8.RuneCountInString(q) > mediamodel.MaxQueryCodePoints {
		WriteError(w, r, http.StatusBadRequest, "Enter a search query of at most 128 characters without control characters.")
		return
	}
	kinds := []string{"image", "video"}
	if rawKinds, present := query["kinds"]; present {
		parsed, ok := parseKindsParam(rawKinds)
		if !ok || len(parsed) == 0 {
			WriteError(w, r, http.StatusBadRequest, "Select at least one valid media kind.")
			return
		}
		for _, kind := range parsed {
			if kind != "image" && kind != "video" {
				WriteError(w, r, http.StatusBadRequest, "Select at least one valid media kind.")
				return
			}
		}
		kinds = parsed
	} else if rawKinds := query.Get("kinds"); rawKinds != "" {
		parsed, ok := parseKindsParam([]string{rawKinds})
		if !ok || len(parsed) == 0 {
			WriteError(w, r, http.StatusBadRequest, "Select at least one valid media kind.")
			return
		}
		for _, kind := range parsed {
			if kind != "image" && kind != "video" {
				WriteError(w, r, http.StatusBadRequest, "Select at least one valid media kind.")
				return
			}
		}
		kinds = parsed
	}
	limit, ok := parseLimitQuery(query.Get("limit"), query.Has("limit"), mediamodel.PickerPageSize, 50)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid pagination.")
		return
	}
	var offset int
	if query.Has("offset") {
		offset, ok = parseOffsetQuery(query.Get("offset"), true)
	} else if query.Has("cursor") {
		offset, ok = parseOffsetQuery(query.Get("cursor"), true)
	} else {
		offset, ok = 0, true
	}
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid pagination.")
		return
	}
	tag := query.Get("tag")
	if tag != "" && !mediamodel.IsTagID(tag) {
		WriteError(w, r, http.StatusBadRequest, "The selected tag filter is invalid.")
		return
	}
	if tag != "" {
		resolved, err := s.getLibraryTag(r.Context(), tag)
		if err != nil {
			WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "picker tag filter", err, "Could not load the tag filter.", mediaAmbiguousTimeout))
			return
		}
		if resolved == nil {
			WriteError(w, r, http.StatusBadRequest, "The selected tag is no longer available.")
			return
		}
	}
	visibility := "public"
	if target == "admin" {
		visibility = "private"
	}
	page, err := s.listLibraryPage(r.Context(), visibility, q, tag, kinds, limit, offset)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "picker browse", err, "Could not load media items.", mediaAmbiguousTimeout))
		return
	}
	items := make([]map[string]any, 0, len(page.Items))
	for _, item := range page.Items {
		items = append(items, map[string]any{
			"key":          item.Key,
			"assetId":      item.MediaID,
			"originalName": item.OriginalName,
			"kind":         item.Kind,
			"visibility":   item.Visibility,
			"tags":         toReferenceTagViews(item.Tags),
		})
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"items": items, "total": page.Total, "limit": page.Limit, "offset": page.Offset,
	})
}

func (s *Server) handleAdminMediaPickerTags(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	query := r.URL.Query()
	q := query.Get("q")
	if utf8.RuneCountInString(q) > mediamodel.MaxQueryCodePoints {
		WriteError(w, r, http.StatusBadRequest, "Enter a search query of at most 128 characters without control characters.")
		return
	}
	limit, ok := parseLimitQuery(query.Get("limit"), query.Has("limit"), mediamodel.TagPageSize, mediamodel.TagPageMax)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid pagination.")
		return
	}
	offset, ok := parseOffsetQuery(query.Get("offset"), query.Has("offset"))
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid pagination.")
		return
	}
	page, err := s.listLibraryTags(r.Context(), q, limit, offset)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "picker tag list", err, "Could not load tags.", mediaAmbiguousTimeout))
		return
	}
	items := make([]map[string]any, 0, len(page.Items))
	for _, tag := range page.Items {
		items = append(items, map[string]any{
			"id": tag.ID, "name": tag.Name, "referenceCount": tag.ReferenceCount,
		})
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"items": items, "total": page.Total, "limit": page.Limit, "offset": page.Offset,
	})
}

func pickerTargetKey(target string) string {
	if target == "admin" {
		return adminBackgroundKey
	}
	return homeBackgroundKey
}

func pickerTargetVisibility(target string) string {
	if target == "admin" {
		return "private"
	}
	return "public"
}

func (s *Server) handleAdminMediaPickerSelect(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, maxJSONBody)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid media picker request.")
		return
	}
	record, ok := asJSONMap(raw)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid media picker request.")
		return
	}
	target, _ := record["target"].(string)
	if target != "home" && target != "admin" {
		WriteError(w, r, http.StatusBadRequest, "Invalid media picker target.")
		return
	}
	assetID, isString := record["assetId"].(string)
	if !isString || !validateAssetID(assetID) {
		WriteError(w, r, http.StatusBadRequest, "Invalid media item.")
		return
	}
	ctx := r.Context()
	namespace := s.mediaNamespace()
	libraryKey := mediamodel.LibraryReferencePrefix + assetID
	targetKey := pickerTargetKey(target)

	asset, err := s.getMediaAsset(ctx, assetID)
	if err != nil {
		if serviceStatus(err) == http.StatusNotFound {
			WriteError(w, r, http.StatusBadRequest, "That media asset no longer exists.")
			return
		}
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "picker selection", err, "Could not select the media item.", pickerSelectTimeout))
		return
	}
	if !pickerKindsMatchTarget(asset, target) {
		WriteError(w, r, http.StatusBadRequest, "The media asset does not match this target.")
		return
	}
	reference, err := s.getMediaReference(ctx, namespace, libraryKey)
	if err != nil {
		if serviceStatus(err) == http.StatusNotFound {
			WriteError(w, r, http.StatusBadRequest, "That library item is no longer available.")
			return
		}
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "picker selection", err, "Could not select the media item.", pickerSelectTimeout))
		return
	}
	if reference == nil || reference.Ref.Namespace != namespace || reference.Ref.Key != libraryKey ||
		reference.Ref.AssetID != assetID || reference.Asset.ID != assetID || !pickerKindsMatchTarget(reference.Asset, target) {
		WriteError(w, r, http.StatusBadRequest, "That library item is no longer available.")
		return
	}
	if _, err := s.Media.PutReference(ctx, namespace, targetKey, assetID, map[string]any{}, []string{}); err != nil {
		if serviceTimedOut(err) {
			if current, readErr := s.getMediaReference(ctx, namespace, targetKey); readErr == nil && current != nil && current.Ref.AssetID == assetID {
				WriteSuccess(w, http.StatusOK, map[string]any{"key": targetKey, "assetId": assetID})
				return
			}
		}
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "picker selection", err, "Could not select the media item.", pickerSelectTimeout))
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{"key": targetKey, "assetId": assetID})
}

func (s *Server) handleAdminMediaPickerReconcile(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, maxJSONBody)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid media picker request.")
		return
	}
	record, ok := asJSONMap(raw)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid media picker request.")
		return
	}
	target, _ := record["target"].(string)
	if target != "home" && target != "admin" {
		WriteError(w, r, http.StatusBadRequest, "Invalid media picker target.")
		return
	}
	assetID, isString := record["assetId"].(string)
	if !isString || !validateAssetID(assetID) {
		WriteError(w, r, http.StatusBadRequest, "Invalid media item.")
		return
	}
	tagIDs, code := parseTagIDListInput(record["tagIds"], false)
	if code != "" {
		WriteError(w, r, http.StatusBadRequest, "The tag selection is invalid.")
		return
	}
	ctx := r.Context()
	namespace := s.mediaNamespace()
	libraryKey := mediamodel.LibraryReferencePrefix + assetID
	targetKey := pickerTargetKey(target)
	targetRef, targetErr := s.getMediaReference(ctx, namespace, targetKey)
	libraryRef, libraryErr := s.getMediaReference(ctx, namespace, libraryKey)
	if targetErr != nil || libraryErr != nil {
		s.Logger.Warn("picker reconcile failed")
		WriteError(w, r, http.StatusBadGateway, "The upload could not be confirmed. Refresh to check before retrying.")
		return
	}
	visibility := pickerTargetVisibility(target)
	allowedKinds := []string{"image", "video"}
	targetMatches := mediaReferencePointsAt(targetRef, namespace, targetKey, assetID, visibility, allowedKinds)
	libraryMatches := mediaReferencePointsAt(libraryRef, namespace, libraryKey, assetID, visibility, allowedKinds)
	failure := func() {
		WriteError(w, r, http.StatusConflict, "The upload could not be confirmed. Refresh to check before retrying.")
	}
	if !targetMatches || !libraryMatches {
		failure()
		return
	}
	if len(libraryRef.Ref.Tags) != len(tagIDs) {
		failure()
		return
	}
	seen := map[string]bool{}
	for _, tag := range libraryRef.Ref.Tags {
		seen[tag.ID] = true
	}
	for _, id := range tagIDs {
		if !seen[id] {
			failure()
			return
		}
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"assetId": assetID, "target": target, "key": targetKey, "libraryKey": libraryKey,
	})
}

var _ = fmt.Sprintf
var _ = json.RawMessage{}
var _ = url.QueryEscape
var _ = math.Floor
