"use client";

import Link from "next/link";
import { useActionState } from "react";
import { ActionMessage, inputStyle } from "@/components/admin/form";
import {
  banUserAction,
  banUserFromMessagingAction,
  createUserAction,
  createVerificationLinkAction,
  deleteUserAction,
  purgeUserAction,
  unbanUserAction,
  unbanUserFromMessagingAction,
  warnUserFromMessagingAction,
  type MessageModerationActionState,
  type UserActionState,
  type VerificationLinkState,
} from "./actions";
import type { ModerationAdminBan } from "@/lib/message-client";
import { formatUtcTimestamp } from "@/app/messages/format";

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

interface CreateUserFormProps {
  passwordMinLength: number | null;
}

export function CreateUserForm({ passwordMinLength }: CreateUserFormProps) {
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

interface RemoveUserFormProps {
  sub: string;
  username: string;
  isSelf: boolean;
}

export function RemoveUserForm({
  sub,
  username,
  isSelf,
}: RemoveUserFormProps) {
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

interface PermanentlyDeleteUserFormProps {
  sub: string;
  username: string;
}

export function PermanentlyDeleteUserForm({
  sub,
  username,
}: PermanentlyDeleteUserFormProps) {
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

interface BanUserFormProps {
  sub: string;
  username: string;
  isSelf: boolean;
}

function BanUserForm({ sub, username, isSelf }: BanUserFormProps) {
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

interface VerificationLinkFormProps {
  sub: string;
}

export function VerificationLinkForm({ sub }: VerificationLinkFormProps) {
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

interface UnbanUserFormProps {
  sub: string;
  username: string;
  bannedUntil: number;
}

function UnbanUserForm({ sub, username, bannedUntil }: UnbanUserFormProps) {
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

interface BanControlsProps {
  sub: string;
  username: string;
  bannedUntil: number | null;
  isBanned: boolean;
  isSelf: boolean;
}

export function BanControls({
  sub,
  username,
  bannedUntil,
  isBanned,
  isSelf,
}: BanControlsProps) {
  if (isBanned && bannedUntil !== null) {
    return <UnbanUserForm sub={sub} username={username} bannedUntil={bannedUntil} />;
  }
  return <BanUserForm sub={sub} username={username} isSelf={isSelf} />;
}

const warningInitialState: MessageModerationActionState | null = null;

interface MessageWarningFormProps {
  sub: string;
  username: string;
  isSelf: boolean;
}

function MessageWarningForm({
  sub,
  username,
  isSelf,
}: MessageWarningFormProps) {
  const [state, action, pending] = useActionState(warnUserFromMessagingAction, warningInitialState);
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (isSelf) {
          event.preventDefault();
          return;
        }
        if (!window.confirm(`Send a messaging moderation warning to "${username}"?`)) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="sub" value={sub} />
      <input
        type="text"
        name="warningReason"
        aria-label={`Warning reason for ${username}`}
        placeholder="Warning reason"
        maxLength={256}
        required
        style={{ ...inputStyle, width: "auto", padding: "0.4rem 0.5rem" }}
      />{" "}
      <button
        type="submit"
        className="btn btn-outline"
        disabled={pending || isSelf}
        title={isSelf ? "You cannot warn your own account." : `Warn ${username} from messaging`}
      >
        {pending ? "Warning..." : "Warn"}
      </button>
      {isSelf && (
        <p style={hintStyle}>
          You cannot issue a messaging moderation warning to your own account.
        </p>
      )}
      <ActionMessage state={state} successText="Warning issued." />
    </form>
  );
}

interface MessageBanFormProps {
  sub: string;
  username: string;
  isSelf: boolean;
}

function MessageBanForm({
  sub,
  username,
  isSelf,
}: MessageBanFormProps) {
  const [state, action, pending] = useActionState(banUserFromMessagingAction, warningInitialState);
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (isSelf) {
          event.preventDefault();
          return;
        }
        if (
          !window.confirm(
            `Ban "${username}" from messaging? They can still sign in and read messages, but cannot send or change conversations until the ban ends. This does not ban their account.`,
          )
        ) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="sub" value={sub} />
      <select
        name="messagingBanDurationSeconds"
        defaultValue="86400"
        aria-label={`Messaging ban duration for ${username}`}
        style={{ ...selectStyle, width: "auto", padding: "0.4rem 0.5rem" }}
      >
        <option value="3600">1 hour</option>
        <option value="86400">24 hours</option>
        <option value="604800">7 days</option>
        <option value="2592000">30 days</option>
      </select>{" "}
      <input
        type="text"
        name="messagingBanReason"
        aria-label={`Messaging ban reason for ${username} (optional)`}
        placeholder="Reason (optional)"
        maxLength={256}
        style={{ ...inputStyle, width: "auto", padding: "0.4rem 0.5rem" }}
      />{" "}
      <button
        type="submit"
        className="btn btn-outline"
        disabled={pending || isSelf}
        title={isSelf ? "You cannot ban your own account from messaging." : `Ban ${username} from messaging`}
      >
        {pending ? "Restricting..." : "Ban from messaging"}
      </button>
      {isSelf && (
        <p style={hintStyle}>
          You cannot ban your own account from messaging. Another admin must do it if needed.
        </p>
      )}
      <ActionMessage state={state} successText="Messaging ban applied." />
    </form>
  );
}

interface MessageUnbanFormProps {
  sub: string;
  username: string;
}

function MessageUnbanForm({ sub, username }: MessageUnbanFormProps) {
  const [state, action, pending] = useActionState(
    unbanUserFromMessagingAction,
    warningInitialState,
  );
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (!window.confirm(`Remove the messaging ban for "${username}"?`)) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="sub" value={sub} />
      <button
        type="submit"
        className="btn btn-outline"
        disabled={pending}
        title={`Unban ${username} from messaging`}
      >
        {pending ? "Unbanning..." : "Unban messaging"}
      </button>
      <ActionMessage state={state} successText="Messaging ban removed." />
    </form>
  );
}

interface MessageModerationControlsProps {
  sub: string;
  username: string;
  activeBan: ModerationAdminBan | null;
  unacknowledgedWarnings: number;
  totalWarnings: number;
  isSelf: boolean;
}

export function MessageModerationControls({
  sub,
  username,
  activeBan,
  unacknowledgedWarnings,
  totalWarnings,
  isSelf,
}: MessageModerationControlsProps) {
  return (
    <div
      className="message-moderation-controls"
      style={{
        borderTop: "1px solid var(--color-border)",
        paddingTop: "0.5rem",
        display: "flex",
        flexDirection: "column",
        gap: "0.4rem",
      }}
    >
      <div style={{ fontSize: "0.75rem", fontWeight: 600 }}>
        Messaging moderation (web app remains available)
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem", alignItems: "center" }}>
        {activeBan ? (
          <span
            className="badge"
            style={{ background: "#fef3c7", color: "#92400e" }}
            title={activeBan.reason ? `Reason: ${activeBan.reason}` : undefined}
          >
            Messaging banned until {formatUtcTimestamp(activeBan.bannedUntil)}
          </span>
        ) : (
          <span style={{ fontSize: "0.75rem", color: "var(--color-muted)" }}>
            No active messaging ban
          </span>
        )}
        {totalWarnings > 0 ? (
          <span style={{ fontSize: "0.75rem", color: "var(--color-muted)" }}>
            {unacknowledgedWarnings} unacknowledged / {totalWarnings} warning
            {totalWarnings === 1 ? "" : "s"}
          </span>
        ) : null}
      </div>
      <MessageWarningForm sub={sub} username={username} isSelf={isSelf} />
      {activeBan ? (
        <MessageUnbanForm sub={sub} username={username} />
      ) : (
        <MessageBanForm sub={sub} username={username} isSelf={isSelf} />
      )}
    </div>
  );
}
