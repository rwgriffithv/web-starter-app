import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  getAddress,
  isMessageConfigured,
  logMessageFailure,
  type AddressState,
} from "@/lib/message-client";
import { MessageNav } from "../message-nav";
import { DisplayNameForm } from "./display-name-form";
import { AddressForms } from "./address-forms";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface SettingsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function MessageSettingsPage({ searchParams }: SettingsPageProps) {
  const params = await searchParams;
  const verifiedNotice = params.verified === "1";

  const user = await getCurrentUser();
  if (!user) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Message settings</h1>
          <p>Sign in to manage your message settings.</p>
          <Link href="/login" className="btn btn-primary">
            Sign in
          </Link>
        </div>
      </main>
    );
  }

  const configured = isMessageConfigured();
  const token = await getSessionToken();
  if (!configured) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Message settings</h1>
          <MessageNav active="settings" />
          {verifiedNotice ? (
            <p className="message-notice" role="status">
              Email address verified.
            </p>
          ) : null}
          <p>Message settings are not configured for this deployment.</p>
          <section className="message-section" aria-labelledby="display-name-heading">
            <h2 id="display-name-heading">Display name</h2>
            <p>
              Current display name: <strong>{user.name}</strong>
            </p>
            <DisplayNameForm currentName={user.name} />
          </section>
        </div>
      </main>
    );
  }

  if (!token) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Message settings</h1>
          <p>Sign in to manage your message settings.</p>
          <Link href="/login" className="btn btn-primary">
            Sign in
          </Link>
        </div>
      </main>
    );
  }

  let addressState: AddressState | null = null;
  try {
    addressState = await getAddress(token);
  } catch (error) {
    logMessageFailure("message settings read", error);
  }

  return (
    <main className="page">
      <div className="container message-container">
        <h1>Message settings</h1>
        <MessageNav active="settings" />
        {verifiedNotice ? (
          <p className="message-notice" role="status">
            Email address verified.
          </p>
        ) : null}
        <section className="message-section" aria-labelledby="display-name-heading">
          <h2 id="display-name-heading">Display name</h2>
          <p>
            Current display name: <strong>{user.name}</strong>
          </p>
          <DisplayNameForm currentName={user.name} />
        </section>
        {addressState === null ? (
          <section className="message-section" aria-labelledby="address-heading">
            <h2 id="address-heading">Forwarding address</h2>
            <p>Message settings are unavailable right now.</p>
            <Link href="/messages/settings">Reload</Link>
          </section>
        ) : (
          <AddressForms
            address={addressState.address}
            verified={addressState.verified}
            forwardToEmail={addressState.forwardToEmail}
          />
        )}
      </div>
    </main>
  );
}
