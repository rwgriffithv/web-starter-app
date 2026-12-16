#!/usr/bin/env node
// Test-only speech management fixture. It serves the v1 management contract,
// settings, and phrase-profile routes used by the parent E2E suite. It never
// serves the browser client, recognition, or synthesis routes.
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
  { key: "interrupt_confirm_timeout_ms", label: "ASR confirmation timeout", type: "int", default: 500, min: 50, max: 5000, unit: "ms" },
  { key: "interrupt_confirm_window_ms", label: "Post-hit confirmation window", type: "int", default: 800, min: 100, max: 5000, unit: "ms" },
  { key: "interrupt_confirm_silence_ms", label: "Silence that ends the confirmation window", type: "int", default: 300, min: 50, max: 5000, unit: "ms" },
  { key: "interrupt_confirm_budget_per_10s", label: "Confirmation decodes per session per 10s", type: "int", default: 3, min: 1, max: 60 },
  { key: "interrupt_ring_buffer_ms", label: "Interrupt pre-hit ring buffer", type: "int", default: 2000, min: 500, max: 10000, unit: "ms" },
  { key: "asr_partial_interval_ms", label: "Minimum partial interval", type: "int", default: 500, min: 100, max: 5000, unit: "ms" },
  { key: "max_sessions", label: "Maximum recognition sessions", type: "int", default: 4, min: 1, max: 64 },
  { key: "max_sessions_per_subject", label: "Maximum recognition sessions per subject", type: "int", default: 2, min: 1, max: 32 },
  { key: "max_session_seconds", label: "Maximum recognition session duration", type: "int", default: 3600, min: 60, max: 86400, unit: "seconds" },
  { key: "max_frame_bytes", label: "Maximum audio frame size", type: "int", default: 8192, min: 1024, max: 1048576, unit: "bytes" },
  { key: "max_queued_audio_ms", label: "Maximum queued audio", type: "int", default: 2000, min: 100, max: 60000, unit: "ms" },
  { key: "idle_timeout_seconds", label: "Session idle timeout", type: "int", default: 120, min: 30, max: 3600, unit: "seconds" },
  { key: "mode_switches_per_minute", label: "Mode switches per session per minute", type: "int", default: 30, min: 1, max: 600 },
  { key: "tts_speed", label: "TTS speaking speed", type: "float", default: 1.0, min: 0.5, max: 2.0 },
  { key: "tts_max_chars", label: "Maximum TTS characters per request", type: "int", default: 1000, min: 1, max: 4000 },
  { key: "tts_requests_per_minute", label: "TTS requests per JTI per minute", type: "int", default: 30, min: 1, max: 600 },
];
const definitionsByKey = new Map(definitions.map((definition) => [definition.key, definition]));
const settings = Object.fromEntries(definitions.map((definition) => [definition.key, definition.default]));
const profiles = new Map();

const sttSchema = {
  required: ["max_session_seconds"],
  properties: { max_session_seconds: { type: "integer", minimum: 60, maximum: 3600 } },
};
const interruptSchema = {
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
    { name: "speech_stt", description: "Stream one recognition session for STT.", audience: "speech", defaultTtlSeconds: 600, maxTtlSeconds: 3600, claimSchema: sttSchema, revocable: false, requireIntrospection: false, maxMintsPerMinute: 120 },
    { name: "speech_interrupt", description: "Stream one ASR interrupt session with one phrase profile.", audience: "speech", defaultTtlSeconds: 600, maxTtlSeconds: 3600, claimSchema: interruptSchema, revocable: false, requireIntrospection: false, maxMintsPerMinute: 120 },
    { name: "speech_tts", description: "Synthesize bounded text to streaming audio.", audience: "speech", defaultTtlSeconds: 600, maxTtlSeconds: 3600, claimSchema: ttsSchema, revocable: false, requireIntrospection: false, maxMintsPerMinute: 120 },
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
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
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

const server = http.createServer(async (request, response) => {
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
});

server.listen(port, host, () => {
  const address = server.address();
  const actual = typeof address === "object" && address ? address.port : port;
  console.log(`[fake-speech] listening on http://${host}:${actual}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
