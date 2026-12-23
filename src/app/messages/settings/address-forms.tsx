"use client";

import { useActionState, useState } from "react";
import {
  removeAddressAction,
  saveAddressAction,
  type SettingsActionState,
} from "./actions";

interface AddressFormsProps {
  address: string | null;
  verified: boolean;
}

type AddressActionKind = "save" | "remove";

export function AddressForms({ address, verified }: AddressFormsProps) {
  const [saveState, saveAction, savePending] = useActionState<SettingsActionState | null, FormData>(
    saveAddressAction,
    null,
  );
  const [removeState, removeAction, removePending] = useActionState<
    SettingsActionState | null,
    FormData
  >(removeAddressAction, null);
  const [lastAddressAction, setLastAddressAction] = useState<AddressActionKind | null>(null);

  const latestAddressState =
    lastAddressAction === "save"
      ? saveState
      : lastAddressAction === "remove"
        ? removeState
        : null;
  const addressStatus = savePending
    ? "Saving address..."
    : removePending
      ? "Removing address..."
      : latestAddressState?.error
        ? latestAddressState.error
        : latestAddressState?.success
          ? lastAddressAction === "remove"
            ? "Notification address removed."
            : "Verification email sent."
          : "";

  return (
    <section className="message-section" aria-labelledby="address-heading">
      <h2 id="address-heading">Notification email address</h2>
      {address === null ? (
        <p>No notification email address saved.</p>
      ) : (
        <p className="message-meta">
          <span className="message-sender">{address}</span>{" "}
          {verified ? (
            <span className="badge badge-verified">Verified</span>
          ) : (
            <span className="badge badge-guest">Not verified</span>
          )}
        </p>
      )}

      {address === null ? (
        <form
          action={saveAction}
          className="message-form"
          onSubmit={() => setLastAddressAction("save")}
        >
          <div className="form-group">
            <label htmlFor="notification-email">Notification email address</label>
            <input
              id="notification-email"
              name="address"
              type="email"
              autoComplete="email"
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={savePending}>
            {savePending ? "Saving..." : "Save notification address"}
          </button>
        </form>
      ) : !verified ? (
        <form
          action={saveAction}
          className="message-inline-form"
          onSubmit={() => setLastAddressAction("save")}
        >
          <input type="hidden" name="address" value={address} />
          <button type="submit" className="btn btn-outline" disabled={savePending}>
            {savePending ? "Sending..." : "Resend verification email"}
          </button>
        </form>
      ) : null}

      {address !== null ? (
        <form
          action={removeAction}
          className="message-inline-form"
          onSubmit={(event) => {
            if (!window.confirm("Remove your notification email address?")) {
              event.preventDefault();
              return;
            }
            setLastAddressAction("remove");
          }}
        >
          <button type="submit" className="btn btn-outline" disabled={removePending}>
            {removePending ? "Removing..." : "Remove notification address"}
          </button>
        </form>
      ) : null}

      <p className="message-help">
        Notification emails are metadata-only and are sent only when your address is verified and
        your notification preferences and mute lists allow that category and sender.
      </p>
      <p className="message-status" aria-live="polite">
        {addressStatus}
      </p>
    </section>
  );
}
