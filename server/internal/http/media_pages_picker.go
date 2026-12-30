package http

import (
	"net/http"
	"unicode/utf8"

	mediamodel "github.com/rwgriffithv/web-starter-app/server/internal/media"
)

func (s *Server) handleAdminMediaPicker(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	query := r.URL.Query()
	target := query.Get("target")
	policy, ok := pickerTargetPolicyFor(target)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid media picker target.")
		return
	}
	browseVisibility, ok := parsePickerBrowseVisibility(query, policy)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid media visibility.")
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
	}
	limit, ok := parseLimitQuery(query.Get("limit"), query.Has("limit"), mediamodel.PickerPageSize, 50)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid pagination.")
		return
	}
	offset, ok := parseOffsetQuery(query.Get("offset"), query.Has("offset"))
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
	page, err := s.listLibraryPage(r.Context(), pickerUpstreamVisibility(browseVisibility), q, tag, kinds, limit, offset)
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

func parsePickerBrowseVisibility(query map[string][]string, policy pickerTargetPolicy) (string, bool) {
	values, present := query["visibility"]
	if !present {
		return policy.BrowseDefault, true
	}
	if len(values) != 1 {
		return "", false
	}
	value := values[0]
	if value == "" || !policy.allowsBrowseVisibility(value) {
		return "", false
	}
	return value, true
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
	policy, ok := pickerTargetPolicyFor(target)
	if !ok {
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
	targetKey := policy.Key
	allowedKinds := []string{"image", "video"}

	asset, err := s.getMediaAsset(ctx, assetID)
	if err != nil {
		if serviceStatus(err) == http.StatusNotFound {
			WriteError(w, r, http.StatusBadRequest, "That media asset no longer exists.")
			return
		}
		WriteError(w, r, http.StatusBadGateway, mediaActionFailureFor(s, "picker selection", err, "Could not select the media item.", pickerSelectTimeout))
		return
	}
	if !pickerAssetMatchesTarget(asset, policy) {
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
	if !mediaReferencePointsAt(reference, namespace, libraryKey, assetID, policy.BrowseAllowed, allowedKinds) ||
		reference.Asset.Visibility != asset.Visibility || reference.Asset.Kind != asset.Kind {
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
	policy, ok := pickerTargetPolicyFor(target)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid media picker target.")
		return
	}
	assetID, isString := record["assetId"].(string)
	if !isString || !validateAssetID(assetID) {
		WriteError(w, r, http.StatusBadRequest, "Invalid media item.")
		return
	}
	tagIDs, code := parseOptionalTagIDsInput(record)
	if code != "" {
		WriteError(w, r, http.StatusBadRequest, "The tag selection is invalid.")
		return
	}
	ctx := r.Context()
	namespace := s.mediaNamespace()
	libraryKey := mediamodel.LibraryReferencePrefix + assetID
	targetKey := policy.Key
	targetRef, targetErr := s.getMediaReference(ctx, namespace, targetKey)
	libraryRef, libraryErr := s.getMediaReference(ctx, namespace, libraryKey)
	if targetErr != nil || libraryErr != nil {
		s.Logger.Warn("picker reconcile failed")
		WriteError(w, r, http.StatusBadGateway, "The upload could not be confirmed. Refresh to check before retrying.")
		return
	}
	visibility := policy.UploadVisibility
	allowedKinds := []string{"image", "video"}
	allowedVisibilities := []string{visibility}
	targetMatches := mediaReferencePointsAt(targetRef, namespace, targetKey, assetID, allowedVisibilities, allowedKinds)
	libraryMatches := mediaReferencePointsAt(libraryRef, namespace, libraryKey, assetID, allowedVisibilities, allowedKinds)
	failure := func() {
		WriteError(w, r, http.StatusConflict, "The upload could not be confirmed. Refresh to check before retrying.")
	}
	if !targetMatches || !libraryMatches ||
		targetRef.Asset.Visibility != libraryRef.Asset.Visibility ||
		targetRef.Asset.Kind != libraryRef.Asset.Kind {
		failure()
		return
	}
	if !sameTagIDs(libraryRef.Ref.Tags, tagIDs) {
		failure()
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"assetId": assetID, "target": target, "key": targetKey, "libraryKey": libraryKey,
	})
}
