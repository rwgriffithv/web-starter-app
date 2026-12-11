import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth-client", () => ({
  mintCapability: vi.fn(),
}));

import { mintCapability } from "./auth-client";
import {
  MediaCapabilityError,
  mintMediaReadCapability,
  mintMediaUploadCapability,
  privateMediaUrl,
} from "./media-capabilities";

const mockMint = vi.mocked(mintCapability);
const HASH = "a".repeat(64);

function capability(token = "cap-token") {
  return {
    token,
    jti: "jti",
    expiresAt: 100,
    purpose: "purpose",
    audience: "media",
    sub: "user:1",
  };
}

describe("mintMediaReadCapability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMint.mockResolvedValue(capability());
  });

  it("requests an asset-scoped capability", async () => {
    await mintMediaReadCapability(
      "session",
      { kind: "asset", assetId: HASH, file: "lg.webp" },
      { ttlSeconds: 300, timeoutMs: 2500 },
    );
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "media_read_asset",
      { asset_id: HASH, file: "lg.webp" },
      300,
      { timeoutMs: 2500 },
    );
  });

  it("requests a reference-scoped capability", async () => {
    await mintMediaReadCapability("session", {
      kind: "reference",
      namespace: "web-starter-app",
      key: "admin_background",
    });
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "media_read_reference",
      { namespace: "web-starter-app", key: "admin_background" },
      undefined,
      {},
    );
  });

  it("requests a namespace-scoped capability with an optional prefix", async () => {
    await mintMediaReadCapability("session", {
      kind: "namespace",
      namespace: "web-starter-app",
      prefix: "library:",
    });
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "media_read_namespace",
      { namespace: "web-starter-app", prefix: "library:" },
      undefined,
      {},
    );
  });

  it("rejects invalid boundaries before calling auth", async () => {
    await expect(
      mintMediaReadCapability("session", { kind: "asset", assetId: "not-a-hash" }),
    ).rejects.toBeInstanceOf(MediaCapabilityError);
    await expect(
      mintMediaReadCapability("session", {
        kind: "reference",
        namespace: "Bad Namespace",
        key: "key",
      }),
    ).rejects.toBeInstanceOf(MediaCapabilityError);
    await expect(
      mintMediaReadCapability("session", {
        kind: "namespace",
        namespace: "app",
        prefix: "has/slash",
      }),
    ).rejects.toBeInstanceOf(MediaCapabilityError);
    expect(mockMint).not.toHaveBeenCalled();
  });
});

describe("mintMediaUploadCapability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMint.mockResolvedValue(capability());
  });

  it("requests a bounded private upload with an optional kind", async () => {
    await mintMediaUploadCapability(
      "session",
      { maxBytes: 1024, visibility: "private", kind: "video" },
      { ttlSeconds: 900 },
    );
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "media_upload",
      { max_bytes: 1024, visibility: "private", kind: "video" },
      900,
      {},
    );
  });

  it("rejects non-integer byte caps and invalid enums", async () => {
    await expect(
      mintMediaUploadCapability("session", { maxBytes: 1.5, visibility: "private" }),
    ).rejects.toBeInstanceOf(MediaCapabilityError);
    await expect(
      mintMediaUploadCapability("session", {
        maxBytes: 1,
        visibility: "private",
        kind: "other" as never,
      }),
    ).rejects.toBeInstanceOf(MediaCapabilityError);
    expect(mockMint).not.toHaveBeenCalled();
  });
});

describe("privateMediaUrl", () => {
  it("keeps the capability in the URL query", () => {
    expect(privateMediaUrl(HASH, "lg.webp", "a+b/c")).toBe(
      `/media/private/${HASH}/lg.webp?cap=a%2Bb%2Fc`,
    );
  });

  it("rejects invalid ids, files, and empty capabilities", () => {
    expect(() => privateMediaUrl("bad", "lg.webp", "cap")).toThrow(MediaCapabilityError);
    expect(() => privateMediaUrl(HASH, "../lg.webp", "cap")).toThrow(MediaCapabilityError);
    expect(() => privateMediaUrl(HASH, "lg.webp", "")).toThrow(MediaCapabilityError);
  });
});
