"use client";

import { useActionState } from "react";
import { ActionMessage, type ActionState } from "@/components/admin/form";
import { SITE_NAME_MAX_LENGTH } from "@/lib/config";
import { updateSiteName } from "./actions";

const initialState: ActionState | null = null;

interface SiteNameFormProps {
  siteName: string;
}

export function SiteNameForm({ siteName }: SiteNameFormProps) {
  const [state, action, pending] = useActionState(updateSiteName, initialState);
  return (
    <form action={action}>
      <div style={{ marginBottom: "1.5rem" }}>
        <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.25rem" }}>
          Application Name
        </h3>
        <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginBottom: "0.5rem" }}>
          {siteName}
        </p>
        <input
          type="text"
          name="siteName"
          defaultValue={siteName}
          maxLength={SITE_NAME_MAX_LENGTH}
          style={{ width: "100%", boxSizing: "border-box", padding: "0.5rem 0.75rem", border: "1px solid var(--color-border)", borderRadius: "var(--radius)", fontSize: "0.875rem" }}
        />
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        Save
      </button>
      <ActionMessage state={state} />
    </form>
  );
}
