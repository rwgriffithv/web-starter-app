import { NextResponse } from "next/server";
import { AuthServiceError, mintCapability } from "@/lib/auth-client";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { isRecord } from "@/lib/guards";
import { logOriginRejection } from "@/lib/observability";
import { isCrossOriginRequest } from "@/lib/same-origin";
import {
  isSpeechConfigured,
  isSpeechProfileId,
  SpeechContractError,
  SPEECH_PURPOSE_INTERRUPT,
  SPEECH_PURPOSE_PHRASES,
  SPEECH_PURPOSE_STT,
  SPEECH_PURPOSE_TTS,
  verifySpeechPhraseProfile,
} from "@/lib/speech-contract";
import { getActiveInterruptProfile } from "@/lib/speech-active-profile";

const CAPABILITY_TTL_SECONDS = 600;
const MINT_TIMEOUT_MS = 8_000;
const PROFILE_TIMEOUT_MS = 2_000;
const MAX_REQUEST_BYTES = 1024;
const STT_CLAIMS = { max_session_seconds: CAPABILITY_TTL_SECONDS };
const TTS_CLAIMS = { max_chars: 1000, max_requests: 100 };
const NO_STORE = { "Cache-Control": "no-store" };

type Capability = Awaited<ReturnType<typeof mintCapability>>;
type OptionalPurpose = "interrupt" | "phrases";

interface OptionalCapability {
  capability: Capability;
  phraseProfile: string;
}

type BodyResult =
  | { ok: true; phrasesProfile: string | null }
  | { ok: false };

function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

function errorStatus(error: unknown): number {
  if (error instanceof AuthServiceError) return error.status;
  if (error instanceof SpeechContractError) return error.status;
  return 0;
}

/** Log only the operation and status; never the raw service body or token. */
function logProfileFailure(purpose: OptionalPurpose, error: unknown): void {
  console.warn(`[server] speech ${purpose} profile verification failed: status=${errorStatus(error)}`);
}

function logMintSkipped(purpose: OptionalPurpose, error: unknown): void {
  console.warn(`[server] ${purpose} capability skipped: status=${errorStatus(error)}`);
}

function requiredMintFailureStatus(errors: readonly unknown[]): number {
  const statuses = errors.map(errorStatus);
  if (statuses.some((status) => status === 401)) return 401;
  if (statuses.some((status) => status === 429)) return 429;
  if (statuses.some((status) => status === 0 || status >= 500)) return 503;
  return 502;
}

function isJsonMediaType(value: string | null): boolean {
  if (value === null) return false;
  const separator = value.indexOf(";");
  const mediaType = (separator === -1 ? value : value.slice(0, separator)).trim().toLowerCase();
  return mediaType === "application/json";
}

async function readLimitedBody(request: Request, maxBytes: number): Promise<Uint8Array | null> {
  try {
    const body = request.body;
    if (body === null || typeof body.getReader !== "function") {
      const buffer = new Uint8Array(await request.arrayBuffer());
      return buffer.byteLength > maxBytes ? null : buffer;
    }
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      if (total + value.byteLength > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // The body is already being rejected as too large.
        }
        return null;
      }
      chunks.push(value);
      total += value.byteLength;
    }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  } catch {
    return null;
  }
}

function skipWhitespace(text: string, index: number): number {
  let cursor = index;
  while (cursor < text.length) {
    const code = text.charCodeAt(cursor);
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      cursor += 1;
      continue;
    }
    break;
  }
  return cursor;
}

function scanJsonString(text: string, start: number): number {
  let cursor = start + 1;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === "\"") return cursor + 1;
    cursor += 1;
  }
  return text.length;
}

function skipJsonValue(text: string, start: number): number {
  let cursor = skipWhitespace(text, start);
  const first = text[cursor];
  if (first === "\"") return scanJsonString(text, cursor);
  if (first === "{" || first === "[") {
    const stack: string[] = [first];
    cursor += 1;
    while (cursor < text.length && stack.length > 0) {
      const char = text[cursor];
      if (char === "\"") {
        cursor = scanJsonString(text, cursor);
        continue;
      }
      if (char === "{" || char === "[") {
        stack.push(char);
        cursor += 1;
        continue;
      }
      if (char === "}" || char === "]") {
        stack.pop();
        cursor += 1;
        continue;
      }
      cursor += 1;
    }
    return cursor;
  }
  while (cursor < text.length) {
    const char = text[cursor];
    if (
      char === "," ||
      char === "}" ||
      char === "]" ||
      char === " " ||
      char === "\t" ||
      char === "\n" ||
      char === "\r"
    ) {
      break;
    }
    cursor += 1;
  }
  return cursor;
}

/** JSON.parse silently keeps the last duplicate key, so check the raw object. */
function hasDuplicateTopLevelKeys(text: string): boolean {
  let cursor = skipWhitespace(text, 0);
  if (text[cursor] !== "{") return false;
  cursor = skipWhitespace(text, cursor + 1);
  if (text[cursor] === "}") return false;
  const seen = new Set<string>();
  for (;;) {
    if (text[cursor] !== "\"") return false;
    const keyEnd = scanJsonString(text, cursor);
    let key: unknown;
    try {
      key = JSON.parse(text.slice(cursor, keyEnd));
    } catch {
      return false;
    }
    if (typeof key !== "string") return false;
    if (seen.has(key)) return true;
    seen.add(key);
    cursor = skipWhitespace(text, keyEnd);
    if (text[cursor] !== ":") return false;
    cursor = skipWhitespace(text, cursor + 1);
    cursor = skipJsonValue(text, cursor);
    cursor = skipWhitespace(text, cursor);
    if (text[cursor] === ",") {
      cursor = skipWhitespace(text, cursor + 1);
      continue;
    }
    return false;
  }
}

async function parseCapabilityBody(request: Request): Promise<BodyResult> {
  const bytes = await readLimitedBody(request, MAX_REQUEST_BYTES);
  if (bytes === null) return { ok: false };
  if (bytes.byteLength === 0) return { ok: true, phrasesProfile: null };
  if (!isJsonMediaType(request.headers.get("content-type"))) return { ok: false };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!isRecord(parsed) || hasDuplicateTopLevelKeys(text)) return { ok: false };
  const keys = Object.keys(parsed);
  if (keys.length === 0) return { ok: true, phrasesProfile: null };
  if (keys.length !== 1 || keys[0] !== "phrasesProfile") return { ok: false };
  const profile = parsed.phrasesProfile;
  if (typeof profile !== "string" || !isSpeechProfileId(profile)) return { ok: false };
  return { ok: true, phrasesProfile: profile };
}

function sttPayload(capability: Capability) {
  return {
    token: capability.token,
    expiresAt: capability.expiresAt,
    maxSessionSeconds: CAPABILITY_TTL_SECONDS,
  };
}

function ttsPayload(capability: Capability) {
  return {
    token: capability.token,
    expiresAt: capability.expiresAt,
    maxChars: TTS_CLAIMS.max_chars,
    maxRequests: TTS_CLAIMS.max_requests,
  };
}

function optionalPayload(result: OptionalCapability) {
  return {
    token: result.capability.token,
    expiresAt: result.capability.expiresAt,
    phraseProfile: result.phraseProfile,
    maxSessionSeconds: CAPABILITY_TTL_SECONDS,
  };
}

async function verifyAndMintOptional(
  sessionToken: string,
  purpose: string,
  phraseProfile: string,
  label: OptionalPurpose,
): Promise<OptionalCapability | null> {
  try {
    await verifySpeechPhraseProfile(phraseProfile, PROFILE_TIMEOUT_MS);
  } catch (error) {
    logProfileFailure(label, error);
    return null;
  }
  try {
    const capability = await mintCapability(
      sessionToken,
      purpose,
      { phrase_profile: phraseProfile, max_session_seconds: CAPABILITY_TTL_SECONDS },
      CAPABILITY_TTL_SECONDS,
      { timeoutMs: MINT_TIMEOUT_MS },
    );
    return { capability, phraseProfile };
  } catch (error) {
    logMintSkipped(label, error);
    return null;
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const sessionToken = await getSessionToken();
  if (!sessionToken) {
    return json({ error: "unauthorized" }, 401);
  }
  // Validate the session before any configuration or request-body branch. A
  // stale cookie must not turn an unconfigured deployment into a 200.
  if (!(await getCurrentUser())) {
    return json({ error: "unauthorized" }, 401);
  }
  if (isCrossOriginRequest(request)) {
    logOriginRejection("speech capability", request);
    return json({ error: "cross_origin_request" }, 403);
  }
  const body = await parseCapabilityBody(request);
  if (!body.ok) {
    return json({ error: "invalid_request" }, 400);
  }
  if (!isSpeechConfigured()) {
    return json({ modes: [] });
  }

  let activeProfile: ReturnType<typeof getActiveInterruptProfile> = { raw: null, id: null };
  try {
    activeProfile = getActiveInterruptProfile();
  } catch {
    console.warn("[server] speech active profile read failed");
  }

  const sttPromise = mintCapability(sessionToken, SPEECH_PURPOSE_STT, STT_CLAIMS, CAPABILITY_TTL_SECONDS, {
    timeoutMs: MINT_TIMEOUT_MS,
  });
  const ttsPromise = mintCapability(sessionToken, SPEECH_PURPOSE_TTS, TTS_CLAIMS, CAPABILITY_TTL_SECONDS, {
    timeoutMs: MINT_TIMEOUT_MS,
  });
  const interruptPromise: Promise<OptionalCapability | null> =
    activeProfile.id === null
      ? Promise.resolve(null)
      : verifyAndMintOptional(
          sessionToken,
          SPEECH_PURPOSE_INTERRUPT,
          activeProfile.id,
          "interrupt",
        );
  const phrasesPromise: Promise<OptionalCapability | null> =
    body.phrasesProfile === null
      ? Promise.resolve(null)
      : verifyAndMintOptional(
          sessionToken,
          SPEECH_PURPOSE_PHRASES,
          body.phrasesProfile,
          "phrases",
        );

  const [sttResult, ttsResult, interruptResult, phrasesResult] = await Promise.allSettled([
    sttPromise,
    ttsPromise,
    interruptPromise,
    phrasesPromise,
  ] as const);

  if (sttResult.status !== "fulfilled" || ttsResult.status !== "fulfilled") {
    const failures = [sttResult, ttsResult]
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => result.reason);
    return json({ error: "speech_capability_failed" }, requiredMintFailureStatus(failures));
  }

  const interrupt = interruptResult.status === "fulfilled" ? interruptResult.value : null;
  const phrases = phrasesResult.status === "fulfilled" ? phrasesResult.value : null;
  const modes = ["stt"];
  if (interrupt !== null) modes.push("interrupt");
  if (phrases !== null) modes.push("phrases");
  return json({
    stt: sttPayload(sttResult.value),
    ...(interrupt === null ? {} : { interrupt: optionalPayload(interrupt) }),
    ...(phrases === null ? {} : { phrases: optionalPayload(phrases) }),
    tts: ttsPayload(ttsResult.value),
    modes,
  });
}
