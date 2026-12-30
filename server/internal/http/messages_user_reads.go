package http

import (
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

func messageReadStatus(err error) int {
	if me, ok := clients.IsMessageError(err); ok {
		if me.Source == "config" || me.Code == "not_configured" {
			return http.StatusServiceUnavailable
		}
		if me.Status == http.StatusNotFound || me.Code == "not_found" {
			return http.StatusNotFound
		}
		if me.Status == http.StatusTooManyRequests || me.Code == "rate_limited" {
			return http.StatusTooManyRequests
		}
		if me.TimedOut || me.Code == "timeout" {
			return http.StatusGatewayTimeout
		}
		if me.Status >= 400 && me.Status < 500 {
			return http.StatusBadRequest
		}
		return http.StatusBadGateway
	}
	return http.StatusBadGateway
}

func writeMessageReadError(w http.ResponseWriter, r *http.Request, err error) {
	WriteError(w, r, messageReadStatus(err), messageErrorText(err, "default"))
}

func (s *Server) handleMessagesLayout(w http.ResponseWriter, r *http.Request) {
	_, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	if !messageConfigured(s) {
		WriteSuccess(w, http.StatusOK, map[string]any{"configured": false, "moderationStatus": nil})
		return
	}
	var status any
	if value, err := s.Message.GetModerationStatus(r.Context(), token); err == nil {
		status = value
	}
	WriteSuccess(w, http.StatusOK, map[string]any{"configured": true, "moderationStatus": status})
}

func (s *Server) handleMessageGroupsList(w http.ResponseWriter, r *http.Request) {
	_, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	if !messageConfigured(s) {
		WriteSuccess(w, http.StatusOK, map[string]any{"configured": false, "groups": []any{}, "labels": map[string]any{}})
		return
	}
	stack, valid := parseQueryCursorStack(r)
	if !valid {
		WriteError(w, r, http.StatusBadRequest, msgInvalidPageLink)
		return
	}
	result, err := s.Message.ListGroups(r.Context(), token, clients.GroupListOptions{
		Scope: "member", Limit: 20, Cursor: messages.TopCursor(stack),
	})
	if err != nil {
		writeMessageReadError(w, r, err)
		return
	}
	catalog := s.loadMessageCatalog(r.Context())
	payload := map[string]any{
		"configured": true,
		"groups":     serializeGroups(result.Groups, catalog.Catalog),
		"labels":     map[string]any{},
		"catalog":    messages.LabelCatalogToMap(catalog.Catalog),
	}
	if result.NextCursor != nil {
		payload["nextCursor"] = *result.NextCursor
	}
	WriteSuccess(w, http.StatusOK, payload)
}

func (s *Server) handleMessageConversationDetail(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	if !messageConfigured(s) {
		WriteError(w, r, http.StatusServiceUnavailable, msgNotConfigured)
		return
	}
	groupID := r.PathValue("id")
	stack, valid := parseQueryCursorStack(r)
	if !valid {
		WriteError(w, r, http.StatusBadRequest, msgInvalidPageLink)
		return
	}
	ctx := r.Context()
	group, mode, membershipRole, readScope, found, err := s.getConversationForViewer(ctx, token, user, groupID)
	if err != nil {
		writeMessageReadError(w, r, err)
		return
	}
	if !found {
		WriteError(w, r, http.StatusNotFound, "This conversation is not available.")
		return
	}
	catalog := s.loadMessageCatalog(ctx)
	messagesResult, err := s.Message.ListGroupMessages(ctx, token, readScope, group.ID, clients.GroupMessagesOptions{
		Limit: 50, Cursor: messages.TopCursor(stack), IncludeContent: true,
	})
	if err != nil {
		writeMessageReadError(w, r, err)
		return
	}
	items := make([]clients.MessageListItem, 0, len(messagesResult.Messages))
	for _, item := range messagesResult.Messages {
		if item.Message.ThreadID != nil {
			continue
		}
		items = append(items, item)
	}
	members := []clients.GroupMember{}
	showMembers := mode != "none" && messages.CanViewGroupMembers(user.Role, derefString(membershipRole), group.MemberVisibility)
	if showMembers {
		var cursor *string
		for page := 0; page < 10; page++ {
			membersResult, membersErr := s.Message.ListGroupMembers(ctx, token, readScope, group.ID, clients.GroupMemberListOptions{Limit: 200, Cursor: cursor})
			if membersErr != nil {
				break
			}
			members = append(members, membersResult.Members...)
			if membersResult.NextCursor == nil {
				break
			}
			cursor = membersResult.NextCursor
		}
	}
	coverageComplete := true
	var ownWrap any
	if group.ContentProtection == "e2ee" {
		coverageComplete = false
		if membershipRole != nil {
			if wrap, wrapErr := s.Store.GetOwnCryptoGroupWrap(ctx, user.Sub, group.ID, true); wrapErr == nil {
				ownWrap = wrapToClient(wrap)
			}
		}
		if roster, rosterErr := s.listAllGroupMembers(ctx, token, readScope, group.ID); rosterErr == nil {
			if coverage, covErr := s.Store.CryptoGroupWrapCoverage(ctx, group.ID, roster); covErr == nil {
				coverageComplete = coverage.Complete
			}
		}
	}
	subs := []string{}
	for _, item := range items {
		if item.Message.SenderAuthSub != nil {
			subs = append(subs, *item.Message.SenderAuthSub)
		}
	}
	for _, member := range members {
		subs = append(subs, member.AuthSub)
	}
	labels := s.resolveUserLabels(ctx, subs, user)
	var role any
	if membershipRole != nil {
		role = *membershipRole
	}
	payload := map[string]any{
		"configured":       true,
		"sourceApp":        s.messageSourceApp(),
		"group":            groupMap(*group, catalog.Catalog),
		"mode":             mode,
		"membershipRole":   role,
		"role":             role,
		"readScope":        readScope,
		"messages":         s.messageListItems(items),
		"members":          members,
		"catalog":          messages.LabelCatalogToMap(catalog.Catalog),
		"labels":           labels,
		"ownWrap":          ownWrap,
		"coverageComplete": coverageComplete,
	}
	if messagesResult.NextCursor != nil {
		payload["nextCursor"] = *messagesResult.NextCursor
	}
	WriteSuccess(w, http.StatusOK, payload)
}

func (s *Server) handleMessageNewData(w http.ResponseWriter, r *http.Request) {
	user, _, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	mode := "direct"
	if r.URL.Query().Get("type") == "group" {
		mode = "group"
	}
	if !messageConfigured(s) {
		WriteSuccess(w, http.StatusOK, map[string]any{"configured": false, "mode": mode, "viewerReady": false, "catalog": nil, "groupMemberCap": nil})
		return
	}
	viewerReady := s.viewerCryptoReady(r.Context(), user.Sub)
	payload := map[string]any{"configured": true, "mode": mode, "viewerReady": viewerReady}
	if mode == "group" {
		catalog := s.loadMessageCatalog(r.Context())
		payload["catalog"] = messages.LabelCatalogToMap(catalog.Catalog)
		payload["groupMemberCap"] = catalog.NonAdminCap
	} else {
		payload["catalog"] = nil
		payload["groupMemberCap"] = nil
	}
	WriteSuccess(w, http.StatusOK, payload)
}

func (s *Server) handleMessageInboxList(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	if !messageConfigured(s) {
		WriteSuccess(w, http.StatusOK, map[string]any{"configured": false, "items": []any{}, "labels": map[string]any{}})
		return
	}
	state := "active"
	queryState := r.URL.Query().Get("state")
	if queryState == "archived" {
		state = "archived"
	} else if queryState != "" && queryState != "active" {
		state = "active"
	}
	// The service expects an explicit state enum; active means "all" in its API.
	serviceState := state
	if serviceState == "active" {
		serviceState = "all"
	}
	stack, valid := parseQueryCursorStack(r)
	if !valid {
		WriteError(w, r, http.StatusBadRequest, msgInvalidPageLink)
		return
	}
	result, err := s.Message.ListInbox(r.Context(), token, clients.ListInboxOptions{
		State: serviceState, Limit: 20, Cursor: messages.TopCursor(stack), IncludeContent: true,
	})
	if err != nil {
		writeMessageReadError(w, r, err)
		return
	}
	subs := []string{}
	rows := make([]map[string]any, 0, len(result.Items))
	for _, item := range result.Items {
		if item.Message.SenderKind == "user" && item.Message.SenderAuthSub != nil {
			subs = append(subs, *item.Message.SenderAuthSub)
		}
		rows = append(rows, map[string]any{"message": s.decodeMessageForServerView(item.Message), "delivery": item.Delivery})
	}
	payload := map[string]any{
		"configured": true, "items": rows,
		"labels": s.resolveUserLabels(r.Context(), subs, user),
	}
	if result.NextCursor != nil {
		payload["nextCursor"] = *result.NextCursor
	}
	WriteSuccess(w, http.StatusOK, payload)
}

func (s *Server) handleMessageInboxDetail(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	if !messageConfigured(s) {
		WriteError(w, r, http.StatusServiceUnavailable, msgNotConfigured)
		return
	}
	ctx := r.Context()
	id := r.PathValue("id")
	detail, err := s.Message.GetInboxItem(ctx, token, id)
	if err != nil {
		writeMessageReadError(w, r, err)
		return
	}
	catalog := s.loadMessageCatalog(ctx)
	message := detail.Message
	rootMessageID := ""
	scope := "member"
	if user.Role == "admin" {
		scope = "all"
	}
	if message.ThreadID != nil {
		if threadResult, threadErr := s.Message.GetThread(ctx, token, scope, *message.ThreadID); threadErr == nil {
			rootMessageID = threadResult.Thread.RootMessageID
		}
	}
	messageMap := s.decodeMessageForServerView(message)
	var groupMapValue any
	var threadValue any
	ownWrap := any(nil)
	coverageComplete := message.ContentProtection != "e2ee"
	canPost := false
	if message.GroupID != nil {
		groupResult, groupErr := s.Message.GetGroup(ctx, token, scope, *message.GroupID)
		if groupErr == nil {
			group := groupResult.Group
			groupMapValue = groupMap(group, catalog.Catalog)
			if group.ContentProtection == "e2ee" {
				coverageComplete = false
				if group.Role != nil {
					if wrap, wrapErr := s.Store.GetOwnCryptoGroupWrap(ctx, user.Sub, group.ID, true); wrapErr == nil {
						ownWrap = wrapToClient(wrap)
					}
				}
				if roster, rosterErr := s.listAllGroupMembers(ctx, token, scope, group.ID); rosterErr == nil {
					if coverage, covErr := s.Store.CryptoGroupWrapCoverage(ctx, group.ID, roster); covErr == nil {
						coverageComplete = coverage.Complete
					}
				}
			}
			canPost = group.DeletedAt == nil && group.Role != nil && messages.CanPostInGroup(derefString(group.Role), group.PostPolicy)
			oneMemberDirect := group.Label == messages.ReservedDirectLabel && (group.MemberCount == nil || *group.MemberCount <= 1)
			if oneMemberDirect {
				canPost = false
			}
		}
	}
	if message.ThreadID != nil {
		if threadResult, threadErr := s.Message.GetThread(ctx, token, scope, *message.ThreadID); threadErr == nil {
			t := threadResult.Thread
			threadValue = map[string]any{
				"id": t.ID, "label": t.Label, "rootMessageId": t.RootMessageID,
				"contentProtection": t.ContentProtection,
			}
		}
	}
	_ = rootMessageID
	subs := []string{}
	if message.SenderAuthSub != nil {
		subs = append(subs, *message.SenderAuthSub)
	}
	payload := map[string]any{
		"configured":       true,
		"detail":           map[string]any{"message": messageMap, "delivery": detail.Delivery},
		"labels":           s.resolveUserLabels(ctx, subs, user),
		"group":            groupMapValue,
		"thread":           threadValue,
		"catalog":          messages.LabelCatalogToMap(catalog.Catalog),
		"ownWrap":          ownWrap,
		"coverageComplete": coverageComplete,
		"canPost":          canPost,
	}
	WriteSuccess(w, http.StatusOK, payload)
}

func (s *Server) handleMessageOutboxList(w http.ResponseWriter, r *http.Request) {
	_, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	if !messageConfigured(s) {
		WriteSuccess(w, http.StatusOK, map[string]any{"configured": false, "items": []any{}})
		return
	}
	stack, valid := parseQueryCursorStack(r)
	if !valid {
		WriteError(w, r, http.StatusBadRequest, msgInvalidPageLink)
		return
	}
	result, err := s.Message.ListOutbox(r.Context(), token, clients.ListOutboxOptions{
		Limit: 20, Cursor: messages.TopCursor(stack), IncludeContent: true,
	})
	if err != nil {
		writeMessageReadError(w, r, err)
		return
	}
	items := make([]map[string]any, 0, len(result.Items))
	for _, message := range result.Items {
		items = append(items, s.decodeMessageForServerView(message))
	}
	payload := map[string]any{"configured": true, "items": items}
	if result.NextCursor != nil {
		payload["nextCursor"] = *result.NextCursor
	}
	WriteSuccess(w, http.StatusOK, payload)
}

func (s *Server) handleMessageOutboxDetail(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	if !messageConfigured(s) {
		WriteError(w, r, http.StatusServiceUnavailable, msgNotConfigured)
		return
	}
	ctx := r.Context()
	id := r.PathValue("id")
	deliveriesCursor, valid := messages.ParseOpaqueCursor(r.URL.Query().Get("deliveriesCursor"), r.URL.Query().Has("deliveriesCursor"), 1024)
	if !valid {
		WriteError(w, r, http.StatusBadRequest, msgInvalidPageLink)
		return
	}
	detail, err := s.Message.GetOutboxItem(ctx, token, id, clients.OutboxDetailOptions{DeliveriesCursor: deliveriesCursor})
	if err != nil {
		writeMessageReadError(w, r, err)
		return
	}
	catalog := s.loadMessageCatalog(ctx)
	subs := make([]string, 0, len(detail.Deliveries))
	for _, delivery := range detail.Deliveries {
		subs = append(subs, delivery.RecipientAuthSub)
	}
	detailMap, _ := structToMap(detail)
	if detailMap != nil {
		detailMap["message"] = s.decodeMessageForServerView(detail.Message)
	}
	groupDeleted := false
	payload := map[string]any{
		"configured":   true,
		"detail":       detailMap,
		"labels":       s.resolveUserLabels(ctx, subs, user),
		"catalog":      messages.LabelCatalogToMap(catalog.Catalog),
		"ownWrap":      nil,
		"groupDeleted": groupDeleted,
	}
	if detail.Message.GroupID != nil {
		if groupResult, groupErr := s.Message.GetGroup(ctx, token, "member", *detail.Message.GroupID); groupErr == nil {
			groupDeleted = groupResult.Group.DeletedAt != nil
			payload["groupDeleted"] = groupDeleted
			if groupResult.Group.ContentProtection == "e2ee" {
				if wrap, wrapErr := s.Store.GetOwnCryptoGroupWrap(ctx, user.Sub, groupResult.Group.ID, true); wrapErr == nil {
					payload["ownWrap"] = wrapToClient(wrap)
				}
			}
		}
	}
	WriteSuccess(w, http.StatusOK, payload)
}

func (s *Server) findGroupRootItem(ctx interface {
	Done() <-chan struct{}
	Err() error
	Deadline() (time.Time, bool)
	Value(any) any
}, token, scope, groupID, rootID string) (*clients.MessageListItem, error) {
	var cursor *string
	for page := 0; page < 20; page++ {
		result, err := s.Message.ListGroupMessages(ctx, token, scope, groupID, clients.GroupMessagesOptions{
			Limit: 50, IncludeContent: true, Cursor: cursor,
		})
		if err != nil {
			return nil, err
		}
		for i := range result.Messages {
			if result.Messages[i].Message.ID == rootID {
				item := result.Messages[i]
				return &item, nil
			}
		}
		if result.NextCursor == nil {
			return nil, nil
		}
		cursor = result.NextCursor
	}
	return nil, nil
}

func (s *Server) handleMessageThreadDetail(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	if !messageConfigured(s) {
		WriteError(w, r, http.StatusServiceUnavailable, msgNotConfigured)
		return
	}
	ctx := r.Context()
	id := r.PathValue("id")
	scope := "all"
	if user.Role != "admin" {
		scope = "member"
	}
	threadResult, err := s.Message.GetThread(ctx, token, scope, id)
	if err != nil && scope == "all" {
		if threadResult2, err2 := s.Message.GetThread(ctx, token, "member", id); err2 == nil {
			threadResult = threadResult2
			err = nil
			scope = "member"
		}
	}
	if err != nil {
		writeMessageReadError(w, r, err)
		return
	}
	thread := threadResult.Thread
	catalog := s.loadMessageCatalog(ctx)
	stack, valid := parseQueryCursorStack(r)
	if !valid {
		WriteError(w, r, http.StatusBadRequest, msgInvalidPageLink)
		return
	}
	var accessGroup *clients.MessageGroup
	var membershipRole *string
	var mode string
	if thread.GroupID != nil {
		group, accessMode, role, readScope, found, accessErr := s.getConversationForViewer(ctx, token, user, *thread.GroupID)
		if accessErr != nil {
			writeMessageReadError(w, r, accessErr)
			return
		}
		if !found {
			WriteError(w, r, http.StatusNotFound, "This thread is not available.")
			return
		}
		accessGroup = group
		membershipRole = role
		mode = accessMode
		scope = readScope
	}
	participants := []clients.ThreadParticipant{}
	if thread.GroupID == nil {
		var cursor *string
		for page := 0; page < 10; page++ {
			result, partErr := s.Message.ListThreadParticipants(ctx, token, scope, thread.ID, clients.GroupMemberListOptions{Limit: 200, Cursor: cursor})
			if partErr != nil {
				break
			}
			participants = append(participants, result.Participants...)
			if result.NextCursor == nil {
				break
			}
			cursor = result.NextCursor
		}
	}
	messagesResult, err := s.Message.ListThreadMessages(ctx, token, scope, thread.ID, clients.GroupMessagesOptions{
		Limit: 50, Cursor: messages.TopCursor(stack), IncludeContent: true,
	})
	if err != nil {
		writeMessageReadError(w, r, err)
		return
	}
	var rootItem any
	if thread.GroupID != nil {
		if item, rootErr := s.findGroupRootItem(ctx, token, scope, *thread.GroupID, thread.RootMessageID); rootErr == nil && item != nil {
			rootItem = map[string]any{"message": s.decodeMessageForServerView(item.Message), "delivery": item.Delivery, "thread": item.Thread}
		}
	} else if outbox, rootErr := s.Message.GetOutboxItem(ctx, token, thread.RootMessageID, clients.OutboxDetailOptions{}); rootErr == nil {
		rootItem = map[string]any{"message": s.decodeMessageForServerView(outbox.Message)}
	} else if rootDelivery := r.URL.Query().Get("rootDelivery"); rootDelivery != "" {
		if inbox, inboxErr := s.Message.GetInboxItem(ctx, token, rootDelivery); inboxErr == nil && inbox.Message.ID == thread.RootMessageID {
			rootItem = map[string]any{"message": s.decodeMessageForServerView(inbox.Message), "delivery": inbox.Delivery}
		}
	}
	rootProtection := derefString(thread.ContentProtection)
	if rootMap, ok := rootItem.(map[string]any); ok && rootProtection == "" {
		if msgMap, ok := rootMap["message"].(map[string]any); ok {
			if p, ok := msgMap["contentProtection"].(string); ok {
				rootProtection = p
			}
		}
	}
	e2ee := (derefString(thread.ContentProtection) == "e2ee") || rootProtection == "e2ee"
	var ownWrap any
	coverageComplete := !e2ee
	if e2ee && thread.GroupID != nil && membershipRole != nil {
		if wrap, wrapErr := s.Store.GetOwnCryptoGroupWrap(ctx, user.Sub, *thread.GroupID, true); wrapErr == nil {
			ownWrap = wrapToClient(wrap)
		}
		if roster, rosterErr := s.listAllGroupMembers(ctx, token, scope, *thread.GroupID); rosterErr == nil {
			coverageComplete = false
			if coverage, covErr := s.Store.CryptoGroupWrapCoverage(ctx, *thread.GroupID, roster); covErr == nil {
				coverageComplete = coverage.Complete
			}
		} else {
			coverageComplete = false
		}
	}
	canPost := false
	if thread.GroupID != nil && accessGroup != nil {
		canPost = mode != "admin_read_only" && accessGroup.DeletedAt == nil && membershipRole != nil && messages.CanPostInGroup(derefString(membershipRole), accessGroup.PostPolicy)
	} else if thread.GroupID == nil {
		isParticipant := false
		for _, p := range participants {
			if p.AuthSub == user.Sub {
				isParticipant = true
				break
			}
		}
		canPost = isParticipant && rootProtection != "e2ee"
	}
	if e2ee && (!coverageComplete || ownWrap == nil) {
		canPost = false
	}
	subs := []string{}
	for _, item := range messagesResult.Messages {
		if item.Message.SenderAuthSub != nil {
			subs = append(subs, *item.Message.SenderAuthSub)
		}
	}
	if rootMap, ok := rootItem.(map[string]any); ok {
		if msgMap, ok := rootMap["message"].(map[string]any); ok {
			if sub, ok := msgMap["senderAuthSub"].(string); ok {
				subs = append(subs, sub)
			}
		}
	}
	var groupValue any
	if accessGroup != nil {
		groupValue = groupMap(*accessGroup, catalog.Catalog)
	}
	var role any
	if membershipRole != nil {
		role = *membershipRole
	}
	payload := map[string]any{
		"configured":       true,
		"thread":           thread,
		"messages":         s.messageListItems(messagesResult.Messages),
		"rootItem":         rootItem,
		"participants":     participants,
		"group":            groupValue,
		"membershipRole":   role,
		"readScope":        scope,
		"ownWrap":          ownWrap,
		"coverageComplete": coverageComplete,
		"canPost":          canPost,
		"sourceApp":        s.messageSourceApp(),
		"labels":           s.resolveUserLabels(ctx, subs, user),
		"catalog":          messages.LabelCatalogToMap(catalog.Catalog),
	}
	if mode != "" {
		payload["mode"] = mode
	}
	if messagesResult.NextCursor != nil {
		payload["nextCursor"] = *messagesResult.NextCursor
	}
	WriteSuccess(w, http.StatusOK, payload)
}

type muteCandidate struct {
	AuthSub  string
	Index    int
	Label    string
	Username string
}

func (s *Server) loadMuteCandidates(r *http.Request, token string, user *AppUser) map[string][]muteCandidate {
	ctx := r.Context()
	directGroupIDs := map[string]bool{}
	{
		var cursor *string
		for page := 0; page < 10; page++ {
			result, err := s.Message.ListGroups(ctx, token, clients.GroupListOptions{Scope: "member", Limit: 20, Cursor: cursor})
			if err != nil {
				break
			}
			for _, group := range result.Groups {
				if messages.IsReservedGroupLabel(group.Label) {
					directGroupIDs[group.ID] = true
				}
			}
			if result.NextCursor == nil {
				break
			}
			cursor = result.NextCursor
		}
	}
	sets := map[string]map[string]bool{"direct": {}, "group": {}, "thread": {}}
	addMessage := func(message clients.Message) {
		if message.SenderKind != "user" || message.SenderAuthSub == nil || *message.SenderAuthSub == user.Sub {
			return
		}
		sub := *message.SenderAuthSub
		category := "direct"
		if message.ThreadID != nil {
			category = "thread"
		} else if message.GroupID != nil {
			if directGroupIDs[*message.GroupID] {
				category = "direct"
			} else {
				category = "group"
			}
		}
		sets[category][sub] = true
	}
	for _, state := range []string{"all", "archived"} {
		var cursor *string
		for page := 0; page < 10; page++ {
			result, err := s.Message.ListInbox(ctx, token, clients.ListInboxOptions{State: state, Limit: 50, IncludeContent: false, Cursor: cursor})
			if err != nil {
				break
			}
			for _, item := range result.Items {
				addMessage(item.Message)
			}
			if result.NextCursor == nil {
				break
			}
			cursor = result.NextCursor
		}
	}
	{
		var cursor *string
		for page := 0; page < 10; page++ {
			result, err := s.Message.ListOutbox(ctx, token, clients.ListOutboxOptions{Limit: 50, IncludeContent: false, Cursor: cursor})
			if err != nil {
				break
			}
			for _, message := range result.Items {
				addMessage(message)
			}
			if result.NextCursor == nil {
				break
			}
			cursor = result.NextCursor
		}
	}
	allSubs := []string{}
	for _, category := range []string{"direct", "group", "thread"} {
		for sub := range sets[category] {
			allSubs = append(allSubs, sub)
		}
	}
	labels := s.resolveUserLabels(ctx, allSubs, user)
	out := map[string][]muteCandidate{}
	for _, category := range []string{"direct", "group", "thread"} {
		subs := make([]string, 0, len(sets[category]))
		for sub := range sets[category] {
			subs = append(subs, sub)
		}
		sort.Strings(subs)
		list := make([]muteCandidate, 0, len(subs))
		for index, sub := range subs {
			label := "App user"
			username := ""
			if entry, ok := labels[sub].(map[string]any); ok {
				if value, ok := entry["label"].(string); ok && value != "" {
					label = value
				}
				if value, ok := entry["username"].(string); ok {
					username = value
				}
			}
			list = append(list, muteCandidate{AuthSub: sub, Index: index, Label: label, Username: username})
		}
		out[category] = list
	}
	return out
}

func publicCandidates(list []muteCandidate) []map[string]any {
	rows := make([]map[string]any, 0, len(list))
	for _, candidate := range list {
		row := map[string]any{"index": candidate.Index, "label": candidate.Label}
		if candidate.Username != "" {
			row["username"] = candidate.Username
		}
		rows = append(rows, row)
	}
	return rows
}

func (s *Server) mutedViews(labels map[string]any, subs []string) []map[string]any {
	rows := make([]map[string]any, 0, len(subs))
	for index, sub := range subs {
		label := "App user"
		username := ""
		if entry, ok := labels[sub].(map[string]any); ok {
			if value, ok := entry["label"].(string); ok && value != "" {
				label = value
			}
			if value, ok := entry["username"].(string); ok {
				username = value
			}
		}
		row := map[string]any{"index": index, "authSub": sub, "label": label}
		if username != "" {
			row["username"] = username
		}
		rows = append(rows, row)
	}
	return rows
}

func (s *Server) handleMessageSettings(w http.ResponseWriter, r *http.Request) {
	user, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	if !messageConfigured(s) {
		WriteSuccess(w, http.StatusOK, map[string]any{
			"configured": false, "address": nil, "preferences": nil,
			"muted":       map[string]any{"direct": []any{}, "group": []any{}, "thread": []any{}},
			"candidates":  map[string]any{"direct": []any{}, "group": []any{}, "thread": []any{}},
			"cryptoReady": false, "identity": nil,
		})
		return
	}
	ctx := r.Context()
	var addressState any
	if address, err := s.Message.GetAddress(ctx, token); err == nil {
		addressState = address
	}
	var preferencesView any
	var mutedView any = map[string]any{"direct": []any{}, "group": []any{}, "thread": []any{}}
	var candidatesView any = map[string]any{"direct": []any{}, "group": []any{}, "thread": []any{}}
	if prefs, err := s.Message.GetPreferences(ctx, token); err == nil {
		preferencesView = prefs.Preferences
		loaded := s.loadMuteCandidates(r, token, user)
		allMuted := append(append(append([]string{}, prefs.Preferences.MutedDirect...), prefs.Preferences.MutedGroup...), prefs.Preferences.MutedThread...)
		labels := s.resolveUserLabels(ctx, allMuted, &AppUser{Sub: user.Sub, Username: user.Username})
		mutedView = map[string]any{
			"direct": s.mutedViews(labels, prefs.Preferences.MutedDirect),
			"group":  s.mutedViews(labels, prefs.Preferences.MutedGroup),
			"thread": s.mutedViews(labels, prefs.Preferences.MutedThread),
		}
		candidatesView = map[string]any{
			"direct": publicCandidates(loaded["direct"]),
			"group":  publicCandidates(loaded["group"]),
			"thread": publicCandidates(loaded["thread"]),
		}
	}
	identity, backup, ready, _ := s.Store.CryptoReadiness(ctx, user.Sub)
	var identityView any
	if identity != nil {
		var backupView any
		if backup != nil {
			backupView = map[string]any{
				"identityFingerprint": backup.IdentityFingerprint, "suite": backup.Suite, "kdf": backup.KDF,
				"kdfIterations": backup.KDFIterations, "salt": backup.Salt, "nonce": backup.Nonce,
				"ciphertext": backup.Ciphertext, "version": backup.Version,
			}
		}
		identityView = map[string]any{
			"fingerprint": identity.Fingerprint, "publicIdentityJson": identity.PublicIdentityJSON, "backup": backupView,
		}
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"configured":   true,
		"address":      addressState,
		"addressState": addressState,
		"preferences":  preferencesView,
		"muted":        mutedView,
		"candidates":   candidatesView,
		"cryptoReady":  ready,
		"identity":     identityView,
		"crypto":       map[string]any{"ready": ready, "identity": identityView},
	})
}

func (s *Server) handleMessageConfirmAddressRead(w http.ResponseWriter, r *http.Request) {
	if _, _, ok := s.isSessionUserOK(w, r); !ok {
		return
	}
	token := r.URL.Query().Get("token")
	validToken := len(token) >= 1 && len(token) <= 1024 && strings.TrimSpace(token) != ""
	WriteSuccess(w, http.StatusOK, map[string]any{"configured": messageConfigured(s), "validToken": validToken})
}

func (s *Server) handleMessageWrapSetup(w http.ResponseWriter, r *http.Request) {
	_, token, ok := s.isSessionUserOK(w, r)
	if !ok {
		return
	}
	if !messageConfigured(s) {
		WriteSuccess(w, http.StatusOK, map[string]any{"ok": false, "error": msgNotConfigured})
		return
	}
	ctx := r.Context()
	groupID := r.PathValue("id")
	if len(groupID) == 0 || len(groupID) > 128 {
		WriteSuccess(w, http.StatusOK, map[string]any{"ok": false, "error": "Conversation is required."})
		return
	}
	groupResult, err := s.Message.GetGroup(ctx, token, "member", groupID)
	if err != nil {
		WriteSuccess(w, http.StatusOK, map[string]any{"ok": false, "error": "Encryption setup could not be loaded right now."})
		return
	}
	group := groupResult.Group
	if group.DeletedAt != nil {
		WriteSuccess(w, http.StatusOK, map[string]any{"ok": false, "error": msgConversationDeleted})
		return
	}
	if group.ContentProtection != "e2ee" {
		WriteSuccess(w, http.StatusOK, map[string]any{"ok": false, "error": msgProtectionUnsupported})
		return
	}
	if group.Role == nil {
		WriteSuccess(w, http.StatusOK, map[string]any{"ok": false, "error": "Active membership is required."})
		return
	}
	roster, err := s.listAllGroupMembers(ctx, token, "member", groupID)
	if err != nil {
		WriteSuccess(w, http.StatusOK, map[string]any{"ok": false, "error": "Encryption setup could not be loaded right now."})
		return
	}
	existing, _ := s.Store.CryptoGroupWrapRecipientSubjects(ctx, groupID)
	existingSet := map[string]bool{}
	for _, sub := range existing {
		existingSet[sub] = true
	}
	readiness := s.e2eeRecipientReadiness(ctx, roster)
	if !readiness.Ready {
		WriteSuccess(w, http.StatusOK, map[string]any{"ok": false, "error": msgE2EERecipientNotReady})
		return
	}
	members := make([]map[string]any, 0, len(readiness.ReadyRecipients))
	missing := []string{}
	for _, recipient := range readiness.ReadyRecipients {
		hasWrap := existingSet[recipient.AuthSub]
		if !hasWrap {
			missing = append(missing, recipient.AuthSub)
		}
		members = append(members, map[string]any{
			"participantSubject": recipient.AuthSub,
			"publicIdentityJson": recipient.PublicIdentityJSON,
			"fingerprint":        recipient.IdentityFingerprint,
			"hasWrap":            hasWrap,
		})
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"ok": true, "groupId": groupID, "groupCreatedAt": group.CreatedAt,
		"members": members, "missingSubjects": missing, "existingWrapCount": len(existingSet),
	})
}

func structToMap(value any) (map[string]any, bool) {
	raw, err := jsonMarshal(value)
	if err != nil {
		return nil, false
	}
	var out map[string]any
	if err := jsonUnmarshal(raw, &out); err != nil {
		return nil, false
	}
	return out, true
}

var _ = time.Now
