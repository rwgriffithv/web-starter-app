import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { isMessageConfigured } from "@/lib/message-client";
import { getCryptoReadiness } from "@/lib/message-crypto-store";
import { MessageNav } from "../message-nav";
import { SendMessageForm } from "./send-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function NewConversationPage() {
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
          <MessageNav active="send" />
          <p>Messages are not configured for this deployment.</p>
        </div>
      </main>
    );
  }
  const viewerReady = getCryptoReadiness(user.sub).ready;
  return (
    <main className="page">
      <div className="container message-container">
        <h1>New conversation</h1>
        <MessageNav active="send" />
        <p className="message-help">
          New creates a fresh direct conversation every time; open an existing conversation to
          continue it. Duplicate conversations with the same recipients remain separate.
        </p>
        <p className="message-help">
          Notifications are controlled by each recipient&apos;s email preferences and verified
          address; senders have no per-message notification control.
        </p>
        <section className="message-section" aria-labelledby="new-conversation-heading">
          <h2 id="new-conversation-heading">Start a conversation</h2>
          <SendMessageForm viewerReady={viewerReady} />
        </section>
      </div>
    </main>
  );
}
