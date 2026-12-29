package http

import (
	"context"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

type broadcastScope struct {
	s             *Server
	token         string
	actorSub      string
	maxRecipients int
}

func broadcastSuccessState(broadcastID, status string, continueRun bool, message string, progress map[string]any, redirectTo string) map[string]any {
	state := map[string]any{"success": true, "continue": continueRun}
	if broadcastID != "" {
		state["broadcastId"] = broadcastID
	}
	if status != "" {
		state["status"] = status
	}
	if message != "" {
		state["message"] = message
	}
	if progress != nil {
		state["progress"] = progress
	}
	if redirectTo != "" {
		state["redirectTo"] = redirectTo
	}
	return state
}

func broadcastErrorState(broadcastID, status, message string) map[string]any {
	state := map[string]any{"success": false, "error": message, "continue": false}
	if broadcastID != "" {
		state["broadcastId"] = broadcastID
	}
	if status != "" {
		state["status"] = status
	}
	return state
}

func broadcastTerminalReason(record broadcastRecord) string {
	switch record.Status {
	case broadcastStatusSent:
		return "This broadcast was already sent and cannot send again."
	case broadcastStatusNoRecipients:
		return "This broadcast found no eligible recipients."
	case broadcastStatusStopped:
		reason := "This broadcast stopped and cannot resume; start a new broadcast to send again."
		if record.LastError != nil && *record.LastError != "" {
			reason += " (" + *record.LastError + ")"
		}
		return reason
	case broadcastStatusAbandoned:
		return "This broadcast was abandoned; start a new broadcast to send again."
	case broadcastStatusScanning:
		return ""
	}
	return ""
}

func broadcastTerminalState(record broadcastRecord) map[string]any {
	reason := broadcastTerminalReason(record)
	if reason == "" {
		reason = "This broadcast is finished. Start a new broadcast to send again."
	}
	return broadcastErrorState(record.BroadcastID, record.Status, reason)
}

func broadcastRecordUnavailable(broadcastID string) map[string]any {
	return broadcastErrorState(broadcastID, "", "This broadcast record is not available. Start a new broadcast.")
}

func broadcastChangedInAnotherSession(broadcastID string, record *broadcastRecord) map[string]any {
	if record != nil && isTerminalBroadcastStatus(record.Status) {
		return broadcastTerminalState(*record)
	}
	status := ""
	if record != nil {
		status = record.Status
	}
	return broadcastErrorState(broadcastID, status, "This broadcast changed in another session. Reload and try again.")
}

func broadcastTransientError(err error) bool {
	me, ok := clients.IsMessageError(err)
	if !ok {
		return false
	}
	switch me.Code {
	case "invalid_request", "capability_scope", "recipient_limit", "audience_limit", "invalid_state",
		"idempotency_conflict", "idempotency_expired", "no_recipients", "not_found", "thread_participant_limit":
		return false
	}
	if me.Source == "auth" {
		return true
	}
	if me.Status == 0 || me.Status == http.StatusTooManyRequests || me.Status >= 500 {
		return true
	}
	switch me.Code {
	case "rate_limited", "fanout_backlog_full", "timeout", "unavailable", "invalid_response", "auth_unavailable":
		return true
	}
	return false
}

func broadcastNotFoundError(err error) bool {
	me, ok := clients.IsMessageError(err)
	return ok && (me.Code == "not_found" || me.Status == http.StatusNotFound)
}

func broadcastInvalidStateError(err error) bool {
	me, ok := clients.IsMessageError(err)
	return ok && me.Code == "invalid_state"
}

func (s *Server) readBroadcastRecordsSafe(ctx context.Context, nowSeconds int64) ([]broadcastRecord, map[string]any) {
	records, err := s.readBroadcastRecords(ctx, nowSeconds)
	if err != nil {
		return nil, broadcastErrorState("", "", broadcastStorageErrorMessage(err))
	}
	return records, nil
}

func (s *Server) currentBroadcastRecord(ctx context.Context, nowSeconds int64, broadcastID string) *broadcastRecord {
	records, err := s.readBroadcastRecords(ctx, nowSeconds)
	if err != nil {
		return nil
	}
	return findBroadcastRecord(records, broadcastID)
}

type audienceFetchOutcome struct {
	Kind     string
	Audience clients.AudienceMetadata
	Err      error
}

func (scope broadcastScope) fetchAudience(ctx context.Context, audienceID string) audienceFetchOutcome {
	audience, err := scope.s.Message.GetAudience(ctx, scope.token, scope.maxRecipients, audienceID)
	if err == nil {
		return audienceFetchOutcome{Kind: "found", Audience: audience}
	}
	if broadcastNotFoundError(err) {
		return audienceFetchOutcome{Kind: "not_found"}
	}
	return audienceFetchOutcome{Kind: "failed", Err: err}
}

type audienceDeleteOutcome struct {
	Kind     string
	Audience clients.AudienceMetadata
	Err      error
}

func (scope broadcastScope) deleteAudience(ctx context.Context, audienceID string) audienceDeleteOutcome {
	if _, err := scope.s.Message.DeleteAudience(ctx, scope.token, scope.maxRecipients, audienceID); err == nil {
		return audienceDeleteOutcome{Kind: "deleted"}
	} else if broadcastNotFoundError(err) {
		return audienceDeleteOutcome{Kind: "not_found"}
	} else if !broadcastInvalidStateError(err) {
		return audienceDeleteOutcome{Kind: "failed", Err: err}
	} else {
		fetched := scope.fetchAudience(ctx, audienceID)
		if fetched.Kind == "found" && fetched.Audience.State == "sent" {
			return audienceDeleteOutcome{Kind: "sent", Audience: fetched.Audience}
		}
		if fetched.Kind == "not_found" {
			return audienceDeleteOutcome{Kind: "not_found"}
		}
		if fetched.Kind == "failed" {
			return audienceDeleteOutcome{Kind: "failed", Err: fetched.Err}
		}
		return audienceDeleteOutcome{Kind: "failed", Err: err}
	}
}

func (s *Server) reconcileBroadcastSent(ctx context.Context, broadcastID string, audience clients.AudienceMetadata, nowSeconds int64, expectedOwner string) *broadcastRecord {
	var messageID *string
	if audience.MessageID != nil {
		value := *audience.MessageID
		messageID = &value
	}
	guard := broadcastUpdateGuard{}
	if expectedOwner != "" {
		guard.HasOwner = true
		guard.ExpectedOwner = expectedOwner
	}
	outcome, err := s.updateBroadcastRecordOutcome(ctx, broadcastID, broadcastRecordPatch{
		SetStatus: true, Status: broadcastStatusSent,
		SetAudienceID: true, AudienceID: nil,
		SetLastError: true, LastError: nil,
		SetMessageID: true, MessageID: messageID,
	}, nowSeconds, guard)
	if err != nil || !outcome.OK {
		return nil
	}
	return outcome.Record
}

type terminalCleanupOutcome struct {
	Kind   string
	Record *broadcastRecord
	Err    error
}

func (scope broadcastScope) cleanupTerminalRecord(ctx context.Context, record broadcastRecord, nowSeconds int64) terminalCleanupOutcome {
	if record.ExcludeAuthSub != scope.actorSub {
		return terminalCleanupOutcome{
			Kind: "retained", Record: &record, Err: errors.New("broadcast record is owned by another admin"),
		}
	}
	if record.AudienceID == nil {
		current := scope.s.currentBroadcastRecord(ctx, nowSeconds, record.BroadcastID)
		return terminalCleanupOutcome{Kind: "cleared", Record: current}
	}
	outcome := scope.deleteAudience(ctx, *record.AudienceID)
	switch outcome.Kind {
	case "deleted", "not_found":
		updated, err := scope.s.updateBroadcastRecordOutcome(ctx, record.BroadcastID, broadcastRecordPatch{
			SetAudienceID: true, AudienceID: nil,
		}, nowSeconds, broadcastUpdateGuard{
			HasOwner: true, ExpectedOwner: scope.actorSub,
			HasRevision: true, ExpectedRevision: record.Revision,
			AllowedStatuses: []string{record.Status},
		})
		if err != nil {
			return terminalCleanupOutcome{Kind: "retained", Record: &record, Err: err}
		}
		if !updated.OK {
			nextRecord := updated.Record
			if nextRecord == nil {
				nextRecord = &record
			}
			return terminalCleanupOutcome{
				Kind: "retained", Record: nextRecord,
				Err: errors.New("broadcast record changed in another session"),
			}
		}
		return terminalCleanupOutcome{Kind: "cleared", Record: updated.Record}
	case "sent":
		reconciled := scope.s.reconcileBroadcastSent(ctx, record.BroadcastID, outcome.Audience, nowSeconds, scope.actorSub)
		return terminalCleanupOutcome{Kind: "sent", Record: reconciled}
	default:
		return terminalCleanupOutcome{Kind: "retained", Record: &record, Err: outcome.Err}
	}
}

func (scope broadcastScope) sweepTerminalAudiences(ctx context.Context, nowSeconds int64) (int, int, error) {
	records, err := scope.s.readBroadcastRecords(ctx, nowSeconds)
	if err != nil {
		return 0, 0, err
	}
	cleared, reconciled := 0, 0
	for _, record := range records {
		if record.ExcludeAuthSub != scope.actorSub || !isTerminalNonSentBroadcastStatus(record.Status) || record.AudienceID == nil {
			continue
		}
		outcome := scope.cleanupTerminalRecord(ctx, record, nowSeconds)
		switch outcome.Kind {
		case "retained":
			if outcome.Err == nil {
				return cleared, reconciled, errors.New("broadcast cleanup failed")
			}
			return cleared, reconciled, outcome.Err
		case "sent":
			reconciled++
		default:
			cleared++
		}
	}
	return cleared, reconciled, nil
}

func (scope broadcastScope) ensureAudienceForRecord(ctx context.Context, record broadcastRecord, nowSeconds int64) (broadcastRecord, string, map[string]any) {
	if record.AudienceID != nil {
		return record, *record.AudienceID, nil
	}
	clientKey := "broadcast:" + record.BroadcastID
	created, err := scope.s.Message.CreateAudience(ctx, scope.token, scope.maxRecipients, clients.AudienceCreateInput{ClientKey: &clientKey})
	if err != nil {
		if broadcastTransientError(err) {
			return record, "", broadcastErrorState(record.BroadcastID, record.Status, "The broadcast audience could not be staged right now. Try again shortly.")
		}
		return record, "", scope.stopScanningRecord(ctx, record, "The broadcast audience could not be created.", nowSeconds, false, "")
	}
	audienceID := created.Audience.ID
	outcome, updateErr := scope.s.updateBroadcastRecordOutcome(ctx, record.BroadcastID, broadcastRecordPatch{
		SetAudienceID: true, AudienceID: &audienceID,
	}, nowSeconds, broadcastUpdateGuard{
		HasOwner: true, ExpectedOwner: scope.actorSub,
		HasRevision: true, ExpectedRevision: record.Revision,
		AllowedStatuses: []string{broadcastStatusScanning},
	})
	if updateErr != nil || !outcome.OK {
		current := scope.s.currentBroadcastRecord(ctx, nowSeconds, record.BroadcastID)
		return record, "", broadcastChangedInAnotherSession(record.BroadcastID, current)
	}
	return *outcome.Record, audienceID, nil
}

func (scope broadcastScope) stopScanningRecord(ctx context.Context, record broadcastRecord, reason string, nowSeconds int64, clearAudienceID bool, baseMessage string) map[string]any {
	safeReason := truncateBroadcastError(reason)
	patch := broadcastRecordPatch{
		SetStatus: true, Status: broadcastStatusStopped,
		SetLastError: true, LastError: &safeReason,
	}
	if clearAudienceID {
		patch.SetAudienceID = true
		patch.AudienceID = nil
	}
	outcome, err := scope.s.updateBroadcastRecordOutcome(ctx, record.BroadcastID, patch, nowSeconds, broadcastUpdateGuard{
		HasOwner: true, ExpectedOwner: scope.actorSub,
		HasRevision: true, ExpectedRevision: record.Revision,
		AllowedStatuses: []string{broadcastStatusScanning},
	})
	if err != nil || !outcome.OK {
		if err == nil && outcome.Reason == "not_found" {
			return broadcastRecordUnavailable(record.BroadcastID)
		}
		current := scope.s.currentBroadcastRecord(ctx, nowSeconds, record.BroadcastID)
		return broadcastChangedInAnotherSession(record.BroadcastID, current)
	}
	updated := *outcome.Record
	message := baseMessage
	if message == "" {
		message = safeReason + " Start a new broadcast to send again."
	}
	if updated.AudienceID == nil || clearAudienceID {
		return broadcastErrorState(record.BroadcastID, broadcastStatusStopped, message)
	}
	cleanup := scope.cleanupTerminalRecord(ctx, updated, nowSeconds)
	if cleanup.Kind == "sent" {
		if cleanup.Record == nil {
			_ = scope.s.reconcileBroadcastSent(ctx, record.BroadcastID, clients.AudienceMetadata{
				ID: "", Kind: "explicit", State: "sent", CreatedAt: nowSeconds,
			}, nowSeconds, scope.actorSub)
		}
		return broadcastErrorState(record.BroadcastID, broadcastStatusSent, "This broadcast was sent concurrently and cannot be stopped.")
	}
	if cleanup.Kind == "retained" {
		return broadcastErrorState(record.BroadcastID, broadcastStatusStopped, message+" Pending audience cleanup will retry before the next broadcast.")
	}
	return broadcastErrorState(record.BroadcastID, broadcastStatusStopped, message)
}

func (scope broadcastScope) finishNoRecipients(ctx context.Context, record broadcastRecord, nowSeconds int64) map[string]any {
	outcome, err := scope.s.updateBroadcastRecordOutcome(ctx, record.BroadcastID, broadcastRecordPatch{
		SetStatus: true, Status: broadcastStatusNoRecipients,
	}, nowSeconds, broadcastUpdateGuard{
		HasOwner: true, ExpectedOwner: scope.actorSub,
		HasRevision: true, ExpectedRevision: record.Revision,
		AllowedStatuses: []string{broadcastStatusScanning},
	})
	if err != nil || !outcome.OK {
		current := scope.s.currentBroadcastRecord(ctx, nowSeconds, record.BroadcastID)
		return broadcastChangedInAnotherSession(record.BroadcastID, current)
	}
	updated := *outcome.Record
	cleanup := scope.cleanupTerminalRecord(ctx, updated, nowSeconds)
	if cleanup.Kind == "sent" {
		reconciled := cleanup.Record
		if reconciled == nil {
			return broadcastErrorState(record.BroadcastID, broadcastStatusSent, "This broadcast was sent concurrently; reload to view its status.")
		}
		progress := map[string]any{
			"advanced": true, "entryCount": reconciled.EntryCount, "eligibleCount": reconciled.EligibleCount,
		}
		return broadcastSuccessState(record.BroadcastID, broadcastStatusSent, false, "Broadcast was sent concurrently; see outbox.", progress, "")
	}
	if cleanup.Kind == "retained" {
		return broadcastErrorState(record.BroadcastID, broadcastStatusNoRecipients,
			"No eligible recipients were found, but audience cleanup could not be completed. Start a new broadcast later to retry cleanup.")
	}
	progress := map[string]any{
		"advanced": true, "entryCount": updated.EntryCount, "eligibleCount": updated.EligibleCount,
	}
	return broadcastSuccessState(record.BroadcastID, broadcastStatusNoRecipients, false,
		"No eligible recipients were found; no message was sent.", progress, "")
}

func broadcastAcceptedSentState(record broadcastRecord, targetCount int) map[string]any {
	progress := map[string]any{
		"advanced": true, "entryCount": record.EntryCount, "eligibleCount": record.EligibleCount,
	}
	return broadcastSuccessState(record.BroadcastID, broadcastStatusSent, false,
		"Broadcast sent to "+strconv.Itoa(targetCount)+" recipient(s).", progress, "")
}

func (scope broadcastScope) reconcileSentAudience(ctx context.Context, record broadcastRecord, audience clients.AudienceMetadata, nowSeconds int64) map[string]any {
	updated := scope.s.reconcileBroadcastSent(ctx, record.BroadcastID, audience, nowSeconds, scope.actorSub)
	finalRecord := updated
	if finalRecord == nil {
		finalRecord = scope.s.currentBroadcastRecord(ctx, nowSeconds, record.BroadcastID)
	}
	if finalRecord == nil {
		return broadcastRecordUnavailable(record.BroadcastID)
	}
	if finalRecord.Status != broadcastStatusSent {
		if isTerminalBroadcastStatus(finalRecord.Status) {
			return broadcastTerminalState(*finalRecord)
		}
		return broadcastChangedInAnotherSession(record.BroadcastID, finalRecord)
	}
	if finalRecord.MessageID == nil {
		return broadcastSuccessState(record.BroadcastID, broadcastStatusSent, false,
			"This broadcast was already sent; its message is no longer available.", nil, "")
	}
	targetCount := finalRecord.EntryCount
	if audience.TargetCount != nil {
		targetCount = int64(*audience.TargetCount)
	}
	progress := map[string]any{
		"advanced": true, "entryCount": finalRecord.EntryCount, "eligibleCount": finalRecord.EligibleCount,
	}
	return broadcastSuccessState(record.BroadcastID, broadcastStatusSent, false,
		"Broadcast already sent to "+strconv.FormatInt(targetCount, 10)+" recipient(s).", progress, "")
}

func (s *Server) composeBroadcastEnvelopeInput(broadcastID, subject, body, senderName string) (clients.MessageEnvelopeInput, error) {
	payload, err := messages.ValidatePayload(map[string]any{"kind": "demo_note", "subject": subject, "body": body})
	if err != nil {
		return clients.MessageEnvelopeInput{}, err
	}
	envelope, err := messages.EncryptPlaintextEnvelope(payload)
	if err != nil {
		return clients.MessageEnvelopeInput{}, err
	}
	moderationText := messages.ModerationTextForPayload(payload)
	input := clients.MessageEnvelopeInput{
		IdempotencyKey: "broadcast:" + broadcastID, ContentProtection: "plaintext",
		ContentEnvelope: envelope, ModerationText: &moderationText,
	}
	if sanitized, ok := messages.SanitizeSenderDisplayName(senderName); ok {
		input.SenderDisplayName = &sanitized
	}
	return input, nil
}

func (scope broadcastScope) sendRecordedBroadcast(ctx context.Context, record broadcastRecord, audienceID string, targetCount int, senderName string, nowSeconds int64) map[string]any {
	input, err := scope.s.composeBroadcastEnvelopeInput(record.BroadcastID, record.Subject, record.Body, senderName)
	if err != nil {
		return scope.stopScanningRecord(ctx, record, "The broadcast message could not be prepared.", nowSeconds, false, "")
	}
	result, sendErr := scope.s.Message.SendAudienceMessage(ctx, scope.token, scope.maxRecipients, audienceID, input)
	if sendErr != nil {
		if broadcastTransientError(sendErr) {
			return broadcastErrorState(record.BroadcastID, record.Status, "The broadcast message send failed transiently. It remains resumable.")
		}
		fetched := scope.fetchAudience(ctx, audienceID)
		if fetched.Kind == "found" {
			if fetched.Audience.Kind == "explicit" && fetched.Audience.State == "sent" {
				return scope.reconcileSentAudience(ctx, record, fetched.Audience, nowSeconds)
			}
			if fetched.Audience.Kind == "explicit" && fetched.Audience.State == "sealed" &&
				(fetched.Audience.TargetCount == nil || *fetched.Audience.TargetCount == 0) {
				return scope.finishNoRecipients(ctx, record, nowSeconds)
			}
		}
		if fetched.Kind == "not_found" {
			return scope.stopScanningRecord(ctx, record, "The broadcast audience is no longer available.", nowSeconds, true, "")
		}
		failureText := messageErrorText(sendErr, "send")
		if strings.TrimSpace(failureText) == "" {
			failureText = "The broadcast message send failed."
		}
		return scope.stopScanningRecord(ctx, record, failureText, nowSeconds, false, "")
	}
	messageID := result.Message.ID
	sentTarget := int64(targetCount)
	if result.Fanout != nil {
		sentTarget = int64(result.Fanout.TargetCount)
	}
	outcome, updateErr := scope.s.updateBroadcastRecordOutcome(ctx, record.BroadcastID, broadcastRecordPatch{
		SetStatus: true, Status: broadcastStatusSent,
		SetAudienceID: true, AudienceID: nil,
		SetLastError: true, LastError: nil,
		SetMessageID: true, MessageID: &messageID,
	}, nowSeconds, broadcastUpdateGuard{
		HasOwner: true, ExpectedOwner: scope.actorSub,
		HasRevision: true, ExpectedRevision: record.Revision,
		AllowedStatuses: []string{broadcastStatusScanning},
	})
	if updateErr != nil || !outcome.OK {
		current := scope.s.currentBroadcastRecord(ctx, nowSeconds, record.BroadcastID)
		if current != nil && current.Status == broadcastStatusSent && current.MessageID != nil && *current.MessageID == messageID {
			return broadcastAcceptedSentState(*current, int(sentTarget))
		}
		return broadcastChangedInAnotherSession(record.BroadcastID, current)
	}
	return broadcastAcceptedSentState(*outcome.Record, int(sentTarget))
}

func broadcastPageLimit(maxGroupBatchRecipients int) int {
	value := maxGroupBatchRecipients
	if value < 1 {
		value = 1
	}
	if value > 200 {
		value = 200
	}
	return value
}

func splitAudienceBatches(subs []string, maxBatchRecipients int) [][]string {
	size := maxBatchRecipients
	if size < 1 {
		size = 1
	}
	if size > 10000 {
		size = 10000
	}
	batches := [][]string{}
	for index := 0; index < len(subs); index += size {
		end := index + size
		if end > len(subs) {
			end = len(subs)
		}
		batches = append(batches, subs[index:end])
	}
	return batches
}

func isInvalidAuthCursorError(err error) bool {
	se, ok := clients.IsServiceError(err)
	if !ok || se.Status != http.StatusBadRequest {
		return false
	}
	code := strings.TrimSpace(se.Code)
	if code == "" {
		code = strings.TrimSpace(se.Message)
	}
	return code == "invalid_cursor"
}

func (scope broadcastScope) scanWindow(ctx context.Context, record broadcastRecord, limits messages.RuntimeLimits, nowSeconds int64, senderName string) map[string]any {
	pageLimit := broadcastPageLimit(limits.MaxGroupBatchRecipients)
	cursor := record.AuthCursor
	pagesScanned := 0
	complete := false
	invalidCursorResets := 0
	eligibleSubs := []string{}
	seenSubs := map[string]bool{}
	for pagesScanned < broadcastMaxWindowPages {
		params := make(map[string][]string)
		params["limit"] = []string{strconv.Itoa(pageLimit)}
		if cursor != nil {
			params["cursor"] = []string{*cursor}
		}
		page, pageErr := scope.s.Auth.ListUsersParams(ctx, params)
		if pageErr != nil {
			if isInvalidAuthCursorError(pageErr) && cursor != nil && invalidCursorResets == 0 {
				outcome, updateErr := scope.s.updateBroadcastRecordOutcome(ctx, record.BroadcastID, broadcastRecordPatch{
					SetAuthCursor: true, AuthCursor: nil,
					SetEligibleCount: true, EligibleCount: 0,
				}, nowSeconds, broadcastUpdateGuard{
					HasOwner: true, ExpectedOwner: scope.actorSub,
					HasRevision: true, ExpectedRevision: record.Revision,
					AllowedStatuses: []string{broadcastStatusScanning},
				})
				if updateErr != nil || !outcome.OK {
					current := scope.s.currentBroadcastRecord(ctx, nowSeconds, record.BroadcastID)
					return broadcastChangedInAnotherSession(record.BroadcastID, current)
				}
				record = *outcome.Record
				cursor = nil
				invalidCursorResets++
				continue
			}
			return broadcastErrorState(record.BroadcastID, record.Status, "The broadcast could not scan users right now. Try again shortly.")
		}
		pagesScanned++
		for _, item := range page.Items {
			if item.Sub == record.ExcludeAuthSub {
				continue
			}
			if !isMessageEligibleUser(item, nowSeconds) {
				continue
			}
			if seenSubs[item.Sub] {
				continue
			}
			seenSubs[item.Sub] = true
			eligibleSubs = append(eligibleSubs, item.Sub)
		}
		if page.NextCursor == nil {
			complete = true
			cursor = nil
			break
		}
		cursor = page.NextCursor
	}
	latestEntryCount := record.EntryCount
	addedCount := 0
	batches := splitAudienceBatches(eligibleSubs, limits.MaxGroupBatchRecipients)
	for _, batch := range batches {
		entries, addErr := scope.s.Message.AddAudienceEntries(ctx, scope.token, scope.maxRecipients, *record.AudienceID, batch)
		if addErr != nil {
			if broadcastTransientError(addErr) {
				return broadcastErrorState(record.BroadcastID, record.Status, "The broadcast could not stage recipients right now. Try again shortly.")
			}
			return scope.stopScanningRecord(ctx, record, "The broadcast could not stage recipients.", nowSeconds, false, "")
		}
		latestEntryCount = int64(entries.EntryCount)
		addedCount += entries.Added
	}
	patch := broadcastRecordPatch{
		SetAuthCursor: true, AuthCursor: cursor,
		SetEligibleCount: true, EligibleCount: record.EligibleCount + int64(len(eligibleSubs)),
		SetEntryCount: true, EntryCount: latestEntryCount,
	}
	outcome, updateErr := scope.s.updateBroadcastRecordOutcome(ctx, record.BroadcastID, patch, nowSeconds, broadcastUpdateGuard{
		HasOwner: true, ExpectedOwner: scope.actorSub,
		HasRevision: true, ExpectedRevision: record.Revision,
		AllowedStatuses: []string{broadcastStatusScanning},
	})
	if updateErr != nil || !outcome.OK {
		current := scope.s.currentBroadcastRecord(ctx, nowSeconds, record.BroadcastID)
		return broadcastChangedInAnotherSession(record.BroadcastID, current)
	}
	record = *outcome.Record
	progress := map[string]any{
		"advanced":      pagesScanned > 0 || addedCount > 0 || len(eligibleSubs) > 0,
		"entryCount":    latestEntryCount,
		"eligibleCount": record.EligibleCount,
	}
	if !complete {
		return broadcastSuccessState(record.BroadcastID, broadcastStatusScanning, true,
			"Scanned "+strconv.Itoa(pagesScanned)+" auth page(s); staged "+strconv.FormatInt(latestEntryCount, 10)+" recipient(s).",
			progress, "")
	}
	sealed, sealErr := scope.s.Message.SealAudience(ctx, scope.token, scope.maxRecipients, *record.AudienceID)
	if sealErr != nil {
		if broadcastTransientError(sealErr) {
			return broadcastErrorState(record.BroadcastID, broadcastStatusScanning, "The broadcast audience could not be sealed right now. Try again shortly.")
		}
		return scope.stopScanningRecord(ctx, record, "The broadcast audience could not be sealed.", nowSeconds, false, "")
	}
	if sealed.Kind != "explicit" {
		return scope.stopScanningRecord(ctx, record, "The broadcast audience metadata was invalid.", nowSeconds, false, "")
	}
	if sealed.State == "sent" {
		return scope.reconcileSentAudience(ctx, record, sealed, nowSeconds)
	}
	if sealed.State != "sealed" {
		return scope.stopScanningRecord(ctx, record, "The broadcast audience could not be sealed.", nowSeconds, false, "")
	}
	if sealed.EntryCount != nil && int64(*sealed.EntryCount) != record.EntryCount {
		syncOutcome, syncErr := scope.s.updateBroadcastRecordOutcome(ctx, record.BroadcastID, broadcastRecordPatch{
			SetEntryCount: true, EntryCount: int64(*sealed.EntryCount),
		}, nowSeconds, broadcastUpdateGuard{
			HasOwner: true, ExpectedOwner: scope.actorSub,
			HasRevision: true, ExpectedRevision: record.Revision,
			AllowedStatuses: []string{broadcastStatusScanning},
		})
		if syncErr != nil || !syncOutcome.OK {
			current := scope.s.currentBroadcastRecord(ctx, nowSeconds, record.BroadcastID)
			return broadcastChangedInAnotherSession(record.BroadcastID, current)
		}
		record = *syncOutcome.Record
	}
	targetCount := 0
	if sealed.TargetCount != nil {
		targetCount = *sealed.TargetCount
	}
	if targetCount == 0 {
		return scope.finishNoRecipients(ctx, record, nowSeconds)
	}
	return scope.sendRecordedBroadcast(ctx, record, *record.AudienceID, targetCount, senderName, nowSeconds)
}

func broadcastSenderName(user *AppUser) string {
	if user == nil {
		return ""
	}
	if strings.TrimSpace(user.Name) != "" {
		return user.Name
	}
	return user.Username
}

func (s *Server) broadcastLimitsState(ctx context.Context) (messages.RuntimeLimits, map[string]any) {
	limits, err := s.messageLimits(ctx)
	if err != nil {
		var limitErr *messages.RuntimeLimitError
		if errors.As(err, &limitErr) {
			return messages.RuntimeLimits{}, broadcastErrorState("", "", "The message service limits are unavailable right now. Try again shortly.")
		}
		return messages.RuntimeLimits{}, broadcastErrorState("", "", messageErrorText(err, "admin"))
	}
	return limits, nil
}

func broadcastRecordResponse(record broadcastRecord, viewerSub string) map[string]any {
	out := map[string]any{
		"broadcastId": record.BroadcastID, "status": record.Status, "revision": record.Revision,
		"subject": record.Subject, "body": record.Body,
		"excludeAuthSub": record.ExcludeAuthSub,
		"owned":          record.ExcludeAuthSub == viewerSub,
		"eligibleCount":  record.EligibleCount, "entryCount": record.EntryCount,
		"createdAt": record.CreatedAt, "updatedAt": record.UpdatedAt,
	}
	if record.AuthCursor != nil {
		out["authCursor"] = *record.AuthCursor
	}
	if record.AudienceID != nil {
		out["audienceId"] = *record.AudienceID
	}
	if record.MessageID != nil {
		out["messageId"] = *record.MessageID
	}
	if record.LastError != nil {
		out["lastError"] = *record.LastError
	}
	return out
}

func (s *Server) handleAdminBroadcastGet(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	nowSeconds := time.Now().Unix()
	records, readErr := s.readBroadcastRecords(ctx, nowSeconds)
	payload := map[string]any{
		"configured": messageConfigured(s),
		"viewerSub":  admin.Sub,
		"records":    []map[string]any{},
		"current":    nil,
	}
	if readErr != nil {
		payload["storageError"] = "Broadcast storage is unavailable or invalid. Check stored broadcast records before continuing."
	} else {
		recordViews := make([]map[string]any, 0, len(records))
		for _, record := range records {
			recordViews = append(recordViews, broadcastRecordResponse(record, admin.Sub))
		}
		payload["records"] = recordViews
		if raw, present := singleQueryValue(r, "broadcast"); present && messages.IsBroadcastID(raw) {
			if current := findBroadcastRecord(records, raw); current != nil {
				payload["current"] = broadcastRecordResponse(*current, admin.Sub)
			}
		}
	}
	WriteSuccess(w, http.StatusOK, payload)
}

func (s *Server) handleAdminBroadcastStart(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	token := SessionTokenFrom(r)
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	broadcastID, idOK := mapString(body, "broadcastId")
	rawSubject, subjectPresent := body["subject"]
	rawBody, bodyPresent := body["body"]
	if !idOK || !messages.IsBroadcastID(broadcastID) || !subjectPresent || !bodyPresent {
		WriteSuccess(w, http.StatusOK, broadcastErrorState("", "", "Enter a subject and message to start a broadcast."))
		return
	}
	subject, messageBody, contentErr := broadcastContentValidator(rawSubject, rawBody)
	if contentErr != "" {
		WriteSuccess(w, http.StatusOK, broadcastErrorState("", "", contentErr))
		return
	}
	ctx := r.Context()
	limits, limitState := s.broadcastLimitsState(ctx)
	if limitState != nil {
		WriteSuccess(w, http.StatusOK, limitState)
		return
	}
	scope := broadcastScope{s: s, token: token, actorSub: admin.Sub, maxRecipients: messages.GroupSendBudget(limits)}
	nowSeconds := time.Now().Unix()
	if _, _, sweepErr := scope.sweepTerminalAudiences(ctx, nowSeconds); sweepErr != nil {
		var storageErr *broadcastStorageError
		if errors.As(sweepErr, &storageErr) {
			WriteSuccess(w, http.StatusOK, broadcastErrorState(broadcastID, "", broadcastStorageErrorMessage(sweepErr)))
			return
		}
		failure := messageErrorText(sweepErr, "send")
		WriteSuccess(w, http.StatusOK, broadcastErrorState(broadcastID, "", failure+" Try again shortly."))
		return
	}
	started, startErr := s.startOrResumeBroadcastRecord(ctx, broadcastID, admin.Sub, subject, messageBody, nowSeconds)
	if startErr != nil {
		WriteSuccess(w, http.StatusOK, broadcastErrorState(broadcastID, "", broadcastStorageErrorMessage(startErr)))
		return
	}
	switch started.Kind {
	case "terminal":
		WriteSuccess(w, http.StatusOK, broadcastTerminalState(started.Record))
		return
	case "content_mismatch":
		WriteSuccess(w, http.StatusOK, broadcastErrorState(broadcastID, started.Record.Status,
			"This broadcast id was already used with different content. Change the content or start a new broadcast."))
		return
	case "owner_conflict":
		WriteSuccess(w, http.StatusOK, broadcastErrorState(broadcastID, started.Record.Status,
			"This broadcast id belongs to another admin. Start a new broadcast."))
		return
	}
	_, _, failureState := scope.ensureAudienceForRecord(ctx, started.Record, nowSeconds)
	if failureState != nil {
		WriteSuccess(w, http.StatusOK, failureState)
		return
	}
	WriteSuccess(w, http.StatusOK, broadcastSuccessState(broadcastID, started.Record.Status, true, "",
		nil, "/admin/messages/broadcast?broadcast="+broadcastID))
}

func (s *Server) handleAdminBroadcastAdvance(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	token := SessionTokenFrom(r)
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	broadcastID, idOK := mapString(body, "broadcastId")
	if !idOK || !messages.IsBroadcastID(broadcastID) {
		WriteSuccess(w, http.StatusOK, broadcastErrorState("", "", "Start a new broadcast to continue."))
		return
	}
	ctx := r.Context()
	nowSeconds := time.Now().Unix()
	records, readFailure := s.readBroadcastRecordsSafe(ctx, nowSeconds)
	if readFailure != nil {
		WriteSuccess(w, http.StatusOK, readFailure)
		return
	}
	record := findBroadcastRecord(records, broadcastID)
	if record == nil {
		WriteSuccess(w, http.StatusOK, broadcastRecordUnavailable(broadcastID))
		return
	}
	if record.ExcludeAuthSub != admin.Sub {
		WriteSuccess(w, http.StatusOK, broadcastErrorState(broadcastID, record.Status,
			"Only the admin who started this broadcast can continue it. This view is read-only."))
		return
	}
	if isTerminalBroadcastStatus(record.Status) {
		WriteSuccess(w, http.StatusOK, broadcastTerminalState(*record))
		return
	}
	limits, limitState := s.broadcastLimitsState(ctx)
	if limitState != nil {
		WriteSuccess(w, http.StatusOK, limitState)
		return
	}
	scope := broadcastScope{s: s, token: token, actorSub: admin.Sub, maxRecipients: messages.GroupSendBudget(limits)}
	ensured, audienceID, ensureFailure := scope.ensureAudienceForRecord(ctx, *record, nowSeconds)
	if ensureFailure != nil {
		WriteSuccess(w, http.StatusOK, ensureFailure)
		return
	}
	record = &ensured
	fetched := scope.fetchAudience(ctx, audienceID)
	if fetched.Kind == "not_found" {
		WriteSuccess(w, http.StatusOK, scope.stopScanningRecord(ctx, *record, "The broadcast audience is no longer available.", nowSeconds, true, ""))
		return
	}
	if fetched.Kind == "failed" {
		if broadcastTransientError(fetched.Err) {
			WriteSuccess(w, http.StatusOK, broadcastErrorState(broadcastID, record.Status,
				"The broadcast audience lookup failed transiently. It remains resumable."))
			return
		}
		WriteSuccess(w, http.StatusOK, scope.stopScanningRecord(ctx, *record, "The broadcast audience metadata could not be read.", nowSeconds, false, ""))
		return
	}
	audience := fetched.Audience
	if audience.Kind != "explicit" {
		WriteSuccess(w, http.StatusOK, scope.stopScanningRecord(ctx, *record, "The broadcast audience metadata was invalid.", nowSeconds, false, ""))
		return
	}
	if audience.State == "sent" {
		WriteSuccess(w, http.StatusOK, scope.reconcileSentAudience(ctx, *record, audience, nowSeconds))
		return
	}
	if audience.EntryCount != nil && int64(*audience.EntryCount) != record.EntryCount {
		syncOutcome, syncErr := s.updateBroadcastRecordOutcome(ctx, broadcastID, broadcastRecordPatch{
			SetEntryCount: true, EntryCount: int64(*audience.EntryCount),
		}, nowSeconds, broadcastUpdateGuard{
			HasOwner: true, ExpectedOwner: admin.Sub,
			HasRevision: true, ExpectedRevision: record.Revision,
			AllowedStatuses: []string{broadcastStatusScanning},
		})
		if syncErr != nil || !syncOutcome.OK {
			current := s.currentBroadcastRecord(ctx, nowSeconds, broadcastID)
			WriteSuccess(w, http.StatusOK, broadcastChangedInAnotherSession(broadcastID, current))
			return
		}
		record = syncOutcome.Record
	}
	if audience.State == "sealed" {
		targetCount := 0
		if audience.TargetCount != nil {
			targetCount = *audience.TargetCount
		}
		if targetCount == 0 {
			WriteSuccess(w, http.StatusOK, scope.finishNoRecipients(ctx, *record, nowSeconds))
			return
		}
		WriteSuccess(w, http.StatusOK, scope.sendRecordedBroadcast(ctx, *record, audienceID, targetCount, broadcastSenderName(admin), nowSeconds))
		return
	}
	WriteSuccess(w, http.StatusOK, scope.scanWindow(ctx, *record, limits, nowSeconds, broadcastSenderName(admin)))
}

func (s *Server) handleAdminBroadcastAbandon(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	token := SessionTokenFrom(r)
	body, ok := s.mutationBody(w, r)
	if !ok {
		return
	}
	broadcastID, idOK := mapString(body, "broadcastId")
	if !idOK || !messages.IsBroadcastID(broadcastID) {
		WriteSuccess(w, http.StatusOK, broadcastErrorState("", "", "Start a new broadcast to continue."))
		return
	}
	ctx := r.Context()
	nowSeconds := time.Now().Unix()
	records, readFailure := s.readBroadcastRecordsSafe(ctx, nowSeconds)
	if readFailure != nil {
		WriteSuccess(w, http.StatusOK, readFailure)
		return
	}
	record := findBroadcastRecord(records, broadcastID)
	if record == nil {
		WriteSuccess(w, http.StatusOK, broadcastRecordUnavailable(broadcastID))
		return
	}
	if record.ExcludeAuthSub != admin.Sub {
		WriteSuccess(w, http.StatusOK, broadcastErrorState(broadcastID, record.Status,
			"Only the admin who started this broadcast can abandon it."))
		return
	}
	if isTerminalBroadcastStatus(record.Status) {
		WriteSuccess(w, http.StatusOK, broadcastTerminalState(*record))
		return
	}
	limits, limitState := s.broadcastLimitsState(ctx)
	if limitState != nil {
		WriteSuccess(w, http.StatusOK, limitState)
		return
	}
	scope := broadcastScope{s: s, token: token, actorSub: admin.Sub, maxRecipients: messages.GroupSendBudget(limits)}
	outcome, updateErr := s.updateBroadcastRecordOutcome(ctx, broadcastID, broadcastRecordPatch{
		SetStatus: true, Status: broadcastStatusAbandoned,
	}, nowSeconds, broadcastUpdateGuard{
		HasOwner: true, ExpectedOwner: admin.Sub,
		HasRevision: true, ExpectedRevision: record.Revision,
		AllowedStatuses: []string{broadcastStatusScanning},
	})
	if updateErr != nil || !outcome.OK {
		current := s.currentBroadcastRecord(ctx, nowSeconds, broadcastID)
		WriteSuccess(w, http.StatusOK, broadcastChangedInAnotherSession(broadcastID, current))
		return
	}
	updated := *outcome.Record
	if updated.AudienceID == nil {
		WriteSuccess(w, http.StatusOK, broadcastSuccessState(broadcastID, broadcastStatusAbandoned, false,
			"Broadcast abandoned. Start a new broadcast to send again.", nil, ""))
		return
	}
	cleanup := scope.cleanupTerminalRecord(ctx, updated, nowSeconds)
	if cleanup.Kind == "sent" {
		WriteSuccess(w, http.StatusOK, broadcastErrorState(broadcastID, broadcastStatusSent,
			"This broadcast was sent concurrently before it could be abandoned."))
		return
	}
	if cleanup.Kind == "retained" {
		WriteSuccess(w, http.StatusOK, broadcastSuccessState(broadcastID, broadcastStatusAbandoned, false,
			"Broadcast abandoned. Pending audience cleanup will retry before the next broadcast.", nil, ""))
		return
	}
	WriteSuccess(w, http.StatusOK, broadcastSuccessState(broadcastID, broadcastStatusAbandoned, false,
		"Broadcast abandoned. Start a new broadcast to send again.", nil, ""))
}

var _ = sort.Strings
