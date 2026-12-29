package config

import (
	"strings"
	"testing"
)

func TestLoadDefaultsAndOverrides(t *testing.T) {
	for _, key := range []string{
		"DATABASE_URL", "APP_SERVER_PORT", "PUBLIC_ORIGIN", "APP_NAME", "AUTH_SERVICE_URL",
		"AUTH_API_TOKEN", "AUTH_CLIENT_ID", "MEDIA_SERVICE_URL", "MEDIA_API_TOKEN",
		"SPEECH_SERVICE_URL", "SPEECH_API_TOKEN", "MESSAGE_SERVICE_URL", "MESSAGE_API_TOKEN",
		"MESSAGE_CONTENT_KEY", "MEDIA_UPLOAD_CAPABILITIES_PER_USER", "MEDIA_UPLOAD_WINDOW_MS",
		"LOG_LEVEL",
	} {
		t.Setenv(key, "")
	}
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.AppServerPort != 3000 || cfg.ListenAddr != "0.0.0.0:3000" {
		t.Fatalf("default port/listen = %d %q", cfg.AppServerPort, cfg.ListenAddr)
	}
	if cfg.DatabaseURL != "file:data/app/sqlite/dev.db" || cfg.AppName != "WebStarter" {
		t.Fatalf("defaults = %+v", cfg)
	}
	if cfg.AuthServiceURL != "http://auth:8082" || cfg.MediaServiceURL != "http://media:8081" ||
		cfg.MessageServiceURL != "http://message:8084" || cfg.SpeechServiceURL != "" {
		t.Fatalf("service URLs = %q %q %q %q", cfg.AuthServiceURL, cfg.MediaServiceURL, cfg.MessageServiceURL, cfg.SpeechServiceURL)
	}
	if cfg.AuthClientID != "app" || cfg.MediaUploadCapabilitiesPerUser != 10 || cfg.MediaUploadWindowMillis != 60000 {
		t.Fatalf("limits = %+v", cfg)
	}
	if cfg.LogLevel != "info" {
		t.Fatalf("default log level = %q", cfg.LogLevel)
	}

	t.Setenv("APP_SERVER_PORT", "3187")
	t.Setenv("PUBLIC_ORIGIN", "https://example.test/")
	t.Setenv("AUTH_SERVICE_URL", " http://auth.test:8082/ ")
	t.Setenv("SPEECH_SERVICE_URL", "http://speech.test:8085/")
	t.Setenv("MESSAGE_CONTENT_KEY", " 0123456789abcdef ")
	t.Setenv("MEDIA_UPLOAD_CAPABILITIES_PER_USER", "3")
	t.Setenv("MEDIA_UPLOAD_WINDOW_MS", "not-a-number")
	cfg, err = Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.AppServerPort != 3187 || cfg.ListenAddr != "0.0.0.0:3187" {
		t.Fatalf("override port = %d %q", cfg.AppServerPort, cfg.ListenAddr)
	}
	if cfg.PublicOrigin != "https://example.test/" || cfg.AuthServiceURL != "http://auth.test:8082" ||
		cfg.SpeechServiceURL != "http://speech.test:8085" || cfg.MessageContentKey != "0123456789abcdef" {
		t.Fatalf("normalized values = %+v", cfg)
	}
	if cfg.MediaUploadCapabilitiesPerUser != 3 || cfg.MediaUploadWindowMillis != 60000 {
		t.Fatalf("limit fallback = %+v", cfg)
	}
}

func TestLoadRejectsInvalidPortAndOrigin(t *testing.T) {
	for _, raw := range []string{"0", "65536", "abc", "-1"} {
		t.Setenv("APP_SERVER_PORT", raw)
		if _, err := Load(); err == nil {
			t.Errorf("APP_SERVER_PORT=%q was accepted", raw)
		}
	}
	t.Setenv("APP_SERVER_PORT", "3000")
	for _, raw := range []string{
		"ftp://example.test", "https://user@example.test", "https://example.test/path",
		"https://example.test?x=1", "https://example.test#frag", "https://example.test,evil.test",
		"https://example.test\\evil", "https://example.test\u2028x", "example.test", "",
	} {
		t.Setenv("PUBLIC_ORIGIN", raw)
		if _, err := Load(); raw != "" && err == nil {
			t.Errorf("PUBLIC_ORIGIN=%q was accepted", raw)
		}
		if raw == "" {
			if _, err := Load(); err != nil {
				t.Errorf("empty PUBLIC_ORIGIN should be allowed: %v", err)
			}
		}
	}
}

func TestLoadLogLevel(t *testing.T) {
	for input, want := range map[string]string{
		"":        "info",
		"info":    "info",
		"  INFO ": "info",
		"Debug":   "debug",
		"WARN":    "warn",
		"error":   "error",
	} {
		t.Setenv("LOG_LEVEL", input)
		cfg, err := Load()
		if err != nil {
			t.Errorf("LOG_LEVEL=%q: %v", input, err)
			continue
		}
		if cfg.LogLevel != want {
			t.Errorf("LOG_LEVEL=%q loaded %q, want %q", input, cfg.LogLevel, want)
		}
	}
	for _, input := range []string{"verbose", "trace", "1", "warning"} {
		t.Setenv("LOG_LEVEL", input)
		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "LOG_LEVEL") {
			t.Errorf("LOG_LEVEL=%q error = %v, want LOG_LEVEL validation error", input, err)
		}
	}
}

func TestParsePublicOrigin(t *testing.T) {
	for input, want := range map[string]string{
		"http://localhost:3000":           "http://localhost:3000",
		"https://example.test/":           "https://example.test",
		"https://example.test:8443":       "https://example.test:8443",
		"https://griffith-dev.com":        "https://griffith-dev.com",
		"https://sub-domain.example.test": "https://sub-domain.example.test",
	} {
		got, err := ParsePublicOrigin(input)
		if err != nil || got != want {
			t.Errorf("ParsePublicOrigin(%q) = %q, %v; want %q", input, got, err, want)
		}
	}
	for _, input := range []string{
		"https://example.test\x00",
		"https://example.test\x1f",
		"https://example.test\n",
		"https://example.test\t",
		"https://example.test\u2028",
		"https://example.test\u2029",
		"https://bad host.test",
	} {
		if got, err := ParsePublicOrigin(input); err == nil {
			t.Errorf("ParsePublicOrigin(%q) = %q, want error", input, got)
		}
	}
	if _, err := ParsePublicOrigin("https://" + string(make([]byte, 513))); err == nil {
		t.Error("oversized origin accepted")
	}
}
