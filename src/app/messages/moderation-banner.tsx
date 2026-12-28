"use client";

import { useActionState } from "react";
import type {
  ModerationActiveBan,
  ModerationUserWarning,
} from "@/lib/message-client";
import { formatUtcTimestamp } from "./format";
import {
  dismissModerationWarningAction,
  type ModerationWarningDismissState,
} from "./actions";

interface WarningItemProps {
  warning: ModerationUserWarning;
}

function WarningItem({ warning }: WarningItemProps) {
  const [state, action, pending] = useActionState<
    ModerationWarningDismissState | null,
    FormData
  >(dismissModerationWarningAction, null);

  return (
    <li className="moderation-warning-item">
      <div>
        <p className="moderation-warning-reason">{warning.reason}</p>
        <p className="message-help">
          Warning issued {formatUtcTimestamp(warning.createdAt)}
        </p>
      </div>
      <form action={action}>
        <input type="hidden" name="warningId" value={warning.id} />
        <button
          type="submit"
          className="btn btn-outline"
          disabled={pending}
          title="Dismiss this moderation warning"
        >
          {pending ? "Dismissing..." : "Dismiss warning"}
        </button>
      </form>
      {state?.error ? (
        <p className="message-error" role="alert">
          {state.error}
        </p>
      ) : null}
    </li>
  );
}

interface ModerationBannerProps {
  activeBan: ModerationActiveBan | null;
  warnings: ModerationUserWarning[];
}

export function ModerationBanner({
  activeBan,
  warnings,
}: ModerationBannerProps) {
  if (activeBan === null && warnings.length === 0) return null;
  return (
    <aside className="moderation-banner" aria-labelledby="moderation-banner-heading">
      <h2 id="moderation-banner-heading">Messaging moderation</h2>
      {activeBan !== null ? (
        <div className="moderation-ban-notice" role="alert">
          <p>
            Messaging is restricted for your account until{" "}
            {formatUtcTimestamp(activeBan.bannedUntil)}. You can still read messages
            and manage notification settings, but sending and conversation changes are
            blocked until the ban ends.
          </p>
          {activeBan.reason ? (
            <p className="moderation-ban-reason">Reason: {activeBan.reason}</p>
          ) : null}
        </div>
      ) : null}
      {warnings.length > 0 ? (
        <div className="moderation-warnings">
          <h3>Unacknowledged warnings</h3>
          <p className="message-help">
            Review these moderation warnings and dismiss each one after reading it.
          </p>
          <ul className="moderation-warning-list">
            {warnings.map((warning) => (
              <WarningItem key={warning.id} warning={warning} />
            ))}
          </ul>
        </div>
      ) : null}
    </aside>
  );
}
