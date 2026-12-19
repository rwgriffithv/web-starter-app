"use server";

import { revalidatePath } from "next/cache";
import { getAppOrigin } from "@/lib/app-origin";
import { forwardedClientIp, getCurrentUser, getSessionToken } from "@/lib/auth";
import { updateOwnProfile } from "@/lib/auth-client";
import {
  deleteAddress,
  normalizeAuthError,
  putAddress,
  setForwarding,
} from "@/lib/message-client";
import {
  ADDRESS_ERROR,
  DISPLAY_NAME_ERROR,
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  VERIFICATION_LINK_ERROR,
  actionFailure,
} from "../error-message";

export interface SettingsActionState {
  success: boolean;
  error?: string;
}

export interface DisplayNameActionState {
  success: boolean;
  error?: string;
  data?: { name: string };
}

const DISPLAY_NAME_TIMEOUT_MS = 10_000;

function singleString(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  if (values.length !== 1) return null;
  const value = values[0];
  return typeof value === "string" ? value : null;
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

async function requireSession(): Promise<
  { ok: true; token: string } | { ok: false; error: string }
> {
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) {
    return { ok: false, error: SESSION_EXPIRED_MESSAGE };
  }
  return { ok: true, token };
}

export async function saveDisplayNameAction(
  _prevState: DisplayNameActionState | null,
  formData: FormData,
): Promise<DisplayNameActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, error: session.error };

  const raw = singleString(formData, "name");
  if (raw === null) {
    return { success: false, error: DISPLAY_NAME_ERROR };
  }
  const name = raw.trim();
  const bytes = utf8ByteLength(name);
  if (bytes < 1 || bytes > 128) {
    return { success: false, error: DISPLAY_NAME_ERROR };
  }

  const clientIp = await forwardedClientIp();
  const options =
    clientIp === undefined
      ? { timeoutMs: DISPLAY_NAME_TIMEOUT_MS }
      : { timeoutMs: DISPLAY_NAME_TIMEOUT_MS, clientIp };
  try {
    const updated = await updateOwnProfile(session.token, { name }, options);
    revalidatePath("/messages", "layout");
    return { success: true, data: { name: updated.name } };
  } catch (error) {
    const normalized = normalizeAuthError(error, "profile");
    return actionFailure("display name update", normalized);
  }
}

function normalizeAddress(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (/[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(trimmed)) return null;
  const bytes = utf8ByteLength(trimmed);
  if (bytes < 3 || bytes > 254) return null;
  return trimmed;
}

export async function saveAddressAction(
  _prevState: SettingsActionState | null,
  formData: FormData,
): Promise<SettingsActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, error: session.error };

  const address = normalizeAddress(singleString(formData, "address"));
  if (address === null) {
    return { success: false, error: ADDRESS_ERROR };
  }
  const origin = getAppOrigin();
  if (origin === null) {
    return { success: false, error: VERIFICATION_LINK_ERROR };
  }

  try {
    await putAddress(session.token, {
      address,
      verificationUrl: `${origin}/messages/settings/confirm`,
    });
  } catch (error) {
    return actionFailure("forwarding address update", error, "settings");
  }
  revalidatePath("/messages/settings");
  revalidatePath("/messages/new");
  return { success: true };
}

export async function removeAddressAction(
  _prevState: SettingsActionState | null,
  _formData: FormData,
): Promise<SettingsActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, error: session.error };

  try {
    await deleteAddress(session.token);
  } catch (error) {
    return actionFailure("forwarding address removal", error, "settings");
  }
  revalidatePath("/messages/settings");
  revalidatePath("/messages/new");
  return { success: true };
}

export async function setForwardingAction(
  _prevState: SettingsActionState | null,
  formData: FormData,
): Promise<SettingsActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, error: session.error };

  const raw = singleString(formData, "forwardToEmail");
  if (raw !== "true" && raw !== "false") {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  try {
    await setForwarding(session.token, raw === "true");
  } catch (error) {
    return actionFailure("forwarding preference update", error, "settings");
  }
  revalidatePath("/messages/settings");
  revalidatePath("/messages/new");
  return { success: true };
}
