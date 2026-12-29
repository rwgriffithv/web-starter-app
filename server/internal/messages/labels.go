package messages

import (
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"
)

const (
	LabelsConfigKey                   = "message_labels"
	GroupNonAdminCapKey               = "message_group_max_non_admin_members"
	GroupNonAdminCapDefault           = 20
	GroupNonAdminCapMin               = 1
	GroupNonAdminCapMax               = 1_000
	GroupMemberLimitMax               = 1_000_000
	LabelCatalogMaxGroups             = 50
	LabelCatalogMaxThreads            = 50
	LabelDisplayNameMax               = 80
	ReservedDirectLabel               = "direct"
	StoredLabelCatalogFallbackWarning = "The stored label catalog could not be read; built-in defaults are shown. Re-save the catalog to replace it."
	LabelCatalogMaxStoredBytes        = 64 * 1024
	LabelPatternText                  = `^[a-z][a-z0-9._-]{0,63}$`
)

var LabelPattern = regexp.MustCompile(LabelPatternText)

type GroupLabelConfig struct {
	Label            string
	DisplayName      string
	PostPolicy       string
	MemberVisibility string
	CreatePolicy     string
	MemberLimit      *int
}

type ThreadLabelConfig struct {
	Label       string
	DisplayName string
}

type LabelCatalog struct {
	Groups  []GroupLabelConfig
	Threads []ThreadLabelConfig
}

type LabelCatalogState struct {
	Catalog  LabelCatalog
	Warnings []string
	Readable bool
}

type LabelCatalogError struct{ Message string }

func (e *LabelCatalogError) Error() string { return e.Message }

func labelErr(message string) *LabelCatalogError { return &LabelCatalogError{Message: message} }

func DefaultLabelCatalog() LabelCatalog {
	return LabelCatalog{
		Groups: []GroupLabelConfig{
			{Label: "general", DisplayName: "General", PostPolicy: "members", MemberVisibility: "members", CreatePolicy: "users"},
			{Label: "announcements", DisplayName: "Announcements", PostPolicy: "owners", MemberVisibility: "members", CreatePolicy: "admin"},
		},
		Threads: []ThreadLabelConfig{{Label: "general", DisplayName: "General"}},
	}
}

func CloneLabelCatalog(c LabelCatalog) LabelCatalog {
	out := LabelCatalog{
		Groups:  make([]GroupLabelConfig, len(c.Groups)),
		Threads: make([]ThreadLabelConfig, len(c.Threads)),
	}
	copy(out.Groups, c.Groups)
	for i := range out.Groups {
		if c.Groups[i].MemberLimit != nil {
			v := *c.Groups[i].MemberLimit
			out.Groups[i].MemberLimit = &v
		}
	}
	copy(out.Threads, c.Threads)
	return out
}

func IsMessageLabelToken(value string) bool  { return LabelPattern.MatchString(value) }
func IsReservedGroupLabel(label string) bool { return label == ReservedDirectLabel }

func hasOnlyKeys(m map[string]any, allowed map[string]bool) bool {
	for k := range m {
		if !allowed[k] {
			return false
		}
	}
	return true
}

func parseGroupLabelConfig(value any, index int, warnings *[]string, reservedMode string) (*GroupLabelConfig, error) {
	m, ok := isPlainObject(value)
	if !ok || !hasOnlyKeys(m, map[string]bool{
		"label": true, "displayName": true, "postPolicy": true,
		"memberVisibility": true, "createPolicy": true, "memberLimit": true,
	}) {
		return nil, labelErr("groups[" + strconv.Itoa(index) + "] must be an object with known fields")
	}
	label, ok := m["label"].(string)
	if !ok || !LabelPattern.MatchString(label) {
		return nil, labelErr("groups[" + strconv.Itoa(index) + "].label must be a lowercase label token")
	}
	if IsReservedGroupLabel(label) {
		if reservedMode == "reject" {
			return nil, labelErr(`groups[` + strconv.Itoa(index) + `].label must not use reserved label "direct"`)
		}
		*warnings = append(*warnings, `groups[`+strconv.Itoa(index)+`] uses reserved label "direct" and is not offered as a general group label.`)
		return nil, nil
	}
	displayName, ok := m["displayName"].(string)
	if !ok {
		return nil, labelErr("groups[" + strconv.Itoa(index) + "].displayName must be 1–80 characters")
	}
	validatedName, nameErr := ValidateGroupDisplayName(displayName)
	if nameErr != "" {
		return nil, labelErr("groups[" + strconv.Itoa(index) + "].displayName must be 1–80 characters")
	}
	postPolicy, _ := m["postPolicy"].(string)
	if postPolicy != "members" && postPolicy != "owners" {
		return nil, labelErr("groups[" + strconv.Itoa(index) + "].postPolicy must be members or owners")
	}
	memberVisibility, _ := m["memberVisibility"].(string)
	if memberVisibility != "members" && memberVisibility != "owners" {
		return nil, labelErr("groups[" + strconv.Itoa(index) + "].memberVisibility must be members or owners")
	}
	createPolicy, _ := m["createPolicy"].(string)
	if createPolicy != "admin" && createPolicy != "users" {
		return nil, labelErr("groups[" + strconv.Itoa(index) + "].createPolicy must be admin or users")
	}
	var memberLimit *int
	if raw, present := m["memberLimit"]; present {
		value, ok := jsonNumberIsSafeInt(raw)
		if !ok || value < 1 || value > GroupMemberLimitMax {
			return nil, labelErr("groups[" + strconv.Itoa(index) + "].memberLimit must be an integer 1–1000000")
		}
		v := int(value)
		memberLimit = &v
	}
	return &GroupLabelConfig{
		Label: label, DisplayName: validatedName, PostPolicy: postPolicy,
		MemberVisibility: memberVisibility, CreatePolicy: createPolicy, MemberLimit: memberLimit,
	}, nil
}

func parseThreadLabelConfig(value any, index int) (ThreadLabelConfig, error) {
	m, ok := isPlainObject(value)
	if !ok || !hasOnlyKeys(m, map[string]bool{"label": true, "displayName": true}) {
		return ThreadLabelConfig{}, labelErr("threads[" + strconv.Itoa(index) + "] must be an object with known fields")
	}
	label, ok := m["label"].(string)
	if !ok || !LabelPattern.MatchString(label) {
		return ThreadLabelConfig{}, labelErr("threads[" + strconv.Itoa(index) + "].label must be a lowercase label token")
	}
	displayName, ok := m["displayName"].(string)
	if !ok {
		return ThreadLabelConfig{}, labelErr("threads[" + strconv.Itoa(index) + "].displayName must be 1–80 characters")
	}
	validated, errMsg := ValidateGroupDisplayName(displayName)
	if errMsg != "" {
		return ThreadLabelConfig{}, labelErr("threads[" + strconv.Itoa(index) + "].displayName is invalid")
	}
	return ThreadLabelConfig{Label: label, DisplayName: validated}, nil
}

func parseCatalogValue(value any, reservedMode string) (LabelCatalogState, error) {
	m, ok := isPlainObject(value)
	if !ok || !hasOnlyKeys(m, map[string]bool{"groups": true, "threads": true}) {
		return LabelCatalogState{}, labelErr("label catalog must contain only groups and threads")
	}
	groupsRaw, ok1 := m["groups"].([]any)
	threadsRaw, ok2 := m["threads"].([]any)
	if !ok1 || !ok2 {
		return LabelCatalogState{}, labelErr("label catalog groups and threads must be arrays")
	}
	if len(groupsRaw) > LabelCatalogMaxGroups || len(threadsRaw) > LabelCatalogMaxThreads {
		return LabelCatalogState{}, labelErr("label catalog has too many entries")
	}
	warnings := []string{}
	groups := []GroupLabelConfig{}
	for i, entry := range groupsRaw {
		parsed, err := parseGroupLabelConfig(entry, i, &warnings, reservedMode)
		if err != nil {
			return LabelCatalogState{}, err
		}
		if parsed != nil {
			groups = append(groups, *parsed)
		}
	}
	threads := make([]ThreadLabelConfig, 0, len(threadsRaw))
	for i, entry := range threadsRaw {
		parsed, err := parseThreadLabelConfig(entry, i)
		if err != nil {
			return LabelCatalogState{}, err
		}
		threads = append(threads, parsed)
	}
	seenGroups := map[string]bool{}
	for _, g := range groups {
		if seenGroups[g.Label] {
			return LabelCatalogState{}, labelErr(`duplicate group label "` + g.Label + `"`)
		}
		seenGroups[g.Label] = true
	}
	seenThreads := map[string]bool{}
	for _, t := range threads {
		if seenThreads[t.Label] {
			return LabelCatalogState{}, labelErr(`duplicate thread label "` + t.Label + `"`)
		}
		seenThreads[t.Label] = true
	}
	return LabelCatalogState{Catalog: LabelCatalog{Groups: groups, Threads: threads}, Warnings: warnings, Readable: true}, nil
}

// ValidateLabelCatalog validates catalog input, rejecting reserved labels and
// unknown fields.
func ValidateLabelCatalog(value any) (LabelCatalog, error) {
	state, err := parseCatalogValue(value, "reject")
	if err != nil {
		return LabelCatalog{}, err
	}
	return state.Catalog, nil
}

// ParseLabelCatalogJSON parses stored label catalog JSON.
func ParseLabelCatalogJSON(raw string, present bool) (LabelCatalogState, error) {
	if !present || strings.TrimSpace(raw) == "" {
		return LabelCatalogState{Catalog: DefaultLabelCatalog(), Warnings: []string{}, Readable: true}, nil
	}
	if len(raw) > LabelCatalogMaxStoredBytes {
		return LabelCatalogState{}, labelErr("label catalog is too large")
	}
	parsed, err := ParseJSONValue([]byte(raw))
	if err != nil {
		return LabelCatalogState{}, labelErr("label catalog must be valid JSON")
	}
	return parseCatalogValue(parsed, "warn")
}

// StoredLabelCatalogState returns defaults plus warning on malformed storage.
func StoredLabelCatalogState(raw string, present bool) LabelCatalogState {
	state, err := ParseLabelCatalogJSON(raw, present)
	if err != nil {
		return LabelCatalogState{
			Catalog:  DefaultLabelCatalog(),
			Warnings: []string{StoredLabelCatalogFallbackWarning},
			Readable: false,
		}
	}
	return state
}

func LabelCatalogToMap(c LabelCatalog) map[string]any {
	groups := make([]any, len(c.Groups))
	for i, g := range c.Groups {
		m := map[string]any{
			"label": g.Label, "displayName": g.DisplayName,
			"postPolicy": g.PostPolicy, "memberVisibility": g.MemberVisibility,
			"createPolicy": g.CreatePolicy,
		}
		if g.MemberLimit != nil {
			m["memberLimit"] = *g.MemberLimit
		}
		groups[i] = m
	}
	threads := make([]any, len(c.Threads))
	for i, t := range c.Threads {
		threads[i] = map[string]any{"label": t.Label, "displayName": t.DisplayName}
	}
	return map[string]any{"groups": groups, "threads": threads}
}

// MarshalLabelCatalogJSON serializes the normalized catalog with stable field order.
func MarshalLabelCatalogJSON(c LabelCatalog) string {
	// encoding/json emits struct/map deterministically for maps? map order is
	// sorted by encoding/json, but field order of rows is not guaranteed for
	// maps; use compact builder for stable output.
	var b strings.Builder
	b.WriteString(`{"groups":[`)
	for i, g := range c.Groups {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(`{"label":`)
		l, _ := escapeJSONString(g.Label)
		dn, _ := escapeJSONString(g.DisplayName)
		b.WriteString(l)
		b.WriteString(`,"displayName":`)
		b.WriteString(dn)
		b.WriteString(`,"postPolicy":"` + g.PostPolicy + `","memberVisibility":"` + g.MemberVisibility + `","createPolicy":"` + g.CreatePolicy + `"`)
		if g.MemberLimit != nil {
			b.WriteString(`,"memberLimit":` + strconv.Itoa(*g.MemberLimit))
		}
		b.WriteByte('}')
	}
	b.WriteString(`],"threads":[`)
	for i, t := range c.Threads {
		if i > 0 {
			b.WriteByte(',')
		}
		l, _ := escapeJSONString(t.Label)
		dn, _ := escapeJSONString(t.DisplayName)
		b.WriteString(`{"label":` + l + `,"displayName":` + dn + `}`)
	}
	b.WriteString(`]}`)
	return b.String()
}

func ParseGroupNonAdminCap(raw string, present bool) (int, error) {
	if !present || strings.TrimSpace(raw) == "" {
		return GroupNonAdminCapDefault, nil
	}
	trimmed := strings.TrimSpace(raw)
	if !regexp.MustCompile(`^\d+$`).MatchString(trimmed) {
		return 0, labelErr("non-admin group member cap must be an integer")
	}
	v, err := strconv.Atoi(trimmed)
	if err != nil || v < GroupNonAdminCapMin || v > GroupNonAdminCapMax {
		return 0, labelErr("non-admin group member cap must be 1–1000")
	}
	return v, nil
}

func GroupNonAdminCap(raw string, present bool) int {
	v, err := ParseGroupNonAdminCap(raw, present)
	if err != nil {
		return GroupNonAdminCapDefault
	}
	return v
}

func FindGroupLabelConfig(catalog LabelCatalog, label string) *GroupLabelConfig {
	for i := range catalog.Groups {
		if catalog.Groups[i].Label == label {
			return &catalog.Groups[i]
		}
	}
	return nil
}

// RuntimeLimits holds the bounded message service settings used app-side.
type RuntimeLimits struct {
	MaxGroupMembers         int
	MaxGroupRecipients      int
	MaxGroupBatchRecipients int
	MaxSyncRecipients       int
}

type RuntimeLimitError struct{ Message string }

func (e *RuntimeLimitError) Error() string { return e.Message }

const (
	MaxGroupMembers          = 1_000_000
	MaxRecipients            = 100
	GroupBatchMax            = 10_000
	DirectStartMaxRecipients = 100
)

func ClampInt(value int, min, max int) (int, bool) {
	if value < min || value > max {
		return 0, false
	}
	return value, true
}

func GroupMemberLimitCap(role string, limits RuntimeLimits, nonAdminCap int) int {
	runtime := limits.MaxGroupMembers
	if runtime < 1 {
		runtime = 1
	}
	if runtime > MaxGroupMembers {
		runtime = MaxGroupMembers
	}
	if role == "admin" {
		return runtime
	}
	configured := nonAdminCap
	if configured < 1 {
		configured = 1
	}
	if configured > GroupNonAdminCapMax {
		configured = GroupNonAdminCapMax
	}
	if configured < runtime {
		return configured
	}
	return runtime
}

func GroupManageGrantSpec(role string, limits RuntimeLimits, nonAdminCap int) (maxMembers int) {
	if role == "admin" {
		if limits.MaxGroupMembers > MaxGroupMembers {
			return MaxGroupMembers
		}
		return limits.MaxGroupMembers
	}
	cap := nonAdminCap
	if cap < 1 {
		cap = 1
	}
	if cap > MaxGroupMembers {
		cap = MaxGroupMembers
	}
	return cap
}

func GroupSendBudget(limits RuntimeLimits) int {
	v := limits.MaxGroupRecipients
	if v < 1 {
		v = 1
	}
	if v > MaxRecipients {
		v = MaxRecipients
	}
	return v
}

func GroupReadScope(role string) string {
	if role == "admin" {
		return "all"
	}
	return "member"
}

func GroupAccessMode(role string, membershipRole string) string {
	if membershipRole == "owner" {
		return "owner"
	}
	if membershipRole == "member" {
		return "member"
	}
	if role == "admin" {
		return "admin_read_only"
	}
	return "none"
}

type InitialMembersResult struct {
	OK      bool
	Members []string
	Error   string
}

func ValidateInitialMembers(members []string, viewerSub string, maxMembers, maxBatch int, requireNonEmpty bool) InitialMembersResult {
	seen := map[string]bool{}
	out := make([]string, 0, len(members))
	for _, member := range members {
		if !IsVisibleRef(member) {
			return InitialMembersResult{Error: "Some selected members are not available."}
		}
		if member == viewerSub {
			return InitialMembersResult{Error: "You cannot add yourself as an initial member."}
		}
		if seen[member] {
			return InitialMembersResult{Error: "Duplicate recipients are not allowed."}
		}
		seen[member] = true
		out = append(out, member)
	}
	if requireNonEmpty && len(out) == 0 {
		return InitialMembersResult{Error: "Encrypted groups require at least one other initial member."}
	}
	if len(out) > maxBatch {
		return InitialMembersResult{Error: "Too many recipients for one group."}
	}
	if len(out)+1 > maxMembers {
		return InitialMembersResult{Error: "The group member limit would be exceeded."}
	}
	return InitialMembersResult{OK: true, Members: out}
}

type GroupCreateInput struct {
	Role              string
	Label             string
	DisplayName       string
	ContentProtection string
	PostPolicy        string
	MemberVisibility  string
	MemberLimit       int
	InitialMembers    []string
	ViewerSub         string
	Limits            RuntimeLimits
	Catalog           LabelCatalog
	NonAdminCap       int
}

type ValidatedGroupCreate struct {
	Label             string
	DisplayName       string
	ContentProtection string
	PostPolicy        string
	MemberVisibility  string
	MemberLimit       int
	InitialMembers    []string
}

func ValidateGroupCreate(input GroupCreateInput) (ValidatedGroupCreate, string) {
	catalog := input.Catalog
	if len(catalog.Groups) == 0 && len(catalog.Threads) == 0 {
		catalog = DefaultLabelCatalog()
	}
	if IsReservedGroupLabel(input.Label) {
		return ValidatedGroupCreate{}, "Use New conversation for direct conversations."
	}
	config := FindGroupLabelConfig(catalog, input.Label)
	if config == nil {
		return ValidatedGroupCreate{}, "Choose a configured group label."
	}
	if input.Role != "admin" && config.CreatePolicy != "users" {
		return ValidatedGroupCreate{}, "That group label can only be created by an admin."
	}
	if input.PostPolicy != config.PostPolicy {
		return ValidatedGroupCreate{}, "Posting policy does not match the label configuration."
	}
	if input.MemberVisibility != config.MemberVisibility {
		return ValidatedGroupCreate{}, "Member visibility does not match the label configuration."
	}
	if !IsContentProtection(input.ContentProtection) {
		return ValidatedGroupCreate{}, "Choose an explicit content protection mode (e2ee, managed, plaintext)."
	}
	displayName, errMsg := ValidateGroupDisplayName(input.DisplayName)
	if errMsg != "" {
		return ValidatedGroupCreate{}, errMsg
	}
	if input.MemberLimit < 1 || input.MemberLimit > GroupMemberLimitMax {
		return ValidatedGroupCreate{}, "Member limit must be an integer between 1 and 1,000,000."
	}
	cap := GroupMemberLimitCap(input.Role, input.Limits, input.NonAdminCap)
	if input.MemberLimit > cap {
		return ValidatedGroupCreate{}, "Member limit cannot exceed " + strconv.Itoa(cap) + " for this account."
	}
	maxMembers := input.MemberLimit
	if cap < maxMembers {
		maxMembers = cap
	}
	members := ValidateInitialMembers(input.InitialMembers, input.ViewerSub, maxMembers, input.Limits.MaxGroupBatchRecipients, input.ContentProtection == ProtectionE2EE)
	if !members.OK {
		return ValidatedGroupCreate{}, members.Error
	}
	return ValidatedGroupCreate{
		Label: config.Label, DisplayName: displayName, ContentProtection: input.ContentProtection,
		PostPolicy: config.PostPolicy, MemberVisibility: config.MemberVisibility,
		MemberLimit: input.MemberLimit, InitialMembers: members.Members,
	}, ""
}

type DirectCreateInput struct {
	Recipients        []string
	DisplayName       *string
	ContentProtection string
	ViewerSub         string
	OwnerDisplayName  string
	Role              string
	Limits            RuntimeLimits
	NonAdminCap       int
}

func ValidateDirectGroupCreate(input DirectCreateInput) (ValidatedGroupCreate, string) {
	if !IsContentProtection(input.ContentProtection) {
		return ValidatedGroupCreate{}, "Choose an explicit content protection mode (e2ee, managed, plaintext)."
	}
	if len(input.Recipients) < 1 {
		return ValidatedGroupCreate{}, "Enter at least one recipient."
	}
	if len(input.Recipients) > DirectStartMaxRecipients {
		return ValidatedGroupCreate{}, "A new conversation can include at most 100 recipients."
	}
	role := input.Role
	if role == "" {
		role = "guest"
	}
	maxMembersCap := GroupMemberLimitCap(role, input.Limits, input.NonAdminCap)
	maxMembers := input.Limits.MaxGroupMembers
	if maxMembersCap < maxMembers {
		maxMembers = maxMembersCap
	}
	maxBatch := input.Limits.MaxGroupBatchRecipients
	if input.Limits.MaxGroupRecipients < maxBatch {
		maxBatch = input.Limits.MaxGroupRecipients
	}
	members := ValidateInitialMembers(input.Recipients, input.ViewerSub, maxMembers, maxBatch, true)
	if !members.OK {
		return ValidatedGroupCreate{}, members.Error
	}
	total := len(members.Members) + 1
	rawName := ""
	if input.DisplayName != nil {
		rawName = *input.DisplayName
	}
	var displayName string
	var errMsg string
	if input.DisplayName == nil || TrimASCIISpaces(rawName) == "" {
		displayName = DefaultDirectGroupDisplayName(total, input.OwnerDisplayName)
	} else {
		displayName, errMsg = ValidateGroupDisplayName(rawName)
		if errMsg != "" {
			return ValidatedGroupCreate{}, errMsg
		}
	}
	memberLimit := total
	if memberLimit < 1 {
		memberLimit = 1
	}
	return ValidatedGroupCreate{
		Label: ReservedDirectLabel, DisplayName: displayName, ContentProtection: input.ContentProtection,
		PostPolicy: "members", MemberVisibility: "members", MemberLimit: memberLimit,
		InitialMembers: members.Members,
	}, ""
}

func CanViewGroupMembers(role, membershipRole, memberVisibility string) bool {
	if role == "admin" || membershipRole == "owner" {
		return true
	}
	return membershipRole == "member" && memberVisibility == "members"
}

func CanPostInGroup(membershipRole, postPolicy string) bool {
	if membershipRole != "owner" && membershipRole != "member" {
		return false
	}
	if postPolicy == "members" {
		return true
	}
	return membershipRole == "owner"
}

var _ = errors.New
var _ = json.Marshal
