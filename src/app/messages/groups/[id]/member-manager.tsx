"use client";

import { useActionState, useState } from "react";
import {
  addGroupMembersAction,
  removeGroupMembersAction,
  setGroupMemberRoleAction,
  type GroupActionState,
} from "../actions";

export function MemberManager({ groupId }: { groupId: string }) {
  const [addState, addAction, addPending] = useActionState<GroupActionState | null, FormData>(
    addGroupMembersAction,
    null,
  );
  const [removeState, removeAction, removePending] = useActionState<
    GroupActionState | null,
    FormData
  >(removeGroupMembersAction, null);
  const [roleState, roleAction, rolePending] = useActionState<GroupActionState | null, FormData>(
    setGroupMemberRoleAction,
    null,
  );
  const [role, setRole] = useState("member");
  const pending = addPending || removePending || rolePending;

  return (
    <div className="message-form">
      <form action={addAction}>
        <input type="hidden" name="groupId" value={groupId} />
        <div className="form-group">
          <label htmlFor="group-add-usernames">Add members (usernames)</label>
          <textarea
            id="group-add-usernames"
            name="usernames"
            rows={2}
            placeholder="alice bob"
          />
          <p className="message-help">Space or comma separated usernames. One bounded batch.</p>
        </div>
        <button type="submit" className="btn btn-outline" disabled={pending}>
          {addPending ? "Adding..." : "Add members"}
        </button>
        <p className="message-status" aria-live="polite">
          {addPending ? "Adding members..." : (addState?.error ?? addState?.message ?? "")}
        </p>
      </form>

      <form action={removeAction}>
        <input type="hidden" name="groupId" value={groupId} />
        <div className="form-group">
          <label htmlFor="group-remove-usernames">Remove members (usernames)</label>
          <textarea
            id="group-remove-usernames"
            name="usernames"
            rows={2}
          />
        </div>
        <button type="submit" className="btn btn-outline" disabled={pending}>
          {removePending ? "Removing..." : "Remove members"}
        </button>
        <p className="message-status" aria-live="polite">
          {removePending
            ? "Removing members..."
            : (removeState?.error ?? removeState?.message ?? "")}
        </p>
      </form>

      <form action={roleAction}>
        <input type="hidden" name="groupId" value={groupId} />
        <div className="form-group">
          <label htmlFor="group-role-username">Member username</label>
          <input id="group-role-username" name="username" type="text" autoComplete="off" />
        </div>
        <div className="form-group">
          <label htmlFor="group-role-value">New role</label>
          <select
            id="group-role-value"
            name="role"
            value={role}
            onChange={(event) => setRole(event.target.value)}
          >
            <option value="member">Member</option>
            <option value="owner">Owner</option>
          </select>
        </div>
        <button type="submit" className="btn btn-outline" disabled={pending}>
          {rolePending ? "Updating..." : "Update role"}
        </button>
        <p className="message-status" aria-live="polite">
          {rolePending ? "Updating role..." : (roleState?.error ?? roleState?.message ?? "")}
        </p>
      </form>
    </div>
  );
}
