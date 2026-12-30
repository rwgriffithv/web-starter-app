package http

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

func (s *Server) messageConfigured() bool {
	return s.Message != nil && s.Message.ServiceURL != "" && s.Message.APIToken != ""
}

func (s *Server) countUsableAdmins(ctx context.Context) int {
	admins, err := s.Store.AdminRoles(ctx)
	if err != nil || len(admins) == 0 {
		return 0
	}
	subs := make([]string, 0, len(admins))
	for sub := range admins {
		subs = append(subs, sub)
	}
	var wg sync.WaitGroup
	var mu sync.Mutex
	now := time.Now().Unix()
	count := 0
	for _, sub := range subs {
		wg.Add(1)
		go func(sub string) {
			defer wg.Done()
			user, err := s.Auth.GetUser(ctx, sub)
			if err != nil {
				return
			}
			if isUsableIdentity(user, now) {
				mu.Lock()
				count++
				mu.Unlock()
			}
		}(sub)
	}
	wg.Wait()
	return count
}

func (s *Server) handleAdminDashboard(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	ctx := r.Context()
	stats, err := s.Auth.GetStats(ctx)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, "Auth service unavailable.")
		return
	}
	recent, err := s.Auth.ListUsers(ctx, 5, 0)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, "Auth service unavailable.")
		return
	}
	subs := make([]string, 0, len(recent.Items))
	for _, item := range recent.Items {
		subs = append(subs, item.Sub)
	}
	rolesMap, _ := s.Store.UserRoles(ctx, subs)
	roles := make(map[string]string, len(rolesMap))
	for sub, role := range rolesMap {
		roles[sub] = string(role)
	}
	recentUsers := make([]map[string]any, 0, len(recent.Items))
	for _, item := range recent.Items {
		role := "guest"
		if value, found := roles[item.Sub]; found {
			role = value
		}
		recentUsers = append(recentUsers, map[string]any{
			"sub":         item.Sub,
			"username":    item.Username,
			"name":        item.Name,
			"bannedUntil": item.BannedUntil,
			"banReason":   item.BanReason,
			"createdAt":   item.CreatedAt,
			"role":        role,
		})
	}
	var mediaStats any
	if raw, mediaErr := s.Media.GetStats(ctx); mediaErr == nil {
		var payload struct {
			Storage struct {
				Bytes  float64 `json:"bytes"`
				Media  float64 `json:"media"`
				Assets float64 `json:"assets"`
			} `json:"storage"`
			References float64 `json:"references"`
		}
		if json.Unmarshal(raw, &payload) == nil {
			mediaStats = map[string]any{
				"referencedMedia": payload.Storage.Media,
				"totalAssets":     payload.Storage.Assets,
				"storageBytes":    payload.Storage.Bytes,
				"references":      payload.References,
			}
		}
	}
	totalUsers := 0
	if value, ok := stats.Users["total"]; ok {
		totalUsers = int(value)
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"totalUsers":   totalUsers,
		"usableAdmins": s.countUsableAdmins(ctx),
		"recentUsers":  recentUsers,
		"roles":        roles,
		"mediaStats":   mediaStats,
	})
}

func (s *Server) handleAdminAuthSettingsGet(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	settings, err := s.Auth.GetAuthSettings(r.Context())
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, "auth_unavailable")
		return
	}
	WriteSuccess(w, http.StatusOK, settings)
}

func parsePlainNumberMap(raw any) (map[string]float64, bool) {
	record, isMap := asJSONMap(raw)
	if !isMap || len(record) == 0 {
		return nil, false
	}
	out := make(map[string]float64, len(record))
	for key, value := range record {
		name := strings.TrimPrefix(key, "setting_")
		if name == "" {
			return nil, false
		}
		number, ok := jsonNumber(value)
		if !ok {
			return nil, false
		}
		out[name] = number
	}
	return out, true
}

func (s *Server) handleAdminAuthSettingsPatch(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, 64<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "No settings provided.")
		return
	}
	patch, ok := parsePlainNumberMap(raw)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Every setting needs a finite number.")
		return
	}
	if err := s.Auth.UpdateAuthSettings(r.Context(), patch); err != nil {
		s.Logger.Warn("auth settings update failed", "status", serviceStatus(err))
		WriteError(w, r, http.StatusBadGateway, "Failed to update auth settings.")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminSettingsGet(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	siteName, found, err := s.Store.SiteConfig(r.Context(), siteNameKey)
	if err != nil {
		WriteError(w, r, http.StatusInternalServerError, "config_unavailable")
		return
	}
	if !found || strings.TrimSpace(siteName) == "" {
		siteName = s.Cfg.AppName
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"siteName":     siteName,
		"databasePath": s.Store.Path(),
	})
}

func (s *Server) handleAdminSettingsPatch(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, 8<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Site name is required.")
		return
	}
	record, isMap := asJSONMap(raw)
	if !isMap {
		WriteError(w, r, http.StatusBadRequest, "Site name is required.")
		return
	}
	value, isStr := record["siteName"].(string)
	name := strings.TrimSpace(value)
	if !isStr || name == "" {
		WriteError(w, r, http.StatusBadRequest, "Site name is required.")
		return
	}
	if utf8.RuneCountInString(name) > 128 {
		WriteError(w, r, http.StatusBadRequest, "Site name must be 128 characters or fewer.")
		return
	}
	if err := s.Store.SetSiteConfig(r.Context(), siteNameKey, name); err != nil {
		s.Logger.Warn("site name update failed")
		WriteError(w, r, http.StatusInternalServerError, "Failed to save the site name.")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}
