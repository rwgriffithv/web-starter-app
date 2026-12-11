# Health Check API

- **Date:** 2026-06-29
- **Scope:** `/api/health` endpoint design and usage

## Endpoint

```
GET /api/health
```

A lightweight endpoint that verifies both the Next.js server and the SQLite database are operational.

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

## Implementation

```typescript
// src/app/api/health/route.ts
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";

export async function GET(): Promise<NextResponse> {
  try {
    const db = getDb();
    db.prepare("SELECT 1").get();
    return NextResponse.json({ status: "ok", database: "connected" });
  } catch {
    return NextResponse.json({ status: "error", database: "disconnected" }, { status: 503 });
  }
}
```

The health check performs a minimal SQL query (`SELECT 1`) to confirm:

1. The database file exists and can be opened
2. The connection accepts a trivial query
3. The query execution path is functional

`SELECT 1` does not run a WAL or integrity check. Use `PRAGMA integrity_check`
or `PRAGMA wal_checkpoint` separately if that level of verification is needed.

## Usage

### Docker Health Check

The `docker-compose.yml` uses this endpoint for the `app` service health check:

```yaml
healthcheck:
  test: ["CMD", "node", "-e",
    "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
  interval: 30s
  timeout: 10s
  retries: 3
  start_period: 15s
```

The health check runs as a Node.js one-liner inside the container, hitting `127.0.0.1` on the configured `PORT` directly (not through Caddy). This verifies the application server is responsive independently of the proxy layer.

### Monitoring

The endpoint is **internal-only**: Caddy returns 404 for `/api/health`, and the
app publishes no host port. Use it from inside the deployment network (for
example, `docker compose exec app node -e ...`). For external monitoring, use a
separate authenticated endpoint or a dedicated Cloudflare health-check path;
do not expose this route through Caddy.

## Design Decisions

| Decision | Rationale |
|---|---|
| Dedicated health route vs. root page | Root page is dynamic and reads `site_config`; a dedicated route keeps the probe minimal and DB-focused |
| `SELECT 1` query | Minimal overhead — no table scans, no locks |
| 503 on failure | Docker marks the container unhealthy; it does not restart it automatically. The deploy script reports the unhealthy state. |
| No auth on endpoint | Health checks must be unauthenticated for Docker to use them; Caddy blocks public access |
