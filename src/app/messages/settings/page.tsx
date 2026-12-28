import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  getAddress,
  getPreferences,
  isMessageConfigured,
  logMessageFailure,
  type AddressState,
  type NotificationPreferences,
} from "@/lib/message-client";
import { getCryptoReadiness } from "@/lib/message-crypto-store";
import { MessageNav } from "../message-nav";
import { resolveUserLabels } from "../labels";
import { DisplayNameForm } from "./display-name-form";
import { AddressForms } from "./address-forms";
import { PreferencesForms, type MutedSenderView } from "./preferences-forms";
import {
  CryptoSettings,
  type CryptoIdentityView,
} from "./crypto-settings";
import {
  loadMuteCandidates,
  publicMuteCandidates,
  type LoadedMuteCandidate,
  type MuteCategory,
} from "./mute-candidates";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface SettingsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

interface LoadedPreferences {
  preferences: NotificationPreferences;
  muted: Record<MuteCategory, MutedSenderView[]>;
  candidates: Record<MuteCategory, LoadedMuteCandidate[]>;
}

interface PreferencesViewer {
  sub: string;
  username: string;
}

async function loadPreferencesView(
  token: string,
  viewer: PreferencesViewer,
): Promise<LoadedPreferences> {
  const preferences = (await getPreferences(token)).preferences;
  const loaded = await loadMuteCandidates(token, viewer);
  const allMuted = [
    ...preferences.mutedDirect,
    ...preferences.mutedGroup,
    ...preferences.mutedThread,
  ];
  const labels = await resolveUserLabels(allMuted, viewer);
  const toMutedView = (subs: string[]): MutedSenderView[] =>
    subs.map((authSub, index) => {
      const label = labels.get(authSub);
      return {
        index,
        label: label?.label ?? "App user",
        ...(label?.username === undefined ? {} : { username: label.username }),
      };
    });
  return {
    preferences,
    muted: {
      direct: toMutedView(preferences.mutedDirect),
      group: toMutedView(preferences.mutedGroup),
      thread: toMutedView(preferences.mutedThread),
    },
    candidates: loaded,
  };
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
          <MessageNav back />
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

  let preferencesView: LoadedPreferences | null = null;
  let preferencesLoadFailed = false;
  try {
    preferencesView = await loadPreferencesView(token, {
      sub: user.sub,
      username: user.username,
    });
  } catch (error) {
    preferencesLoadFailed = true;
    logMessageFailure("message preferences read", error);
  }

  let identityView: CryptoIdentityView | null = null;
  let cryptoReady = false;
  try {
    const readiness = getCryptoReadiness(user.sub);
    cryptoReady = readiness.ready;
    if (readiness.identity) {
      identityView = {
        fingerprint: readiness.identity.fingerprint,
        publicIdentityJson: readiness.identity.publicIdentityJson,
        backup: readiness.backup
          ? {
              identityFingerprint: readiness.backup.identityFingerprint,
              suite: readiness.backup.suite,
              kdf: readiness.backup.kdf,
              kdfIterations: readiness.backup.kdfIterations,
              salt: readiness.backup.salt,
              nonce: readiness.backup.nonce,
              ciphertext: readiness.backup.ciphertext,
              version: readiness.backup.version,
            }
          : null,
      };
    }
  } catch (error) {
    logMessageFailure("crypto readiness read", error);
  }

  return (
    <main className="page">
      <div className="container message-container">
        <h1>Message settings</h1>
        <MessageNav back />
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
            <h2 id="address-heading">Notification email address</h2>
            <p>Notification settings are unavailable right now.</p>
            <Link href="/messages/settings">Reload</Link>
          </section>
        ) : (
          <AddressForms address={addressState.address} verified={addressState.verified} />
        )}

        {preferencesLoadFailed || preferencesView === null ? (
          <section className="message-section" aria-labelledby="notification-preferences-heading">
            <h2 id="notification-preferences-heading">Email notifications</h2>
            <p>Notification preferences are unavailable right now.</p>
            <Link href="/messages/settings">Reload</Link>
          </section>
        ) : (
          <PreferencesForms
            preferences={{
              direct: preferencesView.preferences.direct,
              group: preferencesView.preferences.group,
              thread: preferencesView.preferences.thread,
            }}
            muted={preferencesView.muted}
            candidates={{
              direct: publicMuteCandidates(preferencesView.candidates.direct),
              group: publicMuteCandidates(preferencesView.candidates.group),
              thread: publicMuteCandidates(preferencesView.candidates.thread),
            }}
          />
        )}

        <CryptoSettings
          viewerAuthSub={user.sub}
          ready={cryptoReady}
          identity={identityView}
        />
      </div>
    </main>
  );
}
