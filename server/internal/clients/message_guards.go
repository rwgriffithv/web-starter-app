package clients

import (
	"encoding/json"
	"math"

	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

func isRecord(v any) (map[string]any, bool) {
	m, ok := v.(map[string]any)
	return m, ok
}

func isString(v any) bool { _, ok := v.(string); return ok }
func isBool(v any) bool   { _, ok := v.(bool); return ok }
func isNumber(v any) bool {
	f, ok := v.(float64)
	return ok && !math.IsNaN(f) && !math.IsInf(f, 0)
}
func isInteger(v any) bool {
	f, ok := v.(float64)
	return ok && !math.IsNaN(f) && !math.IsInf(f, 0) && f == math.Trunc(f)
}
func isNonNegativeInteger(v any) bool {
	f, ok := v.(float64)
	return ok && !math.IsNaN(f) && !math.IsInf(f, 0) && f == math.Trunc(f) && f >= 0
}
func isNullableString(m map[string]any, key string) bool {
	v, present := m[key]
	if !present {
		return false
	}
	if v == nil {
		return true
	}
	_, ok := v.(string)
	return ok
}
func isNullableNonNegativeInteger(m map[string]any, key string) bool {
	v, present := m[key]
	if !present {
		return false
	}
	if v == nil {
		return true
	}
	return isNonNegativeInteger(v)
}
func optionalString(m map[string]any, key string) bool {
	v, ok := m[key]
	if !ok {
		return true
	}
	_, ok = v.(string)
	return ok
}
func optionalNumber(m map[string]any, key string) bool {
	v, ok := m[key]
	if !ok {
		return true
	}
	_, ok = v.(float64)
	return ok
}
func optionalInteger(m map[string]any, key string) bool {
	v, ok := m[key]
	if !ok {
		return true
	}
	return isInteger(v)
}
func onlyKeys(m map[string]any, allowed ...string) bool {
	set := map[string]bool{}
	for _, k := range allowed {
		set[k] = true
	}
	for k := range m {
		if !set[k] {
			return false
		}
	}
	return true
}
func arrayOf(v any, guard func(any) bool) bool {
	arr, ok := v.([]any)
	if !ok {
		return false
	}
	for _, item := range arr {
		if !guard(item) {
			return false
		}
	}
	return true
}

func guardMessage(v any) bool {
	m, ok := isRecord(v)
	if !ok {
		return false
	}
	if !onlyKeys(m, "id", "sourceApp", "senderPrincipal", "senderAuthSub", "senderKind",
		"contentProtection", "contentEnvelope", "notificationPath", "idempotencyKey",
		"createdAt", "groupId", "threadId", "replyToMessageId") {
		return false
	}
	if !isString(m["id"]) || !isString(m["sourceApp"]) || !isString(m["senderPrincipal"]) ||
		!optionalString(m, "senderAuthSub") || (m["senderKind"] != "user" && m["senderKind"] != "service") ||
		!isString(m["idempotencyKey"]) || !isNumber(m["createdAt"]) ||
		!optionalString(m, "groupId") || !optionalString(m, "threadId") || !optionalString(m, "replyToMessageId") {
		return false
	}
	protection, _ := m["contentProtection"].(string)
	if !messages.IsContentProtection(protection) {
		return false
	}
	if raw, present := m["contentEnvelope"]; present {
		env, ok := raw.(string)
		if !ok || !messages.IsValidEnvelopeForProtection(env, protection) {
			return false
		}
	}
	if raw, present := m["notificationPath"]; present {
		path, ok := raw.(string)
		if !ok {
			return false
		}
		if _, err := messages.ValidateNotificationPath(path); err != nil {
			return false
		}
	}
	return true
}

func guardDelivery(v any) bool {
	m, ok := isRecord(v)
	if !ok {
		return false
	}
	return isString(m["id"]) && isString(m["messageId"]) && isString(m["recipientAuthSub"]) &&
		(m["state"] == "unread" || m["state"] == "read" || m["state"] == "archived") &&
		optionalInteger(m, "readAt") && optionalInteger(m, "archivedAt") && optionalInteger(m, "deletedAt") &&
		isNumber(m["createdAt"]) && isNumber(m["updatedAt"])
}

func guardInboxItem(v any) bool {
	m, ok := isRecord(v)
	return ok && guardDelivery(m["delivery"]) && guardMessage(m["message"])
}

func guardInboxList(v any) bool {
	m, ok := isRecord(v)
	return ok && arrayOf(m["items"], guardInboxItem) && optionalString(m, "nextCursor")
}

func guardOutboxList(v any) bool {
	m, ok := isRecord(v)
	return ok && arrayOf(m["items"], guardMessage) && optionalString(m, "nextCursor")
}

func guardInboxDetail(v any) bool { return guardInboxItem(v) }

func guardSuccess(v any) bool {
	m, ok := isRecord(v)
	return ok && m["success"] == true
}

func isGroupRole(v any) bool        { return v == "owner" || v == "member" }
func isPostPolicy(v any) bool       { return v == "members" || v == "owners" }
func isMemberVisibility(v any) bool { return v == "members" || v == "owners" }
func isFanoutState(v any) bool {
	return v == "pending" || v == "sending" || v == "complete" || v == "failed"
}
func isAudienceKind(v any) bool  { return v == "group" || v == "explicit" }
func isAudienceState(v any) bool { return v == "collecting" || v == "sealed" || v == "sent" }

func guardGroupRef(v any) bool {
	m, ok := isRecord(v)
	if !ok {
		return false
	}
	return isString(m["id"]) && isString(m["label"]) && isString(m["displayName"]) &&
		messages.IsContentProtection(str(m["contentProtection"])) &&
		isPostPolicy(m["postPolicy"]) && isMemberVisibility(m["memberVisibility"])
}

func str(v any) string { s, _ := v.(string); return s }

func guardMessageGroup(v any) bool {
	m, ok := isRecord(v)
	if !ok || !onlyKeys(m, "id", "label", "displayName", "contentProtection", "postPolicy",
		"memberVisibility", "memberLimit", "memberCount", "membershipVersion", "role",
		"createdAt", "updatedAt", "deletedAt") {
		return false
	}
	displayName, _ := m["displayName"].(string)
	limit, limitOK := m["memberLimit"].(float64)
	return isString(m["id"]) && isString(m["label"]) && displayName != "" &&
		messages.IsContentProtection(str(m["contentProtection"])) &&
		isPostPolicy(m["postPolicy"]) && isMemberVisibility(m["memberVisibility"]) &&
		isInteger(m["memberLimit"]) && limitOK && limit >= 1 &&
		(!hasKey(m, "memberCount") || isInteger(m["memberCount"])) &&
		isInteger(m["membershipVersion"]) &&
		(m["role"] == nil || isGroupRole(m["role"])) &&
		isNumber(m["createdAt"]) && isNumber(m["updatedAt"]) && optionalInteger(m, "deletedAt")
}

func hasKey(m map[string]any, k string) bool { _, ok := m[k]; return ok }

func guardGroupMember(v any) bool {
	m, ok := isRecord(v)
	return ok && isString(m["authSub"]) && isGroupRole(m["role"]) && isNumber(m["addedAt"])
}
func guardGroupMemberResult(v any) bool {
	m, ok := isRecord(v)
	return ok && guardGroupMember(m["member"])
}
func guardGroupMembersList(v any) bool {
	m, ok := isRecord(v)
	return ok && arrayOf(m["members"], guardGroupMember) && optionalString(m, "nextCursor")
}
func guardGroupResult(v any) bool {
	m, ok := isRecord(v)
	return ok && guardMessageGroup(m["group"])
}
func guardCreateGroupResult(v any) bool {
	m, ok := isRecord(v)
	return ok && guardMessageGroup(m["group"]) && isBool(m["created"])
}
func guardGroupList(v any) bool {
	m, ok := isRecord(v)
	return ok && arrayOf(m["groups"], guardMessageGroup) && optionalString(m, "nextCursor")
}
func guardMembershipBatch(v any) bool {
	m, ok := isRecord(v)
	return ok && isInteger(m["added"]) && isInteger(m["removed"]) && isInteger(m["unchanged"]) &&
		isInteger(m["memberCount"]) && isInteger(m["membershipVersion"])
}
func guardThread(v any) bool {
	m, ok := isRecord(v)
	return ok && isString(m["id"]) && optionalString(m, "groupId") && optionalString(m, "label") &&
		isString(m["rootMessageId"]) &&
		(!hasKey(m, "contentProtection") || messages.IsContentProtection(str(m["contentProtection"]))) &&
		isNumber(m["createdAt"]) && isNumber(m["updatedAt"])
}
func guardThreadResult(v any) bool {
	m, ok := isRecord(v)
	return ok && guardThread(m["thread"]) && (m["callerIsParticipant"] == nil || isBool(m["callerIsParticipant"]))
}
func guardThreadSummary(v any) bool {
	m, ok := isRecord(v)
	return ok && isString(m["id"]) && optionalString(m, "label") && optionalString(m, "rootMessageId") &&
		(!hasKey(m, "contentProtection") || messages.IsContentProtection(str(m["contentProtection"]))) &&
		optionalInteger(m, "replyCount")
}
func guardDeliveryProjection(v any) bool {
	m, ok := isRecord(v)
	return ok && isString(m["id"]) && (m["state"] == "unread" || m["state"] == "read" || m["state"] == "archived") &&
		optionalInteger(m, "readAt") && optionalInteger(m, "archivedAt") &&
		isNumber(m["createdAt"]) && isNumber(m["updatedAt"])
}
func guardMessageListItem(v any) bool {
	m, ok := isRecord(v)
	if !ok || !guardMessage(m["message"]) {
		return false
	}
	if d, present := m["delivery"]; present && !guardDeliveryProjection(d) {
		return false
	}
	if t, present := m["thread"]; present && !guardThreadSummary(t) {
		return false
	}
	return true
}
func guardGroupMessagesList(v any) bool {
	m, ok := isRecord(v)
	return ok && arrayOf(m["messages"], guardMessageListItem) && optionalString(m, "nextCursor")
}
func guardThreadMessagesList(v any) bool { return guardGroupMessagesList(v) }
func guardThreadParticipantsList(v any) bool {
	m, ok := isRecord(v)
	return ok && arrayOf(m["participants"], func(item any) bool {
		im, ok := isRecord(item)
		return ok && isString(im["authSub"]) && isNumber(im["addedAt"])
	}) && optionalString(m, "nextCursor")
}
func guardFanoutView(v any) bool {
	m, ok := isRecord(v)
	return ok && isFanoutState(m["state"]) && isAudienceKind(m["audienceKind"]) &&
		optionalString(m, "groupId") && optionalInteger(m, "membershipVersion") &&
		isInteger(m["recipientLimit"]) && isInteger(m["targetCount"]) &&
		isInteger(m["deliveredCount"]) && isInteger(m["attempts"])
}
func guardConversationResult(v any) bool {
	m, ok := isRecord(v)
	return ok && guardMessage(m["message"]) &&
		(!hasKey(m, "thread") || guardThread(m["thread"])) &&
		(!hasKey(m, "fanout") || guardFanoutView(m["fanout"])) && isBool(m["idempotentReplay"])
}
func guardOutboxFanout(v any) bool {
	m, ok := isRecord(v)
	return ok && isFanoutState(m["state"]) && isAudienceKind(m["audienceKind"]) &&
		optionalString(m, "groupId") && optionalInteger(m, "membershipVersion") &&
		isInteger(m["recipientLimit"]) && isInteger(m["targetCount"]) &&
		isInteger(m["deliveredCount"]) && isInteger(m["attempts"]) &&
		optionalString(m, "lastError") && optionalInteger(m, "failedAt")
}
func guardOutboxDetail(v any) bool {
	m, ok := isRecord(v)
	if !ok || !guardMessage(m["message"]) || !arrayOf(m["deliveries"], guardDelivery) ||
		!isInteger(m["recipientLimit"]) || !isBool(m["deliveriesHasMore"]) {
		return false
	}
	if g, present := m["group"]; present && !guardGroupRef(g) {
		return false
	}
	if t, present := m["thread"]; present && !guardThreadSummary(t) {
		return false
	}
	if f, present := m["fanout"]; present && !guardOutboxFanout(f) {
		return false
	}
	if s, present := m["deliverySummary"]; present {
		sm, ok := isRecord(s)
		if !ok || !isInteger(sm["unread"]) || !isInteger(sm["read"]) || !isInteger(sm["archived"]) ||
			!isInteger(sm["deleted"]) || !isInteger(sm["total"]) {
			return false
		}
	}
	return optionalString(m, "nextDeliveriesCursor")
}
func guardFanoutAdminJob(v any) bool {
	m, ok := isRecord(v)
	return ok && isString(m["messageId"]) && isAudienceKind(m["audienceKind"]) &&
		optionalString(m, "groupId") && isFanoutState(m["state"]) && optionalInteger(m, "membershipVersion") &&
		isInteger(m["targetCount"]) && isInteger(m["deliveredCount"]) && isInteger(m["attempts"]) &&
		optionalString(m, "lastError") && optionalInteger(m, "failedAt") &&
		isNumber(m["createdAt"]) && isNumber(m["updatedAt"])
}
func guardFanoutJobsList(v any) bool {
	m, ok := isRecord(v)
	return ok && arrayOf(m["jobs"], guardFanoutAdminJob) && optionalString(m, "nextCursor")
}
func guardFanoutRetry(v any) bool {
	m, ok := isRecord(v)
	return ok && m["success"] == true && guardFanoutAdminJob(m["job"])
}
func guardDeliveryUpdate(v any) bool {
	m, ok := isRecord(v)
	return ok && guardDelivery(m["delivery"])
}
func guardAddressState(v any) bool {
	m, ok := isRecord(v)
	return ok && (m["address"] == nil || isString(m["address"])) && isBool(m["verified"])
}
func isMuteArray(v any) bool {
	return arrayOf(v, func(item any) bool { return isString(item) })
}
func guardPreferences(v any) bool {
	m, ok := isRecord(v)
	return ok && isBool(m["direct"]) && isBool(m["group"]) && isBool(m["thread"]) &&
		isMuteArray(m["mutedDirect"]) && isMuteArray(m["mutedGroup"]) && isMuteArray(m["mutedThread"])
}
func guardPreferencesResult(v any) bool {
	m, ok := isRecord(v)
	return ok && isBool(m["success"]) && guardPreferences(m["preferences"])
}
func guardSettings(v any) bool {
	m, ok := isRecord(v)
	if !ok {
		return false
	}
	settings, ok := isRecord(m["settings"])
	if !ok {
		return false
	}
	for _, value := range settings {
		if !isInteger(value) {
			return false
		}
	}
	return arrayOf(m["definitions"], func(item any) bool {
		im, ok := isRecord(item)
		return ok && isString(im["key"]) && isString(im["label"]) &&
			isInteger(im["default"]) && isInteger(im["min"]) && isInteger(im["max"]) && optionalString(im, "unit")
	})
}
func guardSettingsUpdate(v any) bool {
	m, ok := isRecord(v)
	if !ok {
		return false
	}
	settings, ok := isRecord(m["settings"])
	if !ok {
		return false
	}
	for _, value := range settings {
		if !isInteger(value) {
			return false
		}
	}
	return true
}

var messageCounterKeys = []string{
	"requests", "rateLimited", "httpServerErrors",
	"emailSent", "emailRetried", "emailFailed", "emailSkipped", "emailReclaimed",
	"fanoutBatches", "fanoutCompleted", "fanoutFailed",
	"gcStarted", "gcCompleted", "gcFailed", "gcInterrupted",
}

var gcResultKeys = []string{
	"deliveriesPurged", "messagesPurged", "emailJobsPurged", "audiencesPurged",
	"tombstonesCreated", "tombstonesPurged", "verificationHashesCleared",
	"moderationWarningsPurged", "moderationEventsPurged",
}

func guardStats(v any) bool {
	m, ok := isRecord(v)
	if !ok || !isNumber(m["uptimeSeconds"]) {
		return false
	}
	counters, ok1 := isRecord(m["counters"])
	storage, ok2 := isRecord(m["storage"])
	jobs, ok3 := isRecord(m["emailJobs"])
	if !ok1 || !ok2 || !ok3 || !onlyKeys(counters, messageCounterKeys...) {
		return false
	}
	for _, key := range messageCounterKeys {
		if !isNonNegativeInteger(counters[key]) {
			return false
		}
	}
	return isNumber(storage["messages"]) && isNumber(storage["deliveries"]) &&
		isNumber(jobs["pending"])
}

func guardGcResult(v any) bool {
	r, ok := isRecord(v)
	if !ok || !onlyKeys(r, gcResultKeys...) {
		return false
	}
	for _, key := range gcResultKeys {
		if !isNonNegativeInteger(r[key]) {
			return false
		}
	}
	return true
}

func guardGcRun(v any) bool {
	m, ok := isRecord(v)
	if !ok || !onlyKeys(m, "runId", "trigger", "state", "startedAt", "updatedAt", "finishedAt", "errorCode", "result") {
		return false
	}
	if !isString(m["runId"]) || str(m["runId"]) == "" {
		return false
	}
	trigger, _ := m["trigger"].(string)
	if trigger != "manual" && trigger != "periodic" {
		return false
	}
	state, _ := m["state"].(string)
	if state != "running" && state != "completed" && state != "failed" && state != "interrupted" {
		return false
	}
	if !isNonNegativeInteger(m["startedAt"]) || !isNonNegativeInteger(m["updatedAt"]) {
		return false
	}
	startedAt := int64(m["startedAt"].(float64))
	updatedAt := int64(m["updatedAt"].(float64))
	if updatedAt < startedAt {
		return false
	}
	if !hasKey(m, "finishedAt") || !hasKey(m, "errorCode") || !hasKey(m, "result") {
		return false
	}
	var finishedAt *int64
	if m["finishedAt"] != nil {
		if !isNonNegativeInteger(m["finishedAt"]) {
			return false
		}
		value := int64(m["finishedAt"].(float64))
		if value < startedAt {
			return false
		}
		finishedAt = &value
	}
	var errorCode *string
	if m["errorCode"] != nil {
		code, ok := m["errorCode"].(string)
		if !ok || (code != "gc_error" && code != "interrupted") {
			return false
		}
		errorCode = &code
	}
	switch state {
	case "running":
		if finishedAt != nil || errorCode != nil {
			return false
		}
	case "completed":
		if finishedAt == nil || errorCode != nil {
			return false
		}
	case "failed":
		if finishedAt == nil || errorCode == nil || *errorCode != "gc_error" {
			return false
		}
	case "interrupted":
		if finishedAt == nil || errorCode == nil || *errorCode != "interrupted" {
			return false
		}
	}
	return guardGcResult(m["result"])
}

func guardGcRunEnvelope(v any) bool {
	m, ok := isRecord(v)
	return ok && onlyKeys(m, "run") && guardGcRun(m["run"])
}

func guardGcStatus(v any) bool {
	m, ok := isRecord(v)
	if !ok || !onlyKeys(m, "run") {
		return false
	}
	run, present := m["run"]
	if !present {
		return false
	}
	return run == nil || guardGcRun(run)
}

func isAdminEmailJobState(v any) bool {
	switch v {
	case "pending", "sending", "sent", "failed", "skipped":
		return true
	default:
		return false
	}
}

func guardAdminEmailJob(v any) bool {
	m, ok := isRecord(v)
	if !ok || !onlyKeys(m, "id", "purpose", "state", "attempts", "nextAttemptAt",
		"createdAt", "updatedAt", "skipReason", "lastError", "sentAt") {
		return false
	}
	return isString(m["id"]) && str(m["id"]) != "" &&
		isString(m["purpose"]) && str(m["purpose"]) != "" &&
		isAdminEmailJobState(m["state"]) &&
		isNonNegativeInteger(m["attempts"]) &&
		isNullableNonNegativeInteger(m, "nextAttemptAt") &&
		isNonNegativeInteger(m["createdAt"]) && isNonNegativeInteger(m["updatedAt"]) &&
		isNullableString(m, "skipReason") && isNullableString(m, "lastError") &&
		isNullableNonNegativeInteger(m, "sentAt")
}

func guardAdminEmailJobsList(v any) bool {
	m, ok := isRecord(v)
	return ok && onlyKeys(m, "jobs", "nextCursor") &&
		arrayOf(m["jobs"], guardAdminEmailJob) &&
		isNullableString(m, "nextCursor")
}

func guardStrictSuccess(v any) bool {
	m, ok := isRecord(v)
	return ok && onlyKeys(m, "success") && m["success"] == true
}
func guardAudienceMetadata(v any) bool {
	m, ok := isRecord(v)
	return ok && isString(m["id"]) && isAudienceKind(m["kind"]) && isAudienceState(m["state"]) &&
		optionalInteger(m, "entryCount") && optionalString(m, "groupId") &&
		optionalInteger(m, "membershipVersion") && optionalInteger(m, "targetCount") &&
		isNumber(m["createdAt"]) && optionalInteger(m, "sealedAt") && optionalInteger(m, "sentAt") &&
		optionalString(m, "messageId")
}
func guardCreateAudienceResult(v any) bool {
	m, ok := isRecord(v)
	return ok && guardAudienceMetadata(m["audience"]) && isBool(m["created"])
}
func guardAudienceEntries(v any) bool {
	m, ok := isRecord(v)
	return ok && isInteger(m["added"]) && isInteger(m["unchanged"]) && isInteger(m["entryCount"])
}
func guardModerationStatus(v any) bool {
	m, ok := isRecord(v)
	if !ok || !arrayOf(m["warnings"], func(item any) bool {
		im, ok := isRecord(item)
		return ok && isString(im["id"]) && isString(im["reason"]) && isNumber(im["createdAt"])
	}) {
		return false
	}
	if m["activeBan"] == nil {
		return true
	}
	ban, ok := isRecord(m["activeBan"])
	return ok && isNumber(ban["bannedUntil"]) && optionalString(ban, "reason")
}
func guardModerationLexicon(v any) bool {
	m, ok := isRecord(v)
	return ok && isInteger(m["revision"]) && isNumber(m["updatedAt"]) &&
		arrayOf(m["terms"], func(item any) bool { return isString(item) })
}
func guardModerationAdminBan(v any) bool {
	if v == nil {
		return true
	}
	m, ok := isRecord(v)
	return ok && isNumber(m["bannedUntil"]) && optionalString(m, "reason") &&
		isString(m["issuedBy"]) && isNumber(m["issuedAt"]) && isNumber(m["updatedAt"])
}
func guardModerationAdminWarning(v any) bool {
	m, ok := isRecord(v)
	return ok && isString(m["id"]) && isString(m["reason"]) && isString(m["issuedBy"]) &&
		isNumber(m["createdAt"]) && optionalInteger(m, "acknowledgedAt") &&
		optionalInteger(m, "revokedAt") && optionalString(m, "revokedBy")
}
func guardModerationUserDetail(v any) bool {
	m, ok := isRecord(v)
	if !ok || !isString(m["authSub"]) || !guardModerationAdminBan(m["activeBan"]) {
		return false
	}
	s, ok := isRecord(m["warningSummary"])
	if !ok || !isInteger(s["active"]) || !isInteger(s["acknowledged"]) ||
		!isInteger(s["revoked"]) || !isInteger(s["total"]) {
		return false
	}
	return arrayOf(m["warnings"], guardModerationAdminWarning)
}
func guardModerationSummaries(v any) bool {
	m, ok := isRecord(v)
	return ok && arrayOf(m["users"], func(item any) bool {
		im, ok := isRecord(item)
		return ok && isString(im["authSub"]) && guardModerationAdminBan(im["activeBan"]) &&
			isInteger(im["unacknowledgedWarnings"]) && isInteger(im["totalWarnings"])
	})
}
func guardModerationDirectoryPage(v any) bool {
	m, ok := isRecord(v)
	return ok && arrayOf(m["users"], func(item any) bool {
		im, ok := isRecord(item)
		return ok && isString(im["authSub"]) && guardModerationAdminBan(im["activeBan"]) &&
			isInteger(im["unacknowledgedWarnings"]) && isInteger(im["totalWarnings"]) &&
			(im["lastWarningAt"] == nil || isNumber(im["lastWarningAt"])) &&
			(im["lastBannedAt"] == nil || isNumber(im["lastBannedAt"]))
	}) && isInteger(m["total"]) && isInteger(m["limit"]) && isInteger(m["offset"])
}
func guardModerationWarningResult(v any) bool {
	m, ok := isRecord(v)
	return ok && guardModerationAdminWarning(m["warning"])
}
func guardModerationBanResult(v any) bool {
	m, ok := isRecord(v)
	return ok && m["ban"] != nil && guardModerationAdminBan(m["ban"])
}
func guardModerationEventsList(v any) bool {
	m, ok := isRecord(v)
	return ok && arrayOf(m["events"], func(item any) bool {
		im, ok := isRecord(item)
		return ok && isInteger(im["seq"]) && isString(im["kind"]) &&
			optionalString(im, "authSub") && isString(im["actor"]) &&
			optionalString(im, "detail") && isNumber(im["createdAt"])
	}) && optionalString(m, "nextCursor")
}

func decodeGuarded(data []byte, guard func(any) bool, dst any) error {
	var parsed any
	if err := json.Unmarshal(data, &parsed); err != nil || !guard(parsed) {
		return &MessageError{Source: "message", Status: 0, Code: "invalid_response"}
	}
	if dst != nil {
		if err := json.Unmarshal(data, dst); err != nil {
			return &MessageError{Source: "message", Status: 0, Code: "invalid_response"}
		}
	}
	return nil
}
