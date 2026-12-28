import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "@/components/header";
import { getCurrentUser } from "@/lib/auth";
import {
  getActiveInterruptProfile,
  type ActiveInterruptProfile,
} from "@/lib/speech-active-profile";
import {
  isSpeechConfigured,
  isSpeechManagementConfigured,
  listSpeechPhraseProfiles,
} from "@/lib/speech-contract";
import { SpeechDemo, type SpeechPhraseProfileOption } from "./speech-demo";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Speech demo",
  description: "Try dictation, phrase detection, text to speech, and voice interrupt.",
};

interface SpeechPageShellProps {
  children: React.ReactNode;
}

function SpeechPageShell({ children }: SpeechPageShellProps) {
  return (
    <main className="container" style={{ padding: "2rem 1rem 4rem" }}>
      <p style={{ marginBottom: "1rem", fontSize: "0.85rem" }}>
        <Link href="/features">← Back to features</Link>
      </p>
      {children}
    </main>
  );
}

export default async function SpeechDemoPage() {
  const user = await getCurrentUser();
  if (!user) {
    return (
      <SpeechPageShell>
        <Header
          title="Speech demo"
          description="Dictation, phrase detection, text to speech, and voice interrupt."
        />
        <p style={{ color: "var(--color-muted)" }}>
          Sign in to try speech. <Link href="/login">Sign in</Link>.
        </p>
      </SpeechPageShell>
    );
  }

  if (!isSpeechConfigured()) {
    return (
      <SpeechPageShell>
        <Header
          title="Speech demo"
          description="Dictation, phrase detection, text to speech, and voice interrupt."
        />
        <p style={{ color: "var(--color-muted)" }}>
          Speech is not configured for this deployment.
        </p>
      </SpeechPageShell>
    );
  }

  let active: ActiveInterruptProfile = { raw: null, id: null };
  try {
    active = getActiveInterruptProfile();
  } catch {
    console.warn("[server] speech active profile read failed");
  }

  let phraseProfiles: SpeechPhraseProfileOption[] = [];
  if (isSpeechManagementConfigured()) {
    try {
      const profiles = await listSpeechPhraseProfiles();
      phraseProfiles = profiles
        .filter((profile) => profile.enabled)
        .map((profile) => ({ id: profile.id, label: profile.label }));
    } catch {
      console.warn("[server] speech phrase profile list failed");
    }
  }

  return (
    <SpeechPageShell>
      <Header
        title="Speech demo"
        description="Dictation, phrase detection, text to speech, and ASR-only voice interrupt. Audio and text are not stored by this app."
      />
      <SpeechDemo
        activeProfile={active.id}
        activeProfileRaw={active.raw}
        phraseProfiles={phraseProfiles}
        isDevelopment={process.env.NODE_ENV === "development"}
      />
    </SpeechPageShell>
  );
}
