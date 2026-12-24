import { NextResponse } from "next/server";
import { AuthServiceError } from "@/lib/auth-client";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { isFiniteNumber, isRecord, isString } from "@/lib/guards";
import { mintMediaUploadCapability, MediaCapabilityError } from "@/lib/media-capabilities";
import { getMediaSettings, type MediaKind } from "@/lib/media-client";
import { logOriginRejection, logServerFailure } from "@/lib/observability";
import { isCrossOriginRequest } from "@/lib/same-origin";
import { checkUploadCapabilityLimit } from "@/lib/upload-limits";

const MIN_TTL_SECONDS = 60;
const DEFAULT_TTL_SECONDS = 900;
const MAX_TTL_SECONDS = 3600;
const MEDIA_KINDS: readonly MediaKind[] = ["image", "video", "audio", "document"];

interface UploadCapabilityBody {
  maxBytes?: number;
  visibility: "public" | "private";
  kind?: MediaKind;
  ttl?: number;
}

function parseBody(raw: unknown): UploadCapabilityBody | null {
  if (!isRecord(raw)) return null;
  if (raw.visibility !== "public" && raw.visibility !== "private") return null;
  const body: UploadCapabilityBody = { visibility: raw.visibility };

  if (raw.maxBytes !== undefined) {
    if (!isFiniteNumber(raw.maxBytes) || !Number.isInteger(raw.maxBytes) || raw.maxBytes < 1) {
      return null;
    }
    body.maxBytes = raw.maxBytes;
  }
  if (raw.kind !== undefined) {
    if (!isString(raw.kind) || !MEDIA_KINDS.includes(raw.kind as MediaKind)) return null;
    body.kind = raw.kind as MediaKind;
  }
  if (raw.ttl !== undefined) {
    if (!isFiniteNumber(raw.ttl) || !Number.isInteger(raw.ttl) || raw.ttl < 1) {
      return null;
    }
    body.ttl = raw.ttl;
  }
  return body;
}

function liveLimits(settings: Record<string, number>): { maxBytes: number; maxTtl: number } | null {
  const maxMb = settings.max_upload_mb;
  const maxTtl = settings.upload_grant_max_ttl;
  if (
    typeof maxMb !== "number" ||
    !Number.isFinite(maxMb) ||
    maxMb < 1 ||
    typeof maxTtl !== "number" ||
    !Number.isFinite(maxTtl) ||
    maxTtl < MIN_TTL_SECONDS
  ) {
    return null;
  }
  return { maxBytes: Math.floor(maxMb * 1024 * 1024), maxTtl: Math.floor(maxTtl) };
}

export async function POST(request: Request): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (isCrossOriginRequest(request)) {
    logOriginRejection("upload capability", request);
    return NextResponse.json({ error: "cross_origin_request" }, { status: 403 });
  }

  const limit = checkUploadCapabilityLimit(user.sub);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }

  const parsed = parseBody(await request.json().catch(() => null));
  if (!parsed) {
    return NextResponse.json({ error: "invalid_request_body" }, { status: 400 });
  }

  let settings: Record<string, number>;
  try {
    settings = (await getMediaSettings()).settings;
  } catch (error) {
    logServerFailure("upload capability settings read", error);
    return NextResponse.json({ error: "upload_capability_failed" }, { status: 503 });
  }
  const limits = liveLimits(settings);
  if (!limits) {
    logServerFailure(
      "upload capability settings read",
      new Error("max_upload_mb or upload_grant_max_ttl is missing or invalid"),
    );
    return NextResponse.json({ error: "upload_capability_failed" }, { status: 503 });
  }

  const sessionToken = await getSessionToken();
  if (!sessionToken) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const maxBytes = Math.min(parsed.maxBytes ?? limits.maxBytes, limits.maxBytes);
  const maxTtl = Math.min(MAX_TTL_SECONDS, limits.maxTtl);
  const ttlSeconds = Math.max(MIN_TTL_SECONDS, Math.min(parsed.ttl ?? DEFAULT_TTL_SECONDS, maxTtl));

  try {
    const capability = await mintMediaUploadCapability(
      sessionToken,
      {
        maxBytes,
        visibility: parsed.visibility,
        ...(parsed.kind === undefined ? {} : { kind: parsed.kind }),
      },
      { ttlSeconds },
    );
    return NextResponse.json({
      token: capability.token,
      maxBytes,
      exp: capability.expiresAt,
      uploadUrl: "/media/uploads",
    });
  } catch (error) {
    logServerFailure("upload capability", error);
    if (error instanceof MediaCapabilityError) {
      return NextResponse.json({ error: "invalid_request_body" }, { status: 400 });
    }
    if (error instanceof AuthServiceError) {
      if (error.status === 401) {
        return NextResponse.json({ error: "unauthorized" }, { status: 401 });
      }
      if (error.status === 429) {
        return NextResponse.json({ error: "rate_limited" }, { status: 429 });
      }
      if (error.status === 0 || error.status >= 500) {
        return NextResponse.json({ error: "upload_capability_failed" }, { status: 503 });
      }
    }
    return NextResponse.json({ error: "upload_capability_failed" }, { status: 502 });
  }
}
