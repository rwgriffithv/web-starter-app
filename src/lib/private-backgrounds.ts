import { cache } from "react";
import { ADMIN_BACKGROUND_KEY, POSTER_FILE, type BackgroundMedia } from "./backgrounds";
import { mintMediaReadCapability, privateMediaUrl } from "./media-capabilities";
import { MEDIA_READ_TIMEOUT_MS, mediaReferenceNamespace } from "./media-client";
import { logServerFailure } from "./observability";
import { privateReadTtlSeconds } from "./private-media-settings";

export interface PrivateBackgroundUrls {
  url: string | null;
  posterUrl: string | null;
}

const EMPTY: PrivateBackgroundUrls = { url: null, posterUrl: null };

/**
 * Request-scoped mint for the admin background reference. The layout and the
 * media page both render this background, so they share one capability.
 */
const mintAdminBackground = cache(
  async (sessionToken: string, _mediaId: string) => {
    const ttlSeconds = await privateReadTtlSeconds();
    if (ttlSeconds === null) {
      throw new Error("private media capability lifetime unavailable");
    }
    return mintMediaReadCapability(
      sessionToken,
      {
        kind: "reference",
        namespace: mediaReferenceNamespace(),
        key: ADMIN_BACKGROUND_KEY,
      },
      { ttlSeconds, timeoutMs: MEDIA_READ_TIMEOUT_MS },
    );
  },
);

/**
 * Build the admin background URLs with one reference-scoped capability. A
 * missing session, settings failure, or mint failure removes both URLs; there
 * is no unsigned or public fallback for private media.
 */
export async function privateBackgroundUrls(
  background: BackgroundMedia | null,
  sessionToken: string | null,
): Promise<PrivateBackgroundUrls> {
  if (!background || !sessionToken) return EMPTY;
  try {
    const capability = await mintAdminBackground(sessionToken, background.mediaId);
    return {
      url: privateMediaUrl(background.mediaId, background.file, capability.token),
      posterUrl:
        background.kind === "video"
          ? privateMediaUrl(background.mediaId, POSTER_FILE, capability.token)
          : null,
    };
  } catch (error) {
    logServerFailure("admin background capability", error);
    return EMPTY;
  }
}
