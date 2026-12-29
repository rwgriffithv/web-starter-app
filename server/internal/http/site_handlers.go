package http

import (
	"encoding/json"
	"net/http"
	"regexp"

	"github.com/rwgriffithv/web-starter-app/server/internal/auth"
	"github.com/rwgriffithv/web-starter-app/server/internal/speech"
)

var mediaIDPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

const (
	homeBackgroundKey  = "home_background"
	adminBackgroundKey = "admin_background"
	siteNameKey        = "site_name"
)

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if token := SessionTokenFrom(r); token != "" {
		if err := s.Auth.Logout(r.Context(), token); err != nil {
			s.Logger.Warn("session revocation failed")
		}
	}
	auth.ClearSessionCookie(w)
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

type verifyBody struct {
	Token string `json:"token"`
}

func (s *Server) handleVerify(w http.ResponseWriter, r *http.Request) {
	var body verifyBody
	if !DecodeJSON(w, r, &body, 4<<10) {
		return
	}
	token := body.Token
	if token == "" {
		WriteError(w, r, http.StatusBadRequest, "This link is invalid or has expired.")
		return
	}
	confirmed, err := s.Auth.ConfirmAccountToken(r.Context(), token, "verify", ClientIPFrom(r))
	if err != nil {
		WriteError(w, r, http.StatusBadRequest, "This link is invalid or has expired.")
		return
	}
	if err := s.Store.MarkIdentityVerified(r.Context(), confirmed.Sub); err != nil {
		s.Logger.Error("verification confirmation write failed")
		WriteError(w, r, http.StatusInternalServerError, "Verification could not be saved. Request a new verification link.")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{"username": confirmed.Username})
}

func (s *Server) handleSiteConfig(w http.ResponseWriter, r *http.Request) {
	siteName, ok, err := s.Store.SiteConfig(r.Context(), siteNameKey)
	if err != nil {
		WriteError(w, r, http.StatusInternalServerError, "config_unavailable")
		return
	}
	if !ok || siteName == "" {
		siteName = s.Cfg.AppName
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"siteName":    siteName,
		"description": "A production-ready starter with media, speech, messages, and agentic development.",
		"speech": map[string]any{
			"configured":           s.Speech.IsConfigured(),
			"managementConfigured": s.Speech.IsManagementConfigured(),
		},
	})
}

func (s *Server) loadBackground(r *http.Request, key string, sessionToken string) any {
	ref, err := s.getMediaReference(r.Context(), s.mediaNamespace(), key)
	if err != nil || ref == nil || !mediaIDPattern.MatchString(ref.Ref.AssetID) {
		return nil
	}
	manifestRaw, err := s.Media.GetManifest(r.Context(), ref.Ref.AssetID)
	if err != nil {
		return nil
	}
	out := map[string]any{"mediaId": ref.Ref.AssetID, "manifest": json.RawMessage(manifestRaw)}
	if ref.Asset.Visibility == "private" {
		if sessionToken == "" {
			return nil
		}
		capability, err := s.Auth.MintCapability(r.Context(), sessionToken, "media_read_asset",
			map[string]any{"asset_id": ref.Ref.AssetID}, 300, 0)
		if err != nil {
			return nil
		}
		out["capability"] = capability.Token
	}
	return out
}

func (s *Server) handleSiteBackgrounds(w http.ResponseWriter, r *http.Request) {
	WriteSuccess(w, http.StatusOK, map[string]any{
		"home": s.loadBackground(r, homeBackgroundKey, ""),
	})
}

func (s *Server) activeInterruptProfile(r *http.Request) (raw string, id string) {
	value, ok, err := s.Store.SiteConfig(r.Context(), speech.ActiveInterruptProfileKey)
	if err != nil || !ok {
		return "", ""
	}
	active := speech.ParseActiveProfile(value)
	return active.Raw, active.ID
}

func (s *Server) handleSiteSpeech(w http.ResponseWriter, r *http.Request) {
	user := UserFrom(r)
	if user == nil {
		WriteError(w, r, http.StatusUnauthorized, "unauthorized")
		return
	}
	raw, id := s.activeInterruptProfile(r)
	profiles := []map[string]any{}
	if s.Speech.IsManagementConfigured() {
		if list, err := s.Speech.ListPhraseProfiles(r.Context()); err == nil {
			for _, profile := range list {
				if profile.Enabled {
					profiles = append(profiles, map[string]any{"id": profile.ID, "label": profile.Label})
				}
			}
		}
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"configured":           s.Speech.IsConfigured(),
		"managementConfigured": s.Speech.IsManagementConfigured(),
		"activeProfile":        map[string]any{"raw": nullableString(raw), "id": nullableString(id)},
		"phraseProfiles":       profiles,
	})
}

func nullableString(v string) any {
	if v == "" {
		return nil
	}
	return v
}
