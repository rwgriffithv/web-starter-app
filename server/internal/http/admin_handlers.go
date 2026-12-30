package http

import (
	"sync"
	"time"
)

const (
	adminUsersPageSize     = 20
	adminSessionsPageSize  = 20
	authConfigReadTimeout  = 3 * time.Second
	messageModerationError = "Enter a moderation reason of 1–256 bytes with no control characters."
	invalidBanDurationText = "Choose a valid messaging-ban duration."
)

var adminRemovalMu sync.Mutex
