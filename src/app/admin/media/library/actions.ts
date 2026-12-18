"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/form";
import { isAdmin } from "@/lib/auth";
import { MediaServiceError } from "@/lib/media-client";
import { deleteLibraryItem } from "@/lib/media-library";
import { MEDIA_ID_PATTERN } from "@/lib/media-manifest";
import { logServerFailure } from "@/lib/observability";

const LIBRARY_PATH = "/admin/media/library";
const LIBRARY_ASSET_ROUTE = "/admin/media/asset/[id]";
const AMBIGUOUS_TIMEOUT =
  "The media service timed out. The change may have been applied; refresh to check.";

export async function deleteLibraryItemAction(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };

  const raw = formData.get("mediaId");
  const mediaId = typeof raw === "string" ? raw.trim() : "";
  if (!mediaId) return { success: false, error: "Missing media item." };
  if (!MEDIA_ID_PATTERN.test(mediaId)) {
    return { success: false, error: "Invalid media item." };
  }

  try {
    await deleteLibraryItem(mediaId);
    revalidatePath(LIBRARY_PATH);
    revalidatePath(LIBRARY_ASSET_ROUTE, "page");
    return { success: true };
  } catch (error) {
    if (error instanceof MediaServiceError && error.timedOut) {
      return { success: false, error: AMBIGUOUS_TIMEOUT };
    }
    logServerFailure("library delete", error);
    return { success: false, error: "Failed to delete the library item." };
  }
}
