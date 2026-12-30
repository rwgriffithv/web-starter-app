package clients

import "encoding/json"

const (
	MessagePurposeBox           = "message_box"
	MessagePurposeSend          = "message_send"
	MessagePurposeNotifications = "message_notifications"
	MessagePurposeGroupManage   = "message_group_manage"
	MessagePurposeModeration    = "message_moderation"
	MessageContractAudience     = "message"
	MessageContractVersion      = 3
	MessagePreferencesMaxMutes  = 500
)

type Message struct {
	ID                string  `json:"id"`
	SourceApp         string  `json:"sourceApp"`
	SenderPrincipal   string  `json:"senderPrincipal"`
	SenderAuthSub     *string `json:"senderAuthSub,omitempty"`
	SenderKind        string  `json:"senderKind"`
	ContentProtection string  `json:"contentProtection"`
	ContentEnvelope   *string `json:"contentEnvelope,omitempty"`
	NotificationPath  *string `json:"notificationPath,omitempty"`
	IdempotencyKey    string  `json:"idempotencyKey"`
	CreatedAt         int64   `json:"createdAt"`
	GroupID           *string `json:"groupId,omitempty"`
	ThreadID          *string `json:"threadId,omitempty"`
	ReplyToMessageID  *string `json:"replyToMessageId,omitempty"`
}

type Delivery struct {
	ID               string `json:"id"`
	MessageID        string `json:"messageId"`
	RecipientAuthSub string `json:"recipientAuthSub"`
	State            string `json:"state"`
	ReadAt           *int64 `json:"readAt,omitempty"`
	ArchivedAt       *int64 `json:"archivedAt,omitempty"`
	DeletedAt        *int64 `json:"deletedAt,omitempty"`
	CreatedAt        int64  `json:"createdAt"`
	UpdatedAt        int64  `json:"updatedAt"`
}

type InboxItem struct {
	Delivery Delivery `json:"delivery"`
	Message  Message  `json:"message"`
}

type InboxList struct {
	Items      []InboxItem `json:"items"`
	NextCursor *string     `json:"nextCursor,omitempty"`
}

type InboxDetail struct {
	Delivery Delivery `json:"delivery"`
	Message  Message  `json:"message"`
}

type OutboxList struct {
	Items      []Message `json:"items"`
	NextCursor *string   `json:"nextCursor,omitempty"`
}

type DeliveryUpdate struct {
	Delivery Delivery `json:"delivery"`
}

type SuccessResult struct {
	Success bool `json:"success"`
}

type MessageGroup struct {
	ID                string  `json:"id"`
	Label             string  `json:"label"`
	DisplayName       string  `json:"displayName"`
	ContentProtection string  `json:"contentProtection"`
	PostPolicy        string  `json:"postPolicy"`
	MemberVisibility  string  `json:"memberVisibility"`
	MemberLimit       int     `json:"memberLimit"`
	MemberCount       *int    `json:"memberCount,omitempty"`
	MembershipVersion int     `json:"membershipVersion"`
	Role              *string `json:"role"`
	CreatedAt         int64   `json:"createdAt"`
	UpdatedAt         int64   `json:"updatedAt"`
	DeletedAt         *int64  `json:"deletedAt,omitempty"`
}

type GroupRef struct {
	ID                string `json:"id"`
	Label             string `json:"label"`
	DisplayName       string `json:"displayName"`
	ContentProtection string `json:"contentProtection"`
	PostPolicy        string `json:"postPolicy"`
	MemberVisibility  string `json:"memberVisibility"`
}

type GroupMember struct {
	AuthSub string `json:"authSub"`
	Role    string `json:"role"`
	AddedAt int64  `json:"addedAt"`
}

type GroupMemberResult struct {
	Member GroupMember `json:"member"`
}

type GroupMembersList struct {
	Members    []GroupMember `json:"members"`
	NextCursor *string       `json:"nextCursor,omitempty"`
}

type CreateGroupResult struct {
	Group   MessageGroup `json:"group"`
	Created bool         `json:"created"`
}

type GroupResult struct {
	Group MessageGroup `json:"group"`
}

type GroupList struct {
	Groups     []MessageGroup `json:"groups"`
	NextCursor *string        `json:"nextCursor,omitempty"`
}

type MembershipBatchResult struct {
	Added             int `json:"added"`
	Removed           int `json:"removed"`
	Unchanged         int `json:"unchanged"`
	MemberCount       int `json:"memberCount"`
	MembershipVersion int `json:"membershipVersion"`
}

type Thread struct {
	ID                string  `json:"id"`
	GroupID           *string `json:"groupId,omitempty"`
	Label             *string `json:"label,omitempty"`
	RootMessageID     string  `json:"rootMessageId"`
	ContentProtection *string `json:"contentProtection,omitempty"`
	CreatedAt         int64   `json:"createdAt"`
	UpdatedAt         int64   `json:"updatedAt"`
}

type ThreadSummary struct {
	ID                string  `json:"id"`
	Label             *string `json:"label,omitempty"`
	RootMessageID     *string `json:"rootMessageId,omitempty"`
	ContentProtection *string `json:"contentProtection,omitempty"`
	ReplyCount        *int    `json:"replyCount,omitempty"`
}

type ThreadParticipant struct {
	AuthSub string `json:"authSub"`
	AddedAt int64  `json:"addedAt"`
}

type ThreadResult struct {
	Thread              Thread `json:"thread"`
	CallerIsParticipant *bool  `json:"callerIsParticipant,omitempty"`
}

type ThreadMessagesList struct {
	Messages   []MessageListItem `json:"messages"`
	NextCursor *string           `json:"nextCursor,omitempty"`
}

type ThreadParticipantsList struct {
	Participants []ThreadParticipant `json:"participants"`
	NextCursor   *string             `json:"nextCursor,omitempty"`
}

type DeliveryProjection struct {
	ID         string `json:"id"`
	State      string `json:"state"`
	ReadAt     *int64 `json:"readAt,omitempty"`
	ArchivedAt *int64 `json:"archivedAt,omitempty"`
	CreatedAt  int64  `json:"createdAt"`
	UpdatedAt  int64  `json:"updatedAt"`
}

type MessageListItem struct {
	Message  Message             `json:"message"`
	Delivery *DeliveryProjection `json:"delivery,omitempty"`
	Thread   *ThreadSummary      `json:"thread,omitempty"`
}

type GroupMessagesList struct {
	Messages   []MessageListItem `json:"messages"`
	NextCursor *string           `json:"nextCursor,omitempty"`
}

type FanoutView struct {
	State             string  `json:"state"`
	AudienceKind      string  `json:"audienceKind"`
	GroupID           *string `json:"groupId,omitempty"`
	MembershipVersion *int    `json:"membershipVersion,omitempty"`
	RecipientLimit    int     `json:"recipientLimit"`
	TargetCount       int     `json:"targetCount"`
	DeliveredCount    int     `json:"deliveredCount"`
	Attempts          int     `json:"attempts"`
}

type ConversationResult struct {
	Message          Message     `json:"message"`
	Thread           *Thread     `json:"thread,omitempty"`
	Fanout           *FanoutView `json:"fanout,omitempty"`
	IdempotentReplay bool        `json:"idempotentReplay"`
}

type OutboxFanout struct {
	State             string  `json:"state"`
	AudienceKind      string  `json:"audienceKind"`
	GroupID           *string `json:"groupId,omitempty"`
	MembershipVersion *int    `json:"membershipVersion,omitempty"`
	RecipientLimit    int     `json:"recipientLimit"`
	TargetCount       int     `json:"targetCount"`
	DeliveredCount    int     `json:"deliveredCount"`
	Attempts          int     `json:"attempts"`
	LastError         *string `json:"lastError,omitempty"`
	FailedAt          *int64  `json:"failedAt,omitempty"`
}

type DeliverySummary struct {
	Unread   int `json:"unread"`
	Read     int `json:"read"`
	Archived int `json:"archived"`
	Deleted  int `json:"deleted"`
	Total    int `json:"total"`
}

type OutboxDetail struct {
	Message              Message          `json:"message"`
	Deliveries           []Delivery       `json:"deliveries"`
	Group                *GroupRef        `json:"group,omitempty"`
	Thread               *ThreadSummary   `json:"thread,omitempty"`
	Fanout               *OutboxFanout    `json:"fanout,omitempty"`
	RecipientLimit       int              `json:"recipientLimit"`
	DeliverySummary      *DeliverySummary `json:"deliverySummary,omitempty"`
	NextDeliveriesCursor *string          `json:"nextDeliveriesCursor,omitempty"`
	DeliveriesHasMore    bool             `json:"deliveriesHasMore"`
}

type FanoutAdminJob struct {
	MessageID         string  `json:"messageId"`
	AudienceKind      string  `json:"audienceKind"`
	GroupID           *string `json:"groupId,omitempty"`
	State             string  `json:"state"`
	MembershipVersion *int    `json:"membershipVersion,omitempty"`
	TargetCount       int     `json:"targetCount"`
	DeliveredCount    int     `json:"deliveredCount"`
	Attempts          int     `json:"attempts"`
	LastError         *string `json:"lastError,omitempty"`
	FailedAt          *int64  `json:"failedAt,omitempty"`
	CreatedAt         int64   `json:"createdAt"`
	UpdatedAt         int64   `json:"updatedAt"`
}

type FanoutJobsList struct {
	Jobs       []FanoutAdminJob `json:"jobs"`
	NextCursor *string          `json:"nextCursor,omitempty"`
}

type FanoutRetryResult struct {
	Success bool           `json:"success"`
	Job     FanoutAdminJob `json:"job"`
}

type AddressState struct {
	Address  *string `json:"address"`
	Verified bool    `json:"verified"`
}

type NotificationPreferences struct {
	Direct      bool     `json:"direct"`
	Group       bool     `json:"group"`
	Thread      bool     `json:"thread"`
	MutedDirect []string `json:"mutedDirect"`
	MutedGroup  []string `json:"mutedGroup"`
	MutedThread []string `json:"mutedThread"`
}

type PreferencesResult struct {
	Success     bool                    `json:"success"`
	Preferences NotificationPreferences `json:"preferences"`
}

type MessageSettingDefinition struct {
	Key     string `json:"key"`
	Label   string `json:"label"`
	Default int    `json:"default"`
	Min     int    `json:"min"`
	Max     int    `json:"max"`
	Unit    string `json:"unit,omitempty"`
}

type MessageSettings struct {
	Settings    map[string]int             `json:"settings"`
	Definitions []MessageSettingDefinition `json:"definitions"`
}

type MessageSettingsUpdate struct {
	Settings map[string]int `json:"settings"`
}

type MessageStorageStats struct {
	Messages    int64 `json:"messages"`
	Deliveries  int64 `json:"deliveries"`
	Unread      int64 `json:"unread"`
	Read        int64 `json:"read"`
	Archived    int64 `json:"archived"`
	SoftDeleted int64 `json:"softDeleted"`
	Addresses   int64 `json:"addresses"`
	Tombstones  int64 `json:"tombstones"`
	Preferences int64 `json:"preferences"`
}

type MessageCounters struct {
	Requests         int64 `json:"requests"`
	RateLimited      int64 `json:"rateLimited"`
	HTTPServerErrors int64 `json:"httpServerErrors"`
	EmailSent        int64 `json:"emailSent"`
	EmailRetried     int64 `json:"emailRetried"`
	EmailFailed      int64 `json:"emailFailed"`
	EmailSkipped     int64 `json:"emailSkipped"`
	EmailReclaimed   int64 `json:"emailReclaimed"`
	FanoutBatches    int64 `json:"fanoutBatches"`
	FanoutCompleted  int64 `json:"fanoutCompleted"`
	FanoutFailed     int64 `json:"fanoutFailed"`
	GcStarted        int64 `json:"gcStarted"`
	GcCompleted      int64 `json:"gcCompleted"`
	GcFailed         int64 `json:"gcFailed"`
	GcInterrupted    int64 `json:"gcInterrupted"`
}

type MessageEmailJobStats struct {
	Pending int64 `json:"pending"`
	Sending int64 `json:"sending"`
	Sent    int64 `json:"sent"`
	Failed  int64 `json:"failed"`
	Skipped int64 `json:"skipped"`
}

type MessageStats struct {
	UptimeSeconds int64                `json:"uptimeSeconds"`
	Counters      MessageCounters      `json:"counters"`
	Storage       MessageStorageStats  `json:"storage"`
	EmailJobs     MessageEmailJobStats `json:"emailJobs"`
}

type GcResult struct {
	DeliveriesPurged          int64 `json:"deliveriesPurged"`
	MessagesPurged            int64 `json:"messagesPurged"`
	EmailJobsPurged           int64 `json:"emailJobsPurged"`
	AudiencesPurged           int64 `json:"audiencesPurged"`
	TombstonesCreated         int64 `json:"tombstonesCreated"`
	TombstonesPurged          int64 `json:"tombstonesPurged"`
	VerificationHashesCleared int64 `json:"verificationHashesCleared"`
	ModerationWarningsPurged  int64 `json:"moderationWarningsPurged"`
	ModerationEventsPurged    int64 `json:"moderationEventsPurged"`
}

type GcRun struct {
	RunID      string   `json:"runId"`
	Trigger    string   `json:"trigger"`
	State      string   `json:"state"`
	StartedAt  int64    `json:"startedAt"`
	UpdatedAt  int64    `json:"updatedAt"`
	FinishedAt *int64   `json:"finishedAt"`
	ErrorCode  *string  `json:"errorCode"`
	Result     GcResult `json:"result"`
}

type GcRunStatus struct {
	Run *GcRun `json:"run"`
}

type AdminEmailJob struct {
	ID            string  `json:"id"`
	Purpose       string  `json:"purpose"`
	State         string  `json:"state"`
	Attempts      int     `json:"attempts"`
	NextAttemptAt *int64  `json:"nextAttemptAt"`
	CreatedAt     int64   `json:"createdAt"`
	UpdatedAt     int64   `json:"updatedAt"`
	SkipReason    *string `json:"skipReason"`
	LastError     *string `json:"lastError"`
	SentAt        *int64  `json:"sentAt"`
}

type AdminEmailJobsList struct {
	Jobs       []AdminEmailJob `json:"jobs"`
	NextCursor *string         `json:"nextCursor"`
}

type AudienceMetadata struct {
	ID                string  `json:"id"`
	Kind              string  `json:"kind"`
	State             string  `json:"state"`
	EntryCount        *int    `json:"entryCount,omitempty"`
	GroupID           *string `json:"groupId,omitempty"`
	MembershipVersion *int    `json:"membershipVersion,omitempty"`
	TargetCount       *int    `json:"targetCount,omitempty"`
	CreatedAt         int64   `json:"createdAt"`
	SealedAt          *int64  `json:"sealedAt,omitempty"`
	SentAt            *int64  `json:"sentAt,omitempty"`
	MessageID         *string `json:"messageId,omitempty"`
}

type CreateAudienceResult struct {
	Audience AudienceMetadata `json:"audience"`
	Created  bool             `json:"created"`
}

type AudienceEntriesResult struct {
	Added      int `json:"added"`
	Unchanged  int `json:"unchanged"`
	EntryCount int `json:"entryCount"`
}

type ModerationActiveBan struct {
	BannedUntil int64   `json:"bannedUntil"`
	Reason      *string `json:"reason,omitempty"`
}

type ModerationUserWarning struct {
	ID        string `json:"id"`
	Reason    string `json:"reason"`
	CreatedAt int64  `json:"createdAt"`
}

type ModerationStatus struct {
	ActiveBan *ModerationActiveBan    `json:"activeBan"`
	Warnings  []ModerationUserWarning `json:"warnings"`
}

type ModerationLexicon struct {
	Revision  int      `json:"revision"`
	UpdatedAt int64    `json:"updatedAt"`
	Terms     []string `json:"terms"`
}

type ModerationAdminBan struct {
	BannedUntil int64   `json:"bannedUntil"`
	Reason      *string `json:"reason,omitempty"`
	IssuedBy    string  `json:"issuedBy"`
	IssuedAt    int64   `json:"issuedAt"`
	UpdatedAt   int64   `json:"updatedAt"`
}

type ModerationAdminWarning struct {
	ID             string  `json:"id"`
	Reason         string  `json:"reason"`
	IssuedBy       string  `json:"issuedBy"`
	CreatedAt      int64   `json:"createdAt"`
	AcknowledgedAt *int64  `json:"acknowledgedAt,omitempty"`
	RevokedAt      *int64  `json:"revokedAt,omitempty"`
	RevokedBy      *string `json:"revokedBy,omitempty"`
}

type ModerationWarningSummary struct {
	Active       int `json:"active"`
	Acknowledged int `json:"acknowledged"`
	Revoked      int `json:"revoked"`
	Total        int `json:"total"`
}

type ModerationUserDetail struct {
	AuthSub        string                   `json:"authSub"`
	ActiveBan      *ModerationAdminBan      `json:"activeBan"`
	WarningSummary ModerationWarningSummary `json:"warningSummary"`
	Warnings       []ModerationAdminWarning `json:"warnings"`
}

type ModerationUserSummary struct {
	AuthSub                string              `json:"authSub"`
	ActiveBan              *ModerationAdminBan `json:"activeBan"`
	UnacknowledgedWarnings int                 `json:"unacknowledgedWarnings"`
	TotalWarnings          int                 `json:"totalWarnings"`
}

type ModerationSummaries struct {
	Users []ModerationUserSummary `json:"users"`
}

type ModerationDirectoryUser struct {
	AuthSub                string              `json:"authSub"`
	ActiveBan              *ModerationAdminBan `json:"activeBan"`
	UnacknowledgedWarnings int                 `json:"unacknowledgedWarnings"`
	TotalWarnings          int                 `json:"totalWarnings"`
	LastWarningAt          *int64              `json:"lastWarningAt"`
	LastBannedAt           *int64              `json:"lastBannedAt"`
}

type ModerationDirectoryPage struct {
	Users  []ModerationDirectoryUser `json:"users"`
	Total  int                       `json:"total"`
	Limit  int                       `json:"limit"`
	Offset int                       `json:"offset"`
}

type ModerationWarningResult struct {
	Warning ModerationAdminWarning `json:"warning"`
}

type ModerationBanResult struct {
	Ban ModerationAdminBan `json:"ban"`
}

type ModerationEvent struct {
	Seq       int64   `json:"seq"`
	Kind      string  `json:"kind"`
	AuthSub   *string `json:"authSub,omitempty"`
	Actor     string  `json:"actor"`
	Detail    *string `json:"detail,omitempty"`
	CreatedAt int64   `json:"createdAt"`
}

type ModerationEventsList struct {
	Events     []ModerationEvent `json:"events"`
	NextCursor *string           `json:"nextCursor,omitempty"`
}

// Inputs shared across clients/routes.
type MessageEnvelopeInput struct {
	IdempotencyKey    string  `json:"idempotencyKey"`
	ContentProtection string  `json:"contentProtection"`
	ContentEnvelope   string  `json:"contentEnvelope"`
	ModerationText    *string `json:"moderationText,omitempty"`
	NotificationPath  *string `json:"notificationPath,omitempty"`
	SenderDisplayName *string `json:"senderDisplayName,omitempty"`
}

type AudienceCreateInput struct {
	ClientKey *string `json:"clientKey,omitempty"`
}

type GroupCreateInput struct {
	Label             string   `json:"label"`
	DisplayName       string   `json:"displayName"`
	ContentProtection string   `json:"contentProtection"`
	PostPolicy        string   `json:"postPolicy"`
	MemberVisibility  string   `json:"memberVisibility"`
	MemberLimit       int      `json:"memberLimit"`
	InitialMembers    []string `json:"initialMembers,omitempty"`
	ClientKey         *string  `json:"clientKey,omitempty"`
}

type DirectGroupCreateInput struct {
	Recipients        []string `json:"recipients"`
	DisplayName       string   `json:"displayName"`
	ContentProtection string   `json:"contentProtection"`
	ClientKey         *string  `json:"clientKey,omitempty"`
}

type GroupPatchInput struct {
	DisplayName *string `json:"displayName,omitempty"`
	PostPolicy  *string `json:"postPolicy,omitempty"`
	MemberLimit *int    `json:"memberLimit,omitempty"`
}

type MembershipBatchInput struct {
	Add    []string `json:"add,omitempty"`
	Remove []string `json:"remove,omitempty"`
}

type ModerationDirectoryQuery struct {
	AuthSubs      []string `json:"authSubs,omitempty"`
	Limit         *int     `json:"limit,omitempty"`
	Offset        *int     `json:"offset,omitempty"`
	BanStatus     string   `json:"banStatus,omitempty"`
	WarningStatus string   `json:"warningStatus,omitempty"`
	MinWarnings   *int     `json:"minWarnings,omitempty"`
	Sort          string   `json:"sort,omitempty"`
	Direction     string   `json:"direction,omitempty"`
}

var _ = json.Marshal
