package config

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"unicode"
)

type Config struct {
	DatabaseURL       string
	AppServerPort     int
	ListenAddr        string
	PublicOrigin      string
	AppName           string
	AuthServiceURL    string
	AuthAPIToken      string
	AuthClientID      string
	MediaServiceURL   string
	MediaAPIToken     string
	SpeechServiceURL  string
	SpeechAPIToken    string
	MessageServiceURL string
	MessageAPIToken   string
	MessageContentKey string
	LogLevel          string

	MediaUploadCapabilitiesPerUser int
	MediaUploadWindowMillis        int
}

func envOr(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

// Load reads the app-runtime environment. It never reads .env.seed/admin seed
// credentials: the long-running server only receives .env.app values.
func Load() (Config, error) {
	port, err := strconv.Atoi(envOr("APP_SERVER_PORT", "3000"))
	if err != nil || port < 1 || port > 65535 {
		return Config{}, errors.New("APP_SERVER_PORT must be a TCP port number")
	}
	logLevel, err := parseLogLevel(os.Getenv("LOG_LEVEL"))
	if err != nil {
		return Config{}, err
	}
	cfg := Config{
		DatabaseURL:       strings.TrimSpace(os.Getenv("DATABASE_URL")),
		AppServerPort:     port,
		PublicOrigin:      strings.TrimSpace(os.Getenv("PUBLIC_ORIGIN")),
		AppName:           envOr("APP_NAME", "WebStarter"),
		AuthServiceURL:    strings.TrimRight(envOr("AUTH_SERVICE_URL", "http://auth:8082"), "/"),
		AuthAPIToken:      strings.TrimSpace(os.Getenv("AUTH_API_TOKEN")),
		AuthClientID:      envOr("AUTH_CLIENT_ID", "app"),
		MediaServiceURL:   strings.TrimRight(envOr("MEDIA_SERVICE_URL", "http://media:8081"), "/"),
		MediaAPIToken:     strings.TrimSpace(os.Getenv("MEDIA_API_TOKEN")),
		SpeechServiceURL:  strings.TrimRight(strings.TrimSpace(os.Getenv("SPEECH_SERVICE_URL")), "/"),
		SpeechAPIToken:    strings.TrimSpace(os.Getenv("SPEECH_API_TOKEN")),
		MessageServiceURL: strings.TrimRight(envOr("MESSAGE_SERVICE_URL", "http://message:8084"), "/"),
		MessageAPIToken:   strings.TrimSpace(os.Getenv("MESSAGE_API_TOKEN")),
		MessageContentKey: strings.TrimSpace(os.Getenv("MESSAGE_CONTENT_KEY")),
		LogLevel:          logLevel,
	}
	cfg.MediaUploadCapabilitiesPerUser = positiveIntEnv("MEDIA_UPLOAD_CAPABILITIES_PER_USER", 10)
	cfg.MediaUploadWindowMillis = positiveIntEnv("MEDIA_UPLOAD_WINDOW_MS", 60000)
	if cfg.DatabaseURL == "" {
		cfg.DatabaseURL = "file:data/app/sqlite/dev.db"
	}
	if cfg.PublicOrigin != "" {
		if _, err := ParsePublicOrigin(cfg.PublicOrigin); err != nil {
			return Config{}, fmt.Errorf("PUBLIC_ORIGIN: %w", err)
		}
	}
	cfg.ListenAddr = net.JoinHostPort("0.0.0.0", strconv.Itoa(port))
	return cfg, nil
}

func parseLogLevel(raw string) (string, error) {
	level := strings.ToLower(strings.TrimSpace(raw))
	if level == "" {
		return "info", nil
	}
	switch level {
	case "debug", "info", "warn", "error":
		return level, nil
	default:
		return "", errors.New("LOG_LEVEL must be one of debug, info, warn, error")
	}
}

func positiveIntEnv(key string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(raw)
	if err != nil || parsed < 1 {
		return fallback
	}
	return parsed
}

// ParsePublicOrigin validates one absolute http(s) origin with no credentials,
// path (except bare "/"), query, or fragment, returning URL.origin form.
func ParsePublicOrigin(raw string) (string, error) {
	if raw == "" || len(raw) > 512 {
		return "", errors.New("invalid origin length")
	}
	if strings.ContainsFunc(raw, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r)
	}) {
		return "", errors.New("origin contains whitespace or control characters")
	}
	if strings.ContainsAny(raw, ",?#\\") {
		return "", errors.New("origin contains forbidden characters")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", errors.New("origin scheme must be http or https")
	}
	if u.User != nil || u.Hostname() == "" || u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New("origin must contain only scheme and host")
	}
	if u.Path != "" && u.Path != "/" {
		return "", errors.New("origin must not contain a path")
	}
	return u.Scheme + "://" + u.Host, nil
}
