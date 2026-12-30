package media

import (
	"testing"
)

func testSize(v int64) *int64 { return &v }

func TestURLHelpers(t *testing.T) {
	if got := PublicMediaURL("abc", "original.jpg"); got != "/media/public/abc/original.jpg" {
		t.Fatalf("public url = %q", got)
	}
	if got := PrivateMediaURL("abc", "w_640.jpg", "a+b/c="); got != "/media/private/abc/w_640.jpg?cap=a%2Bb%2Fc%3D" {
		t.Fatalf("private url = %q", got)
	}
}

func TestBuildPictureViewFormatsAndFallback(t *testing.T) {
	fileURL := func(file string) string { return "u/" + file }
	set := ImageSet{Formats: []ImageFormatSet{
		{Format: "avif", Mime: "image/avif", Files: []ImageFileEntry{{File: "a.avif", Width: 100, Height: 50, Size: testSize(1)}}},
		{Format: "jpg", Mime: "image/jpeg", Files: []ImageFileEntry{{File: "w_100.jpg", Width: 100, Height: 50, Size: testSize(1)}, {File: "w_200.jpg", Width: 200, Height: 100, Size: testSize(2)}}},
	}}
	view := BuildPictureView(set, fileURL, "50vw", false)
	if view == nil {
		t.Fatal("expected picture view")
	}
	if len(view.Sources) != 1 || view.Sources[0].Type != "image/avif" || view.Sources[0].Sizes != "50vw" {
		t.Fatalf("sources = %+v", view.Sources)
	}
	if view.Img.Src != "u/w_200.jpg" || view.Img.Width != 200 || view.Img.SrcSet != "u/w_100.jpg 100w, u/w_200.jpg 200w" {
		t.Fatalf("img = %+v", view.Img)
	}

	pending := ImageFileEntry{File: "pending.avif", Width: 1, Height: 1}
	set.Formats[0].Files = append(set.Formats[0].Files, pending)
	mat := BuildPictureView(set, fileURL, "50vw", true)
	if len(mat.Sources) != 1 || mat.Sources[0].SrcSet != "u/a.avif 100w" {
		t.Fatalf("materialized sources = %+v", mat.Sources)
	}
	if got := BuildPictureView(ImageSet{Formats: []ImageFormatSet{{Format: "avif"}}}, fileURL, "", false); got != nil {
		t.Fatalf("expected nil for empty formats, got %+v", got)
	}
}

func TestDerivativeStatus(t *testing.T) {
	cases := []struct {
		name       string
		in         []string
		wantStatus string
		wantPend   bool
	}{
		{"empty", nil, "failed", false},
		{"ready", []string{"ready"}, "ready", false},
		{"ready pending", []string{"ready", "pending"}, "ready", true},
		{"processing", []string{"running"}, "processing", true},
		{"failed", []string{"failed"}, "failed", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			status, pending := derivativeStatus(tc.in)
			if status != tc.wantStatus || pending != tc.wantPend {
				t.Fatalf("got (%q,%v), want (%q,%v)", status, pending, tc.wantStatus, tc.wantPend)
			}
		})
	}
}

func TestBuildMediaDeliveryKinds(t *testing.T) {
	fileURL := func(file string) string { return "u/" + file }
	w, h := 320, 240
	dur, size := int64(1500), int64(4096)

	t.Run("image", func(t *testing.T) {
		view, ok := BuildMediaDelivery(Manifest{Kind: "image", Width: &w, Height: &h, Image: &ImageSet{Formats: []ImageFormatSet{{Format: "jpg", Mime: "image/jpeg", Files: []ImageFileEntry{{File: "x.jpg", Width: 1, Height: 1}}}}}}, DeliveryOptions{FileURL: fileURL, Alt: "alt"}).(*ImageView)
		if !ok || view.Kind != "image" || view.Picture == nil || view.Alt != "alt" || view.Loading != "lazy" || view.Decoding != "async" {
			t.Fatalf("image view = %#v", view)
		}
		if view.Width != &w || view.Height != &h {
			t.Fatalf("dimensions = %v x %v", view.Width, view.Height)
		}
	})

	t.Run("image without plan", func(t *testing.T) {
		view := BuildMediaDelivery(Manifest{Kind: "image"}, DeliveryOptions{FileURL: fileURL}).(*ImageView)
		if view.Picture != nil {
			t.Fatalf("picture = %+v", view.Picture)
		}
		if got := BackgroundDeliveryView(Manifest{Kind: "image"}, fileURL); got != nil {
			t.Fatalf("background image without plan = %+v", got)
		}
	})

	t.Run("video ready with poster", func(t *testing.T) {
		poster := &ImageSet{Formats: []ImageFormatSet{{Format: "jpg", Mime: "image/jpeg", Files: []ImageFileEntry{{File: "p.jpg", Width: 10, Height: 10, Size: testSize(1)}}}}}
		m := Manifest{Kind: "video", Width: &w, Height: &h, DurationMs: &dur, Poster: poster, Video: []VideoEntry{
			{Variant: "proxy", File: "v.mp4", Mime: "video/mp4", Width: &w, Height: &h, DurationMs: &dur, Size: &size, Status: "ready"},
			{Variant: "hls", File: "v.m3u8", Mime: "application/vnd.apple.mpegurl", Status: "pending"},
		}}
		view := BuildMediaDelivery(m, DeliveryOptions{FileURL: fileURL, Sizes: "100vw"}).(*VideoView)
		if view.Status != "ready" || !view.HasPending || len(view.Sources) != 1 || view.Sources[0].URL != "u/v.mp4" {
			t.Fatalf("video = %+v", view)
		}
		if view.Poster == nil || view.PosterJpegURL == nil || *view.PosterJpegURL != "u/p.jpg" {
			t.Fatalf("poster = %+v jpeg=%v", view.Poster, view.PosterJpegURL)
		}
		if view.Size == nil || *view.Size != size || view.DurationMs == nil || *view.DurationMs != dur {
			t.Fatalf("metadata = size %v duration %v", view.Size, view.DurationMs)
		}
	})

	t.Run("video no ready entries", func(t *testing.T) {
		m := Manifest{Kind: "video", Width: &w, Height: &h, DurationMs: &dur, Video: nil}
		view := BuildMediaDelivery(m, DeliveryOptions{FileURL: fileURL}).(*VideoView)
		if view.Entries == nil || view.Status != "failed" || view.HasPending || view.Width != &w || view.Size != nil {
			t.Fatalf("video = %+v", view)
		}
	})

	t.Run("audio", func(t *testing.T) {
		m := Manifest{Kind: "audio", Audio: []AudioEntry{
			{Variant: "aac", File: "a.m4a", Mime: "audio/mp4", DurationMs: &dur, Size: &size, Status: "ready"},
			{Variant: "opus", File: "a.opus", Mime: "audio/ogg", Status: "running"},
		}}
		view := BuildMediaDelivery(m, DeliveryOptions{FileURL: fileURL}).(*AudioView)
		if view.Status != "ready" || !view.HasPending || len(view.Sources) != 1 || view.Sources[0].URL != "u/a.m4a" {
			t.Fatalf("audio = %+v", view)
		}
		if view.Size == nil || *view.Size != size || view.DurationMs == nil || *view.DurationMs != dur {
			t.Fatalf("audio metadata = %+v", view)
		}
		empty := BuildMediaDelivery(Manifest{Kind: "audio"}, DeliveryOptions{FileURL: fileURL}).(*AudioView)
		if empty.Entries == nil || empty.Status != "failed" {
			t.Fatalf("empty audio = %+v", empty)
		}
	})

	t.Run("document", func(t *testing.T) {
		view := BuildMediaDelivery(Manifest{Kind: "document", Ext: "pdf", Mime: "application/pdf", Size: size, OriginalName: "doc.pdf"}, DeliveryOptions{FileURL: fileURL}).(*DocumentView)
		if view.File != "original.pdf" || view.URL != "u/original.pdf" || view.Size != size || view.Mime != "application/pdf" || view.OriginalName != "doc.pdf" {
			t.Fatalf("document = %+v", view)
		}
	})

	t.Run("unknown", func(t *testing.T) {
		if got := BuildMediaDelivery(Manifest{Kind: "other"}, DeliveryOptions{FileURL: fileURL}); got != nil {
			t.Fatalf("unknown kind = %+v", got)
		}
	})
}

func TestDerivativeBadgeAndBackgroundVideo(t *testing.T) {
	if DerivativeBadge(nil) != nil {
		t.Fatal("nil view should have no badge")
	}
	progress := int64(1)
	status := "processing"
	view := &VideoView{Status: status, HasPending: true}
	if got := DerivativeBadge(view); got == nil || *got != "Processing" {
		t.Fatalf("badge = %v", got)
	}
	if got := DerivativeBadge(&AudioView{Status: "ready", HasPending: true}); got == nil || *got != "Optimizing" {
		t.Fatalf("audio badge = %v", got)
	}
	if got := DerivativeBadge(&AudioView{Status: "failed"}); got == nil || *got != "Failed" {
		t.Fatalf("failed audio badge = %v", got)
	}
	m := Manifest{Kind: "video", Video: []VideoEntry{{File: "v.mp4", Width: new(int), Height: new(int), DurationMs: &progress, Status: "ready"}}}
	if got := BackgroundDeliveryView(m, func(f string) string { return f }); got == nil {
		t.Fatal("expected background video view")
	}
}
