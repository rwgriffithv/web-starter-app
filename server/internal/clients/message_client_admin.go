package clients

import (
	"context"
	"net/http"
	"net/url"
	"strconv"

	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

func (m *MessageClient) ListFanoutJobs(ctx context.Context, opts ListFanoutJobsOptions) (FanoutJobsList, error) {
	var out FanoutJobsList
	params := url.Values{}
	if opts.Limit != nil {
		params.Set("limit", strconv.Itoa(*opts.Limit))
	}
	if opts.State != nil {
		params.Set("state", *opts.State)
	}
	if opts.Cursor != nil {
		params.Set("cursor", *opts.Cursor)
	}
	data, err := m.adminRequest(ctx, http.MethodGet, encodeQuery("/message/api/v1/admin/fanout", params), nil, MessageReadTimeout, guardFanoutJobsList)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardFanoutJobsList, &out)
}

func (m *MessageClient) GetMessageStats(ctx context.Context) (MessageStats, error) {
	var out MessageStats
	data, err := m.adminRequest(ctx, http.MethodGet, "/message/api/v1/admin/stats", nil, MessageReadTimeout, guardStats)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardStats, &out)
}

func (m *MessageClient) GetMessageSettings(ctx context.Context) (MessageSettings, error) {
	var out MessageSettings
	data, err := m.adminRequest(ctx, http.MethodGet, "/message/api/v1/admin/settings", nil, MessageReadTimeout, guardSettings)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardSettings, &out)
}

func (m *MessageClient) UpdateMessageSettings(ctx context.Context, patch map[string]int) (MessageSettingsUpdate, error) {
	var out MessageSettingsUpdate
	data, err := m.adminRequest(ctx, http.MethodPatch, "/message/api/v1/admin/settings", patch, MessageMutationTimeout, guardSettingsUpdate)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardSettingsUpdate, &out)
}

func (m *MessageClient) RunMessageGC(ctx context.Context) (GcRun, error) {
	var wrapper struct {
		Run GcRun `json:"run"`
	}
	data, err := m.adminRequest(ctx, http.MethodPost, "/message/api/v1/admin/maintenance/gc", nil, MessageGCTimeout, guardGcRunEnvelope)
	if err != nil {
		if me, ok := IsMessageError(err); ok && me.Source == "message" && (me.TimedOut || (me.Status == 0 && me.Code == "unavailable")) {
			return GcRun{}, &MessageError{Source: "message", Status: 0, Code: "gc_partial", TimedOut: me.TimedOut}
		}
		return GcRun{}, err
	}
	if err := decodeGuarded(data, guardGcRunEnvelope, &wrapper); err != nil {
		return GcRun{}, err
	}
	return wrapper.Run, nil
}

func (m *MessageClient) GetMessageGCRun(ctx context.Context) (GcRunStatus, error) {
	var out GcRunStatus
	data, err := m.adminRequest(ctx, http.MethodGet, "/message/api/v1/admin/maintenance/gc", nil, MessageGCTimeout, guardGcStatus)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardGcStatus, &out)
}

func isAdminEmailFilterState(value string) bool {
	switch value {
	case "failed", "skipped", "pending", "sending", "sent", "all":
		return true
	default:
		return false
	}
}

func (m *MessageClient) ListAdminEmailJobs(ctx context.Context, opts ListAdminEmailJobsOptions) (AdminEmailJobsList, error) {
	var out AdminEmailJobsList
	state := opts.State
	if state == "" {
		state = "failed"
	}
	if !isAdminEmailFilterState(state) {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	limit := opts.Limit
	if limit == 0 {
		limit = 20
	}
	if limit < 1 || limit > 100 {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	params := url.Values{}
	params.Set("state", state)
	params.Set("limit", strconv.Itoa(limit))
	if opts.Cursor != nil {
		params.Set("cursor", *opts.Cursor)
	}
	data, err := m.adminRequest(ctx, http.MethodGet, encodeQuery("/message/api/v1/admin/email", params),
		nil, MessageReadTimeout, guardAdminEmailJobsList)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardAdminEmailJobsList, &out)
}

func (m *MessageClient) RetryAdminEmailJob(ctx context.Context, id string) (SuccessResult, error) {
	var out SuccessResult
	if !messages.IsVisibleRef(id) {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	data, err := m.adminRequest(ctx, http.MethodPost,
		"/message/api/v1/admin/email/"+url.PathEscape(id)+"/retry",
		nil, MessageMutationTimeout, guardStrictSuccess)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardStrictSuccess, &out)
}

func (m *MessageClient) GetModerationLexicon(ctx context.Context) (ModerationLexicon, error) {
	var out ModerationLexicon
	data, err := m.adminRequest(ctx, http.MethodGet, "/message/api/v1/admin/moderation/lexicon", nil, MessageReadTimeout, guardModerationLexicon)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardModerationLexicon, &out)
}

func (m *MessageClient) ReplaceModerationLexicon(ctx context.Context, input ReplaceModerationLexiconInput) (ModerationLexicon, error) {
	var out ModerationLexicon
	if input.ExpectedRevision < 1 || len(input.Terms) > 5000 {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	body := map[string]any{"expectedRevision": input.ExpectedRevision, "terms": input.Terms}
	if input.ActorAuthSub != nil {
		if len(*input.ActorAuthSub) == 0 || len(*input.ActorAuthSub) > 128 {
			return out, &MessageError{Source: "message", Code: "invalid_request"}
		}
		body["actorAuthSub"] = *input.ActorAuthSub
	}
	data, err := m.adminRequest(ctx, http.MethodPut, "/message/api/v1/admin/moderation/lexicon", body, MessageMutationTimeout, guardModerationLexicon)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardModerationLexicon, &out)
}

func (m *MessageClient) GetModerationUser(ctx context.Context, authSub string) (ModerationUserDetail, error) {
	var out ModerationUserDetail
	if authSub == "" || len(authSub) > 128 {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	data, err := m.adminRequest(ctx, http.MethodGet, "/message/api/v1/admin/moderation/users/"+url.PathEscape(authSub), nil, MessageReadTimeout, guardModerationUserDetail)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardModerationUserDetail, &out)
}

func (m *MessageClient) GetModerationSummaries(ctx context.Context, authSubs []string) (ModerationSummaries, error) {
	var out ModerationSummaries
	if len(authSubs) > 100 {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	for _, s := range authSubs {
		if s == "" || len(s) > 128 {
			return out, &MessageError{Source: "message", Code: "invalid_request"}
		}
	}
	data, err := m.adminRequest(ctx, http.MethodPost, "/message/api/v1/admin/moderation/users/summaries",
		map[string]any{"authSubs": authSubs}, MessageReadTimeout, guardModerationSummaries)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardModerationSummaries, &out)
}

func (m *MessageClient) GetModerationDirectory(ctx context.Context, query ModerationDirectoryQuery) (ModerationDirectoryPage, error) {
	var out ModerationDirectoryPage
	body := map[string]any{}
	if query.AuthSubs != nil {
		if len(query.AuthSubs) > 100 {
			return out, &MessageError{Source: "message", Code: "invalid_request"}
		}
		seen := map[string]bool{}
		for _, s := range query.AuthSubs {
			if s == "" || len(s) > 128 || seen[s] {
				return out, &MessageError{Source: "message", Code: "invalid_request"}
			}
			seen[s] = true
		}
		body["authSubs"] = query.AuthSubs
	}
	if query.Limit != nil {
		if *query.Limit < 1 || *query.Limit > 100 {
			return out, &MessageError{Source: "message", Code: "invalid_request"}
		}
		body["limit"] = *query.Limit
	}
	if query.Offset != nil {
		if *query.Offset < 0 || *query.Offset > 1_000_000 {
			return out, &MessageError{Source: "message", Code: "invalid_request"}
		}
		body["offset"] = *query.Offset
	}
	if query.BanStatus != "" {
		if query.BanStatus != "any" && query.BanStatus != "active" && query.BanStatus != "none" {
			return out, &MessageError{Source: "message", Code: "invalid_request"}
		}
		body["banStatus"] = query.BanStatus
	}
	if query.WarningStatus != "" {
		if query.WarningStatus != "any" && query.WarningStatus != "active" && query.WarningStatus != "none" {
			return out, &MessageError{Source: "message", Code: "invalid_request"}
		}
		body["warningStatus"] = query.WarningStatus
	}
	if query.MinWarnings != nil {
		if *query.MinWarnings < 0 || *query.MinWarnings > 1_000_000 {
			return out, &MessageError{Source: "message", Code: "invalid_request"}
		}
		body["minWarnings"] = *query.MinWarnings
	}
	if query.Sort != "" {
		switch query.Sort {
		case "last_warning", "total_warnings", "unacknowledged_warnings", "last_ban", "ban_expiry":
		default:
			return out, &MessageError{Source: "message", Code: "invalid_request"}
		}
		body["sort"] = query.Sort
	}
	if query.Direction != "" {
		if query.Direction != "asc" && query.Direction != "desc" {
			return out, &MessageError{Source: "message", Code: "invalid_request"}
		}
		body["direction"] = query.Direction
	}
	data, err := m.adminRequest(ctx, http.MethodPost, "/message/api/v1/admin/moderation/directory", body, MessageReadTimeout, guardModerationDirectoryPage)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardModerationDirectoryPage, &out)
}

func (m *MessageClient) CreateModerationWarning(ctx context.Context, authSub, reason string, actorAuthSub *string) (ModerationWarningResult, error) {
	var out ModerationWarningResult
	if authSub == "" || len(authSub) > 128 {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	body := map[string]any{"reason": reason}
	if actorAuthSub != nil {
		body["actorAuthSub"] = *actorAuthSub
	}
	data, err := m.adminRequest(ctx, http.MethodPost, "/message/api/v1/admin/moderation/users/"+url.PathEscape(authSub)+"/warnings",
		body, MessageMutationTimeout, guardModerationWarningResult)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardModerationWarningResult, &out)
}

func (m *MessageClient) RevokeModerationWarning(ctx context.Context, authSub, warningID string, actorAuthSub *string) (ModerationWarningResult, error) {
	var out ModerationWarningResult
	if authSub == "" || len(authSub) > 128 || warningID == "" || len(warningID) > 128 {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	body := map[string]any{}
	if actorAuthSub != nil {
		body["actorAuthSub"] = *actorAuthSub
	}
	data, err := m.adminRequest(ctx, http.MethodPost,
		"/message/api/v1/admin/moderation/users/"+url.PathEscape(authSub)+"/warnings/"+url.PathEscape(warningID)+"/revoke",
		body, MessageMutationTimeout, guardModerationWarningResult)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardModerationWarningResult, &out)
}

func (m *MessageClient) BanUserFromMessaging(ctx context.Context, authSub string, durationSeconds int64, reason *string, actorAuthSub *string) (ModerationBanResult, error) {
	var out ModerationBanResult
	if authSub == "" || len(authSub) > 128 || durationSeconds < 1 || durationSeconds > 315_360_000 {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	body := map[string]any{"durationSeconds": durationSeconds}
	if reason != nil {
		body["reason"] = *reason
	}
	if actorAuthSub != nil {
		body["actorAuthSub"] = *actorAuthSub
	}
	data, err := m.adminRequest(ctx, http.MethodPost, "/message/api/v1/admin/moderation/users/"+url.PathEscape(authSub)+"/ban",
		body, MessageMutationTimeout, guardModerationBanResult)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardModerationBanResult, &out)
}

func (m *MessageClient) UnbanUserFromMessaging(ctx context.Context, authSub string, actorAuthSub *string) (SuccessResult, error) {
	var out SuccessResult
	if authSub == "" || len(authSub) > 128 {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	body := map[string]any{}
	if actorAuthSub != nil {
		body["actorAuthSub"] = *actorAuthSub
	}
	data, err := m.adminRequest(ctx, http.MethodPost, "/message/api/v1/admin/moderation/users/"+url.PathEscape(authSub)+"/unban",
		body, MessageMutationTimeout, guardSuccess)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardSuccess, &out)
}

func (m *MessageClient) ListModerationEvents(ctx context.Context, limit *int, cursor *string) (ModerationEventsList, error) {
	var out ModerationEventsList
	if limit != nil && (*limit < 1 || *limit > 100) {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	params := url.Values{}
	if limit != nil {
		params.Set("limit", strconv.Itoa(*limit))
	}
	if cursor != nil {
		params.Set("cursor", *cursor)
	}
	data, err := m.adminRequest(ctx, http.MethodGet, encodeQuery("/message/api/v1/admin/moderation/events", params),
		nil, MessageReadTimeout, guardModerationEventsList)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardModerationEventsList, &out)
}
