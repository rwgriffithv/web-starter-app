package clients

import (
	"encoding/json"
	"strings"
	"time"
)

type ListInboxOptions struct {
	State          string
	Limit          int
	Cursor         *string
	IncludeContent bool
}

type ListOutboxOptions struct {
	Limit          int
	Cursor         *string
	IncludeContent bool
}

type OutboxDetailOptions struct {
	DeliveriesLimit  *int
	DeliveriesCursor *string
}

type PutAddressInput struct {
	Address         string
	VerificationURL string
}

type GroupListOptions struct {
	Scope          string
	Limit          int
	Cursor         *string
	IncludeDeleted *bool
}

type GroupManageGrant struct {
	Scope      string
	MaxMembers int
}

type GroupMemberListOptions struct {
	Limit  int
	Cursor *string
}

type GroupMessagesOptions struct {
	Limit          int
	Cursor         *string
	IncludeContent bool
}

type CreateThreadInput struct {
	MessageEnvelopeInput
	RootMessageID    string
	Label            *string
	ReplyToMessageID *string
}

type SendThreadReplyInput struct {
	MessageEnvelopeInput
	ReplyToMessageID *string
	Recipients       []string
}

// Admin/service-token methods.
type ListFanoutJobsOptions struct {
	Limit  *int
	State  *string
	Cursor *string
}

type ListAdminEmailJobsOptions struct {
	State  string
	Limit  int
	Cursor *string
}

type ReplaceModerationLexiconInput struct {
	ExpectedRevision int
	Terms            []string
	ActorAuthSub     *string
}

var _ = strings.TrimSpace

var _ = time.Second

var _ = json.Marshal
