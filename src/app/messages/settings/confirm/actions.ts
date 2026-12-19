"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  confirmAddress,
  getAddress,
  logMessageFailure,
  MessageServiceError,
} from "@/lib/message-client";
import {
  INVALID_VERIFICATION_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  actionFailure,
} from "../../error-message";

export interface ConfirmAddressState {
  success: boolean;
  error?: string;
}

function singleToken(formData: FormData): string | null {
  const values = formData.getAll("token");
  if (values.length !== 1) return null;
  const value = values[0];
  if (typeof value !== "string") return null;
  if (value.length < 1 || value.length > 1024) return null;
  return value;
}

export async function confirmAddressAction(
  _prevState: ConfirmAddressState | null,
  formData: FormData,
): Promise<ConfirmAddressState> {
  const user = await getCurrentUser();
  const sessionToken = await getSessionToken();
  if (!user || !sessionToken) {
    return { success: false, error: SESSION_EXPIRED_MESSAGE };
  }

  const token = singleToken(formData);
  if (token === null) {
    return { success: false, error: INVALID_VERIFICATION_MESSAGE };
  }

  try {
    await confirmAddress(sessionToken, token);
  } catch (error) {
    if (
      error instanceof MessageServiceError &&
      (error.code === "invalid_verification" || error.timedOut)
    ) {
      logMessageFailure("address confirm", error);
      let verified = false;
      try {
        const state = await getAddress(sessionToken);
        verified = state.verified;
      } catch (readError) {
        logMessageFailure("address confirm verified recheck", readError);
      }
      if (verified) {
        revalidatePath("/messages/settings");
        revalidatePath("/messages/settings/confirm");
        redirect("/messages/settings?verified=1");
      }
      return { success: false, error: INVALID_VERIFICATION_MESSAGE };
    }
    return actionFailure("address confirm", error, "confirm");
  }

  revalidatePath("/messages/settings");
  revalidatePath("/messages/settings/confirm");
  redirect("/messages/settings?verified=1");
}
