package http

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

const (
	broadcastConfigKey          = "message_broadcasts"
	broadcastMaxRecords         = 50
	broadcastMaxActive          = 50
	broadcastMaxBytes           = 16 * 1024 * 1024
	broadcastRetentionDays      = 90
	broadcastMaxWindowPages     = 10
	broadcastLastErrorMaxChars  = 512
	broadcastAuthCursorMaxChars = 1024
	broadcastStatusScanning     = "scanning"
	broadcastStatusSent         = "sent"
	broadcastStatusNoRecipients = "no_recipients"
	broadcastStatusStopped      = "stopped"
	broadcastStatusAbandoned    = "abandoned"
)

var broadcastStatuses = map[string]bool{
	broadcastStatusScanning: true, broadcastStatusSent: true, broadcastStatusNoRecipients: true,
	broadcastStatusStopped: true, broadcastStatusAbandoned: true,
}

type broadcastRecord struct {
	BroadcastID    string  `json:"broadcastId"`
	Status         string  `json:"status"`
	Revision       int64   `json:"revision"`
	Subject        string  `json:"subject"`
	Body           string  `json:"body"`
	AuthCursor     *string `json:"authCursor,omitempty"`
	AudienceID     *string `json:"audienceId,omitempty"`
	ExcludeAuthSub string  `json:"excludeAuthSub"`
	EligibleCount  int64   `json:"eligibleCount"`
	EntryCount     int64   `json:"entryCount"`
	MessageID      *string `json:"messageId,omitempty"`
	LastError      *string `json:"lastError,omitempty"`
	CreatedAt      int64   `json:"createdAt"`
	UpdatedAt      int64   `json:"updatedAt"`
}

type broadcastStorageError struct {
	Code    string
	Message string
}

func (e *broadcastStorageError) Error() string { return e.Message }

func broadcastStorageErr(code, message string) *broadcastStorageError {
	return &broadcastStorageError{Code: code, Message: message}
}

func isTerminalBroadcastStatus(status string) bool {
	return status == broadcastStatusSent || status == broadcastStatusNoRecipients ||
		status == broadcastStatusStopped || status == broadcastStatusAbandoned
}

func isTerminalNonSentBroadcastStatus(status string) bool {
	return status == broadcastStatusNoRecipients || status == broadcastStatusStopped ||
		status == broadcastStatusAbandoned
}

func validBroadcastAuthCursor(value string) bool {
	count := 0
	for _, r := range value {
		count++
		if count > broadcastAuthCursorMaxChars {
			return false
		}
		if unicode.IsSpace(r) || r <= 0x1f || (r >= 0x7f && r <= 0x9f) {
			return false
		}
	}
	return count >= 1
}

func broadcastContentError(subject, body string) string {
	if messages.UTF8ByteLength(subject) < 1 || messages.UTF8ByteLength(subject) > messages.SubjectMaxBytes {
		return "Subject must be 1–200 UTF-8 bytes."
	}
	if messages.UTF8ByteLength(body) < 1 || messages.UTF8ByteLength(body) > messages.BodyMaxBytes {
		return "Message must be 1–16,384 UTF-8 bytes."
	}
	if _, err := messages.ValidatePayload(map[string]any{"kind": "demo_note", "subject": subject, "body": body}); err != nil {
		if pe, ok := err.(*messages.ProtocolError); ok && pe.Code == "payload_too_large" {
			return "Broadcast content exceeds the 65,536-byte payload limit."
		}
		return "Broadcast content contains invalid text or fields."
	}
	return ""
}

func broadcastContentValidator(subject, body any) (string, string, string) {
	subjectString, subjectOK := subject.(string)
	bodyString, bodyOK := body.(string)
	if !subjectOK || !bodyOK {
		return "", "", "Enter a subject and message."
	}
	if errText := broadcastContentError(subjectString, bodyString); errText != "" {
		return "", "", errText
	}
	return subjectString, bodyString, ""
}

func storedInteger(v any) (int64, bool) {
	switch n := v.(type) {
	case float64:
		if math.IsNaN(n) || math.IsInf(n, 0) || n != math.Trunc(n) || math.Abs(n) > 9007199254740991 {
			return 0, false
		}
		return int64(n), true
	case json.Number:
		i, err := n.Int64()
		if err == nil {
			return i, true
		}
		f, ferr := n.Float64()
		if ferr != nil || f != math.Trunc(f) || math.Abs(f) > 9007199254740991 {
			return 0, false
		}
		return int64(f), true
	case int:
		return int64(n), true
	case int64:
		return n, true
	}
	return 0, false
}

func optionalStoredString(m map[string]any, key string) (*string, bool) {
	raw, present := m[key]
	if !present {
		return nil, true
	}
	value, ok := raw.(string)
	if !ok {
		return nil, false
	}
	return &value, true
}

func parseBroadcastRecordValue(value any) (*broadcastRecord, bool) {
	m, ok := value.(map[string]any)
	if !ok {
		return nil, false
	}
	allowed := map[string]bool{
		"broadcastId": true, "status": true, "revision": true, "subject": true, "body": true,
		"authCursor": true, "audienceId": true, "excludeAuthSub": true, "eligibleCount": true,
		"entryCount": true, "messageId": true, "lastError": true, "createdAt": true, "updatedAt": true,
	}
	for key := range m {
		if !allowed[key] {
			return nil, false
		}
	}
	broadcastID, ok := m["broadcastId"].(string)
	if !ok || !messages.IsBroadcastID(broadcastID) {
		return nil, false
	}
	status, ok := m["status"].(string)
	if !ok || !broadcastStatuses[status] {
		return nil, false
	}
	revision, ok := storedInteger(m["revision"])
	if !ok || revision < 1 {
		return nil, false
	}
	subject, ok := m["subject"].(string)
	if !ok {
		return nil, false
	}
	body, ok := m["body"].(string)
	if !ok {
		return nil, false
	}
	if broadcastContentError(subject, body) != "" {
		return nil, false
	}
	authCursor, ok := optionalStoredString(m, "authCursor")
	if !ok || (authCursor != nil && !validBroadcastAuthCursor(*authCursor)) {
		return nil, false
	}
	audienceID, ok := optionalStoredString(m, "audienceId")
	if !ok || (audienceID != nil && !messages.IsVisibleRef(*audienceID)) {
		return nil, false
	}
	excludeAuthSub, ok := m["excludeAuthSub"].(string)
	if !ok || !messages.IsVisibleRef(excludeAuthSub) {
		return nil, false
	}
	eligibleCount, ok := storedInteger(m["eligibleCount"])
	if !ok || eligibleCount < 0 {
		return nil, false
	}
	entryCount, ok := storedInteger(m["entryCount"])
	if !ok || entryCount < 0 {
		return nil, false
	}
	messageID, ok := optionalStoredString(m, "messageId")
	if !ok || (messageID != nil && !messages.IsVisibleRef(*messageID)) {
		return nil, false
	}
	lastError, ok := optionalStoredString(m, "lastError")
	if !ok || (lastError != nil && utf8.RuneCountInString(*lastError) > broadcastLastErrorMaxChars) {
		return nil, false
	}
	createdAt, ok := storedInteger(m["createdAt"])
	if !ok || createdAt < 0 {
		return nil, false
	}
	updatedAt, ok := storedInteger(m["updatedAt"])
	if !ok || updatedAt < 0 {
		return nil, false
	}
	return &broadcastRecord{
		BroadcastID: broadcastID, Status: status, Revision: revision, Subject: subject, Body: body,
		AuthCursor: authCursor, AudienceID: audienceID, ExcludeAuthSub: excludeAuthSub,
		EligibleCount: eligibleCount, EntryCount: entryCount, MessageID: messageID,
		LastError: lastError, CreatedAt: createdAt, UpdatedAt: updatedAt,
	}, true
}

func validateBroadcastRecord(record broadcastRecord) bool {
	raw, err := json.Marshal(record)
	if err != nil {
		return false
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return false
	}
	_, ok := parseBroadcastRecordValue(value)
	return ok
}

func sortBroadcastNewestFirst(records []broadcastRecord) []broadcastRecord {
	out := append([]broadcastRecord{}, records...)
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].CreatedAt == out[j].CreatedAt {
			return out[i].BroadcastID > out[j].BroadcastID
		}
		return out[i].CreatedAt > out[j].CreatedAt
	})
	return out
}

func oldestTerminalBroadcastIndex(records []broadcastRecord) int {
	index := -1
	for i, record := range records {
		if !isTerminalBroadcastStatus(record.Status) {
			continue
		}
		if index == -1 {
			index = i
			continue
		}
		previous := records[index]
		if record.CreatedAt < previous.CreatedAt ||
			(record.CreatedAt == previous.CreatedAt && record.BroadcastID < previous.BroadcastID) {
			index = i
		}
	}
	return index
}

func serializeBroadcastRecords(records []broadcastRecord) (string, error) {
	raw, err := json.Marshal(records)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func pruneBroadcastRecords(records []broadcastRecord, nowSeconds int64) ([]broadcastRecord, error) {
	cutoff := nowSeconds - broadcastRetentionDays*86400
	bounded := make([]broadcastRecord, 0, len(records))
	for _, record := range records {
		if !isTerminalBroadcastStatus(record.Status) || record.UpdatedAt >= cutoff {
			bounded = append(bounded, record)
		}
	}
	bounded = sortBroadcastNewestFirst(bounded)
	for len(bounded) > broadcastMaxRecords {
		index := oldestTerminalBroadcastIndex(bounded)
		if index == -1 {
			return nil, broadcastStorageErr("cap_full", "broadcast storage is full of active records")
		}
		bounded = append(bounded[:index], bounded[index+1:]...)
	}
	serialized, err := serializeBroadcastRecords(bounded)
	if err != nil {
		return nil, err
	}
	for len([]byte(serialized)) > broadcastMaxBytes {
		index := oldestTerminalBroadcastIndex(bounded)
		if index == -1 {
			return nil, broadcastStorageErr("oversized", "broadcast storage exceeds the 16 MiB budget")
		}
		bounded = append(bounded[:index], bounded[index+1:]...)
		serialized, err = serializeBroadcastRecords(bounded)
		if err != nil {
			return nil, err
		}
	}
	out := make([]broadcastRecord, 0, len(bounded))
	for _, record := range bounded {
		if !validateBroadcastRecord(record) {
			return nil, broadcastStorageErr("unreadable", "stored broadcast data contains an invalid record")
		}
		out = append(out, record)
	}
	return out, nil
}

func parseStoredBroadcastRaw(raw string, nowSeconds int64, prune bool) ([]broadcastRecord, error) {
	if len([]byte(raw)) > broadcastMaxBytes {
		return nil, broadcastStorageErr("oversized", "stored broadcast data exceeds the 16 MiB budget")
	}
	var parsed any
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return nil, broadcastStorageErr("unreadable", "stored broadcast data is not valid JSON")
	}
	array, ok := parsed.([]any)
	if !ok {
		return nil, broadcastStorageErr("unreadable", "stored broadcast data must be an array")
	}
	if len(array) > broadcastMaxRecords {
		return nil, broadcastStorageErr("oversized", "stored broadcast data exceeds the 50-record budget")
	}
	records := make([]broadcastRecord, 0, len(array))
	seen := map[string]bool{}
	for _, item := range array {
		record, valid := parseBroadcastRecordValue(item)
		if !valid {
			return nil, broadcastStorageErr("unreadable", "stored broadcast data contains an invalid record")
		}
		if seen[record.BroadcastID] {
			return nil, broadcastStorageErr("unreadable", `stored broadcast data contains duplicate broadcast id "`+record.BroadcastID+`"`)
		}
		seen[record.BroadcastID] = true
		records = append(records, *record)
	}
	if prune {
		return pruneBroadcastRecords(records, nowSeconds)
	}
	return records, nil
}

func (s *Server) readBroadcastRecords(ctx context.Context, nowSeconds int64) ([]broadcastRecord, error) {
	raw, present, err := s.Store.SiteConfig(ctx, broadcastConfigKey)
	if err != nil {
		return nil, err
	}
	if !present {
		return []broadcastRecord{}, nil
	}
	return parseStoredBroadcastRaw(raw, nowSeconds, true)
}

func (s *Server) transactBroadcastRecords(ctx context.Context, nowSeconds int64, fn func([]broadcastRecord) (next []broadcastRecord, write bool, err error)) error {
	_, err := s.Store.TransactSiteConfig(ctx, broadcastConfigKey, func(current string, present bool) (string, bool, error) {
		var records []broadcastRecord
		if present {
			parsed, parseErr := parseStoredBroadcastRaw(current, nowSeconds, true)
			if parseErr != nil {
				return "", false, parseErr
			}
			records = parsed
		}
		next, write, fnErr := fn(records)
		if fnErr != nil {
			return "", false, fnErr
		}
		if !write {
			return "", false, nil
		}
		pruned, pruneErr := pruneBroadcastRecords(next, nowSeconds)
		if pruneErr != nil {
			return "", false, pruneErr
		}
		if len(pruned) > broadcastMaxRecords {
			return "", false, broadcastStorageErr("cap_full", "broadcast storage exceeds the 50-record budget")
		}
		active := 0
		for _, record := range pruned {
			if !isTerminalBroadcastStatus(record.Status) {
				active++
			}
		}
		if active > broadcastMaxActive {
			return "", false, broadcastStorageErr("active_cap", "broadcast storage has reached the active broadcast limit")
		}
		serialized, marshalErr := serializeBroadcastRecords(pruned)
		if marshalErr != nil {
			return "", false, marshalErr
		}
		if len([]byte(serialized)) > broadcastMaxBytes {
			return "", false, broadcastStorageErr("oversized", "broadcast storage exceeds the 16 MiB budget")
		}
		return serialized, true, nil
	})
	var storageErr *broadcastStorageError
	if errors.As(err, &storageErr) {
		return err
	}
	return err
}

func findBroadcastRecord(records []broadcastRecord, broadcastID string) *broadcastRecord {
	if !messages.IsBroadcastID(broadcastID) {
		return nil
	}
	lower := strings.ToLower(broadcastID)
	for i := range records {
		if strings.ToLower(records[i].BroadcastID) == lower {
			copyRecord := records[i]
			return &copyRecord
		}
	}
	return nil
}

func newBroadcastRecord(broadcastID, excludeAuthSub, subject, body string, nowSeconds int64) (broadcastRecord, error) {
	if !messages.IsBroadcastID(broadcastID) {
		return broadcastRecord{}, errors.New("invalid broadcast id")
	}
	if !messages.IsVisibleRef(excludeAuthSub) {
		return broadcastRecord{}, errors.New("invalid broadcast exclude auth sub")
	}
	if errText := broadcastContentError(subject, body); errText != "" {
		return broadcastRecord{}, errors.New(errText)
	}
	if nowSeconds < 1 {
		return broadcastRecord{}, errors.New("invalid broadcast timestamp")
	}
	return broadcastRecord{
		BroadcastID: broadcastID, Status: broadcastStatusScanning, Revision: 1,
		Subject: subject, Body: body, ExcludeAuthSub: excludeAuthSub,
		CreatedAt: nowSeconds, UpdatedAt: nowSeconds,
	}, nil
}

type startBroadcastResult struct {
	Kind   string
	Record broadcastRecord
}

func (s *Server) startOrResumeBroadcastRecord(ctx context.Context, broadcastID, excludeAuthSub, subject, body string, nowSeconds int64) (startBroadcastResult, error) {
	fresh, err := newBroadcastRecord(broadcastID, excludeAuthSub, subject, body, nowSeconds)
	if err != nil {
		return startBroadcastResult{}, err
	}
	var result startBroadcastResult
	err = s.transactBroadcastRecords(ctx, nowSeconds, func(records []broadcastRecord) ([]broadcastRecord, bool, error) {
		existing := findBroadcastRecord(records, broadcastID)
		if existing != nil {
			switch {
			case existing.ExcludeAuthSub != excludeAuthSub:
				result = startBroadcastResult{Kind: "owner_conflict", Record: *existing}
			case isTerminalBroadcastStatus(existing.Status):
				result = startBroadcastResult{Kind: "terminal", Record: *existing}
			case existing.Subject == subject && existing.Body == body:
				result = startBroadcastResult{Kind: "resumed", Record: *existing}
			default:
				result = startBroadcastResult{Kind: "content_mismatch", Record: *existing}
			}
			return nil, false, nil
		}
		active := 0
		for _, record := range records {
			if !isTerminalBroadcastStatus(record.Status) {
				active++
			}
		}
		if active >= broadcastMaxActive {
			return nil, false, broadcastStorageErr("active_cap", "broadcast storage has reached the active broadcast limit")
		}
		next := append(append([]broadcastRecord{}, records...), fresh)
		result = startBroadcastResult{Kind: "created", Record: fresh}
		return next, true, nil
	})
	if err != nil {
		return startBroadcastResult{}, err
	}
	return result, nil
}

type broadcastRecordPatch struct {
	SetStatus        bool
	Status           string
	SetAuthCursor    bool
	AuthCursor       *string
	SetAudienceID    bool
	AudienceID       *string
	SetEligibleCount bool
	EligibleCount    int64
	SetEntryCount    bool
	EntryCount       int64
	SetMessageID     bool
	MessageID        *string
	SetLastError     bool
	LastError        *string
}

type broadcastUpdateGuard struct {
	HasOwner         bool
	ExpectedOwner    string
	HasRevision      bool
	ExpectedRevision int64
	AllowedStatuses  []string
}

type broadcastUpdateOutcome struct {
	OK     bool
	Reason string
	Record *broadcastRecord
}

func applyBroadcastPatch(current broadcastRecord, patch broadcastRecordPatch, nowSeconds int64) (broadcastRecord, error) {
	if current.Status == broadcastStatusSent && patch.SetStatus && patch.Status != broadcastStatusSent {
		return broadcastRecord{}, errors.New("sent broadcast cannot be downgraded")
	}
	next := current
	if patch.SetStatus {
		next.Status = patch.Status
	}
	if patch.SetAuthCursor {
		next.AuthCursor = patch.AuthCursor
	}
	if patch.SetAudienceID {
		next.AudienceID = patch.AudienceID
	}
	if patch.SetEligibleCount {
		next.EligibleCount = patch.EligibleCount
	}
	if patch.SetEntryCount {
		next.EntryCount = patch.EntryCount
	}
	if patch.SetMessageID {
		next.MessageID = patch.MessageID
	}
	if patch.SetLastError {
		next.LastError = patch.LastError
	}
	next.Revision = current.Revision + 1
	next.UpdatedAt = nowSeconds
	if !validateBroadcastRecord(next) {
		return broadcastRecord{}, errors.New("invalid broadcast record update")
	}
	return next, nil
}

func statusAllowed(status string, allowed []string) bool {
	if allowed == nil {
		return true
	}
	for _, item := range allowed {
		if item == status {
			return true
		}
	}
	return false
}

func (s *Server) updateBroadcastRecordOutcome(ctx context.Context, broadcastID string, patch broadcastRecordPatch, nowSeconds int64, guard broadcastUpdateGuard) (broadcastUpdateOutcome, error) {
	var outcome broadcastUpdateOutcome
	err := s.transactBroadcastRecords(ctx, nowSeconds, func(records []broadcastRecord) ([]broadcastRecord, bool, error) {
		current := findBroadcastRecord(records, broadcastID)
		if current == nil {
			outcome = broadcastUpdateOutcome{OK: false, Reason: "not_found", Record: nil}
			return nil, false, nil
		}
		if guard.HasOwner && current.ExcludeAuthSub != guard.ExpectedOwner {
			outcome = broadcastUpdateOutcome{OK: false, Reason: "owner_mismatch", Record: current}
			return nil, false, nil
		}
		if guard.AllowedStatuses != nil && !statusAllowed(current.Status, guard.AllowedStatuses) {
			outcome = broadcastUpdateOutcome{OK: false, Reason: "status_mismatch", Record: current}
			return nil, false, nil
		}
		if guard.HasRevision && current.Revision != guard.ExpectedRevision {
			outcome = broadcastUpdateOutcome{OK: false, Reason: "revision_mismatch", Record: current}
			return nil, false, nil
		}
		if current.Status == broadcastStatusSent && patch.SetStatus && patch.Status != broadcastStatusSent {
			outcome = broadcastUpdateOutcome{OK: false, Reason: "status_mismatch", Record: current}
			return nil, false, nil
		}
		updated, applyErr := applyBroadcastPatch(*current, patch, nowSeconds)
		if applyErr != nil {
			return nil, false, applyErr
		}
		next := make([]broadcastRecord, len(records))
		copy(next, records)
		for i := range next {
			if strings.EqualFold(next[i].BroadcastID, current.BroadcastID) {
				next[i] = updated
			}
		}
		copyUpdated := updated
		outcome = broadcastUpdateOutcome{OK: true, Record: &copyUpdated}
		return next, true, nil
	})
	return outcome, err
}

func broadcastStorageErrorMessage(err error) string {
	var storageErr *broadcastStorageError
	if errors.As(err, &storageErr) {
		if storageErr.Code == "active_cap" {
			return "The broadcast active limit is full. Wait for or clear active broadcasts before starting a new one."
		}
		return "Broadcast storage is unavailable or invalid; check stored broadcast records before retrying."
	}
	return "Broadcast storage is unavailable right now."
}

func truncateBroadcastError(message string) string {
	runes := []rune(message)
	if len(runes) <= broadcastLastErrorMaxChars {
		return message
	}
	return string(runes[:broadcastLastErrorMaxChars-3]) + "..."
}
