package messages

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	MessagePageLimit                  = 20
	MaxCursorStack                    = 20
	ModerationMaxLexiconTerms         = 5_000
	ModerationMaxReasonBytes          = 256
	ModerationMaxBanDuration          = 315_360_000
	ModerationDirectoryPageSize       = 20
	ModerationMaxDirectoryLimit       = 100
	ModerationMaxDirectoryAuthSubs    = 100
	ModerationMaxDirectoryOffset      = 1_000_000
	ModerationMaxDirectoryMinWarnings = 1_000_000
	ModerationMaxSummaries            = 100
	ModerationMaxEventPage            = 100
)

func IsVisibleCursor(value string) bool {
	runes := []rune(value)
	if len(runes) < 1 || len(runes) > 256 {
		return false
	}
	for _, r := range runes {
		if r == 0x2028 || r == 0x2029 || (r >= 0x7f && r <= 0x9f) {
			return false
		}
		if r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '\v' || r == '\f' || r == 0xa0 || r == 0x1680 || (r >= 0x2000 && r <= 0x200a) || r == 0x2028 || r == 0x2029 || r == 0x202f || r == 0x205f || r == 0x3000 {
			return false
		}
	}
	return true
}

func ParseCursorStack(values []string, present bool) ([]string, bool) {
	if !present {
		return []string{}, true
	}
	if len(values) > MaxCursorStack {
		return nil, false
	}
	for _, value := range values {
		if !IsVisibleCursor(value) {
			return nil, false
		}
	}
	return append([]string{}, values...), true
}

func TopCursor(stack []string) *string {
	if len(stack) == 0 {
		return nil
	}
	v := stack[len(stack)-1]
	return &v
}

func NextCursorStack(stack []string, nextCursor string) []string {
	if len(stack) >= MaxCursorStack {
		out := append([]string{}, stack[1:]...)
		return append(out, nextCursor)
	}
	return append(append([]string{}, stack...), nextCursor)
}

func PreviousCursorStack(stack []string) []string {
	if len(stack) == 0 {
		return []string{}
	}
	return append([]string{}, stack[:len(stack)-1]...)
}

func ParseOpaqueCursor(raw string, present bool, maxLength int) (*string, bool) {
	if !present {
		return nil, true
	}
	if maxLength <= 0 {
		maxLength = 1024
	}
	runes := []rune(raw)
	if len(runes) < 1 || len(runes) > maxLength {
		return nil, false
	}
	for _, r := range runes {
		if r == 0x2028 || r == 0x2029 || (r >= 0x7f && r <= 0x9f) {
			return nil, false
		}
		if r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '\v' || r == '\f' || r == 0xa0 || r == 0x1680 || (r >= 0x2000 && r <= 0x200a) || r == 0x202f || r == 0x205f || r == 0x3000 {
			return nil, false
		}
	}
	out := raw
	return &out, true
}

func IsVisibleIdempotencyKey(value string) bool {
	runes := []rune(value)
	if len(runes) < 8 || len(runes) > 128 {
		return false
	}
	for _, r := range runes {
		if r == 0x2028 || r == 0x2029 || (r >= 0x7f && r <= 0x9f) {
			return false
		}
		if r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '\v' || r == '\f' || r == 0xa0 || r == 0x1680 || (r >= 0x2000 && r <= 0x200a) || r == 0x202f || r == 0x205f || r == 0x3000 {
			return false
		}
	}
	return true
}

func ConversationNotificationPath(groupID string) (string, error) {
	return ValidateNotificationPath("/messages/" + url.PathEscape(groupID))
}

func ThreadNotificationPath(threadID string) (string, error) {
	return ValidateNotificationPath("/messages/threads/" + url.PathEscape(threadID))
}

// Thread tree.
type ThreadTreeNode struct {
	ID               string `json:"id"`
	ReplyToMessageID string `json:"replyToMessageId,omitempty"`
}

type ThreadTreeRow struct {
	Item      ThreadTreeNode `json:"item"`
	Depth     int            `json:"depth"`
	Flattened bool           `json:"flattened"`
	Orphan    bool           `json:"orphan"`
}

func BuildThreadTree(items []ThreadTreeNode, rootMessageID string, maxDepth int) []ThreadTreeRow {
	if maxDepth <= 0 {
		maxDepth = 6
	}
	byID := map[string]ThreadTreeNode{}
	for _, item := range items {
		byID[item.ID] = item
	}
	children := map[string][]ThreadTreeNode{}
	orphaned := map[string]bool{}
	attach := func(parent string, item ThreadTreeNode) {
		children[parent] = append(children[parent], item)
	}
	createsCycle := func(itemID, parentID string) bool {
		seen := map[string]bool{}
		current := parentID
		for current != "" && !seen[current] {
			if current == itemID {
				return true
			}
			seen[current] = true
			current = byID[current].ReplyToMessageID
		}
		return false
	}
	for _, item := range items {
		parentID := item.ReplyToMessageID
		if parentID == "" || parentID == rootMessageID {
			attach("", item)
			continue
		}
		if parentID == item.ID {
			orphaned[item.ID] = true
			attach("", item)
			continue
		}
		if _, ok := byID[parentID]; !ok || createsCycle(item.ID, parentID) {
			orphaned[item.ID] = true
			attach("", item)
			continue
		}
		attach(parentID, item)
	}
	rows := []ThreadTreeRow{}
	var visit func(parent string, realDepth int)
	visit = func(parent string, realDepth int) {
		for _, item := range children[parent] {
			depth := realDepth
			if depth > maxDepth {
				depth = maxDepth
			}
			rows = append(rows, ThreadTreeRow{
				Item: item, Depth: depth, Flattened: realDepth > maxDepth, Orphan: orphaned[item.ID],
			})
			visit(item.ID, realDepth+1)
		}
	}
	visit("", 1)
	return rows
}

var usernamePattern = regexp.MustCompile(`^[A-Za-z0-9._@+-]{3,254}$`)

func NormalizeMessageUsername(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if !usernamePattern.MatchString(trimmed) {
		return "", false
	}
	return trimmed, true
}

func ParseUsernameList(raw string) []string {
	fields := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == '\v' || r == '\f'
	})
	out := []string{}
	for _, f := range fields {
		if v := strings.TrimSpace(f); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func ParseModerationBlockList(raw string) ([]string, bool) {
	lines := strings.FieldsFunc(raw, func(r rune) bool { return r == '\n' || r == '\r' })
	terms := []string{}
	for _, line := range lines {
		term := strings.TrimSpace(line)
		if term == "" {
			continue
		}
		terms = append(terms, term)
		if len(terms) > ModerationMaxLexiconTerms {
			return nil, false
		}
	}
	return terms, true
}

func ParseModerationReason(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > ModerationMaxReasonBytes || !utf8.ValidString(trimmed) {
		return "", false
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f) {
			return "", false
		}
	}
	return trimmed, true
}

func ParseModerationBanDuration(raw string) (int64, bool) {
	if len(raw) == 0 || raw[0] < '1' || raw[0] > '9' {
		return 0, false
	}
	for _, r := range raw {
		if r < '0' || r > '9' {
			return 0, false
		}
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || v < 1 || v > ModerationMaxBanDuration {
		return 0, false
	}
	return v, true
}

var BroadcastIDPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
var UUIDPattern = BroadcastIDPattern

func IsBroadcastID(value string) bool {
	return BroadcastIDPattern.MatchString(strings.ToLower(value))
}

func IsUUID(value string) bool {
	return UUIDPattern.MatchString(strings.ToLower(value))
}

func FormatUTC(unixSeconds int64) string {
	return ""
}
