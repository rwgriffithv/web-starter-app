import { Header } from "@/components/header";
import {
  getActiveInterruptProfile,
  type ActiveInterruptProfile,
} from "@/lib/speech-active-profile";
import {
  getSpeechSettings,
  isSpeechManagementConfigured,
  listSpeechPhraseProfiles,
  SpeechContractError,
  type SpeechPhraseProfile,
  type SpeechSettings,
} from "@/lib/speech-contract";
import { ActiveProfileForm } from "./active-profile-form";
import { PhraseProfileEditor } from "./phrase-profile-editor";
import { SpeechSettingsForm } from "./speech-settings-form";

export const dynamic = "force-dynamic";

function logReadFailure(operation: string, error: unknown): void {
  const status = error instanceof SpeechContractError ? error.status : 0;
  console.warn(`[server] ${operation} failed: status=${status}`);
}

function activeProfileMessage(
  active: ActiveInterruptProfile,
  profiles: SpeechPhraseProfile[] | null,
  available: boolean,
): string {
  if (!available) {
    return "Active profile status unavailable: the app database could not be read.";
  }
  if (active.raw === null) {
    return "No active interrupt profile is selected. New sessions omit interrupt.";
  }
  if (active.id === null) {
    return "The stored active interrupt profile ID is invalid. New sessions omit interrupt; select a profile below or None.";
  }
  if (profiles === null) {
    return `Active interrupt profile "${active.id}" is selected, but its status is unknown because the profile list could not be read.`;
  }
  const profile = profiles.find((item) => item.id === active.id);
  if (!profile) {
    return `Active interrupt profile "${active.id}" is missing. New sessions omit interrupt; dictation, TTS, and requested phrase detection continue. Select another profile or None.`;
  }
  if (!profile.enabled) {
    return `Active interrupt profile "${active.id}" is disabled. New sessions omit interrupt; dictation, TTS, and requested phrase detection continue. Select another profile or None.`;
  }
  return `Active interrupt profile "${active.id}" is enabled. New sessions use it for interrupt only.`;
}

export default async function AdminSpeechPage() {
  if (!isSpeechManagementConfigured()) {
    return (
      <>
        <Header
          title="Speech"
          description="Live speech settings, interrupt selection, and phrase profiles."
        />
        <p style={{ color: "var(--color-muted)" }}>
          Speech management is not configured. Set <code>SPEECH_SERVICE_URL</code> and{" "}
          <code>SPEECH_API_TOKEN</code> on the app service.
        </p>
      </>
    );
  }

  let active: ActiveInterruptProfile = { raw: null, id: null };
  let activeAvailable = true;
  try {
    active = getActiveInterruptProfile();
  } catch {
    activeAvailable = false;
    console.warn("[server] speech active profile read failed");
  }

  const [settingsResult, profilesResult] = await Promise.allSettled([
    getSpeechSettings(),
    listSpeechPhraseProfiles(),
  ]);

  let settings: SpeechSettings | null = null;
  if (settingsResult.status === "fulfilled") settings = settingsResult.value;
  else logReadFailure("speech settings read", settingsResult.reason);

  let profiles: SpeechPhraseProfile[] | null = null;
  if (profilesResult.status === "fulfilled") profiles = profilesResult.value;
  else logReadFailure("speech phrase profile list", profilesResult.reason);

  return (
    <>
      <Header
        title="Speech"
        description="Live speech settings, interrupt selection, and phrase profiles."
      />
      <div style={{ maxWidth: "900px" }}>
        <p style={{ color: "var(--color-muted)", fontSize: "0.8rem" }}>
          Management calls run on the server. The browser never receives the management token or
          raw management responses.
        </p>

        <section style={{ marginTop: "1.5rem" }}>
          <h2 style={{ fontSize: "1rem", marginBottom: "0.35rem" }}>Active profile</h2>
          <p style={{ color: "var(--color-muted)", fontSize: "0.8rem", marginBottom: "0.5rem" }}>
            This selector applies to interrupt only. Phrase-detection profiles are requested by each
            feature/page through the capability endpoint and are not globally selected.
          </p>
          <p
            style={{
              padding: "0.6rem 0.75rem",
              border: "1px solid var(--color-border)",
              borderRadius: "var(--radius)",
              fontSize: "0.85rem",
            }}
          >
            {activeProfileMessage(active, profiles, activeAvailable)}
          </p>
          {activeAvailable && profiles !== null ? (
            <div style={{ marginTop: "0.75rem" }}>
              <ActiveProfileForm active={active} profiles={profiles} />
            </div>
          ) : (
            <p style={{ color: "var(--color-muted)", fontSize: "0.85rem" }}>
              {activeAvailable
                ? "Active profile selection is unavailable because the profile list could not be read."
                : "Active profile selection is unavailable because the app database could not be read."}
            </p>
          )}
        </section>

        <section style={{ marginTop: "1.5rem" }}>
          <h2 style={{ fontSize: "1rem", marginBottom: "0.35rem" }}>Settings</h2>
          {settings ? (
            <SpeechSettingsForm
              settings={settings}
            />
          ) : (
            <p style={{ color: "var(--color-muted)", fontSize: "0.85rem" }}>
              Settings are unavailable. Check that the speech service is healthy and the management
              token is valid.
            </p>
          )}
        </section>

        <section style={{ marginTop: "1.5rem" }}>
          <h2 style={{ fontSize: "1rem", marginBottom: "0.35rem" }}>Phrase profiles</h2>
          <p style={{ color: "var(--color-muted)", fontSize: "0.8rem", marginBottom: "0.75rem" }}>
            Each row is one phrase. Multi-word phrases match as a consecutive whole-word sequence.
            Detection is OR; the first configured match wins, so put longer or more specific phrases
            first. The service owns the phrase grammar and normalizes hyphens to spaces. Disabled
            profiles may be saved as drafts; enabling validates on the next write. Phrase edits apply
            to new sessions; existing sessions keep their pinned profile snapshots. Saves are
            last-write-wins; reload before saving if another admin may have changed the same profile.
          </p>
          {profiles === null ? (
            <p style={{ color: "var(--color-muted)", fontSize: "0.85rem" }}>
              Phrase profiles are unavailable. Check that the speech service is healthy.
            </p>
          ) : profiles.length === 0 ? (
            <p style={{ color: "var(--color-muted)", fontSize: "0.85rem" }}>
              No phrase profiles exist yet.
            </p>
          ) : (
            profiles.map((profile) => (
              <PhraseProfileEditor
                key={`${profile.id}:${profile.label}:${profile.enabled}:${profile.phrases.join("\u0000")}`}
                profile={profile}
                activeId={activeAvailable ? active.id : null}
              />
            ))
          )}

          <h3 style={{ fontSize: "0.9rem", marginTop: "1rem", marginBottom: "0.35rem" }}>
            New profile
          </h3>
          <PhraseProfileEditor />
        </section>

        <p style={{ color: "var(--color-muted)", fontSize: "0.8rem", marginTop: "1.5rem" }}>
          Settings and profile writes are last-write-wins. A write that times out may still have been
          applied; refresh before retrying.
        </p>
      </div>
    </>
  );
}
