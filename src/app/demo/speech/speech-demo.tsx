"use client";

import { useEffect, useRef, useState } from "react";
import Script from "next/script";
import {
  appendDictation,
  DEMO_DICTATION_MAX_CHARS,
  normalizeTtsText,
} from "@/lib/speech-format";
import type {
  SpeechController,
  SpeechControllerStatus,
  SpeechNotice,
  SpeechPhraseEvent,
} from "@/types/speech-client";

export interface SpeechPhraseProfileOption {
  id: string;
  label: string;
}

interface SpeechDemoProps {
  activeProfile: string | null;
  /** The stored selection before validation, to distinguish absent from invalid. */
  activeProfileRaw: string | null;
  /** Server-side enabled profiles exposed to the browser as IDs and labels only. */
  phraseProfiles: SpeechPhraseProfileOption[];
  isDevelopment: boolean;
}

const NOTICE_LIMIT = 5;
const TTS_MAX_CHARS = 1000;

function speechErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

function isExpectedSpeakAbort(error: unknown): boolean {
  const code = speechErrorCode(error);
  return code === "aborted" || code === "interrupted";
}

function speakErrorMessage(error: unknown): string {
  switch (speechErrorCode(error)) {
    case "invalid_text":
      return "Text to speech rejected the text. Remove unsupported characters.";
    case "too_large":
      return "Text is too long for the deployment's TTS limit.";
    case "tts_busy":
      return "Text to speech is busy. Try again.";
    case "tts_request_limit":
      return "Text to speech rate limit reached. Try again shortly.";
    default:
      return "Text to speech failed.";
  }
}

export function SpeechDemo({
  activeProfile,
  activeProfileRaw,
  phraseProfiles,
  isDevelopment,
}: SpeechDemoProps) {
  const [scriptReady, setScriptReady] = useState(false);
  const [scriptError, setScriptError] = useState(false);
  const [status, setStatus] = useState<SpeechControllerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [partial, setPartial] = useState("");
  const [dictation, setDictationState] = useState("");
  const [dictationNotice, setDictationNotice] = useState<string | null>(null);
  const [ttsText, setTtsText] = useState("");
  const [speakError, setSpeakError] = useState<string | null>(null);
  const [notices, setNotices] = useState<SpeechNotice[]>([]);
  const [phrase, setPhrase] = useState<string | null>(null);
  const [phrasesProfile, setPhrasesProfile] = useState<string | null>(null);
  const [phrasesPhrase, setPhrasesPhrase] = useState<string | null>(null);
  const controllerRef = useRef<SpeechController | null>(null);
  const dictationRef = useRef("");

  function updateDictation(value: string) {
    dictationRef.current = value;
    setDictationState(value);
  }

  function addNotice(notice: SpeechNotice) {
    setNotices((previous) => [...previous, notice].slice(-NOTICE_LIMIT));
  }

  function appendFinal(text: string) {
    const result = appendDictation(dictationRef.current, text, DEMO_DICTATION_MAX_CHARS);
    if (result.overflow) {
      setDictationNotice("Dictation limit reached; this segment was not appended.");
    } else if (!result.appended) {
      setDictationNotice("No dictation text to append.");
    } else {
      setDictationNotice(null);
      updateDictation(result.text);
    }
    setStatus(controllerRef.current?.status() ?? null);
  }

  function handlePhrase(event: SpeechPhraseEvent) {
    setPhrase(`Heard "${event.phrase}" (${event.profile}).`);
    setStatus(controllerRef.current?.status() ?? null);
  }

  function handlePhrasesPhrase(event: SpeechPhraseEvent) {
    setPhrasesPhrase(`Matched "${event.phrase}" (${event.profile}).`);
    setStatus(controllerRef.current?.status() ?? null);
  }

  function changePhrasesProfile(value: string) {
    const next = value === "" ? null : value;
    if (next === phrasesProfile) return;
    const controller = controllerRef.current;
    if (controller) {
      controller.stop();
      setStatus(controller.status());
      controllerRef.current = null;
    }
    setPhrasesProfile(next);
    setPhrasesPhrase(null);
    setPartial("");
    setStartError(null);
  }

  function createController(): SpeechController | null {
    const api = window.SpeechClient;
    if (!api) return null;
    const controller = api.createSpeechController({
      capabilityUrl: "/api/speech/capability",
      onNotice: addNotice,
      stt: {
        enabled: true,
        onPartial: setPartial,
        onFinal: appendFinal,
      },
      ...(phrasesProfile === null
        ? {}
        : {
            phrases: {
              enabled: true,
              profile: phrasesProfile,
              onPhrase: handlePhrasesPhrase,
            },
          }),
      interrupt: {
        enabled: activeProfile !== null,
        duringTts: true,
        onPhrase: handlePhrase,
      },
      tts: {
        enabled: true,
        interrupt: true,
        onError: () => setSpeakError("Text to speech failed."),
      },
    });
    controllerRef.current = controller;
    return controller;
  }

  useEffect(() => {
    // Defensive fallback when the script was already present before this
    // component mounted. Next/Script's onReady is the primary path; defer the
    // state update so the effect only schedules work after hydration.
    if (!window.SpeechClient) return;
    const timer = window.setTimeout(() => {
      setScriptReady(true);
      setScriptError(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    function onVisibilityChange() {
      if (!document.hidden || !controllerRef.current) return;
      controllerRef.current.stop();
      setStatus(controllerRef.current.status());
      setPartial("");
      setStartError("Stopped while hidden.");
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      controllerRef.current?.stop();
      controllerRef.current = null;
    };
  }, []);

  async function start() {
    setBusy(true);
    setStartError(null);
    setSpeakError(null);
    setPhrase(null);
    setPhrasesPhrase(null);
    setDictationNotice(null);
    let controller = controllerRef.current;
    try {
      if (!controller) {
        controller = createController();
        if (!controller) {
          setScriptError(true);
          return;
        }
      }
      const next = await controller.start();
      setStatus(next);
      if (!next.started || !next.speech) {
        controller.stop();
        setStatus(controller.status());
        setStartError("No speech features are available.");
      }
    } catch {
      controller?.stop();
      setStatus(controller?.status() ?? null);
      setStartError(
        "Speech could not start. Check microphone permission and the deployment configuration.",
      );
    } finally {
      setBusy(false);
    }
  }

  function stop() {
    const controller = controllerRef.current;
    if (!controller) return;
    controller.stop();
    setStatus(controller.status());
    setPartial("");
  }

  async function speak() {
    const controller = controllerRef.current;
    if (!controller || !status?.started || !status.tts) return;
    const text = normalizeTtsText(ttsText);
    if (text.length === 0) {
      setSpeakError("Text to speech needs some speakable text.");
      return;
    }
    setSpeakError(null);
    // The shared client has no status event; poll while synthesis/playback is
    // active so the speaking badge and stop control reflect the real state.
    const poll = window.setInterval(() => {
      const current = controllerRef.current;
      if (current) setStatus(current.status());
    }, 200);
    try {
      await controller.speak(text);
    } catch (error) {
      if (!isExpectedSpeakAbort(error)) setSpeakError(speakErrorMessage(error));
    } finally {
      window.clearInterval(poll);
      setStatus(controllerRef.current?.status() ?? null);
    }
  }

  function stopSpeaking() {
    const controller = controllerRef.current;
    if (!controller) return;
    controller.stopSpeaking();
    setStatus(controller.status());
  }

  const canSpeak = Boolean(status?.started && status.tts);
  const interruptUnavailable = Boolean(activeProfile !== null && status?.started && !status.interrupt);
  const phrasesUnavailable = Boolean(
    phrasesProfile !== null && status?.started && !status.phrases,
  );

  return (
    <div style={{ display: "grid", gap: "1.25rem", maxWidth: "780px" }}>
      <Script
        src="/speech/client/v1/speech-client.js"
        strategy="afterInteractive"
        onReady={() => {
          setScriptReady(true);
          setScriptError(false);
        }}
        onError={() => {
          setScriptReady(false);
          setScriptError(true);
        }}
      />

      <section>
        <h2 style={{ fontSize: "1rem", marginBottom: "0.35rem" }}>Speech session</h2>
        <div
          style={{
            display: "flex",
            gap: "0.75rem",
            alignItems: "flex-end",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "grid", gap: "0.25rem", flex: "0 1 240px", minWidth: 0 }}>
            <label htmlFor="phrases-profile" style={{ fontSize: "0.85rem" }}>
              Phrase profile
            </label>
            <select
              id="phrases-profile"
              value={phrasesProfile ?? ""}
              onChange={(event) => changePhrasesProfile(event.target.value)}
              disabled={busy || phraseProfiles.length === 0}
              style={{ padding: "0.4rem 0.5rem", width: "100%" }}
            >
              <option value="">None (disable phrase detection)</option>
              {phraseProfiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.label} ({profile.id})
                </option>
              ))}
            </select>
          </div>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void start()}
              disabled={busy || !scriptReady || Boolean(status?.started)}
            >
              {busy ? "Starting..." : status?.started ? "Speech started" : "Start speech"}
            </button>
            <button
              type="button"
              className="btn btn-outline"
              onClick={stop}
              disabled={!status?.started}
            >
              Stop
            </button>
          </div>
        </div>
        {phraseProfiles.length === 0 ? (
          <p style={{ color: "var(--color-muted)", fontSize: "0.85rem", marginTop: "0.5rem" }}>
            No enabled phrase profiles are available. Phrase detection is disabled for speech
            sessions.
          </p>
        ) : phrasesProfile === null ? (
          <p style={{ color: "var(--color-muted)", fontSize: "0.85rem", marginTop: "0.5rem" }}>
            No profile selected. Phrase detection is disabled for the next speech session.
          </p>
        ) : (
          <p style={{ color: "var(--color-muted)", fontSize: "0.85rem", marginTop: "0.5rem" }}>
            Finalized speech is matched against the selected profile without changing the transcript
            text. This selection applies when you start a speech session; changing it stops and
            recreates the speech controller.
          </p>
        )}
        {phrasesUnavailable && (
          <p role="status" style={{ color: "#c0392b", fontSize: "0.85rem" }}>
            Phrase matching unavailable: the selected profile is missing, disabled, or could not be
            verified. Dictation and TTS remain available.
          </p>
        )}
        {phrasesPhrase && (
          <p aria-live="polite" style={{ fontSize: "0.85rem" }}>
            {phrasesPhrase}
          </p>
        )}
      </section>

      {!scriptReady && !scriptError && (
        <p style={{ color: "var(--color-muted)", fontSize: "0.85rem" }}>Loading the speech client...</p>
      )}
      {scriptError && (
        <p role="status" style={{ color: "#c0392b", fontSize: "0.85rem" }}>
          The speech client could not be loaded. This usually means the deployment does not route
          <code> /speech/client/v1/</code> to the speech service.
        </p>
      )}
      {startError && (
        <p role="status" style={{ color: "#c0392b", fontSize: "0.85rem" }}>
          {startError}
        </p>
      )}

      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
        {[
          ["Started", status?.started],
          ["STT", status?.stt],
          ["Phrases", status?.phrases],
          ["Interrupt", status?.interrupt],
          ["TTS", status?.tts],
          ["AEC", status?.aec],
          ["Speaking", status?.speaking],
        ].map(([label, active]) => (
          <span
            key={String(label)}
            className="btn btn-outline"
            style={{
              fontSize: "0.75rem",
              padding: "0.2rem 0.5rem",
              opacity: active ? 1 : 0.45,
              textDecoration: "none",
            }}
          >
            {label}: {active ? "on" : "off"}
          </span>
        ))}
      </div>

      <section>
        <h2 style={{ fontSize: "1rem", marginBottom: "0.35rem" }}>Dictation</h2>
        <p style={{ color: "var(--color-muted)", fontSize: "0.8rem", marginBottom: "0.5rem" }}>
          Partial text is shown raw. Finalized text is cleaned, sentence-cased, and appended below.
          Trailing commands such as comma, period, enter, and new line are converted.
        </p>
        <div
          aria-live="polite"
          style={{
            minHeight: "1.5rem",
            padding: "0.4rem 0.6rem",
            border: "1px dashed var(--color-border)",
            borderRadius: "var(--radius)",
            fontSize: "0.85rem",
            color: "var(--color-muted)",
          }}
        >
          {partial || "Speak to see partial text."}
        </div>
        <label htmlFor="dictation" style={{ display: "block", marginTop: "0.75rem", fontSize: "0.85rem" }}>
          Formatted text
        </label>
        <textarea
          id="dictation"
          value={dictation}
          onChange={(event) => updateDictation(event.target.value)}
          maxLength={DEMO_DICTATION_MAX_CHARS}
          rows={5}
          style={{ width: "100%", boxSizing: "border-box", padding: "0.5rem" }}
        />
        <p style={{ color: "var(--color-muted)", fontSize: "0.75rem" }}>
          {dictationNotice ?? `Up to ${DEMO_DICTATION_MAX_CHARS} characters are kept.`}
        </p>
      </section>

      <section>
        <h2 style={{ fontSize: "1rem", marginBottom: "0.35rem" }}>Text to speech</h2>
        <label htmlFor="tts-text" style={{ display: "block", fontSize: "0.85rem" }}>
          Text to speak
        </label>
        <textarea
          id="tts-text"
          value={ttsText}
          onChange={(event) => setTtsText(event.target.value)}
          maxLength={TTS_MAX_CHARS}
          rows={3}
          style={{ width: "100%", boxSizing: "border-box", padding: "0.5rem" }}
        />
        <p style={{ color: "var(--color-muted)", fontSize: "0.75rem" }}>
          Up to {TTS_MAX_CHARS} characters. Line breaks and control characters are collapsed to
          spaces before synthesis. The deployment may enforce a lower limit; rejected requests show
          a specific reason when the service provides one.
        </p>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void speak()}
            disabled={!canSpeak || ttsText.trim().length === 0}
          >
            Speak
          </button>
          <button
            type="button"
            className="btn btn-outline"
            onClick={stopSpeaking}
            disabled={!status?.speaking}
          >
            Stop speaking
          </button>
        </div>
        {speakError && (
          <p role="status" style={{ color: "#c0392b", fontSize: "0.85rem" }}>
            {speakError}
          </p>
        )}
      </section>

      <section>
        <h2 style={{ fontSize: "1rem", marginBottom: "0.35rem" }}>Voice interrupt</h2>
        {activeProfile === null ? (
          <p style={{ color: "var(--color-muted)", fontSize: "0.85rem" }}>
            {activeProfileRaw === null
              ? "Interrupt disabled: no active profile is selected."
              : "Interrupt disabled: the stored active profile ID is invalid."}
          </p>
        ) : (
          <p style={{ color: "var(--color-muted)", fontSize: "0.85rem" }}>
            While text is speaking, say a configured phrase from the active profile.
          </p>
        )}
        {interruptUnavailable && (
          <p style={{ color: "#c0392b", fontSize: "0.85rem" }}>
            Interrupt unavailable: the active profile is missing, disabled, or could not be
            verified. Dictation and TTS remain available.
          </p>
        )}
        {phrase && (
          <p aria-live="polite" style={{ fontSize: "0.85rem" }}>
            {phrase}
          </p>
        )}
      </section>

      {notices.length > 0 && (
        <section aria-live="polite">
          <h2 style={{ fontSize: "1rem", marginBottom: "0.35rem" }}>Notices</h2>
          <ul style={{ margin: 0, paddingLeft: "1.1rem", fontSize: "0.8rem" }}>
            {notices.map((notice, index) => (
              <li key={`${notice.code}-${index}`}>
                <code>{notice.code}</code>
                {notice.feature ? ` (${notice.feature})` : ""}: {notice.message}
              </li>
            ))}
          </ul>
        </section>
      )}

      {isDevelopment && (
        <p style={{ color: "var(--color-muted)", fontSize: "0.8rem" }}>
          Local <code>next dev</code> does not proxy <code>/speech/*</code>. Use the deployed
          Docker/Caddy stack to verify the shared client, microphone, AEC, and audio.
        </p>
      )}
    </div>
  );
}
