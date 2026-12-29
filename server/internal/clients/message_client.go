package clients

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

func (m *MessageClient) mintRequiredAuth() error {
	if m.Auth == nil {
		return &MessageError{Source: "config", Code: "not_configured"}
	}
	return nil
}

func (m *MessageClient) mintBox(ctx context.Context, sessionToken, box string, timeout time.Duration) (string, error) {
	if box != "inbox" && box != "outbox" {
		return "", &MessageError{Source: "message", Code: "invalid_request"}
	}
	if err := m.mintRequiredAuth(); err != nil {
		return "", err
	}
	capRes, err := m.Auth.MintCapability(ctx, sessionToken, MessagePurposeBox, map[string]any{"box": box}, 0, timeout)
	if err != nil {
		return "", normalizeAuthError(err, "mint")
	}
	return capRes.Token, nil
}

func (m *MessageClient) mintGroupRead(ctx context.Context, sessionToken, scope string, timeout time.Duration) (string, error) {
	if scope != "member" && scope != "all" {
		return "", &MessageError{Source: "message", Code: "invalid_request"}
	}
	if err := m.mintRequiredAuth(); err != nil {
		return "", err
	}
	capRes, err := m.Auth.MintCapability(ctx, sessionToken, MessagePurposeBox,
		map[string]any{"box": "none", "group_scope": scope}, 0, timeout)
	if err != nil {
		return "", normalizeAuthError(err, "mint")
	}
	return capRes.Token, nil
}

func (m *MessageClient) mintSend(ctx context.Context, sessionToken string, maxRecipients int, timeout time.Duration) (string, error) {
	if maxRecipients < 1 || maxRecipients > 1_000_000 {
		return "", &MessageError{Source: "message", Code: "invalid_request"}
	}
	if err := m.mintRequiredAuth(); err != nil {
		return "", err
	}
	capRes, err := m.Auth.MintCapability(ctx, sessionToken, MessagePurposeSend,
		map[string]any{"max_recipients": maxRecipients}, 0, timeout)
	if err != nil {
		return "", normalizeAuthError(err, "mint")
	}
	return capRes.Token, nil
}

func (m *MessageClient) mintGroupManage(ctx context.Context, sessionToken, scope string, maxMembers int, timeout time.Duration) (string, error) {
	if scope != "owned" || maxMembers < 1 || maxMembers > 1_000_000 {
		return "", &MessageError{Source: "message", Code: "invalid_request"}
	}
	if err := m.mintRequiredAuth(); err != nil {
		return "", err
	}
	capRes, err := m.Auth.MintCapability(ctx, sessionToken, MessagePurposeGroupManage,
		map[string]any{"scope": scope, "max_members": maxMembers}, 0, timeout)
	if err != nil {
		return "", normalizeAuthError(err, "mint")
	}
	return capRes.Token, nil
}

func (m *MessageClient) mintNotifications(ctx context.Context, sessionToken string, timeout time.Duration) (string, error) {
	if err := m.mintRequiredAuth(); err != nil {
		return "", err
	}
	capRes, err := m.Auth.MintCapability(ctx, sessionToken, MessagePurposeNotifications,
		map[string]any{"action": "manage"}, 0, timeout)
	if err != nil {
		return "", normalizeAuthError(err, "mint")
	}
	return capRes.Token, nil
}

func (m *MessageClient) mintModeration(ctx context.Context, sessionToken, action string, timeout time.Duration) (string, error) {
	if err := m.mintRequiredAuth(); err != nil {
		return "", err
	}
	capRes, err := m.Auth.MintCapability(ctx, sessionToken, MessagePurposeModeration,
		map[string]any{"action": action}, 0, timeout)
	if err != nil {
		return "", normalizeAuthError(err, "mint")
	}
	return capRes.Token, nil
}

func (m *MessageClient) userRequest(ctx context.Context, method, path string, body any, sessionToken, token string, timeout time.Duration, guard func(any) bool, dst any) error {
	if m.ServiceURL == "" {
		return &MessageError{Source: "config", Code: "not_configured"}
	}
	if sessionToken == "" {
		return &MessageError{Source: "auth", Code: "session_invalid"}
	}
	if m.Auth == nil {
		return &MessageError{Source: "config", Code: "not_configured"}
	}
	data, err := m.messageRequest(ctx, method, path, body, "capability", token, timeout, guard)
	if err != nil {
		return err
	}
	if dst != nil {
		if err := json.Unmarshal(data, dst); err != nil {
			return &MessageError{Source: "message", Status: 0, Code: "invalid_response"}
		}
	}
	return nil
}

func encodeQuery(path string, params url.Values) string {
	if len(params) == 0 {
		return path
	}
	return path + "?" + params.Encode()
}

func validateEnvelopeInput(contentProtection, idempotencyKey, contentEnvelope string, notificationPath *string, moderationText *string) error {
	if !messages.IsContentProtection(contentProtection) || idempotencyKey == "" {
		return &MessageError{Source: "message", Code: "invalid_request"}
	}
	if notificationPath != nil {
		if _, err := messages.ValidateNotificationPath(*notificationPath); err != nil {
			return &MessageError{Source: "message", Code: "invalid_content_envelope"}
		}
	}
	if !messages.IsValidEnvelopeForProtection(contentEnvelope, contentProtection) {
		return &MessageError{Source: "message", Code: "invalid_content_envelope"}
	}
	if contentProtection == "e2ee" {
		if moderationText != nil {
			return &MessageError{Source: "message", Code: "invalid_request"}
		}
	} else if moderationText == nil || !messages.IsModerationText(*moderationText) {
		return &MessageError{Source: "message", Code: "invalid_request"}
	}
	return nil
}

func envelopeBody(input MessageEnvelopeInput, extra map[string]any) (map[string]any, error) {
	if err := validateEnvelopeInput(input.ContentProtection, input.IdempotencyKey, input.ContentEnvelope, input.NotificationPath, input.ModerationText); err != nil {
		return nil, err
	}
	body := map[string]any{}
	for k, v := range extra {
		body[k] = v
	}
	body["idempotencyKey"] = input.IdempotencyKey
	body["contentProtection"] = input.ContentProtection
	body["contentEnvelope"] = input.ContentEnvelope
	if input.ContentProtection != "e2ee" {
		body["moderationText"] = *input.ModerationText
	}
	if input.NotificationPath != nil {
		body["notificationPath"] = *input.NotificationPath
	}
	if input.SenderDisplayName != nil {
		if sanitized, ok := messages.SanitizeSenderDisplayName(*input.SenderDisplayName); ok {
			body["senderDisplayName"] = sanitized
		}
	}
	return body, nil
}

type ListInboxOptions struct {
	State          string
	Limit          int
	Cursor         *string
	IncludeContent bool
}

func (m *MessageClient) ListInbox(ctx context.Context, sessionToken string, opts ListInboxOptions) (InboxList, error) {
	var out InboxList
	if m.ServiceURL == "" {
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
	if m.ServiceURL == "" {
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
	if m.ServiceURL == "" {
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
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintBox(ctx, sessionToken, "inbox", MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodDelete, "/message/api/v1/inbox/"+url.PathEscape(id), nil, sessionToken, token, MessageMutationTimeout, guardSuccess, &out)
	return out, err
}

type ListOutboxOptions struct {
	Limit          int
	Cursor         *string
	IncludeContent bool
}

func (m *MessageClient) ListOutbox(ctx context.Context, sessionToken string, opts ListOutboxOptions) (OutboxList, error) {
	var out OutboxList
	if m.ServiceURL == "" {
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

type OutboxDetailOptions struct {
	DeliveriesLimit  *int
	DeliveriesCursor *string
}

func (m *MessageClient) GetOutboxItem(ctx context.Context, sessionToken, id string, opts OutboxDetailOptions) (OutboxDetail, error) {
	var out OutboxDetail
	if m.ServiceURL == "" {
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
	if m.ServiceURL == "" {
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
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintNotifications(ctx, sessionToken, MessageReadTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodGet, "/message/api/v1/addresses", nil, sessionToken, token, MessageReadTimeout, guardAddressState, &out)
	return out, err
}

type PutAddressInput struct {
	Address         string
	VerificationURL string
}

func (m *MessageClient) PutAddress(ctx context.Context, sessionToken string, input PutAddressInput) (SuccessResult, error) {
	var out SuccessResult
	if m.ServiceURL == "" {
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
	if m.ServiceURL == "" {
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
	if m.ServiceURL == "" {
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
	if m.ServiceURL == "" {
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
	if m.ServiceURL == "" {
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

func toAnySlice(values []string) []any {
	out := make([]any, len(values))
	for i, v := range values {
		out[i] = v
	}
	return out
}

func (m *MessageClient) GetModerationStatus(ctx context.Context, sessionToken string) (ModerationStatus, error) {
	var out ModerationStatus
	if m.ServiceURL == "" {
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
	if m.ServiceURL == "" {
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

type GroupListOptions struct {
	Scope          string
	Limit          int
	Cursor         *string
	IncludeDeleted *bool
}

func (m *MessageClient) ListGroups(ctx context.Context, sessionToken string, opts GroupListOptions) (GroupList, error) {
	var out GroupList
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupRead(ctx, sessionToken, opts.Scope, MessageReadTimeout)
	if err != nil {
		return out, err
	}
	params := url.Values{}
	params.Set("limit", strconv.Itoa(opts.Limit))
	if opts.Cursor != nil {
		params.Set("cursor", *opts.Cursor)
	}
	if opts.IncludeDeleted != nil {
		params.Set("includeDeleted", strconv.FormatBool(*opts.IncludeDeleted))
	}
	err = m.userRequest(ctx, http.MethodGet, encodeQuery("/message/api/v1/groups", params), nil, sessionToken, token, MessageReadTimeout, guardGroupList, &out)
	return out, err
}

func (m *MessageClient) GetGroup(ctx context.Context, sessionToken, scope, id string) (GroupResult, error) {
	var out GroupResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupRead(ctx, sessionToken, scope, MessageReadTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodGet, "/message/api/v1/groups/"+url.PathEscape(id), nil, sessionToken, token, MessageReadTimeout, guardGroupResult, &out)
	return out, err
}

type GroupManageGrant struct {
	Scope      string
	MaxMembers int
}

func (m *MessageClient) CreateGroup(ctx context.Context, sessionToken string, grant GroupManageGrant, input GroupCreateInput) (CreateGroupResult, error) {
	var out CreateGroupResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupManage(ctx, sessionToken, grant.Scope, grant.MaxMembers, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/groups", input, sessionToken, token, MessageMutationTimeout, guardCreateGroupResult, &out)
	return out, err
}

func (m *MessageClient) CreateDirectGroup(ctx context.Context, sessionToken string, maxRecipients int, input DirectGroupCreateInput) (CreateGroupResult, error) {
	var out CreateGroupResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	if len(input.Recipients) == 0 {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	token, err := m.mintSend(ctx, sessionToken, maxRecipients, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/direct-groups", input, sessionToken, token, MessageMutationTimeout, guardCreateGroupResult, &out)
	return out, err
}

func (m *MessageClient) PatchGroup(ctx context.Context, sessionToken string, grant GroupManageGrant, id string, input GroupPatchInput) (GroupResult, error) {
	var out GroupResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupManage(ctx, sessionToken, grant.Scope, grant.MaxMembers, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPatch, "/message/api/v1/groups/"+url.PathEscape(id), input, sessionToken, token, MessageMutationTimeout, guardGroupResult, &out)
	return out, err
}

func (m *MessageClient) DeleteGroup(ctx context.Context, sessionToken string, grant GroupManageGrant, id string) (GroupResult, error) {
	var out GroupResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupManage(ctx, sessionToken, grant.Scope, grant.MaxMembers, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodDelete, "/message/api/v1/groups/"+url.PathEscape(id), nil, sessionToken, token, MessageMutationTimeout, guardGroupResult, &out)
	return out, err
}

type GroupMemberListOptions struct {
	Limit  int
	Cursor *string
}

func (m *MessageClient) ListGroupMembers(ctx context.Context, sessionToken, scope, id string, opts GroupMemberListOptions) (GroupMembersList, error) {
	var out GroupMembersList
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupRead(ctx, sessionToken, scope, MessageReadTimeout)
	if err != nil {
		return out, err
	}
	params := url.Values{}
	params.Set("limit", strconv.Itoa(opts.Limit))
	if opts.Cursor != nil {
		params.Set("cursor", *opts.Cursor)
	}
	err = m.userRequest(ctx, http.MethodGet, encodeQuery("/message/api/v1/groups/"+url.PathEscape(id)+"/members", params),
		nil, sessionToken, token, MessageReadTimeout, guardGroupMembersList, &out)
	return out, err
}

func (m *MessageClient) BatchGroupMembers(ctx context.Context, sessionToken string, grant GroupManageGrant, id string, input MembershipBatchInput) (MembershipBatchResult, error) {
	var out MembershipBatchResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupManage(ctx, sessionToken, grant.Scope, grant.MaxMembers, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	body := map[string]any{}
	if input.Add != nil {
		body["add"] = input.Add
	}
	if input.Remove != nil {
		body["remove"] = input.Remove
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/groups/"+url.PathEscape(id)+"/members", body,
		sessionToken, token, MessageMutationTimeout, guardMembershipBatch, &out)
	return out, err
}

func (m *MessageClient) UpdateGroupMemberRole(ctx context.Context, sessionToken string, grant GroupManageGrant, id, authSub, role string) (GroupMemberResult, error) {
	var out GroupMemberResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupManage(ctx, sessionToken, grant.Scope, grant.MaxMembers, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPatch, "/message/api/v1/groups/"+url.PathEscape(id)+"/members/"+url.PathEscape(authSub),
		map[string]any{"role": role}, sessionToken, token, MessageMutationTimeout, guardGroupMemberResult, &out)
	return out, err
}

type GroupMessagesOptions struct {
	Limit          int
	Cursor         *string
	IncludeContent bool
}

func (m *MessageClient) ListGroupMessages(ctx context.Context, sessionToken, scope, id string, opts GroupMessagesOptions) (GroupMessagesList, error) {
	var out GroupMessagesList
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupRead(ctx, sessionToken, scope, MessageReadTimeout)
	if err != nil {
		return out, err
	}
	params := url.Values{}
	params.Set("limit", strconv.Itoa(opts.Limit))
	params.Set("includeContent", strconv.FormatBool(opts.IncludeContent))
	if opts.Cursor != nil {
		params.Set("cursor", *opts.Cursor)
	}
	err = m.userRequest(ctx, http.MethodGet, encodeQuery("/message/api/v1/groups/"+url.PathEscape(id)+"/messages", params),
		nil, sessionToken, token, MessageReadTimeout, guardGroupMessagesList, &out)
	return out, err
}

func (m *MessageClient) GetThread(ctx context.Context, sessionToken, scope, id string) (ThreadResult, error) {
	var out ThreadResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupRead(ctx, sessionToken, scope, MessageReadTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodGet, "/message/api/v1/threads/"+url.PathEscape(id), nil, sessionToken, token, MessageReadTimeout, guardThreadResult, &out)
	return out, err
}

func (m *MessageClient) ListThreadMessages(ctx context.Context, sessionToken, scope, id string, opts GroupMessagesOptions) (ThreadMessagesList, error) {
	var out ThreadMessagesList
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupRead(ctx, sessionToken, scope, MessageReadTimeout)
	if err != nil {
		return out, err
	}
	params := url.Values{}
	params.Set("limit", strconv.Itoa(opts.Limit))
	params.Set("includeContent", strconv.FormatBool(opts.IncludeContent))
	if opts.Cursor != nil {
		params.Set("cursor", *opts.Cursor)
	}
	err = m.userRequest(ctx, http.MethodGet, encodeQuery("/message/api/v1/threads/"+url.PathEscape(id)+"/messages", params),
		nil, sessionToken, token, MessageReadTimeout, guardThreadMessagesList, &out)
	return out, err
}

func (m *MessageClient) ListThreadParticipants(ctx context.Context, sessionToken, scope, id string, opts GroupMemberListOptions) (ThreadParticipantsList, error) {
	var out ThreadParticipantsList
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupRead(ctx, sessionToken, scope, MessageReadTimeout)
	if err != nil {
		return out, err
	}
	params := url.Values{}
	params.Set("limit", strconv.Itoa(opts.Limit))
	if opts.Cursor != nil {
		params.Set("cursor", *opts.Cursor)
	}
	err = m.userRequest(ctx, http.MethodGet, encodeQuery("/message/api/v1/threads/"+url.PathEscape(id)+"/participants", params),
		nil, sessionToken, token, MessageReadTimeout, guardThreadParticipantsList, &out)
	return out, err
}

func (m *MessageClient) SendGroupMessage(ctx context.Context, sessionToken string, maxRecipients int, groupID string, input MessageEnvelopeInput) (ConversationResult, error) {
	var out ConversationResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	body, err := envelopeBody(input, nil)
	if err != nil {
		return out, err
	}
	token, err := m.mintSend(ctx, sessionToken, maxRecipients, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/groups/"+url.PathEscape(groupID)+"/messages", body,
		sessionToken, token, MessageMutationTimeout, guardConversationResult, &out)
	return out, err
}

type CreateThreadInput struct {
	MessageEnvelopeInput
	RootMessageID    string
	Label            *string
	ReplyToMessageID *string
}

func (m *MessageClient) CreateThread(ctx context.Context, sessionToken string, maxRecipients int, input CreateThreadInput) (ConversationResult, error) {
	var out ConversationResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	if input.RootMessageID == "" {
		return out, &MessageError{Source: "message", Code: "invalid_request"}
	}
	extra := map[string]any{"rootMessageId": input.RootMessageID}
	if input.Label != nil {
		extra["label"] = *input.Label
	}
	if input.ReplyToMessageID != nil {
		extra["replyToMessageId"] = *input.ReplyToMessageID
	}
	body, err := envelopeBody(input.MessageEnvelopeInput, extra)
	if err != nil {
		return out, err
	}
	token, err := m.mintSend(ctx, sessionToken, maxRecipients, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/threads", body, sessionToken, token, MessageMutationTimeout, guardConversationResult, &out)
	return out, err
}

type SendThreadReplyInput struct {
	MessageEnvelopeInput
	ReplyToMessageID *string
	Recipients       []string
}

func (m *MessageClient) SendThreadReply(ctx context.Context, sessionToken string, maxRecipients int, threadID string, input SendThreadReplyInput) (ConversationResult, error) {
	var out ConversationResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	extra := map[string]any{}
	if input.ReplyToMessageID != nil {
		extra["replyToMessageId"] = *input.ReplyToMessageID
	}
	if input.Recipients != nil {
		extra["recipients"] = input.Recipients
	}
	body, err := envelopeBody(input.MessageEnvelopeInput, extra)
	if err != nil {
		return out, err
	}
	token, err := m.mintSend(ctx, sessionToken, maxRecipients, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/threads/"+url.PathEscape(threadID)+"/messages", body,
		sessionToken, token, MessageMutationTimeout, guardConversationResult, &out)
	return out, err
}

func (m *MessageClient) CreateAudience(ctx context.Context, sessionToken string, maxRecipients int, input AudienceCreateInput) (CreateAudienceResult, error) {
	var out CreateAudienceResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintSend(ctx, sessionToken, maxRecipients, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	var body any = map[string]any{}
	if input.ClientKey != nil {
		body = map[string]any{"clientKey": *input.ClientKey}
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/audiences", body, sessionToken, token, MessageMutationTimeout, guardCreateAudienceResult, &out)
	return out, err
}

func (m *MessageClient) GetAudience(ctx context.Context, sessionToken string, maxRecipients int, audienceID string) (AudienceMetadata, error) {
	var out AudienceMetadata
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintSend(ctx, sessionToken, maxRecipients, MessageReadTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodGet, "/message/api/v1/audiences/"+url.PathEscape(audienceID), nil,
		sessionToken, token, MessageReadTimeout, guardAudienceMetadata, &out)
	return out, err
}

func (m *MessageClient) AddAudienceEntries(ctx context.Context, sessionToken string, maxRecipients int, audienceID string, add []string) (AudienceEntriesResult, error) {
	var out AudienceEntriesResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintSend(ctx, sessionToken, maxRecipients, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/audiences/"+url.PathEscape(audienceID)+"/entries",
		map[string]any{"add": add}, sessionToken, token, MessageMutationTimeout, guardAudienceEntries, &out)
	return out, err
}

func (m *MessageClient) SealAudience(ctx context.Context, sessionToken string, maxRecipients int, audienceID string) (AudienceMetadata, error) {
	var out AudienceMetadata
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintSend(ctx, sessionToken, maxRecipients, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/audiences/"+url.PathEscape(audienceID)+"/seal",
		nil, sessionToken, token, MessageMutationTimeout, guardAudienceMetadata, &out)
	return out, err
}

func (m *MessageClient) DeleteAudience(ctx context.Context, sessionToken string, maxRecipients int, audienceID string) (SuccessResult, error) {
	var out SuccessResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintSend(ctx, sessionToken, maxRecipients, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodDelete, "/message/api/v1/audiences/"+url.PathEscape(audienceID),
		nil, sessionToken, token, MessageMutationTimeout, guardSuccess, &out)
	return out, err
}

func (m *MessageClient) SendAudienceMessage(ctx context.Context, sessionToken string, maxRecipients int, audienceID string, input MessageEnvelopeInput) (ConversationResult, error) {
	var out ConversationResult
	if m.ServiceURL == "" {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	body, err := envelopeBody(input, nil)
	if err != nil {
		return out, err
	}
	token, err := m.mintSend(ctx, sessionToken, maxRecipients, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodPost, "/message/api/v1/audiences/"+url.PathEscape(audienceID)+"/messages",
		body, sessionToken, token, MessageMutationTimeout, guardConversationResult, &out)
	return out, err
}

// Admin/service-token methods.
type ListFanoutJobsOptions struct {
	Limit  *int
	State  *string
	Cursor *string
}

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

func (m *MessageClient) RunMessageGC(ctx context.Context) (GcResult, error) {
	var wrapper struct {
		Result GcResult `json:"result"`
	}
	data, err := m.adminRequest(ctx, http.MethodPost, "/message/api/v1/admin/maintenance/gc", nil, MessageGCTimeout, guardGcResponse)
	if err != nil {
		if me, ok := IsMessageError(err); ok && me.Source == "message" && (me.TimedOut || (me.Status == 0 && me.Code == "unavailable")) {
			return GcResult{}, &MessageError{Source: "message", Status: 0, Code: "gc_partial", TimedOut: me.TimedOut}
		}
		return GcResult{}, err
	}
	if err := decodeGuarded(data, guardGcResponse, &wrapper); err != nil {
		return GcResult{}, err
	}
	return wrapper.Result, nil
}

func (m *MessageClient) GetModerationLexicon(ctx context.Context) (ModerationLexicon, error) {
	var out ModerationLexicon
	data, err := m.adminRequest(ctx, http.MethodGet, "/message/api/v1/admin/moderation/lexicon", nil, MessageReadTimeout, guardModerationLexicon)
	if err != nil {
		return out, err
	}
	return out, decodeGuarded(data, guardModerationLexicon, &out)
}

type ReplaceModerationLexiconInput struct {
	ExpectedRevision int
	Terms            []string
	ActorAuthSub     *string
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

var _ = strings.TrimSpace
var _ = time.Second
var _ = json.Marshal
