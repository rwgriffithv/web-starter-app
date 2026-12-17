import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { isRecord, isString } from "@/lib/guards";
import { getMediaManifests, MEDIA_READ_TIMEOUT_MS } from "@/lib/media-client";
import { MAX_MEDIA_MANIFEST_BATCH_IDS, MEDIA_ID_PATTERN } from "@/lib/media-manifest";
import { logOriginRejection, logServerFailure } from "@/lib/observability";
import { isCrossOriginRequest } from "@/lib/same-origin";

interface DerivativeStatusBody {
  assetIds: string[];
}

function parseBody(raw: unknown): DerivativeStatusBody | null {
  if (!isRecord(raw) || !Array.isArray(raw.assetIds)) return null;
  if (raw.assetIds.length === 0 || raw.assetIds.length > MAX_MEDIA_MANIFEST_BATCH_IDS) {
    return null;
  }
  const assetIds: string[] = [];
  const seen = new Set<string>();
  for (const value of raw.assetIds) {
    if (!isString(value) || !MEDIA_ID_PATTERN.test(value)) return null;
    if (seen.has(value)) continue;
    seen.add(value);
    assetIds.push(value);
  }
  return { assetIds };
}

/**
 * Lightweight status/manifest polling for admin media surfaces. Returns the
 * media service's plan-derived manifests (no URLs or tokens) so clients can
 * rebuild delivery views with their existing capability scope.
 */
export async function POST(request: Request): Promise<NextResponse> {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (isCrossOriginRequest(request)) {
    logOriginRejection("media derivative status", request);
    return NextResponse.json({ error: "cross_origin_request" }, { status: 403 });
  }

  const body = parseBody(await request.json().catch(() => null));
  if (!body) {
    return NextResponse.json({ error: "invalid_request_body" }, { status: 400 });
  }

  try {
    const items = await getMediaManifests(body.assetIds, {
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
    return NextResponse.json({ items });
  } catch (error) {
    logServerFailure("media derivative status", error);
    return NextResponse.json({ error: "media_service_unavailable" }, { status: 502 });
  }
}
