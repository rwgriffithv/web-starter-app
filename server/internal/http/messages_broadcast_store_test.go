package http

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
)

func testBroadcastID(index int) string {
	return fmt.Sprintf("00000000-0000-4000-8000-%012d", index)
}

func validBroadcastRecordMap(index int, status string, updatedAt int64) map[string]any {
	return map[string]any{
		"broadcastId": testBroadcastID(index), "status": status, "revision": 1,
		"subject": fmt.Sprintf("Subject %d", index), "body": fmt.Sprintf("Body %d", index),
		"excludeAuthSub": "admin-sub", "eligibleCount": 1, "entryCount": 1,
		"createdAt": updatedAt, "updatedAt": updatedAt,
	}
}

func TestParseStoredBroadcastValidationAndPruning(t *testing.T) {
	ctx := context.Background()
	valid := validBroadcastRecordMap(1, broadcastStatusScanning, 1000)
	valid["authCursor"] = "cursor-1"
	valid["audienceId"] = "aud-1"
	valid["messageId"] = "msg-1"
	valid["lastError"] = "temporary"
	raw, _ := json.Marshal([]any{valid})
	records, err := parseStoredBroadcastRaw(string(raw), 1000, false)
	if err != nil || len(records) != 1 || records[0].AuthCursor == nil || *records[0].AuthCursor != "cursor-1" {
		t.Fatalf("valid record = %+v, %v", records, err)
	}

	if records, err := parseStoredBroadcastRaw("[]", 1000, true); err != nil || len(records) != 0 {
		t.Fatalf("empty storage = %+v, %v", records, err)
	}

	invalidRaw := []struct {
		name string
		raw  string
	}{
		{"malformed JSON", "not json"},
		{"not array", `{}`},
		{"oversized raw budget", strings.Repeat(" ", broadcastMaxBytes+1)},
		{"too many records", mustBroadcastArray(t, 51)},
	}
	for _, tc := range invalidRaw {
		if _, err := parseStoredBroadcastRaw(tc.raw, 1000, true); err == nil {
			t.Errorf("%s was accepted", tc.name)
		}
	}

	mutations := []struct {
		name   string
		mutate func(map[string]any)
	}{
		{"unknown field", func(m map[string]any) { m["extra"] = true }},
		{"bad broadcast id", func(m map[string]any) { m["broadcastId"] = "bad-id" }},
		{"bad status", func(m map[string]any) { m["status"] = "paused" }},
		{"bad revision", func(m map[string]any) { m["revision"] = 0 }},
		{"missing subject", func(m map[string]any) { m["subject"] = "" }},
		{"bad auth cursor", func(m map[string]any) { m["authCursor"] = "has space" }},
		{"bad exclude subject", func(m map[string]any) { m["excludeAuthSub"] = "bad value" }},
		{"negative count", func(m map[string]any) { m["eligibleCount"] = -1 }},
		{"long last error", func(m map[string]any) { m["lastError"] = strings.Repeat("x", broadcastLastErrorMaxChars+1) }},
		{"fractional timestamp", func(m map[string]any) { m["createdAt"] = 1.5 }},
	}
	for _, tc := range mutations {
		m := validBroadcastRecordMap(1, broadcastStatusScanning, 1000)
		tc.mutate(m)
		rawMutation, _ := json.Marshal([]any{m})
		if _, err := parseStoredBroadcastRaw(string(rawMutation), 1000, false); err == nil {
			t.Errorf("%s was accepted", tc.name)
		}
	}

	duplicateRaw, _ := json.Marshal([]any{valid, valid})
	if _, err := parseStoredBroadcastRaw(string(duplicateRaw), 1000, false); err == nil ||
		!strings.Contains(err.Error(), "duplicate broadcast id") {
		t.Fatalf("duplicate raw error = %v", err)
	}

	now := int64(100 * 86400)
	cutoff := now - broadcastRetentionDays*86400
	records = []broadcastRecord{}
	for _, item := range []struct {
		index     int
		status    string
		updatedAt int64
	}{
		{1, broadcastStatusSent, cutoff - 1},
		{2, broadcastStatusStopped, cutoff},
		{3, broadcastStatusScanning, 1},
		{4, broadcastStatusAbandoned, cutoff + 10},
		{5, broadcastStatusNoRecipients, cutoff - 50},
	} {
		entry := validBroadcastRecordMap(item.index, item.status, item.updatedAt)
		rawEntry, _ := json.Marshal(entry)
		record, ok := parseBroadcastRecordValue(parseAny(t, rawEntry))
		if !ok {
			t.Fatalf("fixture record %d invalid", item.index)
		}
		records = append(records, *record)
	}
	pruned, err := pruneBroadcastRecords(records, now)
	if err != nil {
		t.Fatalf("prune = %v", err)
	}
	if len(pruned) != 3 {
		t.Fatalf("pruned records = %+v", pruned)
	}
	for _, record := range pruned {
		if record.BroadcastID == testBroadcastID(1) || record.BroadcastID == testBroadcastID(5) {
			t.Errorf("expired terminal record survived: %+v", record)
		}
	}
	if pruned[0].UpdatedAt < pruned[len(pruned)-1].UpdatedAt {
		t.Fatalf("pruned records are not newest first: %+v", pruned)
	}
	_ = ctx
}

func parseAny(t *testing.T, raw []byte) any {
	t.Helper()
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		t.Fatalf("decode %s: %v", raw, err)
	}
	return value
}

func mustBroadcastArray(t *testing.T, count int) string {
	t.Helper()
	items := make([]any, 0, count)
	for i := 1; i <= count; i++ {
		items = append(items, validBroadcastRecordMap(i, broadcastStatusSent, 1000))
	}
	raw, err := json.Marshal(items)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestPruneBroadcastRecordsCapAndBudget(t *testing.T) {
	records := make([]broadcastRecord, 0, 51)
	for i := 1; i <= 51; i++ {
		raw, _ := json.Marshal(validBroadcastRecordMap(i, broadcastStatusSent, int64(i)))
		record, ok := parseBroadcastRecordValue(parseAny(t, raw))
		if !ok {
			t.Fatalf("record %d invalid", i)
		}
		records = append(records, *record)
	}
	pruned, err := pruneBroadcastRecords(records, 1000)
	if err != nil || len(pruned) != broadcastMaxRecords {
		t.Fatalf("prune 51 terminal = %d, %v", len(pruned), err)
	}
	if findBroadcastRecord(pruned, testBroadcastID(1)) != nil {
		t.Fatal("oldest terminal record was not evicted")
	}
	if findBroadcastRecord(pruned, testBroadcastID(51)) == nil {
		t.Fatal("newest terminal record was evicted")
	}

	active := make([]broadcastRecord, 0, broadcastMaxRecords+1)
	for i := 1; i <= broadcastMaxRecords+1; i++ {
		raw, _ := json.Marshal(validBroadcastRecordMap(i, broadcastStatusScanning, int64(i)))
		record, ok := parseBroadcastRecordValue(parseAny(t, raw))
		if !ok {
			t.Fatalf("active record %d invalid", i)
		}
		active = append(active, *record)
	}
	if _, err := pruneBroadcastRecords(active, 1000); err == nil {
		t.Fatal("active records over cap were accepted")
	} else if storageErr, ok := err.(*broadcastStorageError); !ok || storageErr.Code != "cap_full" {
		t.Fatalf("active cap error = %#v %v", err, err)
	}
}

func TestBroadcastStoreTransitionsRevisionCASAndActiveCap(t *testing.T) {
	server := newHTTPTestServer(t, "", nil)
	ctx := context.Background()
	id := testBroadcastID(1)

	started, err := server.startOrResumeBroadcastRecord(ctx, id, "admin-sub", "Hello", "World", 1000)
	if err != nil || started.Kind != "created" || started.Record.Status != broadcastStatusScanning || started.Record.Revision != 1 {
		t.Fatalf("start created = %+v, %v", started, err)
	}
	resumed, err := server.startOrResumeBroadcastRecord(ctx, id, "admin-sub", "Hello", "World", 1001)
	if err != nil || resumed.Kind != "resumed" || resumed.Record.Revision != 1 {
		t.Fatalf("resume = %+v, %v", resumed, err)
	}
	if other, err := server.startOrResumeBroadcastRecord(ctx, id, "other-admin", "Hello", "World", 1002); err != nil || other.Kind != "owner_conflict" {
		t.Fatalf("owner conflict = %+v, %v", other, err)
	}
	if mismatch, err := server.startOrResumeBroadcastRecord(ctx, id, "admin-sub", "Different", "World", 1003); err != nil || mismatch.Kind != "content_mismatch" {
		t.Fatalf("content mismatch = %+v, %v", mismatch, err)
	}

	cursor := "cursor-a"
	outcome, err := server.updateBroadcastRecordOutcome(ctx, id, broadcastRecordPatch{
		SetAuthCursor: true, AuthCursor: &cursor, SetEligibleCount: true, EligibleCount: 5,
	}, 2000, broadcastUpdateGuard{
		HasOwner: true, ExpectedOwner: "admin-sub", HasRevision: true, ExpectedRevision: 1,
		AllowedStatuses: []string{broadcastStatusScanning},
	})
	if err != nil || !outcome.OK || outcome.Record == nil || outcome.Record.Revision != 2 || outcome.Record.EligibleCount != 5 {
		t.Fatalf("revision update = %+v, %v", outcome, err)
	}

	stale, err := server.updateBroadcastRecordOutcome(ctx, id, broadcastRecordPatch{SetEligibleCount: true, EligibleCount: 9}, 2001, broadcastUpdateGuard{
		HasRevision: true, ExpectedRevision: 1,
	})
	if err != nil || stale.OK || stale.Reason != "revision_mismatch" {
		t.Fatalf("stale update = %+v, %v", stale, err)
	}
	wrongOwner, err := server.updateBroadcastRecordOutcome(ctx, id, broadcastRecordPatch{SetEligibleCount: true, EligibleCount: 9}, 2002, broadcastUpdateGuard{
		HasOwner: true, ExpectedOwner: "other-admin",
	})
	if err != nil || wrongOwner.OK || wrongOwner.Reason != "owner_mismatch" {
		t.Fatalf("owner guard = %+v, %v", wrongOwner, err)
	}
	wrongStatus, err := server.updateBroadcastRecordOutcome(ctx, id, broadcastRecordPatch{SetEligibleCount: true, EligibleCount: 9}, 2003, broadcastUpdateGuard{
		AllowedStatuses: []string{broadcastStatusSent},
	})
	if err != nil || wrongStatus.OK || wrongStatus.Reason != "status_mismatch" {
		t.Fatalf("status guard = %+v, %v", wrongStatus, err)
	}
	missing, err := server.updateBroadcastRecordOutcome(ctx, testBroadcastID(999), broadcastRecordPatch{}, 2004, broadcastUpdateGuard{})
	if err != nil || missing.OK || missing.Reason != "not_found" {
		t.Fatalf("missing update = %+v, %v", missing, err)
	}

	// Mark terminal, then verify downgrade is rejected.
	sent, err := server.updateBroadcastRecordOutcome(ctx, id, broadcastRecordPatch{SetStatus: true, Status: broadcastStatusSent}, 2005, broadcastUpdateGuard{
		HasRevision: true, ExpectedRevision: 2,
	})
	if err != nil || !sent.OK || sent.Record.Revision != 3 || sent.Record.Status != broadcastStatusSent {
		t.Fatalf("mark sent = %+v, %v", sent, err)
	}
	downgrade, err := server.updateBroadcastRecordOutcome(ctx, id, broadcastRecordPatch{SetStatus: true, Status: broadcastStatusStopped}, 2006, broadcastUpdateGuard{
		HasRevision: true, ExpectedRevision: 3,
	})
	if err != nil || downgrade.OK || downgrade.Reason != "status_mismatch" {
		t.Fatalf("downgrade = %+v, %v", downgrade, err)
	}

	// Concurrent identical CAS updates: exactly one writer wins.
	casID := testBroadcastID(2)
	if _, err := server.startOrResumeBroadcastRecord(ctx, casID, "admin-sub", "Race", "Body", 3000); err != nil {
		t.Fatal(err)
	}
	const workers = 8
	results := make(chan broadcastUpdateOutcome, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			count := int64(index + 1)
			result, updateErr := server.updateBroadcastRecordOutcome(ctx, casID, broadcastRecordPatch{
				SetEntryCount: true, EntryCount: count,
			}, 3001+int64(index), broadcastUpdateGuard{HasRevision: true, ExpectedRevision: 1})
			if updateErr != nil {
				t.Errorf("concurrent update error: %v", updateErr)
			}
			results <- result
		}(i)
	}
	wg.Wait()
	close(results)
	successes := 0
	revisionMismatches := 0
	for result := range results {
		if result.OK {
			successes++
		} else if result.Reason == "revision_mismatch" {
			revisionMismatches++
		}
	}
	if successes != 1 || revisionMismatches != workers-1 {
		t.Fatalf("concurrent CAS successes=%d mismatches=%d", successes, revisionMismatches)
	}

	// The active broadcast cap is enforced inside the storage transaction.
	stored := make([]broadcastRecord, 0, broadcastMaxActive)
	for i := 0; i < broadcastMaxActive; i++ {
		raw, _ := json.Marshal(validBroadcastRecordMap(100+i, broadcastStatusScanning, 4000))
		record, ok := parseBroadcastRecordValue(parseAny(t, raw))
		if !ok {
			t.Fatalf("active fixture %d invalid", i)
		}
		stored = append(stored, *record)
	}
	serialized, err := serializeBroadcastRecords(stored)
	if err != nil {
		t.Fatal(err)
	}
	if err := server.Store.SetSiteConfig(ctx, broadcastConfigKey, serialized); err != nil {
		t.Fatal(err)
	}
	_, err = server.startOrResumeBroadcastRecord(ctx, testBroadcastID(9999), "admin-sub", "Over", "Limit", 5000)
	if err == nil {
		t.Fatal("51st active broadcast was accepted")
	} else if storageErr, ok := err.(*broadcastStorageError); !ok || storageErr.Code != "active_cap" {
		t.Fatalf("active cap error = %#v %v", err, err)
	}
}
