import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";
import { getCurrentSession } from "@/lib/auth-client";
import { getUserRole } from "@/lib/db";

/**
 * Lightweight session probe for client-side code: validates the opaque session
 * cookie against the auth service and reports this app's role for the identity.
 * Always 200 — check `authenticated`.
 */
export async function GET(): Promise<NextResponse> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) {
    return NextResponse.json({ authenticated: false });
  }
  try {
    const current = await getCurrentSession(token);
    return NextResponse.json({
      authenticated: true,
      username: current.user.username,
      isAdmin: getUserRole(current.user.sub) === "admin",
    });
  } catch {
    return NextResponse.json({ authenticated: false });
  }
}
