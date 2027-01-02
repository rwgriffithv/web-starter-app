package clients

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
)

func (m *MessageClient) ListInbox(ctx context.Context, sessionToken string, opts ListInboxOptions) (InboxList, error) {
	var out InboxList
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintBox(ctx, sessionToken, "inbox", MessageReadTimeout)
	if err != nil {
		return out, err
	}
	params := url.Values{}
	params.Set("state", opts.State)
	params.Set("limit", strconv.Itoa(opts.Limit))
	params.Set("includeContent", strconv.FormatBool(opts.IncludeContent))
	if opts.Cursor != nil {
		params.Set("cursor", *opts.Cursor)
	}
	err = m.userRequest(ctx, http.MethodGet, encodeQuery("/message/api/v1/inbox", params), nil, sessionToken, token, MessageReadTimeout, guardInboxList, &out)
	return out, err
}

func (m *MessageClient) GetInboxItem(ctx context.Context, sessionToken, id string) (InboxDetail, error) {
	var out InboxDetail
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintBox(ctx, sessionToken, "inbox", MessageReadTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodGet, "/message/api/v1/inbox/"+url.PathEscape(id), nil, sessionToken, token, MessageReadTimeout, guardInboxDetail, &out)
	return out, err
}

func (m *MessageClient) UpdateInboxState(ctx context.Context, sessionToken, id, state string) (DeliveryUpdate, error) {
	var out DeliveryUpdate
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintBox(ctx, sessionToken, "inbox", MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPatch, "/message/api/v1/inbox/"+url.PathEscape(id),
		map[string]any{"state": state}, sessionToken, token, MessageMutationTimeout, guardDeliveryUpdate, &out)
	return out, err
}

func (m *MessageClient) DeleteInboxItem(ctx context.Context, sessionToken, id string) (SuccessResult, error) {
	var out SuccessResult
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintBox(ctx, sessionToken, "inbox", MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodDelete, "/message/api/v1/inbox/"+url.PathEscape(id), nil, sessionToken, token, MessageMutationTimeout, guardSuccess, &out)
	return out, err
}

func (m *MessageClient) ListOutbox(ctx context.Context, sessionToken string, opts ListOutboxOptions) (OutboxList, error) {
	var out OutboxList
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintBox(ctx, sessionToken, "outbox", MessageReadTimeout)
	if err != nil {
		return out, err
	}
	params := url.Values{}
	params.Set("limit", strconv.Itoa(opts.Limit))
	params.Set("includeContent", strconv.FormatBool(opts.IncludeContent))
	if opts.Cursor != nil {
		params.Set("cursor", *opts.Cursor)
	}
	err = m.userRequest(ctx, http.MethodGet, encodeQuery("/message/api/v1/outbox", params), nil, sessionToken, token, MessageReadTimeout, guardOutboxList, &out)
	return out, err
}

func (m *MessageClient) GetOutboxItem(ctx context.Context, sessionToken, id string, opts OutboxDetailOptions) (OutboxDetail, error) {
	var out OutboxDetail
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintBox(ctx, sessionToken, "outbox", MessageReadTimeout)
	if err != nil {
		return out, err
	}
	params := url.Values{}
	if opts.DeliveriesLimit != nil {
		params.Set("deliveriesLimit", strconv.Itoa(*opts.DeliveriesLimit))
	}
	if opts.DeliveriesCursor != nil {
		params.Set("deliveriesCursor", *opts.DeliveriesCursor)
	}
	err = m.userRequest(ctx, http.MethodGet, encodeQuery("/message/api/v1/outbox/"+url.PathEscape(id), params),
		nil, sessionToken, token, MessageReadTimeout, guardOutboxDetail, &out)
	return out, err
}

func (m *MessageClient) RetryOutboxFanout(ctx context.Context, sessionToken, messageID string) (FanoutRetryResult, error) {
	var out FanoutRetryResult
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintBox(ctx, sessionToken, "outbox", MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/outbox/"+url.PathEscape(messageID)+"/fanout/retry",
		nil, sessionToken, token, MessageMutationTimeout, guardFanoutRetry, &out)
	return out, err
}

func (m *MessageClient) GetAddress(ctx context.Context, sessionToken string) (AddressState, error) {
	var out AddressState
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintNotifications(ctx, sessionToken, MessageReadTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodGet, "/message/api/v1/addresses", nil, sessionToken, token, MessageReadTimeout, guardAddressState, &out)
	return out, err
}

func (m *MessageClient) PutAddress(ctx context.Context, sessionToken string, input PutAddressInput) (SuccessResult, error) {
	var out SuccessResult
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintNotifications(ctx, sessionToken, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPut, "/message/api/v1/addresses",
		map[string]any{"address": input.Address, "verificationUrl": input.VerificationURL},
		sessionToken, token, MessageMutationTimeout, guardSuccess, &out)
	return out, err
}

func (m *MessageClient) ConfirmAddress(ctx context.Context, sessionToken, tokenValue string) (SuccessResult, error) {
	var out SuccessResult
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintNotifications(ctx, sessionToken, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/addresses/confirm",
		map[string]any{"token": tokenValue}, sessionToken, token, MessageMutationTimeout, guardSuccess, &out)
	return out, err
}

func (m *MessageClient) DeleteAddress(ctx context.Context, sessionToken string) (SuccessResult, error) {
	var out SuccessResult
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintNotifications(ctx, sessionToken, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodDelete, "/message/api/v1/addresses", nil, sessionToken, token, MessageMutationTimeout, guardSuccess, &out)
	return out, err
}

func (m *MessageClient) GetPreferences(ctx context.Context, sessionToken string) (PreferencesResult, error) {
	var out PreferencesResult
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintNotifications(ctx, sessionToken, MessageReadTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodGet, "/message/api/v1/preferences", nil, sessionToken, token, MessageReadTimeout, guardPreferencesResult, &out)
	return out, err
}

func (m *MessageClient) PutPreferences(ctx context.Context, sessionToken string, prefs NotificationPreferences) (PreferencesResult, error) {
	var out PreferencesResult
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	if !guardPreferences(map[string]any{
		"direct": prefs.Direct, "group": prefs.Group, "thread": prefs.Thread,
		"mutedDirect": toAnySlice(prefs.MutedDirect), "mutedGroup": toAnySlice(prefs.MutedGroup), "mutedThread": toAnySlice(prefs.MutedThread),
	}) {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	token, err := m.mintNotifications(ctx, sessionToken, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPut, "/message/api/v1/preferences", map[string]any{
		"direct": prefs.Direct, "group": prefs.Group, "thread": prefs.Thread,
		"mutedDirect": prefs.MutedDirect, "mutedGroup": prefs.MutedGroup, "mutedThread": prefs.MutedThread,
	}, sessionToken, token, MessageMutationTimeout, guardPreferencesResult, &out)
	return out, err
}

func (m *MessageClient) GetModerationStatus(ctx context.Context, sessionToken string) (ModerationStatus, error) {
	var out ModerationStatus
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintModeration(ctx, sessionToken, "status", MessageReadTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodGet, "/message/api/v1/moderation/status", nil, sessionToken, token, MessageReadTimeout, guardModerationStatus, &out)
	return out, err
}

func (m *MessageClient) AcknowledgeModerationWarning(ctx context.Context, sessionToken, warningID string) (SuccessResult, error) {
	var out SuccessResult
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	if warningID == "" {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	token, err := m.mintModeration(ctx, sessionToken, "acknowledge", MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/moderation/warnings/"+url.PathEscape(warningID)+"/acknowledge",
		nil, sessionToken, token, MessageMutationTimeout, guardSuccess, &out)
	return out, err
}
