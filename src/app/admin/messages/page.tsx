import Link from "next/link";
import { Header } from "@/components/header";
import {
  getMessageSettings,
  getMessageStats,
  logMessageFailure,
  type MessageSettings,
  type MessageStats,
} from "@/lib/message-client";
import {
  MESSAGE_LABEL_CATALOG_MAX_GROUPS,
  MESSAGE_LABEL_CATALOG_MAX_THREADS,
  getMessageGroupNonAdminCap,
  getMessageLabelCatalogState,
} from "@/lib/message-labels";
import { messageActionErrorMessage } from "@/app/messages/error-message";
import { GcForm } from "./gc-form";
import { LabelCatalogForm } from "./label-catalog-form";
import { MessageSettingsForm } from "./message-settings-form";

export const dynamic = "force-dynamic";

function formatUptime(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

interface StatCardProps {
  label: string;
  value: number | string;
}

function StatCard({ label, value }: StatCardProps) {
  return (
    <div className="stat-card">
      <div className="value">{value}</div>
      <div className="label">{label}</div>
    </div>
  );
}

export default async function AdminMessagesPage() {
  const [statsResult, settingsResult] = await Promise.allSettled([
    getMessageStats(),
    getMessageSettings(),
  ]);

  let stats: MessageStats | null = null;
  let statsError: string | null = null;
  if (statsResult.status === "fulfilled") {
    stats = statsResult.value;
  } else {
    logMessageFailure("admin message stats", statsResult.reason);
    statsError = messageActionErrorMessage(statsResult.reason, "admin");
  }

  let settings: MessageSettings | null = null;
  let settingsError: string | null = null;
  if (settingsResult.status === "fulfilled") {
    settings = settingsResult.value;
  } else {
    logMessageFailure("admin message settings", settingsResult.reason);
    settingsError = messageActionErrorMessage(settingsResult.reason, "admin");
  }

  const labelCatalogState = getMessageLabelCatalogState();
  const labelCatalog = labelCatalogState.catalog;
  const nonAdminCap = getMessageGroupNonAdminCap();

  return (
    <>
      <Header
        title="Messages"
        description="Message service statistics, retention settings, labels, and cleanup."
      />
      <div className="message-admin">
        <p className="message-back">
          <Link href="/admin/messages/groups">Group management and failed fan-out →</Link>
        </p>
        <p className="message-back">
          <Link href="/admin/messages/broadcast">All-active broadcast →</Link>
        </p>
        <p className="message-back">
          <Link href="/admin/messages/moderation">Content moderation and bans →</Link>
        </p>
        <section className="message-section" aria-labelledby="message-stats-heading">
          <h2 id="message-stats-heading">Statistics</h2>
          {stats === null ? (
            <p className="message-error">{statsError}</p>
          ) : (
            <div className="stats">
              <StatCard label="Uptime" value={formatUptime(stats.uptimeSeconds)} />
              <StatCard label="Requests" value={stats.counters.requests} />
              <StatCard label="Rate limited" value={stats.counters.rateLimited} />
              <StatCard label="Messages" value={stats.storage.messages} />
              <StatCard label="Deliveries" value={stats.storage.deliveries} />
              <StatCard label="Unread" value={stats.storage.unread} />
              <StatCard label="Read" value={stats.storage.read} />
              <StatCard label="Archived" value={stats.storage.archived} />
              <StatCard label="Soft-deleted" value={stats.storage.softDeleted} />
              <StatCard label="Addresses" value={stats.storage.addresses} />
              <StatCard label="Preferences" value={stats.storage.preferences} />
              <StatCard label="Tombstones" value={stats.storage.tombstones} />
              <StatCard label="Email jobs pending" value={stats.emailJobs.pending} />
              <StatCard label="Email jobs sending" value={stats.emailJobs.sending} />
              <StatCard label="Email jobs sent" value={stats.emailJobs.sent} />
              <StatCard label="Email jobs failed" value={stats.emailJobs.failed} />
              <StatCard label="Email jobs skipped" value={stats.emailJobs.skipped} />
            </div>
          )}
        </section>

        <section className="message-section" aria-labelledby="message-settings-heading">
          <h2 id="message-settings-heading">Settings</h2>
          {settings === null ? (
            <p className="message-error">{settingsError}</p>
          ) : (
            <MessageSettingsForm settings={settings} />
          )}
        </section>

        <section className="message-section" aria-labelledby="message-labels-heading">
          <h2 id="message-labels-heading">Label catalog</h2>
          {labelCatalogState.warnings.length > 0 ? (
            <div className="message-notice" role="status">
              <p>Label catalog warnings:</p>
              <ul>
                {labelCatalogState.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <LabelCatalogForm
            catalog={labelCatalog}
            nonAdminCap={nonAdminCap}
            maxGroups={MESSAGE_LABEL_CATALOG_MAX_GROUPS}
            maxThreads={MESSAGE_LABEL_CATALOG_MAX_THREADS}
          />
        </section>

        <section className="message-section" aria-labelledby="message-maintenance-heading">
          <h2 id="message-maintenance-heading">Maintenance</h2>
          <GcForm />
        </section>
      </div>
    </>
  );
}
