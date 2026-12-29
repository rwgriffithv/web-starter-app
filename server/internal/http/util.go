package http

import (
	"errors"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
)

func asServiceError(err error, target **clients.ServiceError) bool {
	var se *clients.ServiceError
	if errors.As(err, &se) {
		*target = se
		return true
	}
	return false
}

type timeTime = time.Time

func unixTime(seconds int64) time.Time { return time.Unix(seconds, 0) }
