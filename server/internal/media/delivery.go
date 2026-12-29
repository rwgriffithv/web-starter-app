package media

import (
	"fmt"
	"net/url"
	"strings"
)

type PictureSourceView struct {
	Type   string `json:"type"`
	SrcSet string `json:"srcSet"`
	Sizes  string `json:"sizes"`
}

type PictureImgView struct {
	Src    string `json:"src"`
	SrcSet string `json:"srcSet"`
	Sizes  string `json:"sizes"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

type PictureView struct {
	Sources []PictureSourceView `json:"sources"`
	Img     PictureImgView      `json:"img"`
}

type ImageView struct {
	Kind     string       `json:"kind"`
	Picture  *PictureView `json:"picture"`
	Alt      string       `json:"alt"`
	Loading  string       `json:"loading"`
	Decoding string       `json:"decoding"`
	Width    *int         `json:"width"`
	Height   *int         `json:"height"`
}

type VideoSourceView struct {
	Variant string `json:"variant"`
	File    string `json:"file"`
	URL     string `json:"url"`
	Type    string `json:"type"`
}

type VideoView struct {
	Kind          string            `json:"kind"`
	Status        string            `json:"status"`
	Sources       []VideoSourceView `json:"sources"`
	Poster        *PictureView      `json:"poster"`
	PosterJpegURL *string           `json:"posterJpegUrl"`
	Entries       []VideoEntry      `json:"entries"`
	Width         *int              `json:"width"`
	Height        *int              `json:"height"`
	DurationMs    *int64            `json:"durationMs"`
	Size          *int64            `json:"size"`
	HasPending    bool              `json:"hasPending"`
}

type AudioSourceView struct {
	Variant string `json:"variant"`
	File    string `json:"file"`
	URL     string `json:"url"`
	Type    string `json:"type"`
}

type AudioView struct {
	Kind       string            `json:"kind"`
	Status     string            `json:"status"`
	Sources    []AudioSourceView `json:"sources"`
	Entries    []AudioEntry      `json:"entries"`
	DurationMs *int64            `json:"durationMs"`
	Size       *int64            `json:"size"`
	HasPending bool              `json:"hasPending"`
}

type DocumentView struct {
	Kind         string `json:"kind"`
	File         string `json:"file"`
	URL          string `json:"url"`
	Mime         string `json:"mime"`
	Size         int64  `json:"size"`
	OriginalName string `json:"originalName"`
}

type DeliveryOptions struct {
	FileURL  func(file string) string
	Sizes    string
	Alt      string
	Loading  string
	Decoding string
}

func PublicMediaURL(assetID, file string) string {
	return "/media/public/" + assetID + "/" + file
}

func PrivateMediaURL(assetID, file, capability string) string {
	return "/media/private/" + assetID + "/" + file + "?cap=" + url.QueryEscape(capability)
}

func srcSetFor(files []ImageFileEntry, fileURL func(string) string) string {
	parts := make([]string, 0, len(files))
	for _, entry := range files {
		parts = append(parts, fmt.Sprintf("%s %dw", fileURL(entry.File), entry.Width))
	}
	return strings.Join(parts, ", ")
}

type pictureFormat struct {
	mime  string
	files []ImageFileEntry
}

func usableFormats(set ImageSet, materializedOnly bool) []pictureFormat {
	out := make([]pictureFormat, 0, len(set.Formats))
	for _, format := range set.Formats {
		files := make([]ImageFileEntry, 0, len(format.Files))
		for _, entry := range format.Files {
			if materializedOnly && entry.Size == nil {
				continue
			}
			files = append(files, entry)
		}
		if len(files) == 0 {
			continue
		}
		out = append(out, pictureFormat{mime: format.Mime, files: files})
	}
	return out
}

func BuildPictureView(set ImageSet, fileURL func(string) string, sizes string, materializedOnly bool) *PictureView {
	formats := usableFormats(set, materializedOnly)
	if len(formats) == 0 {
		return nil
	}
	fallback := formats[len(formats)-1]
	if len(fallback.files) == 0 {
		return nil
	}
	fallbackFile := fallback.files[len(fallback.files)-1]
	sources := make([]PictureSourceView, 0, len(formats)-1)
	for _, format := range formats[:len(formats)-1] {
		sources = append(sources, PictureSourceView{
			Type:   format.mime,
			SrcSet: srcSetFor(format.files, fileURL),
			Sizes:  sizes,
		})
	}
	return &PictureView{
		Sources: sources,
		Img: PictureImgView{
			Src:    fileURL(fallbackFile.File),
			SrcSet: srcSetFor(fallback.files, fileURL),
			Sizes:  sizes,
			Width:  fallbackFile.Width,
			Height: fallbackFile.Height,
		},
	}
}

func buildPoster(poster *ImageSet, fileURL func(string) string, sizes string) (*PictureView, *string) {
	if poster == nil {
		return nil, nil
	}
	var jpegFile *ImageFileEntry
	for _, format := range poster.Formats {
		if format.Format != "jpg" {
			continue
		}
		for i := range format.Files {
			if format.Files[i].Size != nil {
				jpegFile = &format.Files[i]
				break
			}
		}
	}
	if jpegFile == nil {
		return nil, nil
	}
	view := BuildPictureView(*poster, fileURL, sizes, true)
	if view == nil {
		return nil, nil
	}
	jpegURL := fileURL(jpegFile.File)
	return view, &jpegURL
}

func derivativeStatus(entries []string) (status string, hasPending bool) {
	hasReady := false
	for _, s := range entries {
		if s == "ready" {
			hasReady = true
		}
		if s == "pending" || s == "running" {
			hasPending = true
		}
	}
	if hasReady {
		return "ready", hasPending
	}
	if hasPending {
		return "processing", true
	}
	return "failed", false
}

func BuildMediaDelivery(m Manifest, opts DeliveryOptions) any {
	sizes := opts.Sizes
	if sizes == "" {
		sizes = "100vw"
	}
	alt := opts.Alt
	loading := opts.Loading
	if loading == "" {
		loading = "lazy"
	}
	decoding := opts.Decoding
	if decoding == "" {
		decoding = "async"
	}
	switch m.Kind {
	case "image":
		var picture *PictureView
		if m.Image != nil {
			picture = BuildPictureView(*m.Image, opts.FileURL, sizes, false)
		}
		return &ImageView{
			Kind: "image", Picture: picture, Alt: alt, Loading: loading, Decoding: decoding,
			Width: m.Width, Height: m.Height,
		}
	case "video":
		entries := m.Video
		if entries == nil {
			entries = []VideoEntry{}
		}
		ready := make([]VideoEntry, 0, len(entries))
		statuses := make([]string, 0, len(entries))
		for _, entry := range entries {
			statuses = append(statuses, entry.Status)
			if entry.Status == "ready" {
				ready = append(ready, entry)
			}
		}
		sources := make([]VideoSourceView, 0, len(ready))
		for _, entry := range ready {
			sources = append(sources, VideoSourceView{
				Variant: entry.Variant, File: entry.File,
				URL: opts.FileURL(entry.File), Type: entry.Mime,
			})
		}
		poster, jpegURL := buildPoster(m.Poster, opts.FileURL, sizes)
		status, hasPending := derivativeStatus(statuses)
		var width, height *int
		var duration *int64
		var size *int64
		if len(ready) > 0 {
			primary := ready[0]
			if primary.Width != nil {
				width = primary.Width
			} else {
				width = m.Width
			}
			if primary.Height != nil {
				height = primary.Height
			} else {
				height = m.Height
			}
			if primary.DurationMs != nil {
				duration = primary.DurationMs
			} else {
				duration = m.DurationMs
			}
			size = primary.Size
		} else {
			width = m.Width
			height = m.Height
			duration = m.DurationMs
		}
		return &VideoView{
			Kind: "video", Status: status, Sources: sources, Poster: poster,
			PosterJpegURL: jpegURL, Entries: entries, Width: width, Height: height,
			DurationMs: duration, Size: size, HasPending: hasPending,
		}
	case "audio":
		entries := m.Audio
		if entries == nil {
			entries = []AudioEntry{}
		}
		ready := make([]AudioEntry, 0, len(entries))
		statuses := make([]string, 0, len(entries))
		for _, entry := range entries {
			statuses = append(statuses, entry.Status)
			if entry.Status == "ready" {
				ready = append(ready, entry)
			}
		}
		sources := make([]AudioSourceView, 0, len(ready))
		for _, entry := range ready {
			sources = append(sources, AudioSourceView{
				Variant: entry.Variant, File: entry.File,
				URL: opts.FileURL(entry.File), Type: entry.Mime,
			})
		}
		status, hasPending := derivativeStatus(statuses)
		var duration *int64
		var size *int64
		if len(ready) > 0 {
			primary := ready[0]
			if primary.DurationMs != nil {
				duration = primary.DurationMs
			} else {
				duration = m.DurationMs
			}
			size = primary.Size
		} else {
			duration = m.DurationMs
		}
		return &AudioView{
			Kind: "audio", Status: status, Sources: sources, Entries: entries,
			DurationMs: duration, Size: size, HasPending: hasPending,
		}
	case "document":
		file := "original." + m.Ext
		return &DocumentView{
			Kind: "document", File: file, URL: opts.FileURL(file),
			Mime: m.Mime, Size: m.Size, OriginalName: m.OriginalName,
		}
	}
	return nil
}

// BackgroundDeliveryView maps a background manifest to an image/video view.
// Image manifests without a picture plan fail closed to null.
func BackgroundDeliveryView(m Manifest, fileURL func(string) string) any {
	view := BuildMediaDelivery(m, DeliveryOptions{
		FileURL: fileURL, Sizes: "100vw", Alt: "", Loading: "eager", Decoding: "async",
	})
	switch typed := view.(type) {
	case *ImageView:
		if typed.Picture == nil {
			return nil
		}
		return typed
	case *VideoView:
		return typed
	}
	return nil
}

func DerivativeBadge(view any) *string {
	switch v := view.(type) {
	case *VideoView:
		if v.Status == "processing" {
			s := "Processing"
			return &s
		}
		if v.Status == "failed" {
			s := "Failed"
			return &s
		}
		if v.HasPending {
			s := "Optimizing"
			return &s
		}
	case *AudioView:
		if v.Status == "processing" {
			s := "Processing"
			return &s
		}
		if v.Status == "failed" {
			s := "Failed"
			return &s
		}
		if v.HasPending {
			s := "Optimizing"
			return &s
		}
	}
	return nil
}
