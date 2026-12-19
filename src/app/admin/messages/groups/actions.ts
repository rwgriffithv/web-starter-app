"use server";

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { retryFanoutJob } from "@/lib/message-client";
import { actionFailure } from "@/app/messages/error-message";
import { singleFormString } from "@/app/messages/conversation-form";

export interface FailedFanoutRetryState {
  success: boolean;
  error?: string;
  message?: string;
}

export async function retryFailedFanoutAction(
  _prevState: FailedFanoutRetryState | null,
  formData: FormData,
): Promise<FailedFanoutRetryState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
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
    const result = await retryFanoutJob(messageId);
    revalidatePath("/admin/messages/groups");
    revalidatePath(`/messages/outbox/${encodeURIComponent(messageId)}`);
    return {
      success: true,
      message: `Retry queued; job state is ${result.job.state}.`,
    };
  } catch (error) {
    const failure = actionFailure("failed fanout retry", error, "admin");
    return { success: false, error: failure.error };
  }
}
