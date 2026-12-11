import { cache } from "react";
import { getMediaSettings, type MediaSettings } from "./media-client";
import { logServerFailure } from "./observability";

/** The demo's display-read ceiling. The media-side setting may lower it. */
const MAX_READ_CAPABILITY_TTL_SECONDS = 600;
const MIN_READ_CAPABILITY_TTL_SECONDS = 60;

/**
 * Request-scoped media settings read. The admin layout and page (or a library
 * page and its components) share one bounded call per request.
 */
const settingsForRequest = cache(async (): Promise<MediaSettings | null> => {
  try {
    return await getMediaSettings();
  } catch (error) {
    logServerFailure("private media settings read", error);
    return null;
  }
});

/**
 * The read-capability lifetime this app requests: at most ten minutes, and
 * never above media's live `private_url_ttl`. A missing or invalid setting fails
 * closed so a request never mints a token media will reject.
 */
export async function privateReadTtlSeconds(): Promise<number | null> {
  const settings = await settingsForRequest();
  const configured = settings?.settings.private_url_ttl;
  if (typeof configured !== "number" || !Number.isFinite(configured) || configured < 1) {
    logServerFailure(
      "private media settings read",
      new Error("private_url_ttl is missing or invalid"),
    );
    return null;
  }
  return Math.max(
    MIN_READ_CAPABILITY_TTL_SECONDS,
    Math.min(MAX_READ_CAPABILITY_TTL_SECONDS, Math.floor(configured)),
  );
}
