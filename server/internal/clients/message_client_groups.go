package clients

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
)

func (m *MessageClient) ListGroups(ctx context.Context, sessionToken string, opts GroupListOptions) (GroupList, error) {
	var out GroupList
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupRead(ctx, sessionToken, scope, MessageReadTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodGet, "/message/api/v1/groups/"+url.PathEscape(id), nil, sessionToken, token, MessageReadTimeout, guardGroupResult, &out)
	return out, err
}

func (m *MessageClient) CreateGroup(ctx context.Context, sessionToken string, grant GroupManageGrant, input GroupCreateInput) (CreateGroupResult, error) {
	var out CreateGroupResult
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
		return out, &MessageError{Source: "config", Code: "not_configured"}
	}
	token, err := m.mintGroupManage(ctx, sessionToken, grant.Scope, grant.MaxMembers, MessageMutationTimeout)
	if err != nil {
		return out, err
	}
	err = m.userRequest(ctx, http.MethodDelete, "/message/api/v1/groups/"+url.PathEscape(id), nil, sessionToken, token, MessageMutationTimeout, guardGroupResult, &out)
	return out, err
}

func (m *MessageClient) ListGroupMembers(ctx context.Context, sessionToken, scope, id string, opts GroupMemberListOptions) (GroupMembersList, error) {
	var out GroupMembersList
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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

func (m *MessageClient) ListGroupMessages(ctx context.Context, sessionToken, scope, id string, opts GroupMessagesOptions) (GroupMessagesList, error) {
	var out GroupMessagesList
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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

func (m *MessageClient) CreateThread(ctx context.Context, sessionToken string, maxRecipients int, input CreateThreadInput) (ConversationResult, error) {
	var out ConversationResult
	if !m.hasServiceURL() {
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

func (m *MessageClient) SendThreadReply(ctx context.Context, sessionToken string, maxRecipients int, threadID string, input SendThreadReplyInput) (ConversationResult, error) {
	var out ConversationResult
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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
	if !m.hasServiceURL() {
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
