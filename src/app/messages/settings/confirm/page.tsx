import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { INVALID_VERIFICATION_MESSAGE } from "../../error-message";
import { MessageNav } from "../../message-nav";
import { ConfirmAddressForm } from "./confirm-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

interface ConfirmPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ConfirmAddressPage({ searchParams }: ConfirmPageProps) {
  const params = await searchParams;
  const rawToken = params.token;
  const token =
    typeof rawToken === "string" && rawToken.length > 0 && rawToken.length <= 1024
      ? rawToken
      : null;

  const user = await getCurrentUser();
  if (!user) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Confirm email address</h1>
          <p>Sign in in another tab, then reload this page.</p>
        </div>
      </main>
    );
  }

  return (
    <main className="page">
      <div className="container message-container">
        <h1>Confirm email address</h1>
        <MessageNav active="settings" />
        {token === null ? (
          <>
            <p>{INVALID_VERIFICATION_MESSAGE}</p>
            <Link href="/messages/settings">Go to message settings</Link>
          </>
        ) : (
          <>
            <p>Confirm this email address to receive message notifications.</p>
            <ConfirmAddressForm token={token} />
          </>
        )}
      </div>
    </main>
  );
}
