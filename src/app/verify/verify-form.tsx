"use client";

import Link from "next/link";
import { useActionState } from "react";
import { confirmVerification, type VerifyState } from "./actions";

const initialState: VerifyState | null = null;

interface VerifyFormProps {
  token: string;
}

export function VerifyForm({ token }: VerifyFormProps) {
  const [state, action, pending] = useActionState(confirmVerification, initialState);

  if (state?.success) {
    return (
      <p>
        Verified <strong>{state.username}</strong>. You can close this page or{" "}
        <Link href="/login">sign in</Link>.
      </p>
    );
  }

  return (
    <form action={action}>
      <input type="hidden" name="token" value={token} />
      <p style={{ color: "var(--color-muted)", marginBottom: "1rem" }}>
        This one-time link proves you control the account. Confirm to mark it verified.
      </p>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Verifying..." : "Verify account"}
      </button>
      {state && !state.success && (
        <p style={{ color: "var(--color-error)", fontSize: "0.8rem", marginTop: "0.75rem" }}>
          {state.error ?? "This link is invalid or has expired."}
        </p>
      )}
    </form>
  );
}
