package http

import (
	"context"
	"net/http"
	"sort"
	"strings"

	mediamodel "github.com/rwgriffithv/web-starter-app/server/internal/media"
)

func (s *Server) handleAdminBackgrounds(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	admin := s.privateBackgroundDelivery(r.Context(), SessionTokenFrom(r), adminBackgroundKey)
	WriteSuccess(w, http.StatusOK, map[string]any{"admin": admin})
}

type pickerTargetPolicy struct {
	Key              string
	UploadVisibility string
	BrowseAllowed    []string
	BrowseDefault    string
}

func pickerTargetPolicyFor(target string) (pickerTargetPolicy, bool) {
	switch target {
	case "home":
		return pickerTargetPolicy{
			Key:              homeBackgroundKey,
			UploadVisibility: "public",
			BrowseAllowed:    []string{"public"},
			BrowseDefault:    "public",
		}, true
	case "admin":
		return pickerTargetPolicy{
			Key:              adminBackgroundKey,
			UploadVisibility: "private",
			BrowseAllowed:    []string{"public", "private"},
			BrowseDefault:    "all",
		}, true
	default:
		return pickerTargetPolicy{}, false
	}
}

func (p pickerTargetPolicy) allowsBrowseVisibility(value string) bool {
	if value == "all" {
		hasPublic, hasPrivate := false, false
		for _, allowed := range p.BrowseAllowed {
			if allowed == "public" {
				hasPublic = true
			}
			if allowed == "private" {
				hasPrivate = true
			}
		}
		return hasPublic && hasPrivate
	}
	for _, allowed := range p.BrowseAllowed {
		if allowed == value {
			return true
		}
	}
	return false
}

func pickerUpstreamVisibility(selection string) string {
	if selection == "all" {
		return ""
	}
	return selection
}

func (s *Server) loadPickerBrowse(ctx context.Context, target string) pickerPreload {
	policy, ok := pickerTargetPolicyFor(target)
	if !ok {
		return pickerPreload{Data: nil, Unavailable: true}
	}
	visibility := pickerUpstreamVisibility(policy.BrowseDefault)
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

func mediaActionFailureFor(s *Server, operation string, err error, fallback string, timeoutMessage string) string {
	if mediaErrCode(err) != "" || serviceStatus(err) != 0 || serviceTimedOut(err) {
		if serviceTimedOut(err) {
			return timeoutMessage
		}
		code := mediaErrCode(err)
		switch code {
		case "invalid_tag_name":
			return "Tag names must be 1–64 characters with no control or line separator characters."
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

func pickerTargetKey(target string) string {
	policy, ok := pickerTargetPolicyFor(target)
	if !ok {
		return homeBackgroundKey
	}
	return policy.Key
}
