import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "@/components/header";
import { getCurrentUser } from "@/lib/auth";
import {
  getActiveInterruptProfile,
  type ActiveInterruptProfile,
} from "@/lib/speech-active-profile";
import { isSpeechConfigured } from "@/lib/speech-contract";
import { SpeechDemo } from "./speech-demo";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Speech demo",
  description: "Try dictation, text to speech, and voice interrupt.",
};

export default async function SpeechDemoPage() {
  const user = await getCurrentUser();
  if (!user) {
    return (
      <main className="container" style={{ padding: "2rem 1rem 4rem" }}>
        <Header
          title="Speech demo"
          description="Dictation, text to speech, and voice interrupt."
        />
        <p style={{ color: "var(--color-muted)" }}>
          Sign in to try speech. <Link href="/login">Sign in</Link>.
        </p>
      </main>
    );
  }

  if (!isSpeechConfigured()) {
    return (
      <main className="container" style={{ padding: "2rem 1rem 4rem" }}>
        <Header
          title="Speech demo"
          description="Dictation, text to speech, and voice interrupt."
        />
        <p style={{ color: "var(--color-muted)" }}>
          Speech is not configured for this deployment.
        </p>
      </main>
    );
  }

  let active: ActiveInterruptProfile = { raw: null, id: null };
  try {
    active = getActiveInterruptProfile();
  } catch {
    console.warn("[server] speech active profile read failed");
  }

  return (
    <main className="container" style={{ padding: "2rem 1rem 4rem" }}>
      <Header
        title="Speech demo"
        description="Dictation, text to speech, and ASR-only voice interrupt. Audio and text are not stored by this app."
      />
      <SpeechDemo
        activeProfile={active.id}
        activeProfileRaw={active.raw}
        isDevelopment={process.env.NODE_ENV === "development"}
      />
    </main>
  );
}
