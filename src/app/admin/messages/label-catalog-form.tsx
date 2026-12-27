"use client";

import { useRef, useState } from "react";
import { inputStyle } from "@/components/admin/form";
import type {
  MessageGroupLabelConfig,
  MessageLabelCatalog,
  MessageThreadLabelConfig,
} from "@/lib/message-labels";
import {
  saveMessageLabelCatalogAction,
  type MessageLabelCatalogActionState,
} from "./actions";

interface GroupRow {
  key: string;
  label: string;
  displayName: string;
  postPolicy: string;
  memberVisibility: string;
  createPolicy: string;
  memberLimit: string;
}

interface ThreadRow {
  key: string;
  label: string;
  displayName: string;
}

type GroupRowFields = Omit<GroupRow, "key">;
type ThreadRowFields = Omit<ThreadRow, "key">;

function groupRowsFromCatalog(
  groups: readonly MessageGroupLabelConfig[],
  previous: readonly GroupRow[] = [],
): GroupRow[] {
  return groups.map((group, index) => ({
    key: previous[index]?.key ?? `group-initial-${index}`,
    label: group.label,
    displayName: group.displayName,
    postPolicy: group.postPolicy,
    memberVisibility: group.memberVisibility,
    createPolicy: group.createPolicy,
    memberLimit: group.memberLimit === undefined ? "" : String(group.memberLimit),
  }));
}

function threadRowsFromCatalog(
  threads: readonly MessageThreadLabelConfig[],
  previous: readonly ThreadRow[] = [],
): ThreadRow[] {
  return threads.map((thread, index) => ({
    key: previous[index]?.key ?? `thread-initial-${index}`,
    label: thread.label,
    displayName: thread.displayName,
  }));
}

function moveRow<T>(rows: readonly T[], index: number, offset: -1 | 1): T[] {
  const target = index + offset;
  if (target < 0 || target >= rows.length) return [...rows];
  const next = [...rows];
  const [row] = next.splice(index, 1);
  if (row === undefined) return next;
  next.splice(target, 0, row);
  return next;
}

function newGroupRow(key: string): GroupRow {
  return {
    key,
    label: "",
    displayName: "",
    postPolicy: "members",
    memberVisibility: "members",
    createPolicy: "users",
    memberLimit: "",
  };
}

function newThreadRow(key: string): ThreadRow {
  return { key, label: "", displayName: "" };
}

interface LabelCatalogFormProps {
  catalog: MessageLabelCatalog;
  nonAdminCap: number;
  maxGroups: number;
  maxThreads: number;
}

export function LabelCatalogForm({
  catalog,
  nonAdminCap,
  maxGroups,
  maxThreads,
}: LabelCatalogFormProps) {
  const [state, setState] = useState<MessageLabelCatalogActionState | null>(null);
  const [pending, setPending] = useState(false);
  const [groupRows, setGroupRows] = useState<GroupRow[]>(() =>
    groupRowsFromCatalog(catalog.groups),
  );
  const [threadRows, setThreadRows] = useState<ThreadRow[]>(() =>
    threadRowsFromCatalog(catalog.threads),
  );
  const [cap, setCap] = useState(String(nonAdminCap));
  const newRowSequence = useRef(0);

  function nextNewRowKey(prefix: "group" | "thread"): string {
    newRowSequence.current += 1;
    return `${prefix}-new-${newRowSequence.current}`;
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setState(null);
    try {
      const formData = new FormData(event.currentTarget);
      const result = await saveMessageLabelCatalogAction(null, formData);
      setState(result);
      const savedCatalog = result.catalog;
      const savedCap = result.nonAdminCap;
      if (result.success && savedCatalog !== undefined && savedCap !== undefined) {
        setGroupRows((rows) => groupRowsFromCatalog(savedCatalog.groups, rows));
        setThreadRows((rows) => threadRowsFromCatalog(savedCatalog.threads, rows));
        setCap(String(savedCap));
      }
    } catch {
      setState({ success: false, error: "Could not save the label catalog." });
    } finally {
      setPending(false);
    }
  }

  function updateGroupRow(index: number, patch: Partial<GroupRowFields>) {
    setGroupRows((rows) =>
      rows.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)),
    );
  }

  function updateThreadRow(index: number, patch: Partial<ThreadRowFields>) {
    setThreadRows((rows) =>
      rows.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)),
    );
  }

  function addGroupRow() {
    const key = nextNewRowKey("group");
    setGroupRows((rows) =>
      rows.length >= maxGroups ? rows : [...rows, newGroupRow(key)],
    );
  }

  function addThreadRow() {
    const key = nextNewRowKey("thread");
    setThreadRows((rows) =>
      rows.length >= maxThreads ? rows : [...rows, newThreadRow(key)],
    );
  }

  return (
    <form className="message-form message-label-form" onSubmit={handleSubmit} noValidate>
      <section
        className="message-label-editor"
        aria-labelledby="message-label-groups-heading"
      >
        <h3 id="message-label-groups-heading">
          Group labels ({groupRows.length}/{maxGroups})
        </h3>
        <p className="message-help">
          Labels are lowercase tokens (for example, team.chat). The token &quot;direct&quot;
          is reserved for direct conversations. Display names are shown in the UI; row order
          controls the conversation label selector order.
        </p>
        {groupRows.length === 0 ? (
          <p className="message-empty">No group labels configured.</p>
        ) : (
          <div className="message-label-rows">
            {groupRows.map((row, index) => {
              const prefix = `message-label-${row.key}`;
              return (
                <fieldset key={row.key} className="message-label-row">
                  <legend>Group {index + 1}</legend>
                  <div className="message-label-actions">
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => setGroupRows((rows) => moveRow(rows, index, -1))}
                      disabled={index === 0}
                      aria-label={`Move group ${index + 1} up`}
                    >
                      Move up
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => setGroupRows((rows) => moveRow(rows, index, 1))}
                      disabled={index === groupRows.length - 1}
                      aria-label={`Move group ${index + 1} down`}
                    >
                      Move down
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() =>
                        setGroupRows((rows) => rows.filter((_, rowIndex) => rowIndex !== index))
                      }
                      aria-label={`Remove group ${index + 1}`}
                    >
                      Remove
                    </button>
                  </div>
                  <div className="message-label-fields">
                    <div className="form-group">
                      <label htmlFor={`${prefix}-label`}>
                        Group {index + 1} label token
                      </label>
                      <input
                        id={`${prefix}-label`}
                        name={`groups.${index}.label`}
                        type="text"
                        value={row.label}
                        onChange={(event) => updateGroupRow(index, { label: event.target.value })}
                        required
                        spellCheck={false}
                      />
                    </div>
                    <div className="form-group">
                      <label htmlFor={`${prefix}-display-name`}>
                        Group {index + 1} display name
                      </label>
                      <input
                        id={`${prefix}-display-name`}
                        name={`groups.${index}.displayName`}
                        type="text"
                        value={row.displayName}
                        onChange={(event) =>
                          updateGroupRow(index, { displayName: event.target.value })
                        }
                        required
                      />
                    </div>
                    <div className="form-group">
                      <label htmlFor={`${prefix}-post-policy`}>
                        Group {index + 1} who can post
                      </label>
                      <select
                        id={`${prefix}-post-policy`}
                        name={`groups.${index}.postPolicy`}
                        value={row.postPolicy}
                        onChange={(event) =>
                          updateGroupRow(index, { postPolicy: event.target.value })
                        }
                        required
                      >
                        <option value="members">Any member can post</option>
                        <option value="owners">Owners only</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label htmlFor={`${prefix}-member-visibility`}>
                        Group {index + 1} who can see members
                      </label>
                      <select
                        id={`${prefix}-member-visibility`}
                        name={`groups.${index}.memberVisibility`}
                        value={row.memberVisibility}
                        onChange={(event) =>
                          updateGroupRow(index, { memberVisibility: event.target.value })
                        }
                        required
                      >
                        <option value="members">Members can view the member list</option>
                        <option value="owners">Owners only</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label htmlFor={`${prefix}-create-policy`}>
                        Group {index + 1} who can create
                      </label>
                      <select
                        id={`${prefix}-create-policy`}
                        name={`groups.${index}.createPolicy`}
                        value={row.createPolicy}
                        onChange={(event) =>
                          updateGroupRow(index, { createPolicy: event.target.value })
                        }
                        required
                      >
                        <option value="users">Members can create</option>
                        <option value="admin">Admins only</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label htmlFor={`${prefix}-member-limit`}>
                        Group {index + 1} fallback member limit (optional)
                      </label>
                      <input
                        id={`${prefix}-member-limit`}
                        name={`groups.${index}.memberLimit`}
                        type="number"
                        min={1}
                        max={1_000_000}
                        step={1}
                        value={row.memberLimit}
                        onChange={(event) =>
                          updateGroupRow(index, { memberLimit: event.target.value })
                        }
                        placeholder="No label-specific limit"
                        style={inputStyle}
                      />
                      <p className="message-help">
                        1–1,000,000; leave blank to use no label-specific fallback limit.
                      </p>
                    </div>
                  </div>
                </fieldset>
              );
            })}
          </div>
        )}
        <button
          type="button"
          className="btn btn-outline message-label-add"
          onClick={addGroupRow}
          disabled={groupRows.length >= maxGroups}
        >
          Add group label
        </button>
      </section>

      <section
        className="message-label-editor"
        aria-labelledby="message-label-threads-heading"
      >
        <h3 id="message-label-threads-heading">
          Thread labels ({threadRows.length}/{maxThreads})
        </h3>
        <p className="message-help">
          Thread labels are offered as optional context on first-reply thread forms. Display
          names resolve in message views; unknown labels fall back to their token.
        </p>
        {threadRows.length === 0 ? (
          <p className="message-empty">No thread labels configured.</p>
        ) : (
          <div className="message-label-rows">
            {threadRows.map((row, index) => {
              const prefix = `message-label-${row.key}`;
              return (
                <fieldset key={row.key} className="message-label-row">
                  <legend>Thread {index + 1}</legend>
                  <div className="message-label-actions">
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => setThreadRows((rows) => moveRow(rows, index, -1))}
                      disabled={index === 0}
                      aria-label={`Move thread ${index + 1} up`}
                    >
                      Move up
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => setThreadRows((rows) => moveRow(rows, index, 1))}
                      disabled={index === threadRows.length - 1}
                      aria-label={`Move thread ${index + 1} down`}
                    >
                      Move down
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() =>
                        setThreadRows((rows) => rows.filter((_, rowIndex) => rowIndex !== index))
                      }
                      aria-label={`Remove thread ${index + 1}`}
                    >
                      Remove
                    </button>
                  </div>
                  <div className="message-label-fields">
                    <div className="form-group">
                      <label htmlFor={`${prefix}-label`}>
                        Thread {index + 1} label token
                      </label>
                      <input
                        id={`${prefix}-label`}
                        name={`threads.${index}.label`}
                        type="text"
                        value={row.label}
                        onChange={(event) => updateThreadRow(index, { label: event.target.value })}
                        required
                        spellCheck={false}
                      />
                    </div>
                    <div className="form-group">
                      <label htmlFor={`${prefix}-display-name`}>
                        Thread {index + 1} display name
                      </label>
                      <input
                        id={`${prefix}-display-name`}
                        name={`threads.${index}.displayName`}
                        type="text"
                        value={row.displayName}
                        onChange={(event) =>
                          updateThreadRow(index, { displayName: event.target.value })
                        }
                        required
                      />
                    </div>
                  </div>
                </fieldset>
              );
            })}
          </div>
        )}
        <button
          type="button"
          className="btn btn-outline message-label-add"
          onClick={addThreadRow}
          disabled={threadRows.length >= maxThreads}
        >
          Add thread label
        </button>
      </section>

      <div className="form-group">
        <label htmlFor="message-non-admin-cap">Non-admin group member limit cap</label>
        <input
          id="message-non-admin-cap"
          name="nonAdminCap"
          type="number"
          min={1}
          max={1000}
          step={1}
          value={cap}
          onChange={(event) => setCap(event.target.value)}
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
