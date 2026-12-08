"use client";

import Link from "next/link";
import { useActionState } from "react";
import { ActionMessage } from "@/components/admin/form";
import {
  banUserAction,
  createUserAction,
  createVerificationLinkAction,
  deleteUserAction,
  purgeUserAction,
  unbanUserAction,
  type UserActionState,
  type VerificationLinkState,
} from "./actions";

const initialState: UserActionState | null = null;

const selectStyle = {
  width: "100%",
  padding: "0.5rem 0.75rem",
  border: "1px solid var(--color-border)",
  borderRadius: "var(--radius)",
  fontSize: "0.875rem",
  background: "var(--color-surface)",
} as const;

const hintStyle = {
  fontSize: "0.75rem",
  color: "var(--color-muted)",
  marginTop: "0.4rem",
} as const;

export function CreateUserForm({ passwordMinLength }: { passwordMinLength: number | null }) {
  const [state, action, pending] = useActionState(createUserAction, initialState);
  return (
    <form action={action} style={{ marginBottom: "2rem", maxWidth: "28rem" }}>
      <h2 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "1rem" }}>Create user</h2>
      <div className="form-group">
        <label htmlFor="new-user-username">Username</label>
        <input id="new-user-username" type="text" name="username" required autoComplete="off" />
        <p style={hintStyle}>
          Deleted accounts keep their username reserved. Manage them under{" "}
          <Link href="/admin/users/deleted">Deleted accounts</Link>.
        </p>
      </div>
      <div className="form-group">
        <label htmlFor="new-user-name">Name</label>
        <input id="new-user-name" type="text" name="name" required autoComplete="off" />
      </div>
      <div className="form-group">
        <label htmlFor="new-user-password">Password</label>
        <input
          id="new-user-password"
          type="password"
          name="password"
          required
          minLength={passwordMinLength ?? undefined}
          autoComplete="new-password"
        />
        <p style={{ fontSize: "0.75rem", color: "var(--color-muted)", marginTop: "0.25rem" }}>
          {passwordMinLength === null
            ? "Password must meet the configured minimum length."
            : `Minimum ${passwordMinLength} characters.`}
        </p>
      </div>
      <div className="form-group">
        <label htmlFor="new-user-role">Role</label>
        <select id="new-user-role" name="role" defaultValue="guest" style={selectStyle}>
          <option value="guest">Guest (default)</option>
          <option value="admin">Admin</option>
        </select>
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        Create user
      </button>
      <ActionMessage state={state} successText="Done." />
    </form>
  );
}

export function RemoveUserForm({
  sub,
  username,
  isSelf,
}: {
  sub: string;
  username: string;
  isSelf: boolean;
}) {
  const [state, action, pending] = useActionState(deleteUserAction, initialState);
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (isSelf) {
          event.preventDefault();
          return;
        }
        if (!window.confirm(`Remove user "${username}"? This revokes all of their sessions and keeps the username reserved. Delete it permanently from Deleted accounts to free it.`)) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="sub" value={sub} />
      <button
        type="submit"
        className="btn btn-outline"
        disabled={pending || isSelf}
        title={isSelf ? "You cannot remove your own account." : `Remove ${username}`}
      >
        Remove
      </button>
      {isSelf && (
        <p style={hintStyle}>
          You cannot remove your own account. Promote another user to admin, then
          remove this account from there.
        </p>
      )}
      <ActionMessage state={state} successText="Done." />
    </form>
  );
}

export function PermanentlyDeleteUserForm({
  sub,
  username,
}: {
  sub: string;
  username: string;
}) {
  const [state, action, pending] = useActionState(purgeUserAction, initialState);
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (
          !window.confirm(
            `Permanently delete "${username}"? This cannot be undone and frees the username for reuse.`,
          )
        ) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="sub" value={sub} />
      <button type="submit" className="btn btn-outline" disabled={pending} title={`Delete ${username} permanently`}>
        Delete permanently
      </button>
      <ActionMessage state={state} successText="Deleted permanently." />
    </form>
  );
}

function BanUserForm({ sub, username, isSelf }: { sub: string; username: string; isSelf: boolean }) {
  const [state, action, pending] = useActionState(banUserAction, initialState);
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (!window.confirm(`Ban user "${username}"? They will be signed out everywhere until the ban lifts.`)) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="sub" value={sub} />
      <select name="durationSeconds" defaultValue="86400" aria-label="Ban duration" style={{ ...selectStyle, width: "auto", padding: "0.4rem 0.5rem" }}>
        <option value="3600">1 hour</option>
        <option value="86400">24 hours</option>
        <option value="604800">7 days</option>
        <option value="2592000">30 days</option>
      </select>{" "}
      <button
        type="submit"
        className="btn btn-outline"
        disabled={pending || isSelf}
        title={isSelf ? "You cannot ban your own account." : `Ban ${username}`}
      >
        Ban
      </button>
      {isSelf && (
        <p style={hintStyle}>
          You cannot ban your own account. Another admin must ban it if needed.
        </p>
      )}
      <ActionMessage state={state} successText="Done." />
    </form>
  );
}

const initialLinkState: VerificationLinkState | null = null;

export function VerificationLinkForm({ sub }: { sub: string }) {
  const [state, action, pending] = useActionState(createVerificationLinkAction, initialLinkState);
  return (
    <form action={action}>
      <input type="hidden" name="sub" value={sub} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        Verification link
      </button>
      {state?.link && (
        <p style={{ fontSize: "0.75rem", marginTop: "0.4rem", wordBreak: "break-all" }}>
          <a href={state.link}>Open one-time verification link</a>
        </p>
      )}
      {state && !state.success && (
        <p style={{ fontSize: "0.8rem", color: "#c0392b", marginTop: "0.5rem" }}>{state.error}</p>
      )}
    </form>
  );
}

function UnbanUserForm({ sub, username, bannedUntil }: { sub: string; username: string; bannedUntil: number }) {
  const [state, action, pending] = useActionState(unbanUserAction, initialState);
  const until = new Date(bannedUntil * 1000).toLocaleString();
  return (
    <form action={action}>
      <input type="hidden" name="sub" value={sub} />
      <span style={{ fontSize: "0.8rem", color: "#c0392b" }}>Banned until {until}</span>{" "}
      <button type="submit" className="btn btn-outline" disabled={pending} title={`Unban ${username}`}>
        Unban
      </button>
      <ActionMessage state={state} successText="Done." />
    </form>
  );
}

export function BanControls({
  sub,
  username,
  bannedUntil,
  isBanned,
  isSelf,
}: {
  sub: string;
  username: string;
  bannedUntil: number | null;
  isBanned: boolean;
  isSelf: boolean;
}) {
  if (isBanned && bannedUntil !== null) {
    return <UnbanUserForm sub={sub} username={username} bannedUntil={bannedUntil} />;
  }
  return <BanUserForm sub={sub} username={username} isSelf={isSelf} />;
}
