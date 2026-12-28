"use server";

import { forwardedClientIp } from "@/lib/auth";
import { confirmAccountToken } from "@/lib/auth-client";
import { markIdentityVerified } from "@/lib/db";
import { logServerFailure } from "@/lib/observability";

const INVALID_LINK_MESSAGE = "This link is invalid or has expired.";
const LOCAL_WRITE_FAILURE_MESSAGE =
  "Verification could not be saved. Request a new verification link.";

export interface VerifyState {
  success: boolean;
  username?: string;
  error?: string;
}

/**
 * Demo of the generic account-token flow: the auth service proves the token
 * was minted for `verify` and consumes it, then this app applies its own
 * effect (the verified badge).
 *
 * Confirmation is deliberately at-most-once. If the local write fails after
 * the token is consumed, that token cannot be retried; the app logs the
 * failure and surfaces a generic message telling the user to request a fresh
 * verification link. The upsert only keeps a successful confirmation
 * idempotent.
 */
export async function confirmVerification(
  _prevState: VerifyState | null,
  formData: FormData,
): Promise<VerifyState> {
  const token = String(formData.get("token") ?? "").trim();
  if (!token) return { success: false, error: INVALID_LINK_MESSAGE };

  let confirmed: Awaited<ReturnType<typeof confirmAccountToken>>;
  try {
    // Browser-originated and IP-limited: forward the edge-verified client IP
    // so the auth service's per-IP bucket is per client, not per container.
    confirmed = await confirmAccountToken(token, "verify", await forwardedClientIp());
  } catch {
    // One generic failure: never echo the token or service details.
    return { success: false, error: INVALID_LINK_MESSAGE };
  }

  try {
    markIdentityVerified(confirmed.sub);
  } catch (error) {
    logServerFailure("verification confirmation write", error);
    return { success: false, error: LOCAL_WRITE_FAILURE_MESSAGE };
  }
  return { success: true, username: confirmed.username };
}
