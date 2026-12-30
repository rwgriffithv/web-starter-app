package http

import (
	"net/http"
	"strings"
	"unicode/utf8"

	mediamodel "github.com/rwgriffithv/web-starter-app/server/internal/media"
)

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
	if !hasTagIDs {
		WriteError(w, r, http.StatusBadRequest, "The tag selection is invalid.")
		return
	}
	tagIDs, code := parseTagIDListInput(tagValue)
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
	ctx := r.Context()
	namespace := s.mediaNamespace()
	key := mediamodel.LibraryReferencePrefix + assetID
	rawRef, err := s.Media.ReplaceReferenceTags(ctx, namespace, key, tagIDs)
	if err != nil && (serviceTimedOut(err) || serviceStatus(err) == 0) {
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
	rawTag, err := s.Media.EnsureTag(r.Context(), s.mediaNamespace(), name)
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
