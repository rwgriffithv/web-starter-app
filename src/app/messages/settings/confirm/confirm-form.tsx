"use client";

import { useActionState } from "react";
import { confirmAddressAction, type ConfirmAddressState } from "./actions";

interface ConfirmAddressFormProps {
  token: string;
}

export function ConfirmAddressForm({ token }: ConfirmAddressFormProps) {
  const [state, formAction, pending] = useActionState<ConfirmAddressState | null, FormData>(
    confirmAddressAction,
    null,
  );
  return (
    <form action={formAction} className="message-form">
      <input type="hidden" name="token" value={token} readOnly />
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Confirming..." : "Confirm email address"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending ? "Confirming email address..." : (state?.error ?? "")}
      </p>
    </form>
  );
}
