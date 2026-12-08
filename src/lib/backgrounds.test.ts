import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./media-client", () => ({
  deleteMediaReference: vi.fn(),
  getMediaReference: vi.fn(),
  mediaReferenceNamespace: vi.fn(),
  putMediaReference: vi.fn(),
  signMediaUrl: vi.fn(),
}));

import {
  ADMIN_BACKGROUND_KEY,
  HOME_BACKGROUND_KEY,
  getBackground,
  parseBackgroundPayload,
  pickImageVariantFile,
  privateBackgroundUrl,
  setBackground,
} from "./backgrounds";
import {
  deleteMediaReference,
  getMediaReference,
  mediaReferenceNamespace,
  putMediaReference,
  signMediaUrl,
} from "./media-client";

const mockDeleteReference = vi.mocked(deleteMediaReference);
const mockGetReference = vi.mocked(getMediaReference);
const mockNamespace = vi.mocked(mediaReferenceNamespace);
const mockPutReference = vi.mocked(putMediaReference);
const mockSignMediaUrl = vi.mocked(signMediaUrl);

const HASH = "c".repeat(64);

function referenceResponse(payload: unknown, assetId = HASH) {
  return {
    ref: {
      namespace: "web-starter-app",
      key: HOME_BACKGROUND_KEY,
      assetId,
      payload,
      createdAt: "",
      updatedAt: "",
    },
    asset: {
      id: assetId,
      blobId: "b".repeat(64),
      originalName: "lg.webp",
      mime: "image/png",
      ext: "png",
      size: 3,
      width: 1,
      height: 1,
      kind: "image" as const,
      visibility: "public" as const,
      createdAt: "",
      referenced: true,
      referencedAt: "",
      unreferencedAt: null,
    },
  };
}

describe("parseBackgroundPayload", () => {
  it("parses the app-owned payload", () => {
    expect(parseBackgroundPayload({ file: "lg.webp", kind: "image", mime: "image/png" })).toEqual({
      file: "lg.webp",
      kind: "image",
      mime: "image/png",
    });
  });

  it("rejects invalid kinds and malformed values", () => {
    expect(parseBackgroundPayload(null)).toBeNull();
    expect(parseBackgroundPayload([])).toBeNull();
    expect(parseBackgroundPayload("not-json")).toBeNull();
    expect(parseBackgroundPayload({ file: "", kind: "image", mime: "image/png" })).toBeNull();
    expect(parseBackgroundPayload({ file: "lg.webp", kind: "audio", mime: "audio/mpeg" })).toBeNull();
  });
});

describe("getBackground", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNamespace.mockReturnValue("web-starter-app");
  });

  it("reads the reference and returns the payload plus asset id", async () => {
    mockGetReference.mockResolvedValue(
      referenceResponse({ file: "lg.webp", kind: "image", mime: "image/png" }),
    );
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toEqual({
      mediaId: HASH,
      file: "lg.webp",
      kind: "image",
      mime: "image/png",
    });
    expect(mockGetReference).toHaveBeenCalledWith("web-starter-app", HOME_BACKGROUND_KEY);
  });

  it("returns null on a missing reference or service error", async () => {
    mockGetReference.mockRejectedValue(new Error("media down"));
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toBeNull();
  });

  it("returns null for malformed asset ids or payloads", async () => {
    mockGetReference.mockResolvedValue(referenceResponse({ file: "lg.webp" }));
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toBeNull();
    mockGetReference.mockResolvedValue(referenceResponse({ file: "lg.webp", kind: "image", mime: "image/png" }, "not-a-hash"));
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toBeNull();
  });
});

describe("setBackground", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNamespace.mockReturnValue("web-starter-app");
  });

  it("writes an atomic reference with the display payload", async () => {
    mockPutReference.mockResolvedValue(
      referenceResponse({ file: "lg.webp", kind: "image", mime: "image/png" }),
    );
    await setBackground(HOME_BACKGROUND_KEY, {
      mediaId: HASH,
      file: "lg.webp",
      kind: "image",
      mime: "image/png",
    });
    expect(mockPutReference).toHaveBeenCalledWith(
      "web-starter-app",
      HOME_BACKGROUND_KEY,
      HASH,
      { file: "lg.webp", kind: "image", mime: "image/png" },
    );
  });

  it("removes the reference instead of soft-deleting an asset", async () => {
    mockDeleteReference.mockResolvedValue({ success: true });
    await setBackground(ADMIN_BACKGROUND_KEY, null);
    expect(mockDeleteReference).toHaveBeenCalledWith("web-starter-app", ADMIN_BACKGROUND_KEY);
    expect(mockPutReference).not.toHaveBeenCalled();
  });

  it("propagates reference write failures to the caller", async () => {
    mockPutReference.mockRejectedValue(new Error("media down"));
    await expect(
      setBackground(HOME_BACKGROUND_KEY, {
        mediaId: HASH,
        file: "lg.webp",
        kind: "image",
        mime: "image/png",
      }),
    ).rejects.toThrow("media down");
  });
});

describe("pickImageVariantFile", () => {
  it("picks the largest variant at or below the display width", () => {
    expect(
      pickImageVariantFile([
        { name: "thumb", width: 256 },
        { name: "lg", width: 1920 },
        { name: "md", width: 1280 },
      ]),
    ).toBe("lg.webp");
    expect(pickImageVariantFile([{ name: "sm", width: 640 }])).toBe("sm.webp");
    expect(pickImageVariantFile([])).toBeNull();
  });
});

describe("privateBackgroundUrl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("signs the reference by media id", async () => {
    mockSignMediaUrl.mockResolvedValue({ url: "/media/private/signed", exp: 1, ttl: 600 });
    await expect(
      privateBackgroundUrl({ mediaId: HASH, file: "lg.webp", kind: "image", mime: "image/png" }),
    ).resolves.toBe("/media/private/signed");
    expect(mockSignMediaUrl).toHaveBeenCalledWith(HASH, "lg.webp");
  });

  it("returns null when there is no background or signing fails", async () => {
    await expect(privateBackgroundUrl(null)).resolves.toBeNull();
    mockSignMediaUrl.mockRejectedValue(new Error("media down"));
    await expect(
      privateBackgroundUrl({ mediaId: HASH, file: "lg.webp", kind: "image", mime: "image/png" }),
    ).resolves.toBeNull();
  });
});
