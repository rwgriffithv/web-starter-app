package http

import (
	"encoding/json"
	"math"
	"net/http"
	"strconv"
	"strings"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
)

const defaultAdminPageSize = 20

// parseIntegerValue accepts JSON numbers and numeric strings, requiring a
// finite whole integer.
func parseIntegerValue(value any) (int64, bool) {
	switch v := value.(type) {
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) || v != math.Trunc(v) {
			return 0, false
		}
		if v > math.MaxInt64 || v < math.MinInt64 {
			return 0, false
		}
		return int64(v), true
	case json.Number:
		if i, err := v.Int64(); err == nil {
			return i, true
		}
		f, err := v.Float64()
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || f != math.Trunc(f) {
			return 0, false
		}
		if f > math.MaxInt64 || f < math.MinInt64 {
			return 0, false
		}
		return int64(f), true
	case string:
		trimmed := strings.TrimSpace(v)
		if trimmed == "" {
			return 0, false
		}
		if i, err := strconv.ParseInt(trimmed, 10, 64); err == nil {
			return i, true
		}
		f, err := strconv.ParseFloat(trimmed, 64)
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || f != math.Trunc(f) {
			return 0, false
		}
		if f > math.MaxInt64 || f < math.MinInt64 {
			return 0, false
		}
		return int64(f), true
	}
	return 0, false
}

func parsePageParam(r *http.Request) int {
	raw := r.URL.Query().Get("page")
	if raw == "" {
		return 1
	}
	parsed, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || parsed < 1 {
		return 1
	}
	return parsed
}

func pageCount(total, pageSize int) int {
	if pageSize < 1 {
		pageSize = defaultAdminPageSize
	}
	if total <= 0 {
		return 1
	}
	pages := (total + pageSize - 1) / pageSize
	if pages < 1 {
		return 1
	}
	return pages
}

func clampPage(page, total, pageSize int) int {
	if page < 1 {
		page = 1
	}
	max := pageCount(total, pageSize)
	if page > max {
		return max
	}
	return page
}

func offsetForPage(page, pageSize int) int {
	if page < 1 {
		page = 1
	}
	return (page - 1) * pageSize
}

func serviceErrorCode(err error) string {
	se, ok := clients.IsServiceError(err)
	if !ok {
		return ""
	}
	code := strings.TrimSpace(se.Code)
	if idx := strings.IndexAny(code, " :"); idx >= 0 {
		code = code[:idx]
	}
	return code
}

func authErrorMessage(err error, fallback string, passwordMinLength *int) string {
	if se, ok := clients.IsServiceError(err); ok {
		message := strings.TrimSpace(se.Message)
		if message == "" {
			message = strings.TrimSpace(se.Code)
		}
		if se.Status == http.StatusConflict && message == "username_reserved" {
			return "That username belongs to a deleted account. Permanently delete it from Deleted accounts before reusing it."
		}
		if strings.Contains(message, "taken") {
			return "That username is already in use."
		}
		if se.Status == http.StatusBadRequest && message == "password_too_short" {
			if passwordMinLength == nil {
				return "Password does not meet the minimum length."
			}
			return "Password must be at least " + strconv.Itoa(*passwordMinLength) + " characters."
		}
		if se.Status == http.StatusBadRequest && message == "invalid_username" {
			return "Username must be 3-254 characters (letters, numbers, and . _ @ + -)."
		}
		if se.Status == http.StatusNotFound {
			return "User not found."
		}
	}
	return fallback
}

func isUsableIdentity(user clients.IdentityUser, now int64) bool {
	if !user.IsActive {
		return false
	}
	return user.BannedUntil == nil || *user.BannedUntil <= now
}

func removalErrorMessage(actorSub, targetSub string, targetRole string, usableAdminCount int, targetUsable bool) string {
	if targetSub == actorSub {
		return "You cannot remove your own account."
	}
	if targetRole != "admin" {
		return ""
	}
	remaining := usableAdminCount
	if targetUsable {
		remaining--
	}
	if remaining < 1 {
		return "Cannot remove the last usable admin. Promote another user to admin first."
	}
	return ""
}

func banErrorMessage(actorSub, targetSub string) string {
	if targetSub == actorSub {
		return "You cannot ban your own account."
	}
	return ""
}

func validUsername(username string) bool {
	if len(username) < 3 || len(username) > 254 {
		return false
	}
	for _, r := range username {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') ||
			r == '.' || r == '_' || r == '@' || r == '+' || r == '-' {
			continue
		}
		return false
	}
	return true
}

func parseModerationReason(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", false
	}
	if len([]byte(trimmed)) > 256 {
		return "", false
	}
	for _, r := range trimmed {
		if r < 0x20 || (r >= 0x7f && r <= 0x9f) {
			return "", false
		}
	}
	return trimmed, true
}

func parseModerationDuration(value any) (int64, bool) {
	if str, ok := value.(string); ok {
		trimmed := strings.TrimSpace(str)
		if trimmed == "" || strings.HasPrefix(trimmed, "0") || strings.HasPrefix(trimmed, "+") || strings.HasPrefix(trimmed, "-") {
			return 0, false
		}
		for _, r := range trimmed {
			if r < '0' || r > '9' {
				return 0, false
			}
		}
		parsed, err := strconv.ParseInt(trimmed, 10, 64)
		if err != nil || parsed < 1 || parsed > 315360000 {
			return 0, false
		}
		return parsed, true
	}
	parsed, ok := parseIntegerValue(value)
	if !ok || parsed < 1 || parsed > 315360000 {
		return 0, false
	}
	return parsed, true
}

func messageActionErrorText(err error) string {
	se, ok := clients.IsServiceError(err)
	if !ok {
		return "The message action could not be completed."
	}
	message := strings.TrimSpace(se.Message)
	if strings.Contains(message, "not configured") {
		return "The message service is not configured."
	}
	code := serviceErrorCode(err)
	if code == "" && strings.TrimSpace(se.Code) != "" {
		code = strings.TrimSpace(se.Code)
	}
	switch code {
	case "rate_limited":
		return "Too many requests. Try again shortly."
	case "invalid_reason":
		return "Enter a moderation reason of 1–256 bytes with no control characters."
	case "invalid_duration":
		return "Choose a valid messaging-ban duration."
	case "warning_not_active":
		return "That warning is no longer active."
	case "user_not_banned":
		return "That user does not have an active messaging ban."
	case "not_found":
		return "The message is no longer available."
	case "unauthorized":
		return "The message service rejected the app credentials."
	}
	if se.Status == http.StatusUnauthorized || se.Status == http.StatusForbidden {
		return "The message service rejected the app credentials."
	}
	if se.Status == http.StatusTooManyRequests {
		return "Too many requests. Try again shortly."
	}
	if se.TimedOut {
		return "The message service timed out. The change may have been applied; refresh to check."
	}
	if se.Status == 0 || se.Status >= 500 {
		return "The message service is unavailable. Try again shortly."
	}
	return "The message action could not be completed."
}

func writeModerationFailure(w http.ResponseWriter, r *http.Request, err error) {
	status := http.StatusBadGateway
	if se, ok := clients.IsServiceError(err); ok {
		if se.Status == http.StatusTooManyRequests {
			status = http.StatusTooManyRequests
		} else if se.Status == 0 && strings.Contains(se.Message, "not configured") {
			status = http.StatusServiceUnavailable
		}
	}
	WriteError(w, r, status, messageActionErrorText(err))
}

func isValidModerationSub(sub string) bool {
	if sub == "" || len(sub) > 128 {
		return false
	}
	return true
}
