import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { isMessageConfigured } from "@/lib/message-client";
import { getCryptoReadiness } from "@/lib/message-crypto-store";
import {
  getMessageGroupNonAdminCap,
  getMessageLabelCatalog,
} from "@/lib/message-labels";
import { CreateConversationForm } from "../create-conversation-form";
import { MessageNav } from "../message-nav";
import { SendMessageForm } from "./send-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false } };

interface NewConversationPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function NewConversationPage({
  searchParams,
}: NewConversationPageProps) {
  const params = await searchParams;
  const mode = params.type === "group" ? "group" : "direct";
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>New conversation</h1>
          <p>Sign in to start a conversation.</p>
          <Link href="/login" className="btn btn-primary">
            Sign in
          </Link>
        </div>
      </main>
    );
  }
  if (!isMessageConfigured()) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>New conversation</h1>
          <MessageNav back />
          <p>Messages are not configured for this deployment.</p>
        </div>
      </main>
    );
  }
  const viewerReady = getCryptoReadiness(user.sub).ready;
  const groupCatalog = mode === "group" ? getMessageLabelCatalog() : null;
  const groupMemberCap = mode === "group" ? getMessageGroupNonAdminCap() : null;

  return (
    <main className="page">
      <div className="container message-container">
        <h1>New conversation</h1>
        <MessageNav back />
        <nav className="message-create-tabs" aria-label="Conversation mode">
          <Link
            href="/messages/new"
            className="message-create-tab"
            aria-current={mode === "direct" ? "page" : undefined}
          >
            Direct message
          </Link>
          <Link
            href="/messages/new?type=group"
            className="message-create-tab"
            aria-current={mode === "group" ? "page" : undefined}
          >
            Group
          </Link>
        </nav>
        {mode === "direct" ? (
          <>
            <p className="message-help">
              Message one or more people. This starts a fresh conversation each time.
            </p>
            <p className="message-help">
              Open an existing conversation to continue it. Duplicate direct messages with the
              same recipients remain separate conversations.
            </p>
            <p className="message-help">
              Notifications are controlled by each recipient&apos;s email preferences and
              verified address; senders have no per-message notification control.
            </p>
            <section className="message-section" aria-labelledby="new-conversation-heading">
              <h2 id="new-conversation-heading">Start a direct message</h2>
              <SendMessageForm viewerReady={viewerReady} />
            </section>
          </>
        ) : groupCatalog !== null ? (
          <>
            <p className="message-help">
              Create a named group using an available group type and its configured rules.
            </p>
            <section className="message-section" aria-labelledby="create-group-heading">
              <h2 id="create-group-heading">Create a group</h2>
              {groupCatalog.groups.length === 0 ? (
                <p className="message-empty">No group types are configured.</p>
              ) : (
                <CreateConversationForm
                  groups={groupCatalog.groups}
                  {...(groupMemberCap === null ? {} : { defaultMemberLimit: groupMemberCap })}
                />
              )}
            </section>
          </>
        ) : null}
      </div>
    </main>
  );
}
