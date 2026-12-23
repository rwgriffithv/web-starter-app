"use client";

import { useActionState } from "react";
import type { MessageFormActionState } from "./action-state";

export interface ActionFormProps {
  action: (
    prevState: MessageFormActionState | null,
    formData: FormData,
  ) => Promise<MessageFormActionState>;
  children: React.ReactNode;
  submitLabel: string;
  className?: string;
  confirmMessage?: string;
  variant?: "primary" | "outline" | "danger";
}

export function ActionForm({
  action,
  children,
  submitLabel,
  className = "message-form",
  confirmMessage,
  variant = "primary",
}: ActionFormProps) {
  const [state, formAction, pending] = useActionState<MessageFormActionState | null, FormData>(
    action,
    null,
  );
  return (
    <form
      action={formAction}
      className={className}
      onSubmit={(event) => {
        if (confirmMessage && !window.confirm(confirmMessage)) {
          event.preventDefault();
        }
      }}
    >
      {children}
      <button
        type="submit"
        className={variant === "outline" ? "btn btn-outline" : variant === "danger" ? "btn btn-danger" : "btn btn-primary"}
        disabled={pending}
      >
        {pending ? "Working..." : submitLabel}
      </button>
      {state?.error ? (
        <p className="message-error" role="alert">
          {state.error}
        </p>
      ) : state?.message ? (
        <p className="message-status" role="status">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
