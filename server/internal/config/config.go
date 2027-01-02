package config

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
)

const (
	DefaultHTTPReadHeaderTimeout          = 10 * time.Second
	DefaultHTTPReadTimeout                = 45 * time.Second
	DefaultHTTPWriteTimeout               = 4 * time.Minute
	DefaultHTTPIdleTimeout                = 120 * time.Second
	DefaultMediaUploadTimeout             = 10 * time.Minute
	DefaultMediaUploadCapabilitiesPerUser = 10
	DefaultMediaUploadWindowMillis        = 60000
	DefaultMediaUploadMaxParallel         = 3
	DefaultMessageContentMaxKeys          = 4

	maxConfiguredDuration = 24 * time.Hour
)

type Config struct {
	DatabaseURL          string
	DatabaseMaxOpenConns int
	DatabaseMaxIdleConns int
	DatabaseLockMaxConns int
	AppServerPort        int
	ListenAddr           string
	PublicOrigin         string
	AppName              string
	AuthServiceURL       string
	AuthAPIToken         string
	AuthClientID         string
	MediaServiceURL      string
	MediaAPIToken        string
	SpeechServiceURL     string
	SpeechAPIToken       string
	MessageServiceURL    string
	MessageAPIToken      string
	MessageContentKey    string
	LogLevel             string

	HTTPReadHeaderTimeout time.Duration
	HTTPReadTimeout       time.Duration
	HTTPWriteTimeout      time.Duration
	HTTPIdleTimeout       time.Duration
	MediaUploadTimeout    time.Duration

	MessageContentPreviousKeys string
	MessageContentMaxKeys      int

	MediaUploadCapabilitiesPerUser int
	MediaUploadWindowMillis        int
	MediaUploadMaxParallel         int
}

// ApplyTimeoutDefaults normalizes zero-valued programmatic timeout and media
// upload fields. Runtime configuration from Load already has validated
// explicit values.
func ApplyTimeoutDefaults(cfg Config) Config {
	if cfg.HTTPReadHeaderTimeout == 0 {
		cfg.HTTPReadHeaderTimeout = DefaultHTTPReadHeaderTimeout
	}
	if cfg.HTTPReadTimeout == 0 {
		cfg.HTTPReadTimeout = DefaultHTTPReadTimeout
	}
	if cfg.HTTPWriteTimeout == 0 {
		cfg.HTTPWriteTimeout = DefaultHTTPWriteTimeout
	}
	if cfg.HTTPIdleTimeout == 0 {
		cfg.HTTPIdleTimeout = DefaultHTTPIdleTimeout
	}
	if cfg.MediaUploadTimeout == 0 {
		cfg.MediaUploadTimeout = DefaultMediaUploadTimeout
	}
	if cfg.MessageContentMaxKeys == 0 {
		cfg.MessageContentMaxKeys = DefaultMessageContentMaxKeys
	}
	if cfg.MediaUploadCapabilitiesPerUser == 0 {
		cfg.MediaUploadCapabilitiesPerUser = DefaultMediaUploadCapabilitiesPerUser
	}
	if cfg.MediaUploadWindowMillis == 0 {
		cfg.MediaUploadWindowMillis = DefaultMediaUploadWindowMillis
	}
	if cfg.MediaUploadMaxParallel == 0 {
		cfg.MediaUploadMaxParallel = DefaultMediaUploadMaxParallel
	}
	return cfg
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
	readHeaderTimeout, err := durationEnv("APP_HTTP_READ_HEADER_TIMEOUT", DefaultHTTPReadHeaderTimeout)
	if err != nil {
		return Config{}, err
	}
	readTimeout, err := durationEnv("APP_HTTP_READ_TIMEOUT", DefaultHTTPReadTimeout)
	if err != nil {
		return Config{}, err
	}
	writeTimeout, err := durationEnv("APP_HTTP_WRITE_TIMEOUT", DefaultHTTPWriteTimeout)
	if err != nil {
		return Config{}, err
	}
	idleTimeout, err := durationEnv("APP_HTTP_IDLE_TIMEOUT", DefaultHTTPIdleTimeout)
	if err != nil {
		return Config{}, err
	}
	mediaUploadTimeout, err := durationEnv("MEDIA_UPLOAD_TIMEOUT", DefaultMediaUploadTimeout)
	if err != nil {
		return Config{}, err
	}
	if readTimeout < 15*time.Second {
		return Config{}, errors.New("APP_HTTP_READ_TIMEOUT must be at least 15s")
	}
	if readHeaderTimeout > readTimeout {
		return Config{}, errors.New("APP_HTTP_READ_HEADER_TIMEOUT must not exceed APP_HTTP_READ_TIMEOUT")
	}
	contentMaxKeys, err := positiveIntStrictEnv("MESSAGE_CONTENT_MAX_KEYS", DefaultMessageContentMaxKeys)
	if err != nil {
		return Config{}, err
	}
	mediaUploadCapabilities, err := positiveIntStrictEnv("MEDIA_UPLOAD_CAPABILITIES_PER_USER", DefaultMediaUploadCapabilitiesPerUser)
	if err != nil {
		return Config{}, err
	}
	mediaUploadWindowMillis, err := positiveIntStrictEnv("MEDIA_UPLOAD_WINDOW_MS", DefaultMediaUploadWindowMillis)
	if err != nil {
		return Config{}, err
	}
	mediaUploadMaxParallel, err := positiveIntStrictEnv("MEDIA_UPLOAD_MAX_PARALLEL", DefaultMediaUploadMaxParallel)
	if err != nil {
		return Config{}, err
	}
	publicOrigin := strings.TrimSpace(os.Getenv("PUBLIC_ORIGIN"))
	if publicOrigin != "" {
		canonical, parseErr := ParsePublicOrigin(publicOrigin)
		if parseErr != nil {
			return Config{}, fmt.Errorf("PUBLIC_ORIGIN: %w", parseErr)
		}
		publicOrigin = canonical
	}
	databaseURL := strings.TrimSpace(os.Getenv("DATABASE_URL"))
	if databaseURL == "" {
		return Config{}, errors.New("DATABASE_URL is required")
	}
	if strings.HasPrefix(strings.ToLower(databaseURL), "file:") {
		return Config{}, errors.New("DATABASE_URL must be a PostgreSQL DSN")
	}
	if _, parseErr := pgx.ParseConfig(databaseURL); parseErr != nil {
		return Config{}, fmt.Errorf("DATABASE_URL: %w", parseErr)
	}
	databaseMaxOpen, err := positiveIntStrictEnv("DATABASE_MAX_OPEN_CONNS", 8)
	if err != nil {
		return Config{}, err
	}
	databaseMaxIdle, err := positiveIntStrictEnv("DATABASE_MAX_IDLE_CONNS", 2)
	if err != nil {
		return Config{}, err
	}
	if databaseMaxIdle > databaseMaxOpen {
		return Config{}, errors.New("DATABASE_MAX_IDLE_CONNS must not exceed DATABASE_MAX_OPEN_CONNS")
	}
	databaseLockMax, err := positiveIntStrictEnv("DATABASE_LOCK_MAX_CONNS", 8)
	if err != nil {
		return Config{}, err
	}
	authServiceURL := strings.TrimRight(strings.TrimSpace(os.Getenv("AUTH_SERVICE_URL")), "/")
	if authServiceURL == "" {
		return Config{}, errors.New("AUTH_SERVICE_URL is required")
	}
	cfg := Config{
		DatabaseURL:          databaseURL,
		DatabaseMaxOpenConns: databaseMaxOpen,
		DatabaseMaxIdleConns: databaseMaxIdle,
		DatabaseLockMaxConns: databaseLockMax,
		AppServerPort:        port,
		PublicOrigin:         publicOrigin,
		AppName:              envOr("APP_NAME", "WebStarter"),
		AuthServiceURL:       authServiceURL,
		AuthAPIToken:         strings.TrimSpace(os.Getenv("AUTH_API_TOKEN")),
		AuthClientID:         envOr("AUTH_CLIENT_ID", "app"),
		MediaServiceURL:      strings.TrimRight(strings.TrimSpace(os.Getenv("MEDIA_SERVICE_URL")), "/"),
		MediaAPIToken:        strings.TrimSpace(os.Getenv("MEDIA_API_TOKEN")),
		SpeechServiceURL:     strings.TrimRight(strings.TrimSpace(os.Getenv("SPEECH_SERVICE_URL")), "/"),
		SpeechAPIToken:       strings.TrimSpace(os.Getenv("SPEECH_API_TOKEN")),
		MessageServiceURL:    strings.TrimRight(strings.TrimSpace(os.Getenv("MESSAGE_SERVICE_URL")), "/"),
		MessageAPIToken:      strings.TrimSpace(os.Getenv("MESSAGE_API_TOKEN")),
		MessageContentKey:    strings.TrimSpace(os.Getenv("MESSAGE_CONTENT_KEY")),
		LogLevel:             logLevel,

		HTTPReadHeaderTimeout:          readHeaderTimeout,
		HTTPReadTimeout:                readTimeout,
		HTTPWriteTimeout:               writeTimeout,
		HTTPIdleTimeout:                idleTimeout,
		MediaUploadTimeout:             mediaUploadTimeout,
		MessageContentPreviousKeys:     strings.TrimSpace(os.Getenv("MESSAGE_CONTENT_PREVIOUS_KEYS")),
		MessageContentMaxKeys:          contentMaxKeys,
		MediaUploadCapabilitiesPerUser: mediaUploadCapabilities,
		MediaUploadWindowMillis:        mediaUploadWindowMillis,
		MediaUploadMaxParallel:         mediaUploadMaxParallel,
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

func positiveIntStrictEnv(key string, fallback int) (int, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	parsed, err := strconv.Atoi(raw)
	if err != nil || parsed < 1 {
		return 0, fmt.Errorf("%s must be a positive integer", key)
	}
	return parsed, nil
}

// durationEnv parses an optional Go duration with whole-millisecond precision
// between 1ms and 24h. Empty values use the supplied default.
func durationEnv(key string, fallback time.Duration) (time.Duration, error) {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback, nil
	}
	parsed, err := time.ParseDuration(raw)
	if err != nil || parsed < time.Millisecond || parsed > maxConfiguredDuration || parsed%time.Millisecond != 0 {
		return 0, fmt.Errorf("%s must be a whole-millisecond Go duration between 1ms and 24h", key)
	}
	return parsed, nil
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
	host := strings.ToLower(u.Host)
	if port := u.Port(); (u.Scheme == "http" && port == "80") || (u.Scheme == "https" && port == "443") {
		host = strings.TrimSuffix(host, ":"+port)
	}
	return strings.ToLower(u.Scheme) + "://" + host, nil
}
