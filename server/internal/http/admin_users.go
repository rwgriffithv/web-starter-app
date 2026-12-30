package http

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

func identityListResponse(w http.ResponseWriter, r *http.Request, list clients.IdentityList, requestedPage, pageSize int) {
	page := clampPage(requestedPage, list.Total, pageSize)
	WriteSuccess(w, http.StatusOK, map[string]any{
		"items":    list.Items,
		"total":    list.Total,
		"limit":    pageSize,
		"page":     page,
		"pageSize": pageSize,
	})
}

func (s *Server) fetchIdentityPage(ctx context.Context, query, deleted string, requestedPage, pageSize int) (clients.IdentityList, error) {
	offset := offsetForPage(requestedPage, pageSize)
	if query != "" {
		params := url.Values{}
		params.Set("q", query)
		params.Set("limit", "20")
		if deleted == "true" {
			params.Set("deleted", "true")
		}
		params.Set("offset", strconvItoa(offset))
		return s.Auth.ListUsersParams(ctx, params)
	}
	return s.Auth.ListUsers(ctx, pageSize, offset)
}

func strconvItoa(v int) string {
	if v == 0 {
		return "0"
	}
	neg := v < 0
	if neg {
		v = -v
	}
	var buf [20]byte
	pos := len(buf)
	for v > 0 {
		pos--
		buf[pos] = byte('0' + v%10)
		v /= 10
	}
	if neg {
		pos--
		buf[pos] = '-'
	}
	return string(buf[pos:])
}

func (s *Server) handleAdminUsers(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	ctx := r.Context()
	requestedPage := parsePageParam(r)
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if len([]byte(query)) > 128 {
		WriteError(w, r, http.StatusBadRequest, "Search query is too long.")
		return
	}
	list, err := s.fetchIdentityPage(ctx, query, "", requestedPage, adminUsersPageSize)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, "Users could not be loaded right now.")
		return
	}
	page := clampPage(requestedPage, list.Total, adminUsersPageSize)
	if page != requestedPage {
		list, err = s.fetchIdentityPage(ctx, query, "", page, adminUsersPageSize)
		if err != nil {
			WriteError(w, r, http.StatusBadGateway, "Users could not be loaded right now.")
			return
		}
	}
	subs := make([]string, 0, len(list.Items))
	for _, item := range list.Items {
		subs = append(subs, item.Sub)
	}
	rolesMap, _ := s.Store.UserRoles(ctx, subs)
	roles := make(map[string]string, len(rolesMap))
	for sub, role := range rolesMap {
		roles[sub] = string(role)
	}
	verifiedMap, _ := s.Store.VerifiedIdentities(ctx, subs)
	verified := make(map[string]any, len(verifiedMap))
	for sub, at := range verifiedMap {
		verified[sub] = at
	}
	var moderation any
	var moderationError any
	if s.messageConfigured() && len(subs) > 0 {
		if summaries, modErr := s.Message.GetModerationSummaries(ctx, subs); modErr == nil {
			moderation = summaries.Users
		} else {
			s.Logger.Warn("admin moderation summaries failed")
			moderationError = messageActionErrorText(modErr)
		}
	}
	var passwordMinLength any
	if cfg, cfgErr := s.Auth.GetAuthConfig(ctx); cfgErr == nil {
		passwordMinLength = cfg.PasswordMinLength
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"items":             list.Items,
		"total":             list.Total,
		"limit":             adminUsersPageSize,
		"page":              page,
		"pageSize":          adminUsersPageSize,
		"roles":             roles,
		"verified":          verified,
		"moderation":        moderation,
		"moderationError":   moderationError,
		"passwordMinLength": passwordMinLength,
		"messageConfigured": s.messageConfigured(),
	})
}

func (s *Server) handleAdminDeletedUsers(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	requestedPage := parsePageParam(r)
	offset := offsetForPage(requestedPage, adminUsersPageSize)
	list, err := s.Auth.ListDeletedUsers(r.Context(), adminUsersPageSize, offset)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, "Deleted accounts could not be loaded right now.")
		return
	}
	page := clampPage(requestedPage, list.Total, adminUsersPageSize)
	if page != requestedPage {
		list, err = s.Auth.ListDeletedUsers(r.Context(), adminUsersPageSize, offsetForPage(page, adminUsersPageSize))
		if err != nil {
			WriteError(w, r, http.StatusBadGateway, "Deleted accounts could not be loaded right now.")
			return
		}
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"items":    list.Items,
		"total":    list.Total,
		"limit":    adminUsersPageSize,
		"page":     page,
		"pageSize": adminUsersPageSize,
	})
}

func authFailureMessage(err error, fallback string, minLength *int) string {
	return authErrorMessage(err, fallback, minLength)
}

func (s *Server) handleAdminCreateUser(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	raw, ok := readJSONAny(r, 16<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "The user could not be created.")
		return
	}
	record, isMap := asJSONMap(raw)
	if !isMap {
		WriteError(w, r, http.StatusBadRequest, "The user could not be created.")
		return
	}
	username, _ := record["username"].(string)
	username = strings.TrimSpace(username)
	name, _ := record["name"].(string)
	name = strings.TrimSpace(name)
	password, _ := record["password"].(string)
	roleRaw, _ := record["role"].(string)
	roleRaw = strings.TrimSpace(roleRaw)
	if roleRaw == "" {
		roleRaw = "guest"
	}
	if !validUsername(username) {
		WriteError(w, r, http.StatusBadRequest, "Username must be 3-254 characters (letters, numbers, and . _ @ + -).")
		return
	}
	if name == "" {
		WriteError(w, r, http.StatusBadRequest, "Name is required.")
		return
	}
	if utf8.RuneCountInString(name) > 128 {
		WriteError(w, r, http.StatusBadRequest, "Name is too long.")
		return
	}
	if roleRaw != "admin" && roleRaw != "guest" {
		WriteError(w, r, http.StatusBadRequest, "Invalid role.")
		return
	}
	var passwordMinLength *int
	if cfg, cfgErr := s.Auth.GetAuthConfig(r.Context()); cfgErr == nil {
		value := cfg.PasswordMinLength
		passwordMinLength = &value
		if utf8.RuneCountInString(password) < value {
			WriteError(w, r, http.StatusBadRequest, "Password must be at least "+strconvItoa(value)+" characters.")
			return
		}
	}
	user, err := s.Auth.CreateUser(r.Context(), username, name, password)
	if err != nil {
		status := http.StatusBadGateway
		if serviceStatus(err) == http.StatusConflict || serviceStatus(err) == http.StatusBadRequest {
			status = serviceStatus(err)
		}
		WriteError(w, r, status, authErrorMessage(err, "Failed to create the user.", passwordMinLength))
		return
	}
	if err := s.Store.SetUserRole(r.Context(), user.Sub, store.Role(roleRaw)); err != nil {
		// Compensate by hard-purging the half-created auth account.
		_ = s.Auth.DeleteUser(r.Context(), user.Sub)
		_ = s.Auth.PurgeUser(r.Context(), user.Sub)
		s.Logger.Error("admin local role write failed")
		WriteError(w, r, http.StatusInternalServerError, "Failed to create the user.")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func pathSub(r *http.Request) string {
	return strings.TrimSpace(r.PathValue("sub"))
}

func (s *Server) handleAdminDeleteUser(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	sub := pathSub(r)
	if sub == "" {
		WriteError(w, r, http.StatusBadRequest, "Missing user.")
		return
	}
	adminRemovalMu.Lock()
	defer adminRemovalMu.Unlock()
	ctx := r.Context()
	targetRole, err := s.Store.UserRole(ctx, sub)
	if err != nil {
		WriteError(w, r, http.StatusInternalServerError, "Failed to remove the user.")
		return
	}
	targetUsable := false
	identityChecked := false
	if targetRole == store.RoleAdmin {
		user, getErr := s.Auth.GetUser(ctx, sub)
		if getErr != nil {
			if serviceStatus(getErr) == http.StatusNotFound {
				WriteError(w, r, http.StatusNotFound, "User not found.")
				return
			}
			WriteError(w, r, http.StatusBadGateway, authErrorMessage(getErr, "Failed to remove the user.", nil))
			return
		}
		targetUsable = isUsableIdentity(user, time.Now().Unix())
		identityChecked = true
	}
	adminCount := 0
	if targetRole == store.RoleAdmin {
		adminCount = s.countUsableAdmins(ctx)
	}
	if ruleErr := removalErrorMessage(actor.Sub, sub, string(targetRole), adminCount, targetUsable); ruleErr != "" {
		WriteError(w, r, http.StatusBadRequest, ruleErr)
		return
	}
	if !identityChecked {
		if _, getErr := s.Auth.GetUser(ctx, sub); getErr != nil {
			if serviceStatus(getErr) == http.StatusNotFound {
				WriteError(w, r, http.StatusNotFound, "User not found.")
				return
			}
			WriteError(w, r, http.StatusBadGateway, authErrorMessage(getErr, "Failed to remove the user.", nil))
			return
		}
	}
	if err := s.Auth.DeleteUser(ctx, sub); err != nil {
		WriteError(w, r, http.StatusBadGateway, authErrorMessage(err, "Failed to remove the user.", nil))
		return
	}
	_ = s.Store.DeleteUserRole(ctx, sub)
	_ = s.Store.DeleteIdentityVerification(ctx, sub)
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminPurgeUser(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	sub := pathSub(r)
	if sub == "" {
		WriteError(w, r, http.StatusBadRequest, "Missing user.")
		return
	}
	ctx := r.Context()
	if err := s.Auth.PurgeUser(ctx, sub); err != nil {
		if serviceStatus(err) == http.StatusConflict {
			WriteError(w, r, http.StatusConflict, "That account is still active. Remove it first, then delete it permanently.")
			return
		}
		WriteError(w, r, http.StatusBadGateway, authErrorMessage(err, "Failed to delete the user permanently.", nil))
		return
	}
	_ = s.Store.DeleteUserRole(ctx, sub)
	_ = s.Store.DeleteIdentityVerification(ctx, sub)
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminBanUser(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	sub := pathSub(r)
	if sub == "" {
		WriteError(w, r, http.StatusBadRequest, "Missing user.")
		return
	}
	if ruleErr := banErrorMessage(actor.Sub, sub); ruleErr != "" {
		WriteError(w, r, http.StatusBadRequest, ruleErr)
		return
	}
	raw, ok := readJSONAny(r, 8<<10)
	if !ok {
		WriteError(w, r, http.StatusBadRequest, "Invalid ban duration.")
		return
	}
	record, isMap := asJSONMap(raw)
	if !isMap {
		WriteError(w, r, http.StatusBadRequest, "Invalid ban duration.")
		return
	}
	duration, validDuration := parseIntegerValue(record["durationSeconds"])
	if !validDuration || duration <= 0 {
		WriteError(w, r, http.StatusBadRequest, "Invalid ban duration.")
		return
	}
	reason := ""
	if rawReason, present := record["reason"]; present {
		value, isStr := rawReason.(string)
		if !isStr {
			WriteError(w, r, http.StatusBadRequest, "Ban reason is too long.")
			return
		}
		reason = strings.TrimSpace(value)
		if utf8.RuneCountInString(reason) > 256 {
			WriteError(w, r, http.StatusBadRequest, "Ban reason is too long.")
			return
		}
	}
	if err := s.Auth.BanUser(r.Context(), sub, duration, reason); err != nil {
		status := http.StatusBadGateway
		if serviceStatus(err) == http.StatusNotFound {
			status = http.StatusNotFound
		}
		WriteError(w, r, status, authErrorMessage(err, "Failed to ban the user.", nil))
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminUnbanUser(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	sub := pathSub(r)
	if sub == "" {
		WriteError(w, r, http.StatusBadRequest, "Missing user.")
		return
	}
	if err := s.Auth.UnbanUser(r.Context(), sub); err != nil {
		if serviceStatus(err) == http.StatusConflict {
			WriteError(w, r, http.StatusConflict, "That user is not banned.")
			return
		}
		status := http.StatusBadGateway
		if serviceStatus(err) == http.StatusNotFound {
			status = http.StatusNotFound
		}
		WriteError(w, r, status, authErrorMessage(err, "Failed to unban the user.", nil))
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}

func (s *Server) handleAdminVerificationLink(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	sub := pathSub(r)
	if sub == "" {
		WriteError(w, r, http.StatusBadRequest, "Missing user.")
		return
	}
	issued, err := s.Auth.IssueAccountToken(r.Context(), sub, "verify", 3600)
	if err != nil {
		WriteError(w, r, http.StatusBadGateway, "Failed to create the verification link.")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"link": "/verify?token=" + url.QueryEscape(issued.Token),
	})
}
