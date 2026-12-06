import { NextResponse } from "next/server";
import { refreshSession } from "@/lib/auth";

/**
 * Rotate the session's token pair (rewrites both cookies). Client-side code
 * can call this before the access token expires; server-rendered pages
 * cannot set cookies, which is why this route exists.
 */
export async function POST(): Promise<NextResponse> {
  const ok = await refreshSession();
  return NextResponse.json({ success: ok }, { status: ok ? 200 : 401 });
}
