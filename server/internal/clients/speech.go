package clients

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	SpeechContractTimeout   = 10 * time.Second
	SpeechManagementTimeout = 5 * time.Second
	SpeechPurposeSTT        = "speech_stt"
	SpeechPurposeTTS        = "speech_tts"
	SpeechPurposeInterrupt  = "speech_interrupt"
	SpeechPurposePhrases    = "speech_phrases"
)

type SpeechPhraseProfile struct {
	ID      string   `json:"id"`
	Label   string   `json:"label"`
	Enabled bool     `json:"enabled"`
	Phrases []string `json:"phrases"`
}

type SpeechPhraseProfileInput struct {
	Label   string   `json:"label"`
	Enabled bool     `json:"enabled"`
	Phrases []string `json:"phrases"`
}

type SpeechPhraseProfileList struct {
	Profiles []SpeechPhraseProfile `json:"profiles"`
}

type SpeechSettingDefinition struct {
	Key     string  `json:"key"`
	Label   string  `json:"label"`
	Type    string  `json:"type"`
	Default float64 `json:"default"`
	Min     float64 `json:"min"`
	Max     float64 `json:"max"`
	Unit    string  `json:"unit,omitempty"`
}

type SpeechSettings struct {
	Settings    map[string]float64        `json:"settings"`
	Definitions []SpeechSettingDefinition `json:"definitions"`
}

type SpeechSettingsValues struct {
	Settings map[string]float64 `json:"settings"`
}

type SpeechClient struct {
	ServiceURL string
	APIToken   string
	http       *HTTPClient
}

func NewSpeechClient(serviceURL, apiToken string) *SpeechClient {
	return &SpeechClient{ServiceURL: strings.TrimRight(strings.TrimSpace(serviceURL), "/"), APIToken: apiToken, http: NewHTTPClient(serviceURL)}
}

func (s *SpeechClient) IsConfigured() bool {
	return s != nil && strings.TrimSpace(s.ServiceURL) != ""
}

func (s *SpeechClient) IsManagementConfigured() bool {
	return s.IsConfigured() && strings.TrimSpace(s.APIToken) != ""
}

func (s *SpeechClient) Do(ctx context.Context, method, path string, body any, timeout time.Duration) ([]byte, error) {
	if s == nil || strings.TrimSpace(s.ServiceURL) == "" {
		return nil, &ServiceError{Source: "speech", Status: 0, Code: "not_configured", Message: "SPEECH_SERVICE_URL is not configured"}
	}
	if strings.TrimSpace(s.APIToken) == "" {
		return nil, &ServiceError{Source: "speech", Status: 0, Code: "not_configured", Message: "SPEECH_API_TOKEN is not configured"}
	}
	if timeout <= 0 {
		timeout = SpeechManagementTimeout
	}
	data, _, err := s.http.Do(ctx, "speech", RequestOptions{
		Method: method, Path: path, Body: body, Bearer: s.APIToken, Timeout: timeout,
	})
	return data, err
}

func IsSpeechProfileID(id string) bool {
	if len(id) == 0 || len(id) > 32 {
		return false
	}
	for i, r := range id {
		if i == 0 {
			if r < 'a' || r > 'z' {
				return false
			}
			continue
		}
		if !(r >= 'a' && r <= 'z') && !(r >= '0' && r <= '9') && r != '-' && r != '_' {
			return false
		}
	}
	return true
}

func (s *SpeechClient) GetPhraseProfile(ctx context.Context, id string) (SpeechPhraseProfile, error) {
	return s.GetPhraseProfileWithTimeout(ctx, id, SpeechContractTimeout)
}

func (s *SpeechClient) GetPhraseProfileWithTimeout(ctx context.Context, id string, timeout time.Duration) (SpeechPhraseProfile, error) {
	var out SpeechPhraseProfile
	data, err := s.Do(ctx, http.MethodGet, "/speech/api/v1/phrase-profiles/"+url.PathEscape(id), nil, timeout)
	if err != nil {
		if se, ok := err.(*ServiceError); ok && se.Status == http.StatusNotFound {
			return out, &ServiceError{Source: "speech", Status: http.StatusNotFound, Code: "not_found", Message: "speech phrase profile \"" + id + "\" does not exist"}
		}
		return out, err
	}
	if err := json.Unmarshal(data, &out); err != nil || out.ID != id {
		return out, &ServiceError{Source: "speech", Message: "invalid speech phrase profile response"}
	}
	return out, nil
}

func (s *SpeechClient) VerifyPhraseProfile(ctx context.Context, id string) error {
	return s.VerifyPhraseProfileWithTimeout(ctx, id, SpeechContractTimeout)
}

func (s *SpeechClient) VerifyPhraseProfileWithTimeout(ctx context.Context, id string, timeout time.Duration) error {
	profile, err := s.GetPhraseProfileWithTimeout(ctx, id, timeout)
	if err != nil {
		return err
	}
	if !profile.Enabled {
		return &ServiceError{Source: "speech", Message: "speech phrase profile is disabled"}
	}
	return nil
}

func (s *SpeechClient) GetSettings(ctx context.Context) (SpeechSettings, error) {
	var out SpeechSettings
	data, err := s.Do(ctx, http.MethodGet, "/speech/api/v1/settings", nil, SpeechManagementTimeout)
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal(data, &out); err != nil || out.Settings == nil {
		return out, &ServiceError{Source: "speech", Message: "invalid speech settings response"}
	}
	return out, nil
}

func (s *SpeechClient) UpdateSettings(ctx context.Context, patch map[string]float64) (SpeechSettingsValues, error) {
	var out SpeechSettingsValues
	data, err := s.Do(ctx, http.MethodPatch, "/speech/api/v1/settings", patch, SpeechManagementTimeout)
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return out, &ServiceError{Source: "speech", Message: "invalid speech settings response"}
	}
	return out, nil
}

func (s *SpeechClient) ListPhraseProfiles(ctx context.Context) ([]SpeechPhraseProfile, error) {
	var out SpeechPhraseProfileList
	data, err := s.Do(ctx, http.MethodGet, "/speech/api/v1/phrase-profiles", nil, SpeechManagementTimeout)
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, &out); err != nil || out.Profiles == nil {
		return nil, &ServiceError{Source: "speech", Message: "invalid speech phrase profiles response"}
	}
	return out.Profiles, nil
}

func (s *SpeechClient) PutPhraseProfile(ctx context.Context, id string, input SpeechPhraseProfileInput) (SpeechPhraseProfile, error) {
	var out SpeechPhraseProfile
	data, err := s.Do(ctx, http.MethodPut, "/speech/api/v1/phrase-profiles/"+url.PathEscape(id), input, SpeechManagementTimeout)
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal(data, &out); err != nil || out.ID != id {
		return out, &ServiceError{Source: "speech", Message: "invalid speech phrase profile response"}
	}
	return out, nil
}

func (s *SpeechClient) DeletePhraseProfile(ctx context.Context, id string) error {
	data, err := s.Do(ctx, http.MethodDelete, "/speech/api/v1/phrase-profiles/"+url.PathEscape(id), nil, SpeechManagementTimeout)
	if err != nil {
		return err
	}
	var parsed map[string]json.RawMessage
	if json.Unmarshal(data, &parsed) != nil || len(parsed) != 1 {
		return &ServiceError{Source: "speech", Message: "invalid speech phrase profile delete response"}
	}
	var deleted bool
	if raw, ok := parsed["deleted"]; !ok || json.Unmarshal(raw, &deleted) != nil || !deleted {
		return &ServiceError{Source: "speech", Message: "invalid speech phrase profile delete response"}
	}
	return nil
}
