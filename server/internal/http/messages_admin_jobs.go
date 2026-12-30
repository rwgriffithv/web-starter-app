package http

import (
	"net/http"
	"strconv"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

func (s *Server) handleAdminMessageGcGet(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	status, err := s.Message.GetMessageGCRun(r.Context())
	if err != nil {
		writeAdminMessageFailure(w, r, err, "gc")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{"run": status.Run})
}

func parseAdminEmailJobsQuery(r *http.Request) (clients.ListAdminEmailJobsOptions, string) {
	opts := clients.ListAdminEmailJobsOptions{State: "failed", Limit: 20}
	query := r.URL.Query()
	for key := range query {
		if key != "state" && key != "limit" && key != "cursor" {
			return opts, msgRequestRejected
		}
	}
	if values, present := query["state"]; present {
		if len(values) != 1 {
			return opts, msgRequestRejected
		}
		switch values[0] {
		case "failed", "skipped", "pending", "sending", "sent", "all":
			opts.State = values[0]
		default:
			return opts, msgRequestRejected
		}
	}
	if values, present := query["limit"]; present {
		if len(values) != 1 || !positiveDigitsPattern.MatchString(values[0]) {
			return opts, msgRequestRejected
		}
		limit, err := strconv.Atoi(values[0])
		if err != nil || limit < 1 || limit > 100 {
			return opts, msgRequestRejected
		}
		opts.Limit = limit
	}
	if values, present := query["cursor"]; present {
		if len(values) != 1 || !validOpaqueCursor(values[0]) {
			return opts, msgInvalidPageLink
		}
		cursor := values[0]
		opts.Cursor = &cursor
	}
	return opts, ""
}

func (s *Server) handleAdminMessageEmailJobsGet(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	opts, queryError := parseAdminEmailJobsQuery(r)
	if queryError != "" {
		WriteError(w, r, http.StatusBadRequest, queryError)
		return
	}
	list, err := s.Message.ListAdminEmailJobs(r.Context(), opts)
	if err != nil {
		writeAdminMessageFailure(w, r, err, "admin")
		return
	}
	if list.Jobs == nil {
		list.Jobs = []clients.AdminEmailJob{}
	}
	WriteSuccess(w, http.StatusOK, map[string]any{
		"jobs":       list.Jobs,
		"nextCursor": list.NextCursor,
	})
}

func (s *Server) handleAdminMessageEmailJobRetry(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	id := r.PathValue("id")
	if !messages.IsVisibleRef(id) {
		WriteError(w, r, http.StatusBadRequest, msgRequestRejected)
		return
	}
	if _, err := s.Message.RetryAdminEmailJob(r.Context(), id); err != nil {
		writeAdminMessageFailure(w, r, err, "admin")
		return
	}
	WriteSuccess(w, http.StatusOK, map[string]any{})
}
