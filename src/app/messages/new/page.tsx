import type { Metadata } from "next";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  getAddress,
  isMessageConfigured,
  logMessageFailure,
} from "@/lib/message-client";
import { normalizeMessageUsername } from "@/lib/message-recipients";
import { MessageNav } from "../message-nav";
import { SendForm } from "./send-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

interface NewMessagePageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function singleQueryValue(raw: string | string[] | undefined): string | null {
  return typeof raw === "string" ? raw : null;
}

export default async function NewMessagePage({ searchParams }: NewMessagePageProps) {
  const params = await searchParams;

  const user = await getCurrentUser();
  if (!user) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>New message</h1>
          <p>Sign in to send messages.</p>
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
          <h1>New message</h1>
          <MessageNav active="send" />
          <p>Messages are not configured for this deployment.</p>
        </div>
      </main>
    );
  }

  const token = await getSessionToken();
  if (!token) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>New message</h1>
          <p>Sign in to send messages.</p>
          <Link href="/login" className="btn btn-primary">
            Sign in
          </Link>
        </div>
      </main>
    );
  }

  const rawTo = singleQueryValue(params.to);
  const initialRecipient = rawTo === null ? "" : (normalizeMessageUsername(rawTo) ?? "");
  const rawSubject = singleQueryValue(params.subject);
  const initialSubject =
    rawSubject === null ? "" : Array.from(rawSubject.trim()).slice(0, 200).join("");

  let canForward = false;
  try {
    const addressState = await getAddress(token);
    canForward =
      addressState.address !== null &&
      addressState.address !== "" &&
      addressState.verified &&
      addressState.forwardToEmail;
  } catch (error) {
    logMessageFailure("forwarding eligibility read", error);
  }

  return (
    <main className="page">
      <div className="container message-container">
        <h1>New message</h1>
        <MessageNav active="send" />
        <SendForm
          initialRecipient={initialRecipient}
          initialSubject={initialSubject}
          canForward={canForward}
          initialIdempotencyKey={randomUUID()}
        />
      </div>
    </main>
  );
}
