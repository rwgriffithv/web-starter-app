"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  deleteInboxItem,
  updateInboxState,
  type DeliveryState,
} from "@/lib/message-client";
import {
  INVALID_STATE_MESSAGE,
  NOT_FOUND_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  actionFailure,
} from "../../error-message";

export interface InboxActionState {
  success: boolean;
  error?: string;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isInboxState(value: string): value is DeliveryState {
  return value === "read" || value === "unread" || value === "archived";
}

function fieldString(formData: FormData, name: string): string | null {
  const value = formData.get(name);
  return typeof value === "string" ? value : null;
}

async function requireSession(): Promise<
  { ok: true; token: string } | { ok: false; state: InboxActionState }
> {
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) {
    return { ok: false, state: { success: false, error: SESSION_EXPIRED_MESSAGE } };
  }
  return { ok: true, token };
}

export async function setInboxStateAction(
  _prevState: InboxActionState | null,
  formData: FormData,
): Promise<InboxActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;

  const id = fieldString(formData, "id");
  if (id === null || !UUID_PATTERN.test(id)) {
    return { success: false, error: NOT_FOUND_MESSAGE };
  }
  const rawState = fieldString(formData, "state");
  if (rawState === null || !isInboxState(rawState)) {
    return { success: false, error: INVALID_STATE_MESSAGE };
  }

  try {
    await updateInboxState(session.token, id, rawState);
  } catch (error) {
    return actionFailure("inbox state update", error);
  }
  revalidatePath("/messages/inbox");
  revalidatePath(`/messages/inbox/${id}`);
  return { success: true };
}

export async function deleteInboxAction(
  _prevState: InboxActionState | null,
  formData: FormData,
): Promise<InboxActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;

  const id = fieldString(formData, "id");
  if (id === null || !UUID_PATTERN.test(id)) {
    return { success: false, error: NOT_FOUND_MESSAGE };
  }

  try {
    await deleteInboxItem(session.token, id);
  } catch (error) {
    return actionFailure("inbox delete", error);
  }
  revalidatePath("/messages/inbox");
  revalidatePath(`/messages/inbox/${id}`);
  redirect("/messages/inbox");
}
