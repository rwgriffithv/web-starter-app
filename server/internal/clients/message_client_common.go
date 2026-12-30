package clients

import (
	"context"
	"encoding/json"
	"net/url"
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

func toAnySlice(values []string) []any {
	out := make([]any, len(values))
	for i, v := range values {
		out[i] = v
	}
	return out
}
