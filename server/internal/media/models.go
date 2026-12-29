// Package media holds the app-side media contract models and the pure
// delivery-view builder shared by the HTTP handlers and tests.
package media

import (
	"encoding/json"
	"regexp"
	"strings"
)

var (
	IDPattern      = regexp.MustCompile(`^[a-f0-9]{64}$`)
	TagIDPattern   = regexp.MustCompile(`^[0-9a-f]{64}$`)
	TagNamePattern = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

const (
	PurposeReadAsset     = "media_read_asset"
	PurposeReadReference = "media_read_reference"
	PurposeReadNamespace = "media_read_namespace"
	PurposeUpload        = "media_upload"

	LibraryReferencePrefix = "library:"

	PickerPageSize      = 12
	TagPageSize         = 20
	TagPageMax          = 50
	MaxReferenceTags    = 32
	MaxQueryCodePoints  = 128
	MaxManifestBatchIDs = 256

	LibraryPageSize    = 24
	MaxLibraryPageSize = 50
)

type ImageFileEntry struct {
	File   string `json:"file"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Size   *int64 `json:"size"`
}

type ImageFormatSet struct {
	Format string           `json:"format"`
	Mime   string           `json:"mime"`
	Files  []ImageFileEntry `json:"files"`
}

type ImageSet struct {
	Formats []ImageFormatSet `json:"formats"`
}

type VideoEntry struct {
	Variant    string  `json:"variant"`
	File       string  `json:"file"`
	Format     string  `json:"format"`
	Mime       string  `json:"mime"`
	VideoCodec string  `json:"videoCodec"`
	AudioCodec *string `json:"audioCodec"`
	Width      *int    `json:"width"`
	Height     *int    `json:"height"`
	DurationMs *int64  `json:"durationMs"`
	Size       *int64  `json:"size"`
	Status     string  `json:"status"`
}

type AudioEntry struct {
	Variant    string `json:"variant"`
	File       string `json:"file"`
	Format     string `json:"format"`
	Mime       string `json:"mime"`
	Codec      string `json:"codec"`
	DurationMs *int64 `json:"durationMs"`
	Size       *int64 `json:"size"`
	Status     string `json:"status"`
}

type Manifest struct {
	AssetID      string       `json:"assetId"`
	BlobID       string       `json:"blobId"`
	OriginalName string       `json:"originalName"`
	Kind         string       `json:"kind"`
	Mime         string       `json:"mime"`
	Ext          string       `json:"ext"`
	Size         int64        `json:"size"`
	Width        *int         `json:"width"`
	Height       *int         `json:"height"`
	DurationMs   *int64       `json:"durationMs"`
	Image        *ImageSet    `json:"image,omitempty"`
	Poster       *ImageSet    `json:"poster,omitempty"`
	Video        []VideoEntry `json:"video,omitempty"`
	Audio        []AudioEntry `json:"audio,omitempty"`
}

type ManifestBatch struct {
	Items []Manifest `json:"items"`
}

type Metadata struct {
	ID             string  `json:"id"`
	BlobID         string  `json:"blobId"`
	OriginalName   string  `json:"originalName"`
	Mime           string  `json:"mime"`
	Ext            string  `json:"ext"`
	Size           int64   `json:"size"`
	Width          *int    `json:"width"`
	Height         *int    `json:"height"`
	Kind           string  `json:"kind"`
	Visibility     string  `json:"visibility"`
	CreatedAt      string  `json:"createdAt"`
	Referenced     bool    `json:"referenced"`
	ReferencedAt   *string `json:"referencedAt"`
	UnreferencedAt *string `json:"unreferencedAt"`
}

type ReferenceTag struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type Reference struct {
	Namespace string          `json:"namespace"`
	Key       string          `json:"key"`
	AssetID   string          `json:"assetId"`
	Payload   json.RawMessage `json:"payload"`
	Tags      []ReferenceTag  `json:"tags"`
	CreatedAt string          `json:"createdAt"`
	UpdatedAt string          `json:"updatedAt"`
}

type ReferenceResponse struct {
	Ref   Reference `json:"ref"`
	Asset Metadata  `json:"asset"`
}

type ReferenceList struct {
	Items  []ReferenceResponse `json:"items"`
	Total  int                 `json:"total"`
	Limit  int                 `json:"limit"`
	Offset int                 `json:"offset"`
}

type Tag struct {
	ID             string `json:"id"`
	Namespace      string `json:"namespace"`
	Name           string `json:"name"`
	ReferenceCount int    `json:"referenceCount"`
	CreatedAt      string `json:"createdAt"`
	UpdatedAt      string `json:"updatedAt"`
}

type TagList struct {
	Items  []Tag `json:"items"`
	Total  int   `json:"total"`
	Limit  int   `json:"limit"`
	Offset int   `json:"offset"`
}

type SettingDefinition struct {
	Key     string  `json:"key"`
	Label   string  `json:"label"`
	Default float64 `json:"default"`
	Min     float64 `json:"min"`
	Max     float64 `json:"max"`
	Unit    string  `json:"unit,omitempty"`
}

type VariantConfig struct {
	Name  string `json:"name"`
	Width int    `json:"width"`
}

type Settings struct {
	Settings    map[string]float64  `json:"settings"`
	Definitions []SettingDefinition `json:"definitions"`
	Variants    []VariantConfig     `json:"variants"`
}

func isKind(v string) bool {
	switch v {
	case "image", "video", "audio", "document":
		return true
	}
	return false
}

func isVisibility(v string) bool {
	return v == "public" || v == "private"
}

func IsKind(v string) bool       { return isKind(v) }
func IsVisibility(v string) bool { return isVisibility(v) }
func IsTagID(v string) bool      { return TagIDPattern.MatchString(v) }
func IsAssetID(v string) bool    { return IDPattern.MatchString(v) }
func IsDerivativeStatus(v string) bool {
	switch v {
	case "pending", "running", "ready", "failed":
		return true
	}
	return false
}

// ParseManifest decodes and validates a media manifest enough for delivery
// view construction.
func ParseManifest(raw []byte) (Manifest, bool) {
	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return Manifest{}, false
	}
	if !IDPattern.MatchString(m.AssetID) || !IDPattern.MatchString(m.BlobID) {
		return Manifest{}, false
	}
	if m.OriginalName == "" || !isKind(m.Kind) || m.Mime == "" || m.Ext == "" {
		return Manifest{}, false
	}
	if m.Size < 0 || (m.Width != nil && *m.Width <= 0) || (m.Height != nil && *m.Height <= 0) {
		return Manifest{}, false
	}
	if m.DurationMs != nil && *m.DurationMs < 0 {
		return Manifest{}, false
	}
	if !validImageSet(m.Image, false) && m.Image != nil {
		return Manifest{}, false
	}
	if !validImageSet(m.Poster, true) && m.Poster != nil {
		return Manifest{}, false
	}
	hasImage := m.Image != nil
	hasPoster := m.Poster != nil
	hasVideo := len(m.Video) > 0
	hasAudio := len(m.Audio) > 0
	switch m.Kind {
	case "image":
		if !hasImage || hasPoster || hasVideo || hasAudio {
			return Manifest{}, false
		}
	case "video":
		if !hasPoster || !hasVideo || hasImage || hasAudio || len(m.Video) != 2 {
			return Manifest{}, false
		}
		if m.Video[0].Variant != "av1" || m.Video[1].Variant != "h264" {
			return Manifest{}, false
		}
		if !validVideoEntries(m.Video) {
			return Manifest{}, false
		}
	case "audio":
		if !hasAudio || hasImage || hasPoster || hasVideo || len(m.Audio) != 2 {
			return Manifest{}, false
		}
		if m.Audio[0].Variant != "opus" || m.Audio[1].Variant != "aac" {
			return Manifest{}, false
		}
		if !validAudioEntries(m.Audio) {
			return Manifest{}, false
		}
	case "document":
		if hasImage || hasPoster || hasVideo || hasAudio {
			return Manifest{}, false
		}
	}
	return m, true
}

func validImageSet(set *ImageSet, poster bool) bool {
	if set == nil {
		return true
	}
	if len(set.Formats) != 3 {
		return false
	}
	formats := []string{"avif", "webp", "jpg"}
	mimes := map[string]string{"avif": "image/avif", "webp": "image/webp", "jpg": "image/jpeg"}
	expectedStems := []string(nil)
	for i, format := range formats {
		fs := set.Formats[i]
		if fs.Format != format || fs.Mime != mimes[format] || len(fs.Files) == 0 {
			return false
		}
		if poster && len(fs.Files) != 1 {
			return false
		}
		stems := make([]string, 0, len(fs.Files))
		prevWidth := 0
		for _, f := range fs.Files {
			if f.Width <= 0 || f.Height <= 0 || (f.Size != nil && *f.Size < 0) {
				return false
			}
			if f.Width <= prevWidth {
				return false
			}
			prevWidth = f.Width
			suffix := "." + format
			if !strings.HasSuffix(f.File, suffix) {
				return false
			}
			stem := strings.TrimSuffix(f.File, suffix)
			if poster && stem != "poster" {
				return false
			}
			if expectedStems != nil {
				if i == 0 {
					// unreachable
				}
			}
			stems = append(stems, stem)
		}
		if expectedStems == nil {
			expectedStems = stems
		} else if len(expectedStems) != len(stems) {
			return false
		} else {
			for j := range stems {
				if expectedStems[j] != stems[j] {
					return false
				}
			}
		}
	}
	return true
}

func validVideoEntries(entries []VideoEntry) bool {
	for i, e := range entries {
		expectedVariant := "av1"
		expectedFormat := "webm"
		expectedFile := "av1.webm"
		expectedMime := "video/webm"
		expectedAudio := "opus"
		if i == 1 {
			expectedVariant = "h264"
			expectedFormat = "mp4"
			expectedFile = "h264.mp4"
			expectedMime = "video/mp4"
			expectedAudio = "aac"
		}
		if e.Variant != expectedVariant || e.Format != expectedFormat || e.File != expectedFile || e.Mime != expectedMime || e.VideoCodec != expectedVariant {
			return false
		}
		if e.AudioCodec != nil && *e.AudioCodec != expectedAudio {
			return false
		}
		if e.Width != nil && *e.Width <= 0 || e.Height != nil && *e.Height <= 0 {
			return false
		}
		if e.DurationMs != nil && *e.DurationMs < 0 || e.Size != nil && *e.Size < 0 {
			return false
		}
		if !IsDerivativeStatus(e.Status) {
			return false
		}
		if e.Status == "ready" {
			if e.Width == nil || e.Height == nil || e.DurationMs == nil || e.Size == nil {
				return false
			}
		}
	}
	return true
}

func validAudioEntries(entries []AudioEntry) bool {
	for i, e := range entries {
		expectedVariant := "opus"
		expectedFormat := "opus"
		expectedFile := "opus.opus"
		expectedMime := "audio/ogg"
		if i == 1 {
			expectedVariant = "aac"
			expectedFormat = "m4a"
			expectedFile = "aac.m4a"
			expectedMime = "audio/mp4"
		}
		if e.Variant != expectedVariant || e.Format != expectedFormat || e.File != expectedFile || e.Mime != expectedMime || e.Codec != expectedVariant {
			return false
		}
		if e.DurationMs != nil && *e.DurationMs < 0 || e.Size != nil && *e.Size < 0 {
			return false
		}
		if !IsDerivativeStatus(e.Status) {
			return false
		}
		if e.Status == "ready" {
			if e.DurationMs == nil || e.Size == nil {
				return false
			}
		}
	}
	return true
}

func ParseMetadata(raw []byte) (Metadata, bool) {
	var m Metadata
	if err := json.Unmarshal(raw, &m); err != nil {
		return Metadata{}, false
	}
	if m.ID == "" || m.BlobID == "" || m.OriginalName == "" || m.Mime == "" || m.Ext == "" {
		return Metadata{}, false
	}
	if !isKind(m.Kind) || !isVisibility(m.Visibility) || m.Size < 0 {
		return Metadata{}, false
	}
	return m, true
}

func ParseReferenceResponse(raw []byte) (ReferenceResponse, bool) {
	var out ReferenceResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		return ReferenceResponse{}, false
	}
	if out.Ref.Namespace == "" || out.Ref.Key == "" || out.Ref.AssetID == "" || out.Asset.ID == "" {
		return ReferenceResponse{}, false
	}
	if out.Ref.Tags == nil {
		out.Ref.Tags = []ReferenceTag{}
	}
	if !isKind(out.Asset.Kind) || !isVisibility(out.Asset.Visibility) {
		return ReferenceResponse{}, false
	}
	return out, true
}

func ParseReferenceList(raw []byte) (ReferenceList, bool) {
	var out ReferenceList
	if err := json.Unmarshal(raw, &out); err != nil {
		return ReferenceList{}, false
	}
	if out.Items == nil {
		out.Items = []ReferenceResponse{}
	}
	for i := range out.Items {
		if out.Items[i].Ref.Tags == nil {
			out.Items[i].Ref.Tags = []ReferenceTag{}
		}
	}
	return out, true
}

func ParseTag(raw []byte) (Tag, bool) {
	var out Tag
	if err := json.Unmarshal(raw, &out); err != nil {
		return Tag{}, false
	}
	if out.ID == "" || out.Namespace == "" || out.Name == "" {
		return Tag{}, false
	}
	return out, true
}

func ParseTagList(raw []byte) (TagList, bool) {
	var out TagList
	if err := json.Unmarshal(raw, &out); err != nil {
		return TagList{}, false
	}
	if out.Items == nil {
		out.Items = []Tag{}
	}
	return out, true
}

func ParseSettings(raw []byte) (Settings, bool) {
	var out Settings
	if err := json.Unmarshal(raw, &out); err != nil {
		return Settings{}, false
	}
	if out.Settings == nil || out.Definitions == nil || out.Variants == nil {
		return Settings{}, false
	}
	return out, true
}
