package http

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

const (
	adminAuthLookupTimeout  = 3 * time.Second
	adminTransitionBudget   = 15 * time.Second
	adminAuthLookupParallel = 8
	adminTransitionError    = "User changes are unavailable right now. Try again shortly."
	adminLastAdminRemoval   = "Cannot remove the last usable admin. Promote another user to admin first."
	adminLastAdminBan       = "Cannot ban the last usable admin. Promote another user to admin first."
)

type identityStatus struct {
	user     *clients.IdentityUser
	notFound bool
	err      error
}

func newAdminTransitionIdentity() (owner, token string) {
	host, err := os.Hostname()
	if err != nil || host == "" {
		host = "app"
	}
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return host, "transition-" + time.Now().UTC().Format("20060102150405.000000000")
	}
	return host, hex.EncodeToString(raw[:])
}

func (s *Server) fetchIdentityStatus(ctx context.Context, sub string) identityStatus {
	lookupCtx, cancel := context.WithTimeout(ctx, adminAuthLookupTimeout)
	defer cancel()
	user, err := s.Auth.GetUser(lookupCtx, sub)
	if err != nil {
		if se, ok := clients.IsServiceError(err); ok && se.Status == http.StatusNotFound {
			return identityStatus{notFound: true}
		}
		return identityStatus{err: err}
	}
	return identityStatus{user: &user}
}

func (s *Server) fetchIdentityStatuses(ctx context.Context, subs []string) map[string]identityStatus {
	out := make(map[string]identityStatus, len(subs))
	if len(subs) == 0 {
		return out
	}
	type item struct {
		sub    string
		status identityStatus
	}
	results := make(chan item, len(subs))
	sem := make(chan struct{}, adminAuthLookupParallel)
	var wg sync.WaitGroup
	for _, sub := range subs {
		wg.Add(1)
		go func(sub string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				results <- item{sub: sub, status: identityStatus{err: ctx.Err()}}
				return
			}
			results <- item{sub: sub, status: s.fetchIdentityStatus(ctx, sub)}
		}(sub)
	}
	go func() {
		wg.Wait()
		close(results)
	}()
	for result := range results {
		out[result.sub] = result.status
	}
	return out
}

func countUsableFromStatuses(adminSubs []string, statuses map[string]identityStatus, now int64) int {
	count := 0
	for _, sub := range adminSubs {
		status, ok := statuses[sub]
		if !ok {
			// Unqueryable admins are never counted as unusable.
			count++
			continue
		}
		if status.notFound {
			continue
		}
		if status.err != nil || status.user == nil {
			// Auth lookup errors never count unreachable admins as unusable.
			count++
			continue
		}
		if isUsableIdentity(*status.user, now) {
			count++
		}
	}
	return count
}

func adminSubList(admins map[string]store.Role) []string {
	subs := make([]string, 0, len(admins))
	for sub := range admins {
		subs = append(subs, sub)
	}
	return subs
}

func (s *Server) countUsableAdmins(ctx context.Context) (int, error) {
	admins, err := s.Store.AdminRoles(ctx)
	if err != nil {
		return 0, err
	}
	if len(admins) == 0 {
		return 0, nil
	}
	now, err := s.Store.Now(ctx)
	if err != nil {
		return 0, err
	}
	subs := adminSubList(admins)
	statuses := s.fetchIdentityStatuses(ctx, subs)
	return countUsableFromStatuses(subs, statuses, now), nil
}

func adminTransitionUnavailable(w http.ResponseWriter, r *http.Request) {
	WriteError(w, r, http.StatusServiceUnavailable, adminTransitionError)
}

func adminMutationFailureStatus(err error) int {
	if err == nil {
		return 0
	}
	if se, ok := clients.IsServiceError(err); ok {
		if se.TimedOut || se.Status == 0 || se.Status >= 500 || se.Status == http.StatusTooManyRequests {
			return http.StatusServiceUnavailable
		}
		return se.Status
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return http.StatusServiceUnavailable
	}
	if store.IsUnavailable(err) {
		return http.StatusServiceUnavailable
	}
	return http.StatusBadGateway
}

func (s *Server) freshAdminTargetStatuses(ctx context.Context, targetRole store.Role, sub string) (statuses map[string]identityStatus, admins map[string]store.Role, now int64, ok bool) {
	admins, err := s.Store.AdminRoles(ctx)
	if err != nil {
		return nil, nil, 0, false
	}
	now, err = s.Store.Now(ctx)
	if err != nil {
		return nil, nil, 0, false
	}
	subs := adminSubList(admins)
	if targetRole == store.RoleAdmin {
		found := false
		for _, existing := range subs {
			if existing == sub {
				found = true
				break
			}
		}
		if !found {
			subs = append(subs, sub)
		}
	} else {
		subs = []string{sub}
	}
	return s.fetchIdentityStatuses(ctx, subs), admins, now, true
}

func (s *Server) withAdminTransitionLease(ctx context.Context, w http.ResponseWriter, r *http.Request, fn func(holdCtx context.Context, lease *store.AdminRemovalLease) bool) {
	owner, token := newAdminTransitionIdentity()
	lease, err := s.Store.AcquireAdminRemovalLease(ctx, owner, token)
	if err != nil {
		if !errors.Is(err, context.Canceled) {
			s.Logger.Warn("admin transition lease unavailable")
		}
		adminTransitionUnavailable(w, r)
		return
	}
	defer func() { _ = s.Store.ReleaseAdminRemovalLease(lease) }()
	holdCtx, cancel := context.WithTimeout(ctx, adminTransitionBudget)
	defer cancel()
	fn(holdCtx, lease)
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
	if actor.Sub == sub {
		WriteError(w, r, http.StatusBadRequest, "You cannot remove your own account.")
		return
	}
	s.withAdminTransitionLease(r.Context(), w, r, func(holdCtx context.Context, lease *store.AdminRemovalLease) bool {
		targetRole, err := s.Store.UserRole(holdCtx, sub)
		if err != nil {
			adminTransitionUnavailable(w, r)
			return false
		}
		statuses, admins, now, ok := s.freshAdminTargetStatuses(holdCtx, targetRole, sub)
		if !ok {
			adminTransitionUnavailable(w, r)
			return false
		}
		targetStatus, exists := statuses[sub]
		if !exists {
			adminTransitionUnavailable(w, r)
			return false
		}
		if targetStatus.err != nil {
			if errors.Is(targetStatus.err, context.Canceled) && r.Context().Err() != nil {
				return false
			}
			adminTransitionUnavailable(w, r)
			return false
		}
		if targetStatus.notFound {
			// Partial auth-deleted/local-role residual rows are cleaned
			// idempotently under the fencing token.
			if err := s.Store.DeleteUserRoleAndVerificationFenced(holdCtx, lease.ClaimToken, sub); err != nil {
				adminTransitionUnavailable(w, r)
				return false
			}
			WriteError(w, r, http.StatusNotFound, "User not found.")
			return true
		}
		targetUsable := isUsableIdentity(*targetStatus.user, now)
		if targetRole == store.RoleAdmin {
			subs := adminSubList(admins)
			if _, ok := admins[sub]; !ok {
				subs = append(subs, sub)
			}
			count := countUsableFromStatuses(subs, statuses, now)
			if ruleErr := removalErrorMessage(actor.Sub, sub, string(targetRole), count, targetUsable); ruleErr != "" {
				WriteError(w, r, http.StatusBadRequest, ruleErr)
				return true
			}
		}
		if err := s.Store.FencedTransitionCheck(holdCtx, lease.ClaimToken); err != nil {
			adminTransitionUnavailable(w, r)
			return false
		}
		mutateCtx, cancel := context.WithTimeout(holdCtx, adminAuthLookupTimeout)
		deleteErr := s.Auth.DeleteUser(mutateCtx, sub)
		cancel()
		alreadyDeleted := false
		if deleteErr != nil {
			if se, isErr := clients.IsServiceError(deleteErr); isErr && se.Status == http.StatusNotFound {
				alreadyDeleted = true
			} else {
				status := adminMutationFailureStatus(deleteErr)
				if status == http.StatusServiceUnavailable {
					adminTransitionUnavailable(w, r)
				} else {
					WriteError(w, r, http.StatusBadGateway, authErrorMessage(deleteErr, "Failed to remove the user.", nil))
				}
				return false
			}
		}
		if !alreadyDeleted {
			confirmCtx, confirmCancel := context.WithTimeout(holdCtx, adminAuthLookupTimeout)
			confirmed := s.fetchIdentityStatus(confirmCtx, sub)
			confirmCancel()
			if confirmed.err != nil {
				if errors.Is(confirmed.err, context.Canceled) && r.Context().Err() != nil {
					return false
				}
				adminTransitionUnavailable(w, r)
				return false
			}
			if !confirmed.notFound {
				if confirmed.user != nil && (confirmed.user.DeletedAt != nil || !confirmed.user.IsActive) {
					// Soft-deleted state confirmed.
				} else {
					adminTransitionUnavailable(w, r)
					return false
				}
			}
		}
		if err := s.Store.DeleteUserRoleAndVerificationFenced(holdCtx, lease.ClaimToken, sub); err != nil {
			adminTransitionUnavailable(w, r)
			return false
		}
		WriteSuccess(w, http.StatusOK, map[string]any{})
		return true
	})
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
	s.withAdminTransitionLease(r.Context(), w, r, func(holdCtx context.Context, lease *store.AdminRemovalLease) bool {
		targetRole, err := s.Store.UserRole(holdCtx, sub)
		if err != nil {
			adminTransitionUnavailable(w, r)
			return false
		}
		statuses, admins, now, ok := s.freshAdminTargetStatuses(holdCtx, targetRole, sub)
		if !ok {
			adminTransitionUnavailable(w, r)
			return false
		}
		targetStatus, exists := statuses[sub]
		if !exists {
			adminTransitionUnavailable(w, r)
			return false
		}
		if targetStatus.err != nil {
			if errors.Is(targetStatus.err, context.Canceled) && r.Context().Err() != nil {
				return false
			}
			adminTransitionUnavailable(w, r)
			return false
		}
		if targetStatus.notFound {
			// Clean orphan local role/verification rows for an account
			// already removed from auth under the fencing token.
			if err := s.Store.DeleteUserRoleAndVerificationFenced(holdCtx, lease.ClaimToken, sub); err != nil {
				adminTransitionUnavailable(w, r)
				return false
			}
			WriteError(w, r, http.StatusNotFound, "User not found.")
			return true
		}
		targetUsable := isUsableIdentity(*targetStatus.user, now)
		if targetRole == store.RoleAdmin && targetUsable {
			subs := adminSubList(admins)
			if _, ok := admins[sub]; !ok {
				subs = append(subs, sub)
			}
			count := countUsableFromStatuses(subs, statuses, now)
			remaining := count
			if targetUsable {
				remaining--
			}
			if remaining < 1 {
				WriteError(w, r, http.StatusBadRequest, adminLastAdminBan)
				return true
			}
		}
		if err := s.Store.FencedTransitionCheck(holdCtx, lease.ClaimToken); err != nil {
			adminTransitionUnavailable(w, r)
			return false
		}
		mutateCtx, cancel := context.WithTimeout(holdCtx, adminAuthLookupTimeout)
		banErr := s.Auth.BanUser(mutateCtx, sub, duration, reason)
		cancel()
		if banErr != nil {
			status := adminMutationFailureStatus(banErr)
			if status == http.StatusServiceUnavailable {
				adminTransitionUnavailable(w, r)
			} else if status == http.StatusNotFound {
				WriteError(w, r, http.StatusNotFound, "User not found.")
			} else {
				WriteError(w, r, http.StatusBadGateway, authErrorMessage(banErr, "Failed to ban the user.", nil))
			}
			return false
		}
		confirmCtx, confirmCancel := context.WithTimeout(holdCtx, adminAuthLookupTimeout)
		confirmed := s.fetchIdentityStatus(confirmCtx, sub)
		confirmCancel()
		if confirmed.err != nil {
			if errors.Is(confirmed.err, context.Canceled) && r.Context().Err() != nil {
				return false
			}
			adminTransitionUnavailable(w, r)
			return false
		}
		if confirmed.notFound || confirmed.user == nil || isUsableIdentity(*confirmed.user, now) {
			adminTransitionUnavailable(w, r)
			return false
		}
		WriteSuccess(w, http.StatusOK, map[string]any{})
		return true
	})
}
