package http

import "net/http"

func (s *Server) registerMediaRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/admin/media", s.handleAdminMedia)
	mux.HandleFunc("PATCH /api/admin/media/settings", s.handleAdminMediaSettings)
	mux.HandleFunc("POST /api/admin/media/backgrounds/clear", s.handleAdminMediaClearBackground)
	mux.HandleFunc("GET /api/admin/media/library", s.handleAdminMediaLibrary)
	mux.HandleFunc("GET /api/admin/media/asset/{id}", s.handleAdminMediaAsset)
	mux.HandleFunc("DELETE /api/admin/media/library/items/{assetId}", s.handleAdminMediaLibraryDeleteItem)
	mux.HandleFunc("PUT /api/admin/media/library/items/{assetId}/tags", s.handleAdminMediaLibrarySetTags)
	mux.HandleFunc("GET /api/admin/media/library/tags", s.handleAdminMediaLibraryTags)
	mux.HandleFunc("POST /api/admin/media/library/tags", s.handleAdminMediaLibraryCreateTag)
	mux.HandleFunc("PATCH /api/admin/media/library/tags/{tagId}", s.handleAdminMediaLibraryRenameTag)
	mux.HandleFunc("DELETE /api/admin/media/library/tags/{tagId}", s.handleAdminMediaLibraryDeleteTag)
	mux.HandleFunc("GET /api/admin/media/picker", s.handleAdminMediaPicker)
	mux.HandleFunc("GET /api/admin/media/picker/tags", s.handleAdminMediaPickerTags)
	mux.HandleFunc("POST /api/admin/media/picker/select", s.handleAdminMediaPickerSelect)
	mux.HandleFunc("POST /api/admin/media/picker/reconcile", s.handleAdminMediaPickerReconcile)
	mux.HandleFunc("POST /api/admin/media/upload", s.handleAdminMediaUpload)
	mux.HandleFunc("POST /api/admin/media/upload-capability", s.handleAdminMediaUploadCapability)
	mux.HandleFunc("POST /api/admin/media/finalize", s.handleAdminMediaFinalize)
	mux.HandleFunc("POST /api/admin/media/derivative-status", s.handleAdminMediaDerivativeStatus)
	mux.HandleFunc("GET /api/media/background-status", s.handleMediaBackgroundStatus)
}
