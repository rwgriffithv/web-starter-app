package http

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

func writeMessageFailure(w http.ResponseWriter, err error, context string, extra map[string]any) {
	writeActionFailure(w, err, context, extra)
}

func writeMessageError(w http.ResponseWriter, message string, extra map[string]any) {
	writeActionError(w, message, extra)
}

func messageSendFailureExtra(err error) map[string]any {
	if me, ok := clients.IsMessageError(err); ok {
		if me.Code == "idempotency_conflict" || me.Code == "idempotency_expired" {
			return map[string]any{"regenerateKey": true}
		}
	}
	return nil
}

func mapString(m map[string]any, key string) (string, bool) {
	value, ok := m[key]
	if !ok {
		return "", false
	}
	s, ok := value.(string)
	return s, ok
}

func mapOptionalString(m map[string]any, key string) (string, bool, bool) {
	value, present := m[key]
	if !present {
		return "", false, true
	}
	s, ok := value.(string)
	if !ok {
		return "", false, false
	}
	return s, true, true
}

func mapOptionalInt(m map[string]any, key string) (int, bool, bool) {
	value, present := m[key]
	if !present {
		return 0, false, true
	}
	n, ok := parseIntegerValue(value)
	if !ok || n < -1_000_000_000 || n > 1_000_000_000 {
		return 0, false, false
	}
	return int(n), true, true
}

func mapBool(m map[string]any, key string) (bool, bool) {
	value, present := m[key]
	if !present {
		return false, false
	}
	b, ok := value.(bool)
	return b, ok
}

func (s *Server) mutationBody(w http.ResponseWriter, r *http.Request) (map[string]any, bool) {
	raw, ok := readJSONAny(r, 2<<20)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, msgRequestRejected)
		return nil, false
	}
	m, ok := asJSONMap(raw)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, msgRequestRejected)
		return nil, false
	}
	return m, true
}

func (s *Server) messageRuntimeState(ctx context.Context) (messages.RuntimeLimits, messageCatalogState, error) {
	limits, err := s.messageLimits(ctx)
	if err != nil {
		return messages.RuntimeLimits{}, messageCatalogState{}, err
	}
	return limits, s.loadMessageCatalog(ctx), nil
}

func groupGrant(role string, limits messages.RuntimeLimits, catalog messageCatalogState) clients.GroupManageGrant {
	return clients.GroupManageGrant{
		Scope:      "owned",
		MaxMembers: messages.GroupManageGrantSpec(role, limits, catalog.NonAdminCap),
	}
}

func parseConversationContent(m map[string]any) (conversationContent, string) {
	subject, ok := mapString(m, "subject")
	if !ok {
		return conversationContent{}, msgConvSubjectBodyError
	}
	body, ok := mapString(m, "body")
	if !ok {
		return conversationContent{}, msgConvSubjectBodyError
	}
	payload, err := messages.ValidatePayload(map[string]any{
		"kind": "demo_note", "subject": subject, "body": body,
	})
	if err != nil {
		if pe, ok := messages.AsProtocolError(err); ok && pe.Code == "payload_too_large" {
			return conversationContent{}, "Message content exceeds the 65,536-byte payload limit."
		}
		return conversationContent{}, msgConvSubjectBodyError
	}
	key, ok := mapString(m, "idempotencyKey")
	if !ok || !messages.IsVisibleIdempotencyKey(key) {
		return conversationContent{}, msgConvKeyError
	}
	protection, ok := mapString(m, "contentProtection")
	if !ok || !messages.IsContentProtection(protection) {
		return conversationContent{}, msgConvProtectionError
	}
	rawEnv, hasEnv, validEnv := mapOptionalString(m, "contentEnvelope")
	if !validEnv {
		return conversationContent{}, msgRequestRejected
	}
	return conversationContent{
		Payload: payload, ContentProtection: protection, IdempotencyKey: key,
		RawEnvelope: rawEnv, HasEnvelope: hasEnv,
	}, ""
}

func (s *Server) e2eeReadinessMessage(ctx context.Context, viewerSub string, roster []string) string {
	readiness := s.e2eeRecipientReadiness(ctx, roster)
	if readiness.Ready {
		return ""
	}
	if s.viewerCryptoReady(ctx, viewerSub) && len(readiness.MissingAuthSubs) > 0 {
		return msgE2EERecipientNotReady
	}
	return msgE2EESetupRequired
}

func (s *Server) resolveUsernames(ctx context.Context, raw string, allowSelfSub string, requireEligible bool, maxCount int, allowEmpty bool) ([]string, string) {
	usernames := messages.ParseUsernameList(raw)
	if len(usernames) == 0 {
		if allowEmpty {
			return []string{}, ""
		}
		return nil, "Enter at least one username."
	}
	if maxCount > 0 && len(usernames) > maxCount {
		return nil, "Too many usernames for one batch."
	}
	resolved, rejected := s.resolveRecipientUsernames(ctx, usernames, allowSelfSub, requireEligible)
	if len(rejected) > 0 {
		return nil, "Some usernames are not available."
	}
	subs := make([]string, 0, len(resolved))
	for _, item := range resolved {
		subs = append(subs, item.AuthSub)
	}
	return subs, ""
}

func storeCryptoErrorMessage(err error) string {
	if err == nil {
		return msgCryptoBadInput
	}
	if msg := err.Error(); strings.TrimSpace(msg) != "" {
		return msg
	}
	return msgCryptoBadInput
}

func randomUUIDString() string {
	// RFC 4122 v4 UUID without external dependencies.
	nonce, err := messages.RandomNonce()
	if err == nil && len(nonce) == 12 {
		b := make([]byte, 16)
		copy(b, nonce)
		// Mix in current time bytes for extra entropy.
		now := time.Now().UnixNano()
		for i := 0; i < 4; i++ {
			b[i] ^= byte(now >> (8 * i))
		}
		b[6] = (b[6] & 0x0f) | 0x40
		b[8] = (b[8] & 0x3f) | 0x80
		hexDigits := "0123456789abcdef"
		out := make([]byte, 0, 36)
		for i := 0; i < 16; i++ {
			if i == 4 || i == 6 || i == 8 || i == 10 {
				out = append(out, '-')
			}
			out = append(out, hexDigits[b[i]>>4], hexDigits[b[i]&0x0f])
		}
		return string(out)
	}
	return strconv.FormatInt(time.Now().UnixNano(), 16)
}
