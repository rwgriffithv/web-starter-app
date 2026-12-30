package clients

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func decodeRawJSON(t *testing.T, raw string) any {
	t.Helper()
	var value any
	if err := json.Unmarshal([]byte(raw), &value); err != nil {
		t.Fatalf("decode json %q: %v", raw, err)
	}
	return value
}

const validGcResultJSON = `"result":{"deliveriesPurged":1,"messagesPurged":2,"emailJobsPurged":3,"audiencesPurged":4,"tombstonesCreated":5,"tombstonesPurged":6,"verificationHashesCleared":7,"moderationWarningsPurged":8,"moderationEventsPurged":9}`

func TestGcRunGuardsRejectInvalidShapes(t *testing.T) {
	valid := map[string]string{
		"running":     `{"runId":"run-1","trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":null,` + validGcResultJSON + `}`,
		"completed":   `{"runId":"run-1","trigger":"periodic","state":"completed","startedAt":100,"updatedAt":120,"finishedAt":120,"errorCode":null,` + validGcResultJSON + `}`,
		"failed":      `{"runId":"run-1","trigger":"manual","state":"failed","startedAt":100,"updatedAt":120,"finishedAt":120,"errorCode":"gc_error",` + validGcResultJSON + `}`,
		"interrupted": `{"runId":"run-1","trigger":"manual","state":"interrupted","startedAt":100,"updatedAt":120,"finishedAt":120,"errorCode":"interrupted",` + validGcResultJSON + `}`,
	}
	for name, raw := range valid {
		t.Run("valid/"+name, func(t *testing.T) {
			if !guardGcRun(decodeRawJSON(t, raw)) {
				t.Fatalf("valid %s run rejected", name)
			}
		})
	}
	invalid := map[string]string{
		"missing runId":          `{"trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":null,` + validGcResultJSON + `}`,
		"empty runId":            `{"runId":"","trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":null,` + validGcResultJSON + `}`,
		"bad trigger":            `{"runId":"run-1","trigger":"manual_extra","state":"running","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":null,` + validGcResultJSON + `}`,
		"bad state":              `{"runId":"run-1","trigger":"manual","state":"queued","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":null,` + validGcResultJSON + `}`,
		"hasMore extra field":    `{"runId":"run-1","trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":null,"hasMore":false,` + validGcResultJSON + `}`,
		"missing finishedAt":     `{"runId":"run-1","trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"errorCode":null,` + validGcResultJSON + `}`,
		"missing errorCode":      `{"runId":"run-1","trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"finishedAt":null,` + validGcResultJSON + `}`,
		"missing result":         `{"runId":"run-1","trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":null}`,
		"updated before started": `{"runId":"run-1","trigger":"manual","state":"running","startedAt":100,"updatedAt":99,"finishedAt":null,"errorCode":null,` + validGcResultJSON + `}`,
		"finished before start":  `{"runId":"run-1","trigger":"manual","state":"completed","startedAt":100,"updatedAt":120,"finishedAt":99,"errorCode":null,` + validGcResultJSON + `}`,
		"negative timestamp":     `{"runId":"run-1","trigger":"manual","state":"running","startedAt":-1,"updatedAt":120,"finishedAt":null,"errorCode":null,` + validGcResultJSON + `}`,
		"running finished":       `{"runId":"run-1","trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"finishedAt":120,"errorCode":null,` + validGcResultJSON + `}`,
		"running error":          `{"runId":"run-1","trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":"gc_error",` + validGcResultJSON + `}`,
		"completed no finish":    `{"runId":"run-1","trigger":"manual","state":"completed","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":null,` + validGcResultJSON + `}`,
		"completed error":        `{"runId":"run-1","trigger":"manual","state":"completed","startedAt":100,"updatedAt":120,"finishedAt":120,"errorCode":"gc_error",` + validGcResultJSON + `}`,
		"failed no error":        `{"runId":"run-1","trigger":"manual","state":"failed","startedAt":100,"updatedAt":120,"finishedAt":120,"errorCode":null,` + validGcResultJSON + `}`,
		"failed wrong error":     `{"runId":"run-1","trigger":"manual","state":"failed","startedAt":100,"updatedAt":120,"finishedAt":120,"errorCode":"interrupted",` + validGcResultJSON + `}`,
		"interrupted wrong code": `{"runId":"run-1","trigger":"manual","state":"interrupted","startedAt":100,"updatedAt":120,"finishedAt":120,"errorCode":"gc_error",` + validGcResultJSON + `}`,
		"error string unknown":   `{"runId":"run-1","trigger":"manual","state":"failed","startedAt":100,"updatedAt":120,"finishedAt":120,"errorCode":"boom",` + validGcResultJSON + `}`,
		"negative counter":       `{"runId":"run-1","trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":null,"result":{"deliveriesPurged":-1,"messagesPurged":0,"emailJobsPurged":0,"audiencesPurged":0,"tombstonesCreated":0,"tombstonesPurged":0,"verificationHashesCleared":0,"moderationWarningsPurged":0,"moderationEventsPurged":0}}`,
		"non-integer counter":    `{"runId":"run-1","trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":null,"result":{"deliveriesPurged":1.5,"messagesPurged":0,"emailJobsPurged":0,"audiencesPurged":0,"tombstonesCreated":0,"tombstonesPurged":0,"verificationHashesCleared":0,"moderationWarningsPurged":0,"moderationEventsPurged":0}}`,
		"missing counter":        `{"runId":"run-1","trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":null,"result":{"deliveriesPurged":0,"messagesPurged":0,"emailJobsPurged":0,"audiencesPurged":0,"tombstonesCreated":0,"tombstonesPurged":0,"verificationHashesCleared":0,"moderationWarningsPurged":0}}`,
		"unknown counter":        `{"runId":"run-1","trigger":"manual","state":"running","startedAt":100,"updatedAt":120,"finishedAt":null,"errorCode":null,"result":{"deliveriesPurged":0,"messagesPurged":0,"emailJobsPurged":0,"audiencesPurged":0,"tombstonesCreated":0,"tombstonesPurged":0,"verificationHashesCleared":0,"moderationWarningsPurged":0,"moderationEventsPurged":0,"extra":0}}`,
	}
	for name, raw := range invalid {
		t.Run("invalid/"+name, func(t *testing.T) {
			if guardGcRun(decodeRawJSON(t, raw)) {
				t.Fatalf("invalid run accepted: %s", name)
			}
		})
	}
	if !guardGcStatus(decodeRawJSON(t, `{"run":null}`)) {
		t.Fatal("null status rejected")
	}
	if !guardGcStatus(decodeRawJSON(t, `{"run":`+valid["completed"]+`}`)) {
		t.Fatal("completed status rejected")
	}
	for name, raw := range map[string]string{
		"missing run":  `{}`,
		"extra field":  `{"run":null,"hasMore":false}`,
		"invalid run":  `{"run":{"runId":"x"}}`,
		"array status": `[]`,
	} {
		if guardGcStatus(decodeRawJSON(t, raw)) {
			t.Errorf("invalid status accepted: %s", name)
		}
	}
}

func TestMessageClientGcTriggerAndStatus(t *testing.T) {
	var requests []recordedRequest
	completedRun := `{"runId":"run-1","trigger":"manual","state":"completed","startedAt":100,"updatedAt":120,"finishedAt":120,"errorCode":null,` + validGcResultJSON + `}`
	mode := "post-ok"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests = append(requests, recordedRequest{
			Method: r.Method, Path: r.URL.Path, Query: r.URL.RawQuery,
			Auth: r.Header.Get("Authorization"), Cache: r.Header.Get("Cache-Control"),
		})
		if r.URL.Path != "/message/api/v1/admin/maintenance/gc" {
			jsonResponse(w, http.StatusNotFound, `{"error":"not_found"}`)
			return
		}
		if r.Method == http.MethodPost && mode == "post-ok" {
			jsonResponse(w, http.StatusAccepted, `{"run":`+completedRun+`}`)
			return
		}
		if r.Method == http.MethodPost && mode == "post-invalid" {
			jsonResponse(w, http.StatusOK, `{"result":{}}`)
			return
		}
		if r.Method == http.MethodGet && mode == "get-null" {
			jsonResponse(w, http.StatusOK, `{"run":null}`)
			return
		}
		if r.Method == http.MethodGet && mode == "get-run" {
			jsonResponse(w, http.StatusOK, `{"run":`+completedRun+`}`)
			return
		}
		if r.Method == http.MethodGet && mode == "get-invalid" {
			jsonResponse(w, http.StatusOK, `{"run":`+completedRun+`,"hasMore":false}`)
			return
		}
		jsonResponse(w, http.StatusNotFound, `{"error":"not_found"}`)
	}))
	defer server.Close()
	client := NewMessageClient(server.URL, "message-token", nil)
	ctx := context.Background()

	run, err := client.RunMessageGC(ctx)
	if err != nil || run.RunID != "run-1" || run.State != "completed" ||
		run.FinishedAt == nil || *run.FinishedAt != 120 || run.Result.ModerationEventsPurged != 9 {
		t.Fatalf("RunMessageGC = %+v, %v", run, err)
	}
	if len(requests) != 1 || requests[0].Method != http.MethodPost || requests[0].Auth != "Bearer message-token" {
		t.Fatalf("trigger requests = %+v", requests)
	}

	mode = "post-invalid"
	if _, err := client.RunMessageGC(ctx); err == nil {
		t.Fatal("old GC response accepted")
	} else if me, ok := IsMessageError(err); !ok || me.Code != "invalid_response" {
		t.Fatalf("old GC response error = %#v %v", me, err)
	}

	mode = "get-null"
	status, err := client.GetMessageGCRun(ctx)
	if err != nil || status.Run != nil {
		t.Fatalf("GetMessageGCRun null = %+v, %v", status, err)
	}
	mode = "get-run"
	status, err = client.GetMessageGCRun(ctx)
	if err != nil || status.Run == nil || status.Run.Result.DeliveriesPurged != 1 {
		t.Fatalf("GetMessageGCRun run = %+v, %v", status, err)
	}
	mode = "get-invalid"
	if _, err := client.GetMessageGCRun(ctx); err == nil {
		t.Fatal("status with extra hasMore accepted")
	} else if me, ok := IsMessageError(err); !ok || me.Code != "invalid_response" {
		t.Fatalf("invalid status error = %#v %v", me, err)
	}
	last := requests[len(requests)-1]
	if last.Method != http.MethodGet || last.Path != "/message/api/v1/admin/maintenance/gc" {
		t.Fatalf("status request = %+v", last)
	}
}

func TestAdminEmailJobsClientGuardsAndRequests(t *testing.T) {
	validRow := `{"id":"job-1","purpose":"notification","state":"failed","attempts":2,"nextAttemptAt":null,"createdAt":100,"updatedAt":120,"skipReason":null,"lastError":"smtp_failed","sentAt":null}`
	if !guardAdminEmailJob(decodeRawJSON(t, validRow)) {
		t.Fatal("valid admin email row rejected")
	}
	if !guardAdminEmailJob(decodeRawJSON(t, `{"id":"job-1","purpose":"notification","state":"pending","attempts":0,"nextAttemptAt":110,"createdAt":100,"updatedAt":120,"skipReason":"email_disabled","lastError":null,"sentAt":150}`)) {
		t.Fatal("nullable populated admin email row rejected")
	}
	invalidRows := map[string]string{
		"missing nullable key":   `{"id":"job-1","purpose":"notification","state":"failed","attempts":2,"nextAttemptAt":null,"createdAt":100,"updatedAt":120,"skipReason":null,"lastError":"x"}`,
		"authSub leak":           `{"id":"job-1","purpose":"notification","state":"failed","attempts":2,"nextAttemptAt":null,"createdAt":100,"updatedAt":120,"skipReason":null,"lastError":null,"sentAt":null,"authSub":"secret"}`,
		"deliveryId leak":        `{"id":"job-1","purpose":"notification","state":"failed","attempts":2,"nextAttemptAt":null,"createdAt":100,"updatedAt":120,"skipReason":null,"lastError":null,"sentAt":null,"deliveryId":"secret"}`,
		"unknown state":          `{"id":"job-1","purpose":"notification","state":"all","attempts":2,"nextAttemptAt":null,"createdAt":100,"updatedAt":120,"skipReason":null,"lastError":null,"sentAt":null}`,
		"negative attempts":      `{"id":"job-1","purpose":"notification","state":"failed","attempts":-1,"nextAttemptAt":null,"createdAt":100,"updatedAt":120,"skipReason":null,"lastError":null,"sentAt":null}`,
		"non-integer timestamp":  `{"id":"job-1","purpose":"notification","state":"failed","attempts":2,"nextAttemptAt":1.5,"createdAt":100,"updatedAt":120,"skipReason":null,"lastError":null,"sentAt":null}`,
		"wrong nullable type":    `{"id":"job-1","purpose":"notification","state":"failed","attempts":2,"nextAttemptAt":"later","createdAt":100,"updatedAt":120,"skipReason":null,"lastError":null,"sentAt":null}`,
		"missing purpose":        `{"id":"job-1","state":"failed","attempts":2,"nextAttemptAt":null,"createdAt":100,"updatedAt":120,"skipReason":null,"lastError":null,"sentAt":null}`,
		"unknown nullable field": `{"id":"job-1","purpose":"notification","state":"failed","attempts":2,"nextAttemptAt":null,"createdAt":100,"updatedAt":120,"skipReason":null,"lastError":null,"sentAt":null,"toAddress":"secret"}`,
	}
	for name, raw := range invalidRows {
		if guardAdminEmailJob(decodeRawJSON(t, raw)) {
			t.Errorf("invalid admin email row accepted: %s", name)
		}
	}
	if !guardAdminEmailJobsList(decodeRawJSON(t, `{"jobs":[],"nextCursor":null}`)) {
		t.Fatal("empty jobs list rejected")
	}
	if !guardAdminEmailJobsList(decodeRawJSON(t, `{"jobs":[`+validRow+`],"nextCursor":"cursor-1"}`)) {
		t.Fatal("jobs list rejected")
	}
	for name, raw := range map[string]string{
		"missing nextCursor": `{"jobs":[]}`,
		"null jobs":          `{"jobs":null,"nextCursor":null}`,
		"extra root key":     `{"jobs":[],"nextCursor":null,"hasMore":false}`,
		"numeric cursor":     `{"jobs":[],"nextCursor":1}`,
	} {
		if guardAdminEmailJobsList(decodeRawJSON(t, raw)) {
			t.Errorf("invalid jobs list accepted: %s", name)
		}
	}

	var requests []recordedRequest
	mode := "list"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests = append(requests, recordedRequest{
			Method: r.Method, Path: r.URL.Path, Query: r.URL.RawQuery,
			Auth: r.Header.Get("Authorization"),
		})
		switch {
		case mode == "list" && r.Method == http.MethodGet && r.URL.Path == "/message/api/v1/admin/email":
			jsonResponse(w, http.StatusOK, `{"jobs":[`+validRow+`],"nextCursor":null}`)
		case mode == "list-invalid" && r.Method == http.MethodGet:
			jsonResponse(w, http.StatusOK, `{"jobs":[{"id":"job-1","purpose":"notification","state":"failed","attempts":1,"nextAttemptAt":null,"createdAt":1,"updatedAt":1,"skipReason":null,"lastError":null,"sentAt":null,"authSub":"secret"}],"nextCursor":null}`)
		case mode == "retry" && r.Method == http.MethodPost && r.URL.Path == "/message/api/v1/admin/email/job-1/retry":
			jsonResponse(w, http.StatusOK, `{"success":true}`)
		case mode == "retry-invalid" && r.Method == http.MethodPost:
			jsonResponse(w, http.StatusOK, `{"success":true,"emailJob":`+validRow+`}`)
		default:
			jsonResponse(w, http.StatusNotFound, `{"error":"not_found"}`)
		}
	}))
	defer server.Close()
	client := NewMessageClient(server.URL, "message-token", nil)
	ctx := context.Background()

	cursor := "cursor-1"
	list, err := client.ListAdminEmailJobs(ctx, ListAdminEmailJobsOptions{State: "failed", Limit: 25, Cursor: &cursor})
	if err != nil || len(list.Jobs) != 1 || list.Jobs[0].ID != "job-1" || list.Jobs[0].LastError == nil ||
		*list.Jobs[0].LastError != "smtp_failed" || list.NextCursor != nil {
		t.Fatalf("ListAdminEmailJobs = %+v, %v", list, err)
	}
	last := requests[len(requests)-1]
	if last.Method != http.MethodGet || last.Query != "cursor=cursor-1&limit=25&state=failed" || last.Auth != "Bearer message-token" {
		t.Fatalf("email list request = %+v", last)
	}
	if _, err := client.ListAdminEmailJobs(ctx, ListAdminEmailJobsOptions{State: "", Limit: 0}); err != nil {
		t.Fatalf("default email list = %v", err)
	}
	if q := requests[len(requests)-1].Query; q != "limit=20&state=failed" {
		t.Fatalf("default email list query = %q", q)
	}
	if _, err := client.ListAdminEmailJobs(ctx, ListAdminEmailJobsOptions{State: "all", Limit: 1}); err != nil {
		t.Fatalf("all-state email list = %v", err)
	}
	for _, opts := range []ListAdminEmailJobsOptions{
		{State: "bogus", Limit: 20},
		{State: "failed", Limit: -1},
		{State: "failed", Limit: 101},
	} {
		if _, err := client.ListAdminEmailJobs(ctx, opts); err == nil {
			t.Fatalf("invalid email list options %+v accepted", opts)
		} else if me, ok := IsMessageError(err); !ok || me.Code != "invalid_request" {
			t.Fatalf("invalid email list options error = %#v %v", me, err)
		}
	}
	mode = "list-invalid"
	if _, err := client.ListAdminEmailJobs(ctx, ListAdminEmailJobsOptions{}); err == nil {
		t.Fatal("sensitive admin email row accepted")
	} else if me, ok := IsMessageError(err); !ok || me.Code != "invalid_response" {
		t.Fatalf("sensitive row error = %#v %v", me, err)
	}

	mode = "retry"
	retried, err := client.RetryAdminEmailJob(ctx, "job-1")
	if err != nil || !retried.Success {
		t.Fatalf("RetryAdminEmailJob = %+v, %v", retried, err)
	}
	last = requests[len(requests)-1]
	if last.Method != http.MethodPost || last.Path != "/message/api/v1/admin/email/job-1/retry" {
		t.Fatalf("retry request = %+v", last)
	}
	mode = "retry-invalid"
	if _, err := client.RetryAdminEmailJob(ctx, "job-1"); err == nil {
		t.Fatal("retry response with job payload accepted")
	} else if me, ok := IsMessageError(err); !ok || me.Code != "invalid_response" {
		t.Fatalf("retry invalid response error = %#v %v", me, err)
	}
	if _, err := client.RetryAdminEmailJob(ctx, "bad job id"); err == nil {
		t.Fatal("invalid retry job id accepted")
	} else if me, ok := IsMessageError(err); !ok || me.Code != "invalid_request" {
		t.Fatalf("invalid retry job id error = %#v %v", me, err)
	}
}

func TestStatsGuardRequiresExactFifteenCounters(t *testing.T) {
	valid := `{"uptimeSeconds":1,"counters":{"requests":1,"rateLimited":2,"httpServerErrors":3,"emailSent":4,"emailRetried":5,"emailFailed":6,"emailSkipped":7,"emailReclaimed":8,"fanoutBatches":9,"fanoutCompleted":10,"fanoutFailed":11,"gcStarted":12,"gcCompleted":13,"gcFailed":14,"gcInterrupted":15},"storage":{"messages":1,"deliveries":2},"emailJobs":{"pending":3}}`
	if !guardStats(decodeRawJSON(t, valid)) {
		t.Fatal("exact stats payload rejected")
	}
	invalid := map[string]string{
		"missing counter": `{"uptimeSeconds":1,"counters":{"requests":1,"rateLimited":2,"httpServerErrors":3,"emailSent":4,"emailRetried":5,"emailFailed":6,"emailSkipped":7,"emailReclaimed":8,"fanoutBatches":9,"fanoutCompleted":10,"fanoutFailed":11,"gcStarted":12,"gcCompleted":13,"gcFailed":14},"storage":{"messages":1,"deliveries":2},"emailJobs":{"pending":3}}`,
		"unknown counter": `{"uptimeSeconds":1,"counters":{"requests":1,"rateLimited":2,"httpServerErrors":3,"emailSent":4,"emailRetried":5,"emailFailed":6,"emailSkipped":7,"emailReclaimed":8,"fanoutBatches":9,"fanoutCompleted":10,"fanoutFailed":11,"gcStarted":12,"gcCompleted":13,"gcFailed":14,"gcInterrupted":15,"extra":0},"storage":{"messages":1,"deliveries":2},"emailJobs":{"pending":3}}`,
		"non-integer":     `{"uptimeSeconds":1,"counters":{"requests":1.5,"rateLimited":2,"httpServerErrors":3,"emailSent":4,"emailRetried":5,"emailFailed":6,"emailSkipped":7,"emailReclaimed":8,"fanoutBatches":9,"fanoutCompleted":10,"fanoutFailed":11,"gcStarted":12,"gcCompleted":13,"gcFailed":14,"gcInterrupted":15},"storage":{"messages":1,"deliveries":2},"emailJobs":{"pending":3}}`,
		"string counter":  `{"uptimeSeconds":1,"counters":{"requests":"1","rateLimited":2,"httpServerErrors":3,"emailSent":4,"emailRetried":5,"emailFailed":6,"emailSkipped":7,"emailReclaimed":8,"fanoutBatches":9,"fanoutCompleted":10,"fanoutFailed":11,"gcStarted":12,"gcCompleted":13,"gcFailed":14,"gcInterrupted":15},"storage":{"messages":1,"deliveries":2},"emailJobs":{"pending":3}}`,
		"negative":        `{"uptimeSeconds":1,"counters":{"requests":-1,"rateLimited":2,"httpServerErrors":3,"emailSent":4,"emailRetried":5,"emailFailed":6,"emailSkipped":7,"emailReclaimed":8,"fanoutBatches":9,"fanoutCompleted":10,"fanoutFailed":11,"gcStarted":12,"gcCompleted":13,"gcFailed":14,"gcInterrupted":15},"storage":{"messages":1,"deliveries":2},"emailJobs":{"pending":3}}`,
	}
	for name, raw := range invalid {
		if guardStats(decodeRawJSON(t, raw)) {
			t.Errorf("invalid stats accepted: %s", name)
		}
	}
	var decoded MessageStats
	if err := json.Unmarshal([]byte(valid), &decoded); err != nil {
		t.Fatalf("decode stats type: %v", err)
	}
	if decoded.Counters.HTTPServerErrors != 3 || decoded.Counters.GcInterrupted != 15 || !strings.HasPrefix(valid, `{"uptimeSeconds"`) {
		t.Fatalf("decoded stats counters = %+v", decoded.Counters)
	}
}
