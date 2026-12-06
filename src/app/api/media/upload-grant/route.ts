import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { createUploadGrant } from "@/lib/media-client";
import { checkUploadGrantLimit } from "@/lib/upload-limits";

interface UploadGrantBody {
  maxBytes?: number;
  ttl?: number;
}

export async function POST(request: Request): Promise<NextResponse> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const limit = checkUploadGrantLimit(user.sub);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }

  const body = (await request.json().catch(() => ({}))) as UploadGrantBody;
  try {
    const grant = await createUploadGrant(body.maxBytes, body.ttl);
    return NextResponse.json(grant);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "upload_grant_failed" },
      { status: 502 },
    );
  }
}
