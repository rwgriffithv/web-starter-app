#!/usr/bin/env node
// Test-only speech fixture. It serves the v1 management contract, settings,
// and phrase-profile routes plus a scripted recognition WebSocket used by the
// parent E2E suite. It never serves the browser client or synthesis routes.
import crypto from "node:crypto";
import http from "node:http";

const token = process.env.SPEECH_API_TOKEN;
if (!token) {
  console.error("[fake-speech] SPEECH_API_TOKEN is required");
  process.exit(1);
}
const port = Number(process.env.SPEECH_PORT || "3183");
const host = "127.0.0.1";

const definitions = [
  {
    key: "interrupt_confirm_timeout_ms",
    label: "ASR confirmation timeout",
    type: "int",
    default: 500,
    min: 50,
    max: 5000,
    unit: "ms",
  },
  {
    key: "interrupt_confirm_window_ms",
    label: "Post-hit confirmation window",
    type: "int",
    default: 800,
    min: 100,
    max: 5000,
    unit: "ms",
  },
  {
    key: "interrupt_confirm_silence_ms",
    label: "Silence that ends the confirmation window",
    type: "int",
    default: 300,
    min: 50,
    max: 5000,
    unit: "ms",
  },
  {
    key: "interrupt_confirm_budget_per_10s",
    label: "Confirmation decodes per session per 10s",
    type: "int",
    default: 3,
    min: 1,
    max: 60,
  },
  {
    key: "interrupt_ring_buffer_ms",
    label: "Interrupt pre-hit ring buffer",
    type: "int",
    default: 2000,
    min: 500,
    max: 10000,
    unit: "ms",
  },
  {
    key: "asr_partial_interval_ms",
    label: "Minimum partial interval",
    type: "int",
    default: 500,
    min: 100,
    max: 5000,
    unit: "ms",
  },
  {
    key: "max_sessions",
    label: "Maximum recognition sessions",
    type: "int",
    default: 4,
    min: 1,
    max: 64,
  },
  {
    key: "max_sessions_per_subject",
    label: "Maximum recognition sessions per subject",
    type: "int",
    default: 2,
    min: 1,
    max: 32,
  },
  {
    key: "max_session_seconds",
    label: "Maximum recognition session duration",
    type: "int",
    default: 3600,
    min: 60,
    max: 86400,
    unit: "seconds",
  },
  {
    key: "max_frame_bytes",
    label: "Maximum audio frame size",
    type: "int",
    default: 8192,
    min: 1024,
    max: 1048576,
    unit: "bytes",
  },
  {
    key: "max_queued_audio_ms",
    label: "Maximum queued audio",
    type: "int",
    default: 2000,
    min: 100,
    max: 60000,
    unit: "ms",
  },
  {
    key: "idle_timeout_seconds",
    label: "Session idle timeout",
    type: "int",
    default: 120,
    min: 30,
    max: 3600,
    unit: "seconds",
  },
  {
    key: "mode_switches_per_minute",
    label: "Mode switches per session per minute",
    type: "int",
    default: 30,
    min: 1,
    max: 600,
  },
  {
    key: "tts_speed",
    label: "TTS speaking speed",
    type: "float",
    default: 1.0,
    min: 0.5,
    max: 2.0,
  },
  {
    key: "tts_max_chars",
    label: "Maximum TTS characters per request",
    type: "int",
    default: 1000,
    min: 1,
    max: 4000,
  },
  {
    key: "tts_max_requests",
    label: "Live ceiling on TTS requests per capability",
    type: "int",
    default: 100,
    min: 1,
    max: 1000,
  },
  {
    key: "tts_requests_per_minute_per_subject",
    label: "TTS requests per subject per minute",
    type: "int",
    default: 30,
    min: 1,
    max: 600,
  },
  {
    key: "rate_limit_assets_per_ip",
    label: "Client asset requests per IP",
    type: "int",
    default: 240,
    min: 1,
    max: 100000,
    unit: "req/window",
  },
  {
    key: "rate_limit_recognition_per_ip",
    label: "Recognition requests per IP",
    type: "int",
    default: 30,
    min: 1,
    max: 100000,
    unit: "req/window",
  },
  {
    key: "rate_limit_synthesis_per_ip",
    label: "Synthesis requests per IP",
    type: "int",
    default: 60,
    min: 1,
    max: 100000,
    unit: "req/window",
  },
  {
    key: "rate_limit_window_seconds",
    label: "Per-IP rate-limit window",
    type: "int",
    default: 60,
    min: 1,
    max: 3600,
    unit: "seconds",
  },
  {
    key: "rate_limit_max_entries",
    label: "Rate-limit tracked entries per map",
    type: "int",
    default: 10000,
    min: 100,
    max: 1000000,
  },
];
const definitionsByKey = new Map(definitions.map((definition) => [definition.key, definition]));
const settings = Object.fromEntries(
  definitions.map((definition) => [definition.key, definition.default]),
);
const profiles = new Map();

const sttSchema = {
  required: ["max_session_seconds"],
  properties: { max_session_seconds: { type: "integer", minimum: 60, maximum: 3600 } },
};
const phraseProfileSchema = {
  required: ["phrase_profile", "max_session_seconds"],
  properties: {
    phrase_profile: { type: "string", pattern: "^[a-z][a-z0-9_-]{0,31}$" },
    max_session_seconds: { type: "integer", minimum: 60, maximum: 3600 },
  },
};
const ttsSchema = {
  required: ["max_chars", "max_requests"],
  properties: {
    max_chars: { type: "integer", minimum: 1, maximum: 4000 },
    max_requests: { type: "integer", minimum: 1, maximum: 1000 },
  },
};
const contract = {
  version: 1,
  audience: "speech",
  purposes: [
    {
      name: "speech_stt",
      description: "Stream one recognition session for STT.",
      audience: "speech",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: sttSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 120,
    },
    {
      name: "speech_interrupt",
      description: "Stream one ASR interrupt session with one phrase profile.",
      audience: "speech",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: phraseProfileSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 120,
    },
    {
      name: "speech_phrases",
      description: "Stream one recognition session with phrase matches on finalized text.",
      audience: "speech",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: phraseProfileSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 120,
    },
    {
      name: "speech_tts",
      description: "Synthesize bounded text to streaming audio.",
      audience: "speech",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: ttsSchema,
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 120,
    },
  ],
};

function json(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

function error(response, status, code) {
  json(response, status, { error: code });
}

function authorized(request) {
  const header = request.headers.authorization ?? "";
  const expected = `Bearer ${token}`;
  const left = Buffer.from(header);
  const right = Buffer.from(expected);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        reject(new Error("payload too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    request.on("error", reject);
  });
}

function validateSettings(patch) {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
    throw new Error("invalid settings");
  }
  const next = { ...settings };
  for (const [key, value] of Object.entries(patch)) {
    const definition = definitionsByKey.get(key);
    if (!definition || typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error("invalid settings");
    }
    if (definition.type === "int" && !Number.isInteger(value)) {
      throw new Error("invalid settings");
    }
    if (value < definition.min || value > definition.max) {
      throw new Error("invalid settings");
    }
    next[key] = value;
  }
  if (next.max_sessions_per_subject > next.max_sessions) throw new Error("invalid settings");
  if (next.interrupt_confirm_silence_ms > next.interrupt_confirm_window_ms) {
    throw new Error("invalid settings");
  }
  if (next.idle_timeout_seconds > next.max_session_seconds) throw new Error("invalid settings");
  return next;
}

function normalizePhrase(value) {
  return value.trim().replace(/-/g, " ");
}

function validateProfile(id, body) {
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(id)) throw new Error("invalid profile");
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("invalid profile");
  }
  for (const key of Object.keys(body)) {
    if (key !== "label" && key !== "enabled" && key !== "phrases") {
      throw new Error("invalid profile");
    }
  }
  const label = typeof body.label === "string" ? body.label.trim() : "";
  if (label.length < 1 || label.length > 64) throw new Error("invalid profile");
  if (!Array.isArray(body.phrases) || body.phrases.length > 32) {
    throw new Error("invalid profile");
  }
  const enabled = body.enabled === undefined ? true : body.enabled;
  if (typeof enabled !== "boolean") throw new Error("invalid profile");
  const phrases = body.phrases.map((phrase) =>
    typeof phrase === "string" ? normalizePhrase(phrase) : "",
  );
  if (enabled) {
    if (phrases.length < 1) throw new Error("invalid profile");
    if (phrases.some((phrase) => phrase.length < 1 || phrase.length > 64)) {
      throw new Error("invalid profile");
    }
    if (new Set(phrases).size !== phrases.length) throw new Error("invalid profile");
  }
  return { id, label, enabled, phrases };
}

function profileList() {
  return [...profiles.values()].sort((left, right) => left.id.localeCompare(right.id));
}

function profileId(phrase) {
  return phrase
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function bearerProtocols(request) {
  const header = request.headers["sec-websocket-protocol"];
  const values = Array.isArray(header) ? header : [header ?? ""];
  const entries = values
    .flatMap((value) => String(value).split(","))
    .map((entry) => entry.trim())
    .filter(Boolean);
  const tokens = [];
  let hasVersion = false;
  for (const entry of entries) {
    if (entry === "speech.v1") hasVersion = true;
    else if (entry.startsWith("bearer.")) tokens.push(entry.slice("bearer.".length));
  }
  return { hasVersion, tokens };
}

function decodeToken(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (!payload || typeof payload !== "object" || typeof payload.purpose !== "string") return null;
    const claims =
      payload.claims && typeof payload.claims === "object" && !Array.isArray(payload.claims)
        ? payload.claims
        : {};
    return {
      purpose: payload.purpose,
      claims,
      jti: typeof payload.jti === "string" ? payload.jti : token,
      sid: typeof payload.sid === "string" ? payload.sid : "",
      sub: typeof payload.sub === "string" ? payload.sub : "",
    };
  } catch {
    return null;
  }
}

const PROFILES_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
const STREAM_PURPOSES = new Set(["speech_stt", "speech_interrupt", "speech_phrases"]);

function decodeGrants(tokens) {
  if (tokens.length === 0 || tokens.length > 3) return null;
  const grants = new Map();
  const jtis = new Set();
  let identity = null;
  for (const token of tokens) {
    const grant = decodeToken(token);
    if (!grant || !STREAM_PURPOSES.has(grant.purpose) || grants.has(grant.purpose)) return null;
    if (jtis.has(grant.jti)) return null;
    jtis.add(grant.jti);
    if (grant.purpose === "speech_interrupt" || grant.purpose === "speech_phrases") {
      if (
        typeof grant.claims.phrase_profile !== "string" ||
        !PROFILES_PATTERN.test(grant.claims.phrase_profile)
      ) {
        return null;
      }
    }
    const nextIdentity = `${grant.sid}\n${grant.sub}`;
    if (identity === null) identity = nextIdentity;
    else if (identity !== nextIdentity) return null;
    grants.set(grant.purpose, grant);
  }
  return grants;
}

function writeHttpError(socket, status, code) {
  const body = JSON.stringify({ error: code });
  socket.write(
    `HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? "Error"}\r\n` +
      "Content-Type: application/json; charset=utf-8\r\n" +
      "Cache-Control: no-store\r\n" +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      "Connection: close\r\n\r\n" +
      body,
  );
  socket.destroy();
}

function sendFrame(socket, opcode, payload) {
  if (socket.destroyed) return;
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload ?? "");
  let header;
  if (body.length < 126) {
    header = Buffer.from([0x80 | opcode, body.length]);
  } else if (body.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  socket.write(Buffer.concat([header, body]));
}

function sendJson(socket, value) {
  sendFrame(socket, 0x1, JSON.stringify(value));
}

function closeSocket(socket, code = 1000) {
  if (socket.destroyed) return;
  const payload = Buffer.alloc(2);
  payload.writeUInt16BE(code, 0);
  sendFrame(socket, 0x8, payload);
  socket.end();
}

function readyEvent(grants, mode, codec, sampleRate) {
  const modes = ["stt", "interrupt", "phrases"].filter((candidate) => {
    const purpose =
      candidate === "stt"
        ? "speech_stt"
        : candidate === "interrupt"
          ? "speech_interrupt"
          : "speech_phrases";
    return grants.has(purpose);
  });
  let phraseProfile;
  if (mode === "interrupt") phraseProfile = grants.get("speech_interrupt")?.claims.phrase_profile;
  if (mode === "phrases") phraseProfile = grants.get("speech_phrases")?.claims.phrase_profile;
  return {
    type: "ready",
    session: "fake-session",
    mode,
    modes,
    ...(phraseProfile === undefined ? {} : { phraseProfile }),
    codec,
    sampleRate,
  };
}

function validateStart(grants, message) {
  if (!message || message.v !== 1 || message.type !== "start") return { code: "bad_message" };
  if (message.mode !== "stt" && message.mode !== "interrupt" && message.mode !== "phrases") {
    return { code: "bad_message" };
  }
  if (message.codec !== "opus" && message.codec !== "pcm16") {
    return { code: "unsupported_codec" };
  }
  const profile = message.phraseProfile;
  if (
    profile !== undefined &&
    profile !== null &&
    (typeof profile !== "string" || !PROFILES_PATTERN.test(profile))
  ) {
    return { code: "bad_message" };
  }
  const purpose =
    message.mode === "stt"
      ? "speech_stt"
      : message.mode === "interrupt"
        ? "speech_interrupt"
        : "speech_phrases";
  const grant = grants.get(purpose);
  if (!grant) return { code: "mode_not_allowed" };
  if (message.mode === "stt") {
    if (profile !== undefined && profile !== null) return { code: "phrase_profile_not_allowed" };
    return { code: null };
  }
  if (profile === undefined || profile === null) {
    return { code: "phrase_profile_required" };
  }
  if (profile !== grant.claims.phrase_profile) return { code: "profile_mismatch" };
  return { code: null };
}

function scriptRecognition(socket, grants, mode, phraseProfile) {
  const profile = phraseProfile ? profiles.get(phraseProfile) : undefined;
  const phrases = profile?.phrases ?? [];
  const firstPhrase = phrases[0] ?? "";
  if (mode === "phrases") {
    const phrase = firstPhrase;
    const finalText = phrase.length > 0 ? `please ${phrase} now` : "no configured phrase";
    sendJson(socket, {
      type: "partial",
      text: finalText.toUpperCase(),
      audioMs: 20,
    });
    sendJson(socket, { type: "final", text: finalText, audioMs: 40 });
    if (phrase.length > 0) {
      sendJson(socket, {
        type: "phrase",
        profile: phraseProfile,
        id: profileId(phrase),
        phrase,
        audioMs: 40,
      });
    }
    return;
  }
  if (mode === "interrupt") {
    if (firstPhrase.length > 0) {
      sendJson(socket, {
        type: "phrase",
        profile: phraseProfile,
        id: profileId(firstPhrase),
        phrase: firstPhrase,
        audioMs: 40,
      });
    }
    return;
  }
  sendJson(socket, { type: "partial", text: "HELLO", audioMs: 20 });
  sendJson(socket, { type: "final", text: "hello world", audioMs: 40 });
}

function handleRecognitionUpgrade(request, socket) {
  const url = new URL(request.url ?? "/", `http://${host}:${port}`);
  if (url.pathname !== "/speech/recognition") {
    writeHttpError(socket, 404, "not_found");
    return;
  }
  if (request.method !== "GET") {
    writeHttpError(socket, 405, "method_not_allowed");
    return;
  }
  const key = request.headers["sec-websocket-key"];
  if (typeof key !== "string" || key.length === 0) {
    writeHttpError(socket, 400, "invalid_subprotocol");
    return;
  }
  const { hasVersion, tokens } = bearerProtocols(request);
  if (!hasVersion || tokens.length === 0 || tokens.length > 3) {
    writeHttpError(socket, 400, "invalid_subprotocol");
    return;
  }
  const grants = decodeGrants(tokens);
  if (grants === null) {
    writeHttpError(socket, 401, "invalid_capability");
    return;
  }
  // E2E does not set PUBLIC_ORIGIN for the fixture; only enforce the
  // exact-origin contract when it is explicitly configured.
  if (
    process.env.PUBLIC_ORIGIN &&
    request.headers.origin &&
    request.headers.origin !== process.env.PUBLIC_ORIGIN
  ) {
    writeHttpError(socket, 403, "forbidden_origin");
    return;
  }

  const accept = crypto
    .createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      "Sec-WebSocket-Protocol: speech.v1\r\n\r\n",
  );

  let buffer = Buffer.alloc(0);
  let mode = null;
  let activeProfile = null;
  let codec = "opus";
  let sampleRate = 48000;
  let scripted = false;

  function handleMessage(opcode, payload) {
    if (opcode === 0x8) {
      closeSocket(socket);
      return;
    }
    if (opcode === 0x9) {
      sendFrame(socket, 0xa, payload);
      return;
    }
    if (opcode === 0xa) return;
    if (opcode === 0x1) {
      let message;
      try {
        message = JSON.parse(payload.toString("utf8"));
      } catch {
        sendJson(socket, { type: "error", code: "bad_message", message: "Invalid JSON." });
        closeSocket(socket, 1002);
        return;
      }
      if (message?.type === "start") {
        const failure = validateStart(grants, message);
        if (failure.code) {
          sendJson(socket, { type: "error", code: failure.code, message: "Start rejected." });
          closeSocket(socket, 1002);
          return;
        }
        mode = message.mode;
        codec = message.codec;
        sampleRate = typeof message.sampleRate === "number" ? message.sampleRate : sampleRate;
        activeProfile =
          mode === "interrupt"
            ? grants.get("speech_interrupt")?.claims.phrase_profile
            : mode === "phrases"
              ? grants.get("speech_phrases")?.claims.phrase_profile
              : undefined;
        sendJson(socket, readyEvent(grants, mode, codec, sampleRate));
        return;
      }
      if (message?.type === "mode") {
        const target = message.mode;
        if (target !== "stt" && target !== "interrupt" && target !== "phrases") {
          sendJson(socket, { type: "error", code: "bad_message", message: "Invalid mode." });
          closeSocket(socket, 1002);
          return;
        }
        const purpose =
          target === "stt"
            ? "speech_stt"
            : target === "interrupt"
              ? "speech_interrupt"
              : "speech_phrases";
        if (!grants.has(purpose)) {
          sendJson(socket, {
            type: "error",
            code: "mode_not_allowed",
            message: "Mode not allowed.",
          });
          closeSocket(socket, 1002);
          return;
        }
        mode = target;
        activeProfile =
          mode === "interrupt"
            ? grants.get("speech_interrupt")?.claims.phrase_profile
            : mode === "phrases"
              ? grants.get("speech_phrases")?.claims.phrase_profile
              : undefined;
        scripted = false;
        sendJson(socket, readyEvent(grants, mode, codec, sampleRate));
        return;
      }
      if (message?.type === "ping") {
        sendJson(socket, { type: "pong", id: message.id, serverMs: 0 });
        return;
      }
      if (message?.type === "reset" || message?.type === "gap") {
        if (mode) sendJson(socket, readyEvent(grants, mode, codec, sampleRate));
        return;
      }
      sendJson(socket, { type: "error", code: "bad_message", message: "Unknown message." });
      closeSocket(socket, 1002);
      return;
    }
    if (opcode === 0x2) {
      if (!mode || scripted) return;
      scripted = true;
      scriptRecognition(socket, grants, mode, activeProfile);
    }
  }

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const first = buffer[0];
      const second = buffer[1];
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        const large = buffer.readBigUInt64BE(2);
        if (large > BigInt(1024 * 1024)) {
          socket.destroy();
          return;
        }
        length = Number(large);
        offset = 10;
      }
      let mask = null;
      if (masked) {
        if (buffer.length < offset + 4) return;
        mask = buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      if (buffer.length < offset + length) return;
      const payload = Buffer.from(buffer.subarray(offset, offset + length));
      if (mask) {
        for (let index = 0; index < payload.length; index += 1) {
          payload[index] ^= mask[index % 4];
        }
      }
      buffer = buffer.subarray(offset + length);
      handleMessage(opcode, payload);
      if (socket.destroyed) return;
    }
  });
  socket.on("error", () => socket.destroy());
}

async function handleHttpRequest(request, response) {
  const url = new URL(request.url ?? "/", `http://${host}:${port}`);
  const pathname = url.pathname;

  if (pathname === "/speech/healthz" && request.method === "GET") {
    json(response, 200, { status: "ok" });
    return;
  }

  if (!pathname.startsWith("/speech/api/v1/")) {
    error(response, 404, "not_found");
    return;
  }
  if (!authorized(request)) {
    error(response, 401, "unauthorized");
    return;
  }

  if (pathname === "/speech/api/v1/capability-contract" && request.method === "GET") {
    json(response, 200, contract);
    return;
  }

  if (pathname === "/speech/api/v1/settings") {
    if (request.method === "GET") {
      json(response, 200, { settings, definitions });
      return;
    }
    if (request.method === "PATCH") {
      try {
        const patch = await readJson(request);
        const next = validateSettings(patch);
        Object.assign(settings, next);
        json(response, 200, { settings });
      } catch {
        error(response, 400, "invalid_settings");
      }
      return;
    }
    error(response, 405, "method_not_allowed");
    return;
  }

  if (pathname === "/speech/api/v1/phrase-profiles" && request.method === "GET") {
    json(response, 200, { profiles: profileList() });
    return;
  }

  const match = pathname.match(/^\/speech\/api\/v1\/phrase-profiles\/([^/]+)$/);
  if (match) {
    const id = decodeURIComponent(match[1]);
    if (request.method === "GET") {
      const profile = profiles.get(id);
      if (!profile) error(response, 404, "not_found");
      else json(response, 200, profile);
      return;
    }
    if (request.method === "PUT") {
      try {
        const body = await readJson(request);
        const profile = validateProfile(id, body);
        profiles.set(id, profile);
        json(response, 200, profile);
      } catch {
        error(response, 400, "invalid_phrase_profile");
      }
      return;
    }
    if (request.method === "DELETE") {
      if (!profiles.delete(id)) error(response, 404, "not_found");
      else json(response, 200, { deleted: true });
      return;
    }
    error(response, 405, "method_not_allowed");
    return;
  }

  error(response, 404, "not_found");
}

const server = http.createServer((request, response) => {
  void handleHttpRequest(request, response);
});

server.on("upgrade", (request, socket) => {
  try {
    handleRecognitionUpgrade(request, socket);
  } catch {
    writeHttpError(socket, 400, "invalid_request");
  }
});

server.listen(port, host, () => {
  const address = server.address();
  const actual = typeof address === "object" && address ? address.port : port;
  console.log(`[fake-speech] listening on http://${host}:${actual}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
