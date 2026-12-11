import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { isFiniteNumber, isRecord } from "@/lib/guards";
import { createUploadGrant } from "@/lib/media-client";
import { logServerFailure } from "@/lib/observability";
import { isCrossOriginRequest } from "@/lib/same-origin";
import { checkUploadGrantLimit } from "@/lib/upload-limits";

interface UploadGrantBody {
  maxBytes?: number;
  ttl?: number;
}

function optionalNumber(value: unknown): number | undefined | null {
  if (value === undefined) return undefined;
  return isFiniteNumber(value) && value > 0 ? value : null;
}

export async function POST(request: Request): Promise<NextResponse> {
  const user = await getCurrentUser();
  // tus grants are admin-only: the app is the authentication boundary and
  // guests must not be able to mint writes against the shared media service.
  if (!user || user.role !== "admin") {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (isCrossOriginRequest(request)) {
    return NextResponse.json({ error: "cross_origin_request" }, { status: 403 });
  }

  const limit = checkUploadGrantLimit(user.sub);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }

  const raw: unknown = await request.json().catch(() => null);
  const body: UploadGrantBody = {};
  if (raw !== null) {
    if (!isRecord(raw)) {
      return NextResponse.json({ error: "invalid_request_body" }, { status: 400 });
    }
    const maxBytes = optionalNumber(raw.maxBytes);
    const ttl = optionalNumber(raw.ttl);
    if (maxBytes === null || ttl === null) {
      return NextResponse.json({ error: "invalid_request_body" }, { status: 400 });
    }
    if (maxBytes !== undefined) body.maxBytes = maxBytes;
    if (ttl !== undefined) body.ttl = ttl;
  }
  try {
    const grant = await createUploadGrant(body.maxBytes, body.ttl);
    return NextResponse.json(grant);
  } catch (error) {
    logServerFailure("upload grant", error);
    return NextResponse.json({ error: "upload_grant_failed" }, { status: 502 });
  }
}
