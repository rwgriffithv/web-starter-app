"use client";

import { useActionState } from "react";
import { ActionMessage, type ActionState } from "@/components/admin/form";

export type LibraryDeleteAction = (
  prevState: ActionState | null,
  formData: FormData,
) => Promise<ActionState>;

export interface LibraryDeleteFormProps {
  mediaId: string;
  deleteAction: LibraryDeleteAction;
}

const initialState: ActionState | null = null;

export function LibraryDeleteForm({ mediaId, deleteAction }: LibraryDeleteFormProps) {
  const [state, action, pending] = useActionState(deleteAction, initialState);
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (
          !window.confirm(
            "Delete this library item? The library reference is removed; the media asset remains until retention cleanup.",
          )
        ) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="mediaId" value={mediaId} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {pending ? "Deleting…" : "Delete"}
      </button>
      <ActionMessage state={state} />
    </form>
  );
}
