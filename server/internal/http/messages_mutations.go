package http

import (
	"encoding/json"
	"regexp"

	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

const (
	msgConvSubjectBodyError  = "Add a subject (1–200 UTF-8 bytes) and a message (1–16,384 UTF-8 bytes)."
	msgConvKeyError          = "The request was rejected. Check the values and try again."
	msgConvProtectionError   = "Choose an explicit content protection mode (E2EE, managed, or plaintext)."
	msgThreadCreateFailed    = "The thread could not be created."
	msgThreadReplyEncrypted  = "Encrypted thread reply needs an encrypted envelope."
	msgThreadInvalidEnvelope = "The encrypted message envelope is invalid."
	msgGroupMembersRequired  = "Conversation and usernames are required."
	msgGroupNameRequired     = "Conversation name is required."
	msgNoChanges             = "No changes were provided."
	msgOnlyOwnersSettings    = "Only conversation owners can change settings."
	msgOnlyMembersSend       = "Only conversation members can send messages."
	msgConversationDeleted   = "This conversation has been deleted."
	msgConversationRequired  = "Conversation is required."
	msgFanoutUnavailable     = "This fan-out job is not available."
)

var digitsPattern = regexp.MustCompile(`^\d+$`)

type conversationContent struct {
	Payload           messages.Payload
	ContentProtection string
	IdempotencyKey    string
	RawEnvelope       string
	HasEnvelope       bool
}

var _ = json.Marshal

var _ = store.ErrConflict
