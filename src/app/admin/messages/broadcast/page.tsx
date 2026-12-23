import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "@/components/header";
import { getCurrentUser } from "@/lib/auth";
import { isMessageConfigured } from "@/lib/message-client";
import {
  broadcastTerminalReason,
  findBroadcastRecord,
  isBroadcastId,
  isBroadcastRecordOwner,
  isTerminalBroadcastStatus,
  readBroadcastRecords,
  type MessageBroadcastStatus,
} from "@/lib/message-broadcasts";
import { formatUtcTimestamp } from "@/app/messages/format";
import {
  AbandonBroadcastForm,
  AdvanceBroadcastForm,
  BroadcastAutoRunner,
  StartBroadcastForm,
} from "./broadcast-controls";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const BROADCAST_PATH = "/admin/messages/broadcast";

const STATUS_LABELS: Record<MessageBroadcastStatus, string> = {
  scanning: "Scanning",
  sent: "Sent",
  no_recipients: "No eligible recipients",
  stopped: "Stopped",
  abandoned: "Abandoned",
};

interface BroadcastPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

function singleQuery(raw: string | string[] | undefined): string | undefined {
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

function broadcastShortId(broadcastId: string): string {
  return broadcastId.slice(0, 8);
}

export default async function AdminMessageBroadcastPage({
  searchParams,
}: BroadcastPageProps) {
  const params = (await searchParams) ?? {};
  const rawBroadcastId = singleQuery(params.broadcast);
  const validBroadcastId =
    rawBroadcastId !== undefined && isBroadcastId(rawBroadcastId)
      ? rawBroadcastId
      : undefined;

  const currentUser = await getCurrentUser();
  if (!currentUser || currentUser.role !== "admin") {
    return (
      <>
        <Header title="All-active broadcast" description="One-shot admin broadcast." />
        <p>Unauthorized.</p>
      </>
    );
  }

  let records: ReturnType<typeof readBroadcastRecords> = [];
  let storageError: string | null = null;
  try {
    records = readBroadcastRecords();
  } catch {
    storageError =
      "Broadcast storage is unavailable or invalid. Check stored broadcast records before continuing.";
  }
  const current =
    validBroadcastId === undefined
      ? null
      : findBroadcastRecord(validBroadcastId, records);
  const configured = isMessageConfigured();
  const recordViews = records.map((record) => ({
    broadcastId: record.broadcastId,
    displayName: `Broadcast ${broadcastShortId(record.broadcastId)}`,
    subject: record.subject,
    status: record.status,
    statusLabel: STATUS_LABELS[record.status],
    startedByLabel: isBroadcastRecordOwner(record, currentUser.sub)
      ? "Started by you"
      : "Started by another admin",
    entryCount: record.entryCount,
    eligibleCount: record.eligibleCount,
    updatedAtLabel: formatUtcTimestamp(record.updatedAt),
  }));

  const ownsCurrent = current
    ? isBroadcastRecordOwner(current, currentUser.sub)
    : false;
  const currentTerminal = current ? isTerminalBroadcastStatus(current.status) : false;
  const currentTerminalReason = current ? broadcastTerminalReason(current) : null;

  return (
    <>
      <Header
        title="All-active broadcast"
        description="One-shot durable broadcast to all eligible users through an explicit audience."
      />
      <div className="message-admin">
        <p className="message-back">
          <Link href="/admin/messages">← Back to message settings</Link>
        </p>

        {!configured ? (
          <p className="message-error">
            Messages are not configured for this deployment.
          </p>
        ) : null}
        {storageError ? (
          <p className="message-error" role="alert">
            {storageError}
          </p>
        ) : null}
        {rawBroadcastId !== undefined && current === null && storageError === null ? (
          <p className="message-notice">
            This broadcast record is not available. It may have expired or been cleared; start a
            new broadcast to send.
          </p>
        ) : null}

        {current ? (
          <section className="message-section" aria-labelledby="current-broadcast-heading">
            <h2 id="current-broadcast-heading">Broadcast: {current.broadcastId}</h2>
            <dl className="message-meta-list">
              <dt>Status</dt>
              <dd>{STATUS_LABELS[current.status]}</dd>
              <dt>Subject</dt>
              <dd>{current.subject}</dd>
              <dt>Message</dt>
              <dd>{current.body}</dd>
              <dt>Broadcast ID</dt>
              <dd>
                <code>{current.broadcastId}</code>
              </dd>
              {current.audienceId ? (
                <>
                  <dt>Explicit audience</dt>
                  <dd>Staged audience pending seal/send/cleanup</dd>
                </>
              ) : null}
              <dt>Audience entries</dt>
              <dd>{current.entryCount}</dd>
              <dt>Eligible users scanned</dt>
              <dd>{current.eligibleCount}</dd>
              <dt>Auth scan state</dt>
              <dd>{current.authCursor === undefined ? "Complete for current scan" : "In progress"}</dd>
              <dt>Revision</dt>
              <dd>{current.revision}</dd>
              <dt>Created</dt>
              <dd>{formatUtcTimestamp(current.createdAt)}</dd>
              <dt>Updated</dt>
              <dd>{formatUtcTimestamp(current.updatedAt)}</dd>
              {current.messageId ? (
                <>
                  <dt>Sent message</dt>
                  <dd>
                    <Link
                      href={`/messages/outbox/${encodeURIComponent(current.messageId)}`}
                    >
                      View outbox message and fan-out progress
                    </Link>
                  </dd>
                </>
              ) : null}
              {current.lastError ? (
                <>
                  <dt>Last error</dt>
                  <dd>{current.lastError}</dd>
                </>
              ) : null}
            </dl>
            {currentTerminal ? (
              <p className="message-notice">{currentTerminalReason}</p>
            ) : null}
            {!ownsCurrent ? (
              <p className="message-notice">
                Only the admin who started this broadcast can continue or clean it up. You are
                viewing this record read-only.
              </p>
            ) : null}
            {!currentTerminal && ownsCurrent ? (
              <div className="message-actions">
                <BroadcastAutoRunner
                  broadcastId={current.broadcastId}
                  status={current.status}
                  ownsCurrent={ownsCurrent}
                />
                <AdvanceBroadcastForm broadcastId={current.broadcastId} />
                <AbandonBroadcastForm broadcastId={current.broadcastId} />
              </div>
            ) : null}
          </section>
        ) : null}

        <section className="message-section" aria-labelledby="start-broadcast-heading">
          <h2 id="start-broadcast-heading">Start a new broadcast</h2>
          <p className="message-help">
            Each broadcast gets a new payload-keyed id and one-shot explicit audience. Starting
            retries pending cleanup first; scanning adds eligible users in bounded idempotent
            batches; sealing freezes the target count; one plaintext message is sent only when
            recipients exist. Terminal broadcasts never resend.
          </p>
          <StartBroadcastForm />
        </section>

        <section className="message-section" aria-labelledby="broadcast-history-heading">
          <h2 id="broadcast-history-heading">Recent broadcasts</h2>
          {recordViews.length === 0 ? (
            <p className="message-empty">No broadcast records yet.</p>
          ) : (
            <ul className="message-list">
              {recordViews.map((record) => (
                <li key={record.broadcastId} className="message-card">
                  <Link
                    href={`${BROADCAST_PATH}?broadcast=${encodeURIComponent(record.broadcastId)}`}
                    className="message-card-link"
                  >
                    <span className="message-meta">
                      <span className="message-sender">{record.displayName}</span>
                      <span className="badge badge-guest">{record.statusLabel}</span>
                    </span>
                    <span className="message-meta-line">
                      {record.subject} · {record.startedByLabel} · Audience entries{" "}
                      {record.entryCount} · eligible {record.eligibleCount} · updated{" "}
                      {record.updatedAtLabel}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
