package config

import (
	"strings"
	"testing"
	"time"
)

func setValidDatabaseURL(t *testing.T) {
	t.Helper()
	t.Setenv("DATABASE_URL", "postgres://app:secret@postgres:5432/app?sslmode=disable")
	t.Setenv("AUTH_SERVICE_URL", "http://auth:8082")
}

func TestLoadDefaultsAndOverrides(t *testing.T) {
	setValidDatabaseURL(t)
	for _, key := range []string{
		"APP_SERVER_PORT", "PUBLIC_ORIGIN", "APP_NAME", "AUTH_SERVICE_URL",
		"AUTH_API_TOKEN", "AUTH_CLIENT_ID", "MEDIA_SERVICE_URL", "MEDIA_API_TOKEN",
		"SPEECH_SERVICE_URL", "SPEECH_API_TOKEN", "MESSAGE_SERVICE_URL", "MESSAGE_API_TOKEN",
		"MESSAGE_CONTENT_KEY", "MEDIA_UPLOAD_CAPABILITIES_PER_USER", "MEDIA_UPLOAD_WINDOW_MS",
		"MEDIA_UPLOAD_MAX_PARALLEL", "LOG_LEVEL",
		"APP_HTTP_READ_HEADER_TIMEOUT", "APP_HTTP_READ_TIMEOUT", "APP_HTTP_WRITE_TIMEOUT",
		"APP_HTTP_IDLE_TIMEOUT", "MEDIA_UPLOAD_TIMEOUT",
		"MESSAGE_CONTENT_PREVIOUS_KEYS", "MESSAGE_CONTENT_MAX_KEYS",
	} {
		t.Setenv(key, "")
	}
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "AUTH_SERVICE_URL") {
		t.Fatalf("missing AUTH_SERVICE_URL error = %v", err)
	}
	t.Setenv("AUTH_SERVICE_URL", "http://auth:8082")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.AppServerPort != 3000 || cfg.ListenAddr != "0.0.0.0:3000" {
		t.Fatalf("default port/listen = %d %q", cfg.AppServerPort, cfg.ListenAddr)
	}
	if cfg.DatabaseURL != "postgres://app:secret@postgres:5432/app?sslmode=disable" ||
		cfg.DatabaseMaxOpenConns != 8 || cfg.DatabaseMaxIdleConns != 2 || cfg.DatabaseLockMaxConns != 8 ||
		cfg.AppName != "WebStarter" {
		t.Fatalf("defaults = %+v", cfg)
	}
	if cfg.AuthServiceURL != "http://auth:8082" || cfg.MediaServiceURL != "" ||
		cfg.MessageServiceURL != "" || cfg.SpeechServiceURL != "" {
		t.Fatalf("service URLs = %q %q %q %q", cfg.AuthServiceURL, cfg.MediaServiceURL, cfg.MessageServiceURL, cfg.SpeechServiceURL)
	}
	if cfg.AuthClientID != "app" || cfg.MediaUploadCapabilitiesPerUser != DefaultMediaUploadCapabilitiesPerUser ||
		cfg.MediaUploadWindowMillis != DefaultMediaUploadWindowMillis ||
		cfg.MediaUploadMaxParallel != DefaultMediaUploadMaxParallel {
		t.Fatalf("limits = %+v", cfg)
	}
	if cfg.LogLevel != "info" {
		t.Fatalf("default log level = %q", cfg.LogLevel)
	}
	if cfg.HTTPReadHeaderTimeout != 10*time.Second || cfg.HTTPReadTimeout != 45*time.Second ||
		cfg.HTTPWriteTimeout != 4*time.Minute || cfg.HTTPIdleTimeout != 120*time.Second ||
		cfg.MediaUploadTimeout != 10*time.Minute {
		t.Fatalf("default timeouts = %+v", cfg)
	}
	if cfg.MessageContentMaxKeys != DefaultMessageContentMaxKeys || cfg.MessageContentPreviousKeys != "" {
		t.Fatalf("default content key ring = max %d previous %q", cfg.MessageContentMaxKeys, cfg.MessageContentPreviousKeys)
	}

	t.Setenv("APP_SERVER_PORT", "3187")
	t.Setenv("PUBLIC_ORIGIN", "HTTPS://Example.TEST:443/")
	t.Setenv("AUTH_SERVICE_URL", " http://auth.test:8082/ ")
	t.Setenv("SPEECH_SERVICE_URL", "http://speech.test:8085/")
	t.Setenv("MESSAGE_CONTENT_KEY", " 0123456789abcdef ")
	t.Setenv("MEDIA_UPLOAD_CAPABILITIES_PER_USER", "3")
	t.Setenv("MEDIA_UPLOAD_WINDOW_MS", "120000")
	t.Setenv("MEDIA_UPLOAD_MAX_PARALLEL", "5")
	t.Setenv("DATABASE_MAX_OPEN_CONNS", "12")
	t.Setenv("DATABASE_MAX_IDLE_CONNS", "4")
	t.Setenv("DATABASE_LOCK_MAX_CONNS", "6")
	cfg, err = Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.AppServerPort != 3187 || cfg.ListenAddr != "0.0.0.0:3187" {
		t.Fatalf("override port = %d %q", cfg.AppServerPort, cfg.ListenAddr)
	}
	if cfg.PublicOrigin != "https://example.test" || cfg.AuthServiceURL != "http://auth.test:8082" ||
		cfg.SpeechServiceURL != "http://speech.test:8085" || cfg.MessageContentKey != "0123456789abcdef" {
		t.Fatalf("normalized values = %+v", cfg)
	}
	if cfg.MediaUploadCapabilitiesPerUser != 3 || cfg.MediaUploadWindowMillis != 120000 || cfg.MediaUploadMaxParallel != 5 {
		t.Fatalf("limit overrides = %+v", cfg)
	}
	if cfg.DatabaseMaxOpenConns != 12 || cfg.DatabaseMaxIdleConns != 4 || cfg.DatabaseLockMaxConns != 6 {
		t.Fatalf("database pool overrides = %+v", cfg)
	}
}

func TestLoadRejectsInvalidMediaUploadLimits(t *testing.T) {
	setValidDatabaseURL(t)
	keys := []string{
		"MEDIA_UPLOAD_CAPABILITIES_PER_USER", "MEDIA_UPLOAD_WINDOW_MS", "MEDIA_UPLOAD_MAX_PARALLEL",
	}
	for _, key := range keys {
		t.Setenv(key, "")
	}
	for _, key := range keys {
		t.Run(key, func(t *testing.T) {
			for _, raw := range []string{"0", "-1", "abc", "1.5"} {
				t.Setenv(key, raw)
				if _, err := Load(); err == nil || !strings.Contains(err.Error(), key) {
					t.Errorf("%s=%q error = %v", key, raw, err)
				}
			}
		})
	}
}

func TestLoadRejectsInvalidPortAndOrigin(t *testing.T) {
	setValidDatabaseURL(t)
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
	setValidDatabaseURL(t)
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

func TestLoadTimeoutAndKeyRingConfiguration(t *testing.T) {
	setValidDatabaseURL(t)
	clear := func() {
		for _, key := range []string{
			"APP_HTTP_READ_HEADER_TIMEOUT", "APP_HTTP_READ_TIMEOUT", "APP_HTTP_WRITE_TIMEOUT",
			"APP_HTTP_IDLE_TIMEOUT", "MEDIA_UPLOAD_TIMEOUT",
			"MESSAGE_CONTENT_PREVIOUS_KEYS", "MESSAGE_CONTENT_MAX_KEYS",
		} {
			t.Setenv(key, "")
		}
	}
	t.Run("valid overrides and exact bounds", func(t *testing.T) {
		clear()
		validKey := strings.Repeat("a", 64)
		t.Setenv("APP_HTTP_READ_HEADER_TIMEOUT", "1ms")
		t.Setenv("APP_HTTP_READ_TIMEOUT", "15s")
		t.Setenv("APP_HTTP_WRITE_TIMEOUT", "24h")
		t.Setenv("APP_HTTP_IDLE_TIMEOUT", "999ms")
		t.Setenv("MEDIA_UPLOAD_TIMEOUT", "2m30s")
		t.Setenv("MESSAGE_CONTENT_PREVIOUS_KEYS", "  "+validKey+"  ")
		t.Setenv("MESSAGE_CONTENT_MAX_KEYS", " 5 ")
		cfg, err := Load()
		if err != nil {
			t.Fatal(err)
		}
		if cfg.HTTPReadHeaderTimeout != time.Millisecond || cfg.HTTPReadTimeout != 15*time.Second ||
			cfg.HTTPWriteTimeout != 24*time.Hour || cfg.HTTPIdleTimeout != 999*time.Millisecond ||
			cfg.MediaUploadTimeout != 150*time.Second {
			t.Fatalf("overridden timeouts = %+v", cfg)
		}
		if cfg.MessageContentMaxKeys != 5 || cfg.MessageContentPreviousKeys != validKey {
			t.Fatalf("content key ring = max %d previous %q", cfg.MessageContentMaxKeys, cfg.MessageContentPreviousKeys)
		}
	})
	invalidDurations := []string{"abc", "0", "0s", "-1s", "999us", "25h", "1500us"}
	for _, raw := range invalidDurations {
		t.Run("invalid duration "+raw, func(t *testing.T) {
			clear()
			t.Setenv("APP_HTTP_READ_HEADER_TIMEOUT", raw)
			_, err := Load()
			if err == nil || !strings.Contains(err.Error(), "APP_HTTP_READ_HEADER_TIMEOUT") {
				t.Fatalf("APP_HTTP_READ_HEADER_TIMEOUT=%q error = %v", raw, err)
			}
		})
	}
	for _, key := range []string{
		"APP_HTTP_READ_TIMEOUT", "APP_HTTP_WRITE_TIMEOUT", "APP_HTTP_IDLE_TIMEOUT", "MEDIA_UPLOAD_TIMEOUT",
	} {
		t.Run("invalid "+key, func(t *testing.T) {
			clear()
			t.Setenv(key, "not-a-duration")
			_, err := Load()
			if err == nil || !strings.Contains(err.Error(), key) {
				t.Fatalf("%s error = %v", key, err)
			}
		})
	}
	t.Run("cross-field read timeout lower bound", func(t *testing.T) {
		clear()
		t.Setenv("APP_HTTP_READ_TIMEOUT", "14999ms")
		_, err := Load()
		if err == nil || !strings.Contains(err.Error(), "APP_HTTP_READ_TIMEOUT") {
			t.Fatalf("error = %v", err)
		}
	})
	t.Run("cross-field read header exceeds read", func(t *testing.T) {
		clear()
		t.Setenv("APP_HTTP_READ_TIMEOUT", "15s")
		t.Setenv("APP_HTTP_READ_HEADER_TIMEOUT", "15001ms")
		_, err := Load()
		if err == nil || !strings.Contains(err.Error(), "APP_HTTP_READ_HEADER_TIMEOUT") {
			t.Fatalf("error = %v", err)
		}
	})
	for _, raw := range []string{"abc", "0", "-1", "1.5"} {
		t.Run("invalid max keys "+raw, func(t *testing.T) {
			clear()
			t.Setenv("MESSAGE_CONTENT_MAX_KEYS", raw)
			_, err := Load()
			if err == nil || !strings.Contains(err.Error(), "MESSAGE_CONTENT_MAX_KEYS") {
				t.Fatalf("error = %v", err)
			}
		})
	}
}

func TestLoadDatabaseURLAndPoolValidation(t *testing.T) {
	t.Setenv("DATABASE_URL", "")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "DATABASE_URL") {
		t.Fatalf("empty DATABASE_URL error = %v", err)
	}
	for _, raw := range []string{
		"file:data/app/sqlite/dev.db",
		"FILE:data/app/sqlite/dev.db",
		"not-a-dsn",
		"postgres://user:pass@host:notaport/db",
	} {
		t.Setenv("DATABASE_URL", raw)
		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "DATABASE_URL") {
			t.Errorf("DATABASE_URL=%q error = %v", raw, err)
		}
	}
	setValidDatabaseURL(t)
	for _, key := range []string{"DATABASE_MAX_OPEN_CONNS", "DATABASE_MAX_IDLE_CONNS", "DATABASE_LOCK_MAX_CONNS"} {
		for _, raw := range []string{"0", "-1", "abc", "1.5"} {
			t.Setenv(key, raw)
			if _, err := Load(); err == nil || !strings.Contains(err.Error(), key) {
				t.Errorf("%s=%q error = %v", key, raw, err)
			}
		}
		t.Setenv(key, "")
	}
	t.Setenv("DATABASE_MAX_OPEN_CONNS", "2")
	t.Setenv("DATABASE_MAX_IDLE_CONNS", "3")
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "DATABASE_MAX_IDLE_CONNS") {
		t.Fatalf("idle > open error = %v", err)
	}
}

func TestApplyTimeoutDefaultsNormalizesZeroValues(t *testing.T) {
	cfg := ApplyTimeoutDefaults(Config{})
	if cfg.HTTPReadHeaderTimeout != DefaultHTTPReadHeaderTimeout ||
		cfg.HTTPReadTimeout != DefaultHTTPReadTimeout ||
		cfg.HTTPWriteTimeout != DefaultHTTPWriteTimeout ||
		cfg.HTTPIdleTimeout != DefaultHTTPIdleTimeout ||
		cfg.MediaUploadTimeout != DefaultMediaUploadTimeout ||
		cfg.MessageContentMaxKeys != DefaultMessageContentMaxKeys {
		t.Fatalf("normalized config = %+v", cfg)
	}
	custom := ApplyTimeoutDefaults(Config{
		HTTPReadHeaderTimeout: 2 * time.Second,
		HTTPReadTimeout:       20 * time.Second,
		HTTPWriteTimeout:      3 * time.Minute,
		HTTPIdleTimeout:       30 * time.Second,
		MediaUploadTimeout:    90 * time.Second,
		MessageContentMaxKeys: 2,
	})
	if custom.HTTPReadHeaderTimeout != 2*time.Second || custom.HTTPReadTimeout != 20*time.Second ||
		custom.HTTPWriteTimeout != 3*time.Minute || custom.HTTPIdleTimeout != 30*time.Second ||
		custom.MediaUploadTimeout != 90*time.Second || custom.MessageContentMaxKeys != 2 {
		t.Fatalf("custom config changed: %+v", custom)
	}
}

func TestParsePublicOrigin(t *testing.T) {
	for input, want := range map[string]string{
		"http://localhost:3000":           "http://localhost:3000",
		"https://example.test/":           "https://example.test",
		"https://example.test:8443":       "https://example.test:8443",
		"https://griffith-dev.com":        "https://griffith-dev.com",
		"https://sub-domain.example.test": "https://sub-domain.example.test",
		"HTTPS://Example.TEST:443/":       "https://example.test",
		"http://Example.TEST:80/":         "http://example.test",
		"http://[::1]:80/":                "http://[::1]",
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

func TestLoadServiceURLConfiguration(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://app:secret@postgres:5432/app?sslmode=disable")
	for _, key := range []string{
		"AUTH_SERVICE_URL", "MEDIA_SERVICE_URL", "SPEECH_SERVICE_URL", "MESSAGE_SERVICE_URL",
	} {
		t.Setenv(key, "")
	}
	for _, raw := range []string{"", "   ", " / "} {
		t.Setenv("AUTH_SERVICE_URL", raw)
		if _, err := Load(); err == nil || !strings.Contains(err.Error(), "AUTH_SERVICE_URL") {
			t.Errorf("AUTH_SERVICE_URL=%q error = %v, want required error", raw, err)
		}
	}
	t.Setenv("AUTH_SERVICE_URL", "  http://auth.test:8082///  ")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.AuthServiceURL != "http://auth.test:8082" || cfg.MediaServiceURL != "" ||
		cfg.MessageServiceURL != "" || cfg.SpeechServiceURL != "" {
		t.Fatalf("service URLs = %q %q %q %q", cfg.AuthServiceURL, cfg.MediaServiceURL, cfg.MessageServiceURL, cfg.SpeechServiceURL)
	}
	for _, tc := range []struct {
		key   string
		value func(Config) string
	}{
		{"MEDIA_SERVICE_URL", func(c Config) string { return c.MediaServiceURL }},
		{"SPEECH_SERVICE_URL", func(c Config) string { return c.SpeechServiceURL }},
		{"MESSAGE_SERVICE_URL", func(c Config) string { return c.MessageServiceURL }},
	} {
		t.Run(tc.key, func(t *testing.T) {
			for _, raw := range []string{"", "   ", " / "} {
				t.Setenv(tc.key, raw)
				cfg, err := Load()
				if err != nil {
					t.Fatalf("%s=%q load error = %v", tc.key, raw, err)
				}
				if got := tc.value(cfg); got != "" {
					t.Errorf("%s=%q loaded %q, want empty", tc.key, raw, got)
				}
			}
			t.Setenv(tc.key, "  http://optional.test:9000/  ")
			cfg, err := Load()
			if err != nil {
				t.Fatal(err)
			}
			if got := tc.value(cfg); got != "http://optional.test:9000" {
				t.Errorf("%s loaded %q, want trimmed URL", tc.key, got)
			}
		})
	}
}
