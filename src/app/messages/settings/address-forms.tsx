"use client";

import { useActionState, useState } from "react";
import {
  removeAddressAction,
  saveAddressAction,
  setForwardingAction,
  type SettingsActionState,
} from "./actions";

interface AddressFormsProps {
  address: string | null;
  verified: boolean;
  forwardToEmail: boolean;
}

type AddressActionKind = "save" | "remove";

export function AddressForms({ address, verified, forwardToEmail }: AddressFormsProps) {
  const [saveState, saveAction, savePending] = useActionState<SettingsActionState | null, FormData>(
    saveAddressAction,
    null,
  );
  const [removeState, removeAction, removePending] = useActionState<
    SettingsActionState | null,
    FormData
  >(removeAddressAction, null);
  const [forwardState, forwardAction, forwardPending] = useActionState<
    SettingsActionState | null,
    FormData
  >(setForwardingAction, null);
  const [lastAddressAction, setLastAddressAction] = useState<AddressActionKind | null>(
    null,
  );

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
            ? "Address removed."
            : "Verification email sent."
          : "";

  return (
    <>
      <section className="message-section" aria-labelledby="address-heading">
        <h2 id="address-heading">Forwarding address</h2>
        {address === null ? (
          <p>No forwarding address saved.</p>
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
              <label htmlFor="forwarding-email">Forwarding email address</label>
              <input
                id="forwarding-email"
                name="address"
                type="email"
                autoComplete="email"
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={savePending}>
              {savePending ? "Saving..." : "Save address"}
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
              if (!window.confirm("Remove your forwarding address?")) {
                event.preventDefault();
                return;
              }
              setLastAddressAction("remove");
            }}
          >
            <button type="submit" className="btn btn-outline" disabled={removePending}>
              {removePending ? "Removing..." : "Remove address"}
            </button>
          </form>
        ) : null}

        <p className="message-status" aria-live="polite">
          {addressStatus}
        </p>
      </section>

      <section className="message-section" aria-labelledby="forwarding-heading">
        <h2 id="forwarding-heading">Email forwarding</h2>
        <p>
          {forwardToEmail
            ? "Forwarding is enabled."
            : "Forwarding is disabled."}
        </p>
        <p className="message-help">Forwarding requires a verified email address.</p>
        <form action={forwardAction} className="message-inline-form">
          <input
            type="hidden"
            name="forwardToEmail"
            value={forwardToEmail ? "false" : "true"}
          />
          <button type="submit" className="btn btn-outline" disabled={forwardPending}>
            {forwardPending
              ? "Updating..."
              : forwardToEmail
                ? "Disable forwarding"
                : "Enable forwarding"}
          </button>
        </form>
        <p className="message-status" aria-live="polite">
          {forwardPending
            ? "Updating forwarding..."
            : (forwardState?.error ??
              (forwardState?.success ? "Forwarding updated." : ""))}
        </p>
      </section>
    </>
  );
}
