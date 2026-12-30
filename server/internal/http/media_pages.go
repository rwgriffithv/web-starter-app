package http

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"os"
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

type pickerPreload struct {
	Data        any  `json:"data"`
	Unavailable bool `json:"unavailable"`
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

const mediaAmbiguousTimeout = "The media service timed out. The change may have been applied; refresh to check."

const pickerSelectTimeout = "The media service timed out. The selection may have been applied; refresh to check."

func parseTagIDListInput(value any) ([]string, string) {
	if value == nil {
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

// parseOptionalTagIDsInput distinguishes an absent key (empty list) from a
// present null/wrong-typed value (invalid_tags).
func parseOptionalTagIDsInput(record map[string]any) ([]string, string) {
	value, present := record["tagIds"]
	if !present {
		return []string{}, ""
	}
	return parseTagIDListInput(value)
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

const invalidTagNameMessage = "Tag names must be 1–64 characters with no control or line separator characters."

const maxTagInputCodePoints = 1024

func validTagNameInput(value any) (string, bool) {
	str, ok := value.(string)
	if !ok || str == "" || utf8.RuneCountInString(str) > maxTagInputCodePoints {
		return "", false
	}
	return str, true
}

var _ = fmt.Sprintf

var _ = json.RawMessage{}

var _ = url.QueryEscape

var _ = math.Floor
