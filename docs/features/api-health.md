# Health Check API

- **Date:** 2026-12-29
- **Scope:** `/api/health` endpoint design and usage

## Endpoint

```
GET /api/health
```

A lightweight endpoint that verifies the Go app server and its PostgreSQL store are
operational. It is implemented in `server/internal/http/core_routes.go` using
`Store.Ping(ctx)` (`SELECT 1`).

## Response

### Success (200)

```json
{
  "status": "ok",
  "database": "connected"
}
```

### Failure (503)

```json
{
  "status": "error",
  "database": "disconnected"
}
```

`SELECT 1` confirms the connection pool can borrow a PostgreSQL connection and
accept a trivial query. It is a liveness probe only; it does not verify schema
freshness, replication lag, or backup/WAL state. Use service readiness, host
backup verification, and PostgreSQL tooling separately for those checks.

## Usage

### Container health check

The Compose `app` service uses the image contract healthcheck:

```yaml
healthcheck:
  test: ["CMD", "/app/healthcheck"]
  interval: 30s
  timeout: 10s
  retries: 3
  start_period: 15s
```

`/app/healthcheck` runs `app-server healthcheck`, which requests
`http://127.0.0.1:${APP_SERVER_PORT}/api/health` using the Compose-provided
port and exits nonzero on an unreachable or non-200 response. This verifies the
app server independently of Caddy and requires no Node or curl in the image.

Local scripts and `scripts/deployment-check.sh` use the same endpoint.

### Monitoring

The endpoint is **internal-only**: Caddy blocks `/api/health` and `/api/health/*`
with 404, and the app publishes no host ports. Use it from inside the deployment
network (for example `docker compose exec app /app/healthcheck`). For external
monitoring, use a separate authenticated endpoint or a dedicated Cloudflare
health-check path; do not expose this route through Caddy.

## Design Decisions

| Decision                 | Rationale                                                                     |
| ------------------------ | ----------------------------------------------------------------------------- |
| Dedicated health handler | Keeps the probe minimal and DB-focused                                        |
| `SELECT 1` query         | Minimal overhead — no table scans or locks                                    |
| 503 on failure           | Compose marks the container unhealthy and the deploy script reports it        |
| No auth on endpoint      | Health checks must be unauthenticated for Compose; Caddy blocks public access |
