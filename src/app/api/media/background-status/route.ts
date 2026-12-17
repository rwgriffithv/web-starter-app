import { NextResponse } from "next/server";
import { getHomeBackgroundStatus } from "@/lib/backgrounds";
import { MEDIA_ID_PATTERN } from "@/lib/media-manifest";

/**
 * Public status refresh for the current home background video. Only the
 * asset already published as the public home background is returned.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const assetId = new URL(request.url).searchParams.get("assetId");
  if (!assetId || !MEDIA_ID_PATTERN.test(assetId)) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const manifest = await getHomeBackgroundStatus(assetId);
  if (!manifest) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  return NextResponse.json({ items: [manifest] });
}
