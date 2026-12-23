"use client";

import { useActionState } from "react";
import { inputStyle } from "@/components/admin/form";
import {
  saveMessageLabelCatalogAction,
  type MessageLabelCatalogActionState,
} from "./actions";

export function LabelCatalogForm({
  catalogJson,
  nonAdminCap,
}: {
  catalogJson: string;
  nonAdminCap: number;
}) {
  const [state, action, pending] = useActionState<
    MessageLabelCatalogActionState | null,
    FormData
  >(saveMessageLabelCatalogAction, null);

  return (
    <form className="message-form" action={action} noValidate>
      <div className="form-group">
        <label htmlFor="message-label-catalog">Label catalog JSON</label>
        <textarea
          id="message-label-catalog"
          name="catalog"
          rows={14}
          defaultValue={catalogJson}
          spellCheck={false}
        />
        <p className="message-help">
          Groups: label, displayName, kind (list/room), postPolicy (members/owners),
          memberVisibility (members/owners), createPolicy (admin/users), optional memberLimit.
          Threads: label, displayName. Labels must be lowercase tokens; reserved group token
          &quot;direct&quot; is rejected. Removed defaultForwardToEmail fields are ignored with a
          warning on read and normalized away only when you re-save.
        </p>
      </div>
      <div className="form-group">
        <label htmlFor="message-non-admin-cap">Non-admin group member limit cap</label>
        <input
          id="message-non-admin-cap"
          name="nonAdminCap"
          type="number"
          min={1}
          max={1000}
          step={1}
          defaultValue={nonAdminCap}
          style={inputStyle}
        />
        <p className="message-help">1–1,000; bounds non-admin group creation and membership.</p>
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Saving..." : "Save label catalog"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending
          ? "Saving label catalog..."
          : (state?.error ?? (state?.success ? "Label catalog saved." : ""))}
      </p>
    </form>
  );
}
