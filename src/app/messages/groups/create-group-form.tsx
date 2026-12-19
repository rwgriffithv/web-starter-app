"use client";

import { useActionState, useState } from "react";
import { inputStyle } from "@/components/admin/form";
import { createGroupAction, type GroupActionState } from "./actions";

export interface GroupCreateOption {
  label: string;
  displayName: string;
  kindLabel: string;
  postPolicyLabel: string;
  memberVisibilityLabel: string;
  defaultMemberLimit: number;
}

export function GroupCreateForm({ options }: { options: GroupCreateOption[] }) {
  const first = options[0];
  const [label, setLabel] = useState(first?.label ?? "");
  const [memberLimit, setMemberLimit] = useState(String(first?.defaultMemberLimit ?? 20));
  const [state, action, pending] = useActionState<GroupActionState | null, FormData>(
    createGroupAction,
    null,
  );
  const selected = options.find((option) => option.label === label);

  if (options.length === 0) {
    return (
      <p className="message-empty">
        No group labels are available to this account. Ask an admin to configure the label catalog.
      </p>
    );
  }

  return (
    <form className="message-form" action={action}>
      <div className="form-group">
        <label htmlFor="group-label">Group label</label>
        <select
          id="group-label"
          name="label"
          value={label}
          onChange={(event) => {
            const next = event.target.value;
            setLabel(next);
            const found = options.find((option) => option.label === next);
            if (found) setMemberLimit(String(found.defaultMemberLimit));
          }}
        >
          {options.map((option) => (
            <option key={option.label} value={option.label}>
              {option.displayName} ({option.label})
            </option>
          ))}
        </select>
        {selected ? (
          <p className="message-help">
            {selected.kindLabel} · {selected.postPolicyLabel} · {selected.memberVisibilityLabel}
          </p>
        ) : null}
      </div>
      <div className="form-group">
        <label htmlFor="group-member-limit">Member limit</label>
        <input
          id="group-member-limit"
          name="memberLimit"
          type="number"
          min={1}
          max={1_000_000}
          step={1}
          value={memberLimit}
          onChange={(event) => setMemberLimit(event.target.value)}
          style={inputStyle}
        />
        <p className="message-help">1–1,000,000; bounded by your account cap.</p>
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Creating..." : "Create group"}
      </button>
      <p className="message-status" aria-live="polite">
        {state?.error ?? ""}
      </p>
    </form>
  );
}
