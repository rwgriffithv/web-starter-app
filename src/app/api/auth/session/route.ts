import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { ACCESS_COOKIE } from "@/lib/auth";
import { introspect } from "@/lib/auth-client";
import { getUserRole } from "@/lib/db";

/**
 * Lightweight session probe for client-side code: validates the access
 * cookie against the auth service (introspection) and reports this app's
 * role for the identity. Always 200 — check `authenticated`.
 */
export async function GET(): Promise<NextResponse> {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) {
    return NextResponse.json({ authenticated: false });
  }
  try {
    const result = await introspect(token);
    if (!result.active || !result.sub) {
      return NextResponse.json({ authenticated: false });
    }
    return NextResponse.json({
      authenticated: true,
      username: result.username ?? null,
      isAdmin: getUserRole(result.sub) === "admin",
    });
  } catch {
    return NextResponse.json({ authenticated: false });
  }
}
