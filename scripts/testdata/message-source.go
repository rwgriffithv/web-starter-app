package config

func load(getenv func(string) string) {
	_ = getenv("LOG_LEVEL")
	_ = getenv("MESSAGE_SMTP_HOST")
	_ = getenv("MESSAGE_SMTP_PORT")
	_ = getenv("MESSAGE_SMTP_FROM")
	_ = getenv("MESSAGE_SMTP_TLS")
	_ = getenv("MESSAGE_EMAIL_ALLOWED_ORIGINS")
	_ = getenv("MESSAGE_PORT")
	_ = getenv("MESSAGE_RATE_LIMIT_SEND")
	_ = getenv("MESSAGE_API_TOKEN")
}
