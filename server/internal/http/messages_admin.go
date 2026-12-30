package http

import (
	"context"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

var (
	labelCatalogRowPattern = regexp.MustCompile(`^(groups|threads)\.(0|[1-9]\d*)\.([A-Za-z]+)$`)
	digitsOnlyPattern      = regexp.MustCompile(`^\d+$`)
	positiveDigitsPattern  = regexp.MustCompile(`^[1-9]\d*$`)
	integerStringPattern   = regexp.MustCompile(`^-?\d+$`)
)

func writeAdminMessageFailure(w http.ResponseWriter, r *http.Request, err error, context string) {
	status := http.StatusBadGateway
	text := messageErrorText(err, context)
	if me, ok := clients.IsMessageError(err); ok {
		switch {
		case me.Source == "config" || me.Code == "not_configured" || me.Code == "message_not_configured":
			status = http.StatusServiceUnavailable
		case me.Status == http.StatusTooManyRequests || me.Code == "rate_limited":
			status = http.StatusTooManyRequests
		case me.TimedOut || me.Code == "timeout":
			status = http.StatusGatewayTimeout
		case me.Code == "lexicon_conflict" || me.Code == "warning_not_active" || me.Code == "user_not_banned" ||
			me.Code == "invalid_email_state":
			status = http.StatusConflict
			if me.Code == "invalid_email_state" {
				text = msgInvalidState
			}
		case me.Code == "invalid_cursor":
			status = http.StatusBadRequest
		case me.Code == "not_found" || me.Status == http.StatusNotFound:
			status = http.StatusNotFound
		case me.Code == "invalid_lexicon" || me.Code == "invalid_reason" || me.Code == "invalid_duration" ||
			me.Code == "invalid_setting" || me.Code == "invalid_request":
			status = http.StatusBadRequest
		case me.Source == "auth" && me.Status == http.StatusTooManyRequests:
			status = http.StatusTooManyRequests
		}
	} else if se, ok := clients.IsServiceError(err); ok {
		if se.Status == http.StatusTooManyRequests {
			status = http.StatusTooManyRequests
		}
	}
	WriteError(w, r, status, text)
}

func (s *Server) handleAdminMessagesGet(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	ctx := r.Context()
	stats, statsErr := s.Message.GetMessageStats(ctx)
	if statsErr != nil {
		s.Logger.Warn("admin message stats failed")
	}
	settings, settingsErr := s.Message.GetMessageSettings(ctx)
	if settingsErr != nil {
		s.Logger.Warn("admin message settings failed")
	}
	catalog := s.loadMessageCatalog(ctx)
	payload := map[string]any{
		"labelCatalog": messageCatalogPayload(catalog),
		"nonAdminCap":  catalog.NonAdminCap,
		"maxGroups":    messages.LabelCatalogMaxGroups,
		"maxThreads":   messages.LabelCatalogMaxThreads,
	}
	if statsErr == nil {
		payload["stats"] = stats
	} else {
		payload["stats"] = nil
		payload["statsError"] = messageErrorText(statsErr, "admin")
	}
	if settingsErr == nil {
		if settings.Definitions == nil {
			settings.Definitions = []clients.MessageSettingDefinition{}
		}
		if settings.Settings == nil {
			settings.Settings = map[string]int{}
		}
		payload["settings"] = settings
	} else {
		payload["settings"] = nil
		payload["settingsError"] = messageErrorText(settingsErr, "admin")
	}
	WriteSuccess(w, http.StatusOK, payload)
}

func parseStructuredCatalogBody(raw map[string]any) (map[string]any, string, bool) {
	type rowsState struct {
		rows map[int]map[string]string
	}
	groups := rowsState{rows: map[int]map[string]string{}}
	threads := rowsState{rows: map[int]map[string]string{}}
	groupFields := map[string]bool{
		"label": true, "displayName": true, "postPolicy": true,
		"memberVisibility": true, "createPolicy": true, "memberLimit": true,
	}
	threadFields := map[string]bool{"label": true, "displayName": true}
	rawCap := ""
	capPresent := false
	for name, value := range raw {
		text, ok := value.(string)
		if !ok {
			return nil, "", false
		}
		if name == "nonAdminCap" {
			rawCap = text
			capPresent = true
			continue
		}
		match := labelCatalogRowPattern.FindStringSubmatch(name)
		if match == nil {
			return nil, "", false
		}
		index, err := strconv.Atoi(match[2])
		if err != nil || index < 0 {
			return nil, "", false
		}
		field := match[3]
		if match[1] == "groups" {
			if !groupFields[field] {
				return nil, "", false
			}
			if groups.rows[index] == nil {
				groups.rows[index] = map[string]string{}
			}
			groups.rows[index][field] = text
		} else {
			if !threadFields[field] {
				return nil, "", false
			}
			if threads.rows[index] == nil {
				threads.rows[index] = map[string]string{}
			}
			threads.rows[index][field] = text
		}
	}
	if !capPresent {
		return nil, "", false
	}
	ordered := func(rows map[int]map[string]string) ([]map[string]string, bool) {
		indices := make([]int, 0, len(rows))
		for index := range rows {
			indices = append(indices, index)
		}
		sort.Ints(indices)
		out := make([]map[string]string, 0, len(indices))
		for expected, index := range indices {
			if index != expected {
				return nil, false
			}
			out = append(out, rows[index])
		}
		return out, true
	}
	orderedGroups, ok := ordered(groups.rows)
	if !ok {
		return nil, "", false
	}
	orderedThreads, ok := ordered(threads.rows)
	if !ok {
		return nil, "", false
	}
	groupPayload := make([]any, 0, len(orderedGroups))
	for _, row := range orderedGroups {
		label, okLabel := row["label"]
		displayName, okDisplay := row["displayName"]
		postPolicy, okPost := row["postPolicy"]
		memberVisibility, okVisibility := row["memberVisibility"]
		createPolicy, okCreate := row["createPolicy"]
		if !okLabel || !okDisplay || !okPost || !okVisibility || !okCreate {
			return nil, "", false
		}
		entry := map[string]any{
			"label": label, "displayName": displayName, "postPolicy": postPolicy,
			"memberVisibility": memberVisibility, "createPolicy": createPolicy,
		}
		if rawLimit, present := row["memberLimit"]; present && strings.TrimSpace(rawLimit) != "" {
			trimmed := strings.TrimSpace(rawLimit)
			if digitsOnlyPattern.MatchString(trimmed) {
				parsed, err := strconv.ParseInt(trimmed, 10, 64)
				if err != nil || parsed > 9007199254740991 {
					entry["memberLimit"] = trimmed
				} else {
					entry["memberLimit"] = float64(parsed)
				}
			} else {
				entry["memberLimit"] = trimmed
			}
		}
		groupPayload = append(groupPayload, entry)
	}
	threadPayload := make([]any, 0, len(orderedThreads))
	for _, row := range orderedThreads {
		label, okLabel := row["label"]
		displayName, okDisplay := row["displayName"]
		if !okLabel || !okDisplay {
			return nil, "", false
		}
		threadPayload = append(threadPayload, map[string]any{"label": label, "displayName": displayName})
	}
	return map[string]any{"groups": groupPayload, "threads": threadPayload}, rawCap, true
}

func (s *Server) handleAdminMessageLabelCatalogPut(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, 256<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Check the label catalog form values and try again.")
		return
	}
	record, isMap := asJSONMap(raw)
	if !isMap {
		WriteError(w, r, http.StatusBadRequest, "Check the label catalog form values and try again.")
		return
	}
	catalogValue, rawCap, parsed := parseStructuredCatalogBody(record)
	if !parsed {
		WriteError(w, r, http.StatusBadRequest, "Check the label catalog form values and try again.")
		return
	}
	catalog, err := messages.ValidateLabelCatalog(catalogValue)
	if err != nil {
		WriteError(w, r, http.StatusBadRequest, err.Error())
		return
	}
	capValue, capErr := messages.ParseGroupNonAdminCap(rawCap, true)
	if capErr != nil {
		WriteError(w, r, http.StatusBadRequest, capErr.Error())
		return
	}
	if err := s.Store.SetSiteConfigMany(r.Context(), map[string]string{
		messages.LabelsConfigKey:     messages.MarshalLabelCatalogJSON(catalog),
		messages.GroupNonAdminCapKey: strconv.Itoa(capValue),
	}); err != nil {
		WriteError(w, r, http.StatusInternalServerError, "Could not save the label catalog.")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"catalog": messages.LabelCatalogToMap(catalog), "nonAdminCap": capValue,
	})
}

func (s *Server) handleAdminMessageSettingsPatch(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, 64<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, msgInvalidSetting)
		return
	}
	record, isMap := asJSONMap(raw)
	if !isMap {
		WriteError(w, r, http.StatusBadRequest, msgInvalidSetting)
		return
	}
	ctx := r.Context()
	settings, err := s.Message.GetMessageSettings(ctx)
	if err != nil {
		writeAdminMessageFailure(w, r, err, "admin")
		return
	}
	definitions := map[string]clients.MessageSettingDefinition{}
	for _, definition := range settings.Definitions {
		definitions[definition.Key] = definition
	}
	patch := map[string]int{}
	for name, rawValue := range record {
		if strings.HasPrefix(name, "$ACTION_") {
			continue
		}
		if !strings.HasPrefix(name, "setting_") {
			WriteError(w, r, http.StatusBadRequest, msgInvalidSetting)
			return
		}
		key := strings.TrimPrefix(name, "setting_")
		definition, found := definitions[key]
		if !found {
			WriteError(w, r, http.StatusBadRequest, msgInvalidSetting)
			return
		}
		var value int64
		switch v := rawValue.(type) {
		case string:
			if !integerStringPattern.MatchString(v) {
				WriteError(w, r, http.StatusBadRequest, msgInvalidSetting)
				return
			}
			parsed, parseErr := strconv.ParseInt(v, 10, 64)
			if parseErr != nil {
				WriteError(w, r, http.StatusBadRequest, msgInvalidSetting)
				return
			}
			value = parsed
		default:
			parsed, parseOK := parseIntegerValue(rawValue)
			if !parseOK {
				WriteError(w, r, http.StatusBadRequest, msgInvalidSetting)
				return
			}
			value = parsed
		}
		if value < int64(definition.Min) || value > int64(definition.Max) || value > 9007199254740991 || value < -9007199254740991 {
			WriteError(w, r, http.StatusBadRequest, msgInvalidSetting)
			return
		}
		patch[key] = int(value)
	}
	if len(patch) == 0 {
		WriteError(w, r, http.StatusBadRequest, msgInvalidSetting)
		return
	}
	if _, err := s.Message.UpdateMessageSettings(ctx, patch); err != nil {
		writeAdminMessageFailure(w, r, err, "admin")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminMessageGcPost(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	run, err := s.Message.RunMessageGC(r.Context())
	if err != nil {
		writeAdminMessageFailure(w, r, err, "gc")
		return
	}
	WriteSuccess(w, http.StatusAccepted, map[string]any{"run": run})
}

func validOpaqueCursor(value string) bool {
	if utf8.RuneCountInString(value) < 1 || utf8.RuneCountInString(value) > 1024 {
		return false
	}
	for _, r := range value {
		if unicode.IsSpace(r) || unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return false
		}
	}
	return true
}

func opaqueCursorQuery(r *http.Request, key string) (*string, bool) {
	values, present := r.URL.Query()[key]
	if !present {
		return nil, true
	}
	if len(values) != 1 || !validOpaqueCursor(values[0]) {
		return nil, false
	}
	value := values[0]
	return &value, true
}

func (s *Server) handleAdminMessageGroupsGet(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	token := SessionTokenFrom(r)
	if token == "" {
		WriteError(w, r, http.StatusUnauthorized, msgSessionExpired)
		return
	}
	ctx := r.Context()
	catalog := s.loadMessageCatalog(ctx)
	payload := map[string]any{
		"configured":  messageConfigured(s),
		"catalog":     messageCatalogPayload(catalog),
		"nonAdminCap": catalog.NonAdminCap,
		"groups":      nil,
		"fanout":      nil,
	}
	groupsCursor, groupsCursorValid := opaqueCursorQuery(r, "cursor")
	fanoutCursor, fanoutCursorValid := opaqueCursorQuery(r, "fanoutCursor")
	if !groupsCursorValid {
		payload["groupsError"] = msgInvalidPageLink
	}
	if !fanoutCursorValid {
		payload["fanoutError"] = msgInvalidPageLink
	}
	if messageConfigured(s) && groupsCursorValid && fanoutCursorValid {
		type groupsResult struct {
			list clients.GroupList
			err  error
		}
		type fanoutResult struct {
			list clients.FanoutJobsList
			err  error
		}
		groupsCh := make(chan groupsResult, 1)
		fanoutCh := make(chan fanoutResult, 1)
		go func() {
			includeDeleted := true
			list, err := s.Message.ListGroups(ctx, token, clients.GroupListOptions{
				Scope: "all", Limit: 50, IncludeDeleted: &includeDeleted, Cursor: groupsCursor,
			})
			groupsCh <- groupsResult{list: list, err: err}
		}()
		go func() {
			limit := 20
			state := "failed"
			list, err := s.Message.ListFanoutJobs(ctx, clients.ListFanoutJobsOptions{
				Limit: &limit, State: &state, Cursor: fanoutCursor,
			})
			fanoutCh <- fanoutResult{list: list, err: err}
		}()
		groupsOutcome := <-groupsCh
		fanoutOutcome := <-fanoutCh
		if groupsOutcome.err != nil {
			if me, ok := clients.IsMessageError(groupsOutcome.err); ok && me.Code == "invalid_cursor" {
				payload["groupsError"] = msgInvalidPageLink
			} else {
				payload["groupsError"] = messageErrorText(groupsOutcome.err, "admin")
			}
		} else {
			if groupsOutcome.list.Groups == nil {
				groupsOutcome.list.Groups = []clients.MessageGroup{}
			}
			payload["groups"] = groupsOutcome.list
		}
		if fanoutOutcome.err != nil {
			if me, ok := clients.IsMessageError(fanoutOutcome.err); ok && me.Code == "invalid_cursor" {
				payload["fanoutError"] = msgInvalidPageLink
			} else {
				payload["fanoutError"] = messageErrorText(fanoutOutcome.err, "admin")
			}
		} else {
			if fanoutOutcome.list.Jobs == nil {
				fanoutOutcome.list.Jobs = []clients.FanoutAdminJob{}
			}
			payload["fanout"] = fanoutOutcome.list
		}
	}
	WriteSuccess(w, http.StatusOK, payload)
}

type moderationDirectoryParams struct {
	Q             string
	BanStatus     string
	WarningStatus string
	MinWarnings   int
	Sort          string
	Direction     string
	Page          int
}

func singleQueryValue(r *http.Request, key string) (string, bool) {
	values, present := r.URL.Query()[key]
	if !present || len(values) != 1 {
		return "", false
	}
	return values[0], true
}

func parseModerationDirectoryParams(r *http.Request) moderationDirectoryParams {
	params := moderationDirectoryParams{
		BanStatus: "any", WarningStatus: "any", Sort: "last_warning", Direction: "desc", Page: 1,
	}
	if rawQ, ok := singleQueryValue(r, "q"); ok {
		trimmed := strings.TrimSpace(rawQ)
		if trimmed != "" && messages.UTF8ByteLength(trimmed) <= 128 {
			params.Q = trimmed
		}
	}
	if raw, ok := singleQueryValue(r, "banStatus"); ok && (raw == "any" || raw == "active" || raw == "none") {
		params.BanStatus = raw
	}
	if raw, ok := singleQueryValue(r, "warningStatus"); ok && (raw == "any" || raw == "active" || raw == "none") {
		params.WarningStatus = raw
	}
	if raw, ok := singleQueryValue(r, "minWarnings"); ok && digitsOnlyPattern.MatchString(raw) {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed >= messages.ModerationMaxDirectoryMinWarnings {
			params.MinWarnings = messages.ModerationMaxDirectoryMinWarnings
		} else {
			params.MinWarnings = int(parsed)
		}
	}
	if raw, ok := singleQueryValue(r, "sort"); ok {
		switch raw {
		case "last_warning", "total_warnings", "unacknowledged_warnings", "last_ban", "ban_expiry":
			params.Sort = raw
		}
	}
	if raw, ok := singleQueryValue(r, "dir"); ok && (raw == "asc" || raw == "desc") {
		params.Direction = raw
	}
	if raw, ok := singleQueryValue(r, "page"); ok && positiveDigitsPattern.MatchString(raw) {
		maxPage := messages.ModerationMaxDirectoryOffset/messages.ModerationDirectoryPageSize + 1
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed > int64(maxPage) {
			params.Page = maxPage
		} else {
			params.Page = int(parsed)
		}
	}
	return params
}

func moderationDirectoryPageCount(total int) int {
	pages := (total + messages.ModerationDirectoryPageSize - 1) / messages.ModerationDirectoryPageSize
	if pages < 1 {
		pages = 1
	}
	maxPages := messages.ModerationMaxDirectoryOffset/messages.ModerationDirectoryPageSize + 1
	if pages > maxPages {
		pages = maxPages
	}
	return pages
}

func (s *Server) fetchClampedModerationDirectory(ctx context.Context, params moderationDirectoryParams, authSubs []string) (clients.ModerationDirectoryPage, int, int, error) {
	limit := messages.ModerationDirectoryPageSize
	minWarnings := params.MinWarnings
	queryFor := func(page int) clients.ModerationDirectoryQuery {
		offset := (page - 1) * messages.ModerationDirectoryPageSize
		return clients.ModerationDirectoryQuery{
			AuthSubs: authSubs, Limit: &limit, Offset: &offset,
			BanStatus: params.BanStatus, WarningStatus: params.WarningStatus,
			MinWarnings: &minWarnings, Sort: params.Sort, Direction: params.Direction,
		}
	}
	page, err := s.Message.GetModerationDirectory(ctx, queryFor(params.Page))
	if err != nil {
		return page, params.Page, 1, err
	}
	if page.Users == nil {
		page.Users = []clients.ModerationDirectoryUser{}
	}
	totalPages := moderationDirectoryPageCount(page.Total)
	effectivePage := params.Page
	if effectivePage > totalPages {
		effectivePage = totalPages
	}
	if effectivePage != params.Page {
		page, err = s.Message.GetModerationDirectory(ctx, queryFor(effectivePage))
		if err != nil {
			return page, effectivePage, totalPages, err
		}
		if page.Users == nil {
			page.Users = []clients.ModerationDirectoryUser{}
		}
		totalPages = moderationDirectoryPageCount(page.Total)
	}
	return page, effectivePage, totalPages, nil
}

type moderationIdentity struct {
	Sub      string `json:"sub"`
	State    string `json:"state"`
	Username string `json:"username,omitempty"`
	Name     string `json:"name,omitempty"`
}

func identityFromAuthUser(user clients.IdentityUser) moderationIdentity {
	if user.DeletedAt != nil {
		return moderationIdentity{Sub: user.Sub, State: "missing"}
	}
	return moderationIdentity{Sub: user.Sub, State: "resolved", Username: user.Username, Name: user.Name}
}

func (s *Server) hydrateModerationIdentities(ctx context.Context, subs []string) map[string]moderationIdentity {
	identities := map[string]moderationIdentity{}
	unique := make([]string, 0, len(subs))
	seen := map[string]bool{}
	for _, sub := range subs {
		if sub != "" && !seen[sub] {
			seen[sub] = true
			unique = append(unique, sub)
		}
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	jobs := make(chan string)
	worker := func() {
		for sub := range jobs {
			lookupCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			user, err := s.Auth.GetUser(lookupCtx, sub)
			cancel()
			var identity moderationIdentity
			if err != nil {
				if se, ok := clients.IsServiceError(err); ok && se.Status == http.StatusNotFound {
					identity = moderationIdentity{Sub: sub, State: "missing"}
				} else {
					identity = moderationIdentity{Sub: sub, State: "unavailable"}
				}
			} else if user.Sub != sub {
				identity = moderationIdentity{Sub: sub, State: "unavailable"}
			} else {
				identity = identityFromAuthUser(user)
			}
			mu.Lock()
			identities[sub] = identity
			mu.Unlock()
		}
	}
	workers := len(unique)
	if workers > 20 {
		workers = 20
	}
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			worker()
		}()
	}
	for _, sub := range unique {
		jobs <- sub
	}
	close(jobs)
	wg.Wait()
	return identities
}

func moderationIdentitiesPayload(order []string, identities map[string]moderationIdentity) []moderationIdentity {
	out := make([]moderationIdentity, 0, len(order))
	seen := map[string]bool{}
	appendIdentity := func(sub string) {
		if sub == "" || seen[sub] {
			return
		}
		seen[sub] = true
		identity, ok := identities[sub]
		if !ok {
			identity = moderationIdentity{Sub: sub, State: "unavailable"}
		}
		out = append(out, identity)
	}
	for _, sub := range order {
		appendIdentity(sub)
	}
	remaining := make([]string, 0, len(identities))
	for sub := range identities {
		if !seen[sub] {
			remaining = append(remaining, sub)
		}
	}
	sort.Strings(remaining)
	for _, sub := range remaining {
		appendIdentity(sub)
	}
	return out
}

func (s *Server) handleAdminMessageModerationGet(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	params := parseModerationDirectoryParams(r)
	payload := map[string]any{"viewerSub": admin.Sub}
	// Lexicon.
	lexicon, lexErr := s.Message.GetModerationLexicon(ctx)
	if lexErr != nil {
		payload["lexicon"] = nil
		payload["lexiconError"] = messageErrorText(lexErr, "admin")
	} else {
		if lexicon.Terms == nil {
			lexicon.Terms = []string{}
		}
		payload["lexicon"] = lexicon
	}
	// Events.
	eventsCursor, eventsCursorValid := opaqueCursorQuery(r, "cursor")
	if !eventsCursorValid {
		payload["events"] = nil
		payload["eventsError"] = msgInvalidPageLink
	} else {
		limit := 20
		events, eventsErr := s.Message.ListModerationEvents(ctx, &limit, eventsCursor)
		if eventsErr != nil {
			payload["events"] = nil
			payload["eventsError"] = messageErrorText(eventsErr, "admin")
		} else {
			if events.Events == nil {
				events.Events = []clients.ModerationEvent{}
			}
			payload["events"] = events
		}
	}
	// User detail.
	if rawUser, present := singleQueryValue(r, "user"); present {
		trimmed := strings.TrimSpace(rawUser)
		if trimmed != "" && len(trimmed) <= 128 {
			detail, detailErr := s.Message.GetModerationUser(ctx, trimmed)
			if detailErr != nil {
				payload["userDetail"] = nil
				payload["userError"] = messageErrorText(detailErr, "admin")
			} else {
				if detail.Warnings == nil {
					detail.Warnings = []clients.ModerationAdminWarning{}
				}
				payload["userDetail"] = detail
			}
		}
	}
	// Directory.
	if params.Q != "" {
		searchCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		search, searchErr := s.Auth.SearchUsers(searchCtx, params.Q, messages.ModerationMaxDirectoryAuthSubs)
		cancel()
		if searchErr != nil {
			payload["directory"] = nil
			if se, ok := clients.IsServiceError(searchErr); ok && se.Status == http.StatusTooManyRequests {
				payload["directoryError"] = "Too many requests. Try again shortly."
			} else {
				payload["directoryError"] = msgAuthUnavailable
			}
		} else {
			items := search.Items
			searchTruncated := search.Truncated
			if len(items) > messages.ModerationMaxDirectoryAuthSubs {
				items = items[:messages.ModerationMaxDirectoryAuthSubs]
				searchTruncated = true
			}
			identities := map[string]moderationIdentity{}
			order := make([]string, 0, len(items))
			for _, user := range items {
				identity := identityFromAuthUser(user)
				identities[user.Sub] = identity
				order = append(order, user.Sub)
			}
			authSubs := append([]string{}, order...)
			page, effectivePage, totalPages, dirErr := s.fetchClampedModerationDirectory(ctx, params, authSubs)
			if dirErr != nil {
				payload["directory"] = nil
				payload["directoryError"] = messageErrorText(dirErr, "admin")
			} else {
				for _, user := range page.Users {
					if _, found := identities[user.AuthSub]; !found {
						identities[user.AuthSub] = moderationIdentity{Sub: user.AuthSub, State: "unavailable"}
						order = append(order, user.AuthSub)
					}
				}
				payload["directory"] = map[string]any{
					"page": page, "effectivePage": effectivePage, "totalPages": totalPages,
					"identities":      moderationIdentitiesPayload(order, identities),
					"searchTruncated": searchTruncated,
					"searchLimit":     messages.ModerationMaxDirectoryAuthSubs,
				}
			}
		}
	} else {
		page, effectivePage, totalPages, dirErr := s.fetchClampedModerationDirectory(ctx, params, nil)
		if dirErr != nil {
			payload["directory"] = nil
			payload["directoryError"] = messageErrorText(dirErr, "admin")
		} else {
			subs := make([]string, 0, len(page.Users))
			for _, user := range page.Users {
				subs = append(subs, user.AuthSub)
			}
			identities := s.hydrateModerationIdentities(ctx, subs)
			order := make([]string, 0, len(page.Users))
			for _, user := range page.Users {
				order = append(order, user.AuthSub)
				if _, found := identities[user.AuthSub]; !found {
					identities[user.AuthSub] = moderationIdentity{Sub: user.AuthSub, State: "unavailable"}
				}
			}
			payload["directory"] = map[string]any{
				"page": page, "effectivePage": effectivePage, "totalPages": totalPages,
				"identities":      moderationIdentitiesPayload(order, identities),
				"searchTruncated": false,
				"searchLimit":     messages.ModerationMaxDirectoryAuthSubs,
			}
		}
	}
	WriteSuccess(w, http.StatusOK, payload)
}

func (s *Server) handleAdminModerationBlockWordsPut(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	raw, ok := readJSONAny(r, 256<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, msgRequestRejected)
		return
	}
	record, isMap := asJSONMap(raw)
	if !isMap {
		WriteError(w, r, http.StatusBadRequest, msgRequestRejected)
		return
	}
	rawRevision, revisionOK := mapString(record, "expectedRevision")
	rawTerms, termsOK := mapString(record, "terms")
	if !revisionOK || !termsOK || !positiveDigitsPattern.MatchString(rawRevision) {
		WriteError(w, r, http.StatusBadRequest, msgRequestRejected)
		return
	}
	revision64, parseErr := strconv.ParseInt(rawRevision, 10, 64)
	if parseErr != nil || revision64 < 1 || revision64 > 9007199254740991 {
		WriteError(w, r, http.StatusBadRequest, msgRequestRejected)
		return
	}
	terms, termsValid := messages.ParseModerationBlockList(rawTerms)
	if !termsValid {
		WriteError(w, r, http.StatusBadRequest, msgInvalidLexicon)
		return
	}
	actor := admin.Sub
	if _, err := s.Message.ReplaceModerationLexicon(r.Context(), clients.ReplaceModerationLexiconInput{
		ExpectedRevision: int(revision64), Terms: terms, ActorAuthSub: &actor,
	}); err != nil {
		writeAdminMessageFailure(w, r, err, "admin")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminModerationWarningRevoke(w http.ResponseWriter, r *http.Request) {
	admin, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	raw, ok := readJSONAny(r, 8<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, msgRequestRejected)
		return
	}
	record, isMap := asJSONMap(raw)
	if !isMap {
		WriteError(w, r, http.StatusBadRequest, msgRequestRejected)
		return
	}
	sub, subOK := mapString(record, "sub")
	warningID, warningOK := mapString(record, "warningId")
	if !subOK || !warningOK || sub == "" || len(sub) > 128 || warningID == "" || len(warningID) > 128 {
		WriteError(w, r, http.StatusBadRequest, msgRequestRejected)
		return
	}
	actor := admin.Sub
	if _, err := s.Message.RevokeModerationWarning(r.Context(), sub, warningID, &actor); err != nil {
		writeAdminMessageFailure(w, r, err, "admin")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

var _ = regexp.MustCompile
