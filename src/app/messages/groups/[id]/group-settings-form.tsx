"use client";

import { useActionState } from "react";
import { updateGroupAction, deleteGroupAction, type GroupActionState } from "../actions";

export function GroupSettingsForm({
  groupId,
  postPolicy,
  memberLimit,
  canDelete,
}: {
  groupId: string;
  postPolicy: string;
  memberLimit: number;
  canDelete: boolean;
}) {
  const [state, action, pending] = useActionState<GroupActionState | null, FormData>(
    updateGroupAction,
    null,
  );
  const [deleteState, deleteAction, deletePending] = useActionState<
    GroupActionState | null,
    FormData
  >(deleteGroupAction, null);
  const busy = pending || deletePending;

  return (
    <div className="message-form">
      <form action={action}>
        <input type="hidden" name="groupId" value={groupId} />
        <div className="form-group">
          <label htmlFor="group-post-policy">Posting policy</label>
          <select id="group-post-policy" name="postPolicy" defaultValue={postPolicy}>
            <option value="members">Any member can post</option>
            <option value="owners">Owners only</option>
          </select>
        </div>
        <div className="form-group">
          <label htmlFor="group-update-limit">Member limit</label>
          <input
            id="group-update-limit"
            name="memberLimit"
            type="number"
            min={1}
            max={1_000_000}
            step={1}
            defaultValue={memberLimit}
          />
        </div>
        <button type="submit" className="btn btn-outline" disabled={busy}>
          {pending ? "Saving..." : "Save group"}
        </button>
        <p className="message-status" aria-live="polite">
          {pending ? "Saving group..." : (state?.error ?? (state?.success ? "Group updated." : ""))}
        </p>
      </form>
      {canDelete ? (
        <form
          action={deleteAction}
          onSubmit={(event) => {
            if (!window.confirm("Delete this group? History stays readable.")) {
              event.preventDefault();
            }
          }}
        >
          <input type="hidden" name="groupId" value={groupId} />
          <button type="submit" className="btn btn-outline" disabled={busy}>
            {deletePending ? "Deleting..." : "Delete group"}
          </button>
          <p className="message-status" aria-live="polite">
            {deletePending
              ? "Deleting group..."
              : (deleteState?.error ?? "")}
          </p>
        </form>
      ) : null}
    </div>
  );
}
