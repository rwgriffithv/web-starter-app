export const SPEECH_CLIENT_SRC = "/speech/client/v1/speech-client.js";

const SCRIPT_ATTRIBUTE = "data-speech-client";
const SCRIPT_LOAD_TIMEOUT_MS = 10_000;
let pendingLoad: Promise<void> | null = null;

function hasSpeechClient(): boolean {
  return typeof window !== "undefined" && Boolean(window.SpeechClient);
}

/**
 * Idempotently load the service-owned speech browser client. An existing
 * global is reused, an in-flight load is shared, and a failed script element is
 * removed so a retry issues a fresh request.
 */
export function loadSpeechClientScript(): Promise<void> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(new Error("speech_client_unavailable"));
  }
  if (hasSpeechClient()) return Promise.resolve();
  if (pendingLoad) return pendingLoad;

  const existing = document.querySelector<HTMLScriptElement>(`script[${SCRIPT_ATTRIBUTE}]`);
  if (existing) existing.remove();

  let resolvePromise: () => void = () => undefined;
  let rejectPromise: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  pendingLoad = promise;

  const script = document.createElement("script");
  script.src = SPEECH_CLIENT_SRC;
  script.async = true;
  script.setAttribute(SCRIPT_ATTRIBUTE, "true");

  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const cleanup = (): void => {
    script.removeEventListener("load", onLoad);
    script.removeEventListener("error", onError);
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
  };
  const fail = (code: string): void => {
    cleanup();
    script.remove();
    if (pendingLoad === promise) pendingLoad = null;
    rejectPromise(new Error(code));
  };
  const onLoad = (): void => {
    cleanup();
    if (!hasSpeechClient()) {
      script.remove();
      if (pendingLoad === promise) pendingLoad = null;
      rejectPromise(new Error("speech_client_missing_global"));
      return;
    }
    if (pendingLoad === promise) pendingLoad = null;
    resolvePromise();
  };
  const onError = (): void => {
    fail("speech_client_load_failed");
  };

  timeoutId = setTimeout(() => fail("speech_client_load_timeout"), SCRIPT_LOAD_TIMEOUT_MS);
  script.addEventListener("load", onLoad);
  script.addEventListener("error", onError);
  document.head.appendChild(script);
  return promise;
}

/** Reset module state; intended for isolated unit tests. */
export function resetSpeechScriptLoader(): void {
  pendingLoad = null;
  if (typeof document === "undefined") return;
  for (const script of document.querySelectorAll<HTMLScriptElement>(
    `script[${SCRIPT_ATTRIBUTE}]`,
  )) {
    script.remove();
  }
}
