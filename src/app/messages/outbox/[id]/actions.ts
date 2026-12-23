"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { retryOutboxFanout } from "@/lib/message-client";
import { actionFailure, SESSION_EXPIRED_MESSAGE } from "../../error-message";
import { singleFormString } from "../../conversation-form";

export interface FanoutRetryState {
  success: boolean;
  error?: string;
  message?: string;
}

export async function retryFanoutAction(
  _prevState: FanoutRetryState | null,
  formData: FormData,
): Promise<FanoutRetryState> {
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) return { success: false, error: SESSION_EXPIRED_MESSAGE };
  const messageId = singleFormString(formData, "messageId");
  if (
    messageId === null ||
    messageId.length < 1 ||
    messageId.length > 128 ||
    Array.from(messageId).some((ch) => /\s/u.test(ch) || /[\p{Cc}\p{Cf}]/u.test(ch))
  ) {
    return { success: false, error: "This fan-out job is not available." };
  }
  try {
    const result = await retryOutboxFanout(token, messageId);
    revalidatePath(`/messages/outbox/${encodeURIComponent(messageId)}`);
    return {
      success: true,
      message: `Retry queued; job state is ${result.job.state}.`,
    };
  } catch (error) {
    const failure = actionFailure("fanout retry", error);
    return { success: false, error: failure.error };
  }
}
