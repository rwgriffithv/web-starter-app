"use server";

import { forwardedClientIp } from "@/lib/auth";
import { confirmAccountToken } from "@/lib/auth-client";
import { markIdentityVerified } from "@/lib/db";

export interface VerifyState {
  success: boolean;
  username?: string;
}

/**
 * Demo of the generic account-token flow: the auth service proves the token
 * was minted for `verify` and consumes it, then this app applies its own
 * effect (the verified badge).
 *
 * Confirmation is deliberately at-most-once. If the local write fails after
 * the token is consumed, that token cannot be retried; the app must surface a
 * generic failure and the user must request a fresh verification link. The
 * upsert only keeps a successful confirmation idempotent.
 */
export async function confirmVerification(
  _prevState: VerifyState | null,
  formData: FormData,
): Promise<VerifyState> {
  const token = String(formData.get("token") ?? "").trim();
  if (!token) return { success: false };
  try {
    // Browser-originated and IP-limited: forward the edge-verified client IP
    // so the auth service's per-IP bucket is per client, not per container.
    const confirmed = await confirmAccountToken(token, "verify", await forwardedClientIp());
    markIdentityVerified(confirmed.sub);
    return { success: true, username: confirmed.username };
  } catch {
    // One generic failure: never echo the token or service details.
    return { success: false };
  }
}
