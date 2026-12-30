package http

import (
	"net/http"

	mediamodel "github.com/rwgriffithv/web-starter-app/server/internal/media"
)

func (s *Server) handleAdminMedia(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	ctx := r.Context()
	homeBackground, _ := s.publicBackground(ctx, homeBackgroundKey)
	adminDelivery := s.privateBackgroundDelivery(ctx, SessionTokenFrom(r), adminBackgroundKey)
	homePicker := s.loadPickerBrowse(ctx, "home")
	adminPicker := s.loadPickerBrowse(ctx, "admin")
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
		"uploadMaxParallel": s.Cfg.MediaUploadMaxParallel,
		"uploadTimeoutMs":   s.Cfg.MediaUploadTimeout.Milliseconds(),
	})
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
		"maxParallel":          s.Cfg.MediaUploadMaxParallel,
		"uploadTimeoutMs":      s.Cfg.MediaUploadTimeout.Milliseconds(),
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
