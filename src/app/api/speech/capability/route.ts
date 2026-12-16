import { NextResponse } from "next/server";
import { AuthServiceError, mintCapability } from "@/lib/auth-client";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { logOriginRejection } from "@/lib/observability";
import { isCrossOriginRequest } from "@/lib/same-origin";
import {
  isSpeechConfigured,
  SpeechContractError,
  SPEECH_PURPOSE_INTERRUPT,
  SPEECH_PURPOSE_STT,
  SPEECH_PURPOSE_TTS,
  verifySpeechPhraseProfile,
} from "@/lib/speech-contract";
import { getActiveInterruptProfile } from "@/lib/speech-active-profile";

const CAPABILITY_TTL_SECONDS = 600;
const MINT_TIMEOUT_MS = 8_000;
const PROFILE_TIMEOUT_MS = 2_000;
const STT_CLAIMS = { max_session_seconds: CAPABILITY_TTL_SECONDS };
const TTS_CLAIMS = { max_chars: 1000, max_requests: 100 };
const NO_STORE = { "Cache-Control": "no-store" };

type Capability = Awaited<ReturnType<typeof mintCapability>>;

function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

function errorStatus(error: unknown): number {
  if (error instanceof AuthServiceError) return error.status;
  if (error instanceof SpeechContractError) return error.status;
  return 0;
}

/** Log only the operation and status; never the raw service body or token. */
function logProfileFailure(error: unknown): void {
  console.warn(`[server] speech profile verification failed: status=${errorStatus(error)}`);
}

function requiredMintFailureStatus(errors: readonly unknown[]): number {
  const statuses = errors.map(errorStatus);
  if (statuses.some((status) => status === 401)) return 401;
  if (statuses.some((status) => status === 429)) return 429;
  if (statuses.some((status) => status === 0 || status >= 500)) return 503;
  return 502;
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

export async function POST(request: Request): Promise<NextResponse> {
  const sessionToken = await getSessionToken();
  if (!sessionToken) {
    return json({ error: "unauthorized" }, 401);
  }
  // Validate the session before any configuration branch. A stale cookie must
  // not turn an unconfigured deployment into a 200.
  if (!(await getCurrentUser())) {
    return json({ error: "unauthorized" }, 401);
  }
  if (isCrossOriginRequest(request)) {
    logOriginRejection("speech capability", request);
    return json({ error: "cross_origin_request" }, 403);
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
  const profileCheck: Promise<unknown> =
    activeProfile.id === null
      ? Promise.resolve(null)
      : verifySpeechPhraseProfile(activeProfile.id, PROFILE_TIMEOUT_MS);

  const [sttResult, ttsResult, profileResult] = await Promise.allSettled([
    mintCapability(sessionToken, SPEECH_PURPOSE_STT, STT_CLAIMS, CAPABILITY_TTL_SECONDS, {
      timeoutMs: MINT_TIMEOUT_MS,
    }),
    mintCapability(sessionToken, SPEECH_PURPOSE_TTS, TTS_CLAIMS, CAPABILITY_TTL_SECONDS, {
      timeoutMs: MINT_TIMEOUT_MS,
    }),
    profileCheck,
  ]);

  if (sttResult.status === "rejected" || ttsResult.status === "rejected") {
    const failures = [sttResult, ttsResult]
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => result.reason);
    return json({ error: "speech_capability_failed" }, requiredMintFailureStatus(failures));
  }

  const stt = sttPayload(sttResult.value);
  const tts = ttsPayload(ttsResult.value);
  const modes = ["stt"];

  let interrupt: Capability | null = null;
  if (profileResult.status === "fulfilled" && activeProfile.id !== null) {
    try {
      interrupt = await mintCapability(
        sessionToken,
        SPEECH_PURPOSE_INTERRUPT,
        { phrase_profile: activeProfile.id, max_session_seconds: CAPABILITY_TTL_SECONDS },
        CAPABILITY_TTL_SECONDS,
        { timeoutMs: MINT_TIMEOUT_MS },
      );
      modes.push("interrupt");
    } catch (error) {
      console.warn(`[server] interrupt capability skipped: status=${errorStatus(error)}`);
    }
  } else if (profileResult.status === "rejected") {
    logProfileFailure(profileResult.reason);
  }

  return json({
    stt,
    ...(interrupt === null
      ? {}
      : {
          interrupt: {
            token: interrupt.token,
            expiresAt: interrupt.expiresAt,
            phraseProfile: activeProfile.id,
            maxSessionSeconds: CAPABILITY_TTL_SECONDS,
          },
        }),
    tts,
    modes,
  });
}
