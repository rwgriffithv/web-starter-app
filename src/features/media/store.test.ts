import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaManifest } from "@/lib/media-manifest";
import { fetchAdminBackground } from "./api";
import { useAdminBackgroundStore } from "./store";
import type { MediaBackgroundRef } from "./types";

vi.mock("./api", () => ({
  fetchAdminBackground: vi.fn<() => Promise<MediaBackgroundRef | null>>(),
}));

const fetchBackgroundMock = vi.mocked(fetchAdminBackground);
const ASSET_ID = "a".repeat(64);
const NEXT_ASSET_ID = "b".repeat(64);

function manifest(assetId: string): MediaManifest {
  return {
    assetId,
    blobId: assetId,
    originalName: "background.png",
    kind: "image",
    mime: "image/png",
    ext: "png",
    size: 1024,
    width: 1920,
    height: 1080,
    durationMs: null,
    image: {
      formats: [
        {
          format: "avif",
          mime: "image/avif",
          files: [{ file: "large.avif", width: 1920, height: 1080, size: 100 }],
        },
        {
          format: "webp",
          mime: "image/webp",
          files: [{ file: "large.webp", width: 1920, height: 1080, size: 100 }],
        },
        {
          format: "jpg",
          mime: "image/jpeg",
          files: [{ file: "large.jpg", width: 1920, height: 1080, size: 100 }],
        },
      ],
    },
  };
}

function backgroundRef(assetId = ASSET_ID, capability = "cap-1"): MediaBackgroundRef {
  return { mediaId: assetId, manifest: manifest(assetId), capability };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  setActivePinia(createPinia());
  fetchBackgroundMock.mockReset();
});

describe("admin background store", () => {
  it("loads a private background with derived view and poll scope", async () => {
    const store = useAdminBackgroundStore();
    fetchBackgroundMock
      .mockResolvedValueOnce(backgroundRef(ASSET_ID, "cap-1"))
      .mockResolvedValueOnce(backgroundRef(NEXT_ASSET_ID, "cap-2"));

    await store.load();

    expect(store.background?.mediaId).toBe(ASSET_ID);
    expect(store.view).toMatchObject({
      kind: "image",
      picture: { img: { src: `/media/private/${ASSET_ID}/large.jpg?cap=cap-1` } },
    });
    expect(store.poll).toEqual({
      mediaId: ASSET_ID,
      urlScope: { visibility: "private", capability: "cap-1" },
    });

    await store.load();

    expect(store.background?.mediaId).toBe(NEXT_ASSET_ID);
    expect(store.view).toMatchObject({
      kind: "image",
      picture: { img: { src: `/media/private/${NEXT_ASSET_ID}/large.jpg?cap=cap-2` } },
    });
    expect(store.poll?.urlScope).toEqual({ visibility: "private", capability: "cap-2" });
  });

  it("clears derived state when the background is absent or loading fails", async () => {
    const store = useAdminBackgroundStore();
    fetchBackgroundMock
      .mockResolvedValueOnce(backgroundRef())
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(backgroundRef())
      .mockRejectedValueOnce(new Error("unavailable"));

    await store.load();
    expect(store.background).not.toBeNull();

    await store.load();
    expect(store.background).toBeNull();
    expect(store.view).toBeNull();
    expect(store.poll).toBeUndefined();

    await store.load();
    await store.load();
    expect(store.background).toBeNull();
    expect(store.view).toBeNull();
    expect(store.poll).toBeUndefined();
  });

  it("ignores an older response after a newer load starts", async () => {
    const store = useAdminBackgroundStore();
    const first = deferred<MediaBackgroundRef | null>();
    let firstSignal: AbortSignal | undefined;
    fetchBackgroundMock
      .mockImplementationOnce((signal) => {
        firstSignal = signal;
        return first.promise;
      })
      .mockResolvedValueOnce(backgroundRef(NEXT_ASSET_ID, "cap-2"));

    const firstLoad = store.load();
    const secondLoad = store.load();
    await secondLoad;
    first.resolve(backgroundRef(ASSET_ID, "cap-1"));
    await firstLoad;

    expect(firstSignal?.aborted).toBe(true);
    expect(store.background?.mediaId).toBe(NEXT_ASSET_ID);
    expect(store.poll?.urlScope).toEqual({ visibility: "private", capability: "cap-2" });
  });

  it("aborts pending work and clears private state on reset", async () => {
    const store = useAdminBackgroundStore();
    const pending = deferred<MediaBackgroundRef | null>();
    let signal: AbortSignal | undefined;
    fetchBackgroundMock
      .mockResolvedValueOnce(backgroundRef(ASSET_ID, "cap-1"))
      .mockImplementationOnce((requestSignal) => {
        signal = requestSignal;
        return pending.promise;
      });
    await store.load();

    const loading = store.load();
    store.reset();
    pending.resolve(backgroundRef(NEXT_ASSET_ID, "cap-2"));
    await loading;

    expect(signal?.aborted).toBe(true);
    expect(store.background).toBeNull();
    expect(store.view).toBeNull();
    expect(store.poll).toBeUndefined();
  });
});
