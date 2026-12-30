import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaTagView } from "@/lib/media-admin-types";
import { ApiError, createLibraryTag, finalizeLibraryUpload, requestUploadCapability } from "../api";
import LibraryUploader from "./LibraryUploader.vue";

const tusState = vi.hoisted(() => {
  type HeaderResponse = { getHeader(name: string): string | null };
  type Options = {
    onProgress?: (bytesSent: number, bytesTotal: number) => void;
    onSuccess?: (payload: { lastResponse: HeaderResponse }) => void | Promise<void>;
    onError?: (error: Error) => void;
  };
  class MockUpload {
    static instances: MockUpload[] = [];
    static throwOnNext = false;
    file: File;
    options: Options;
    constructor(file: File, options: Options) {
      if (MockUpload.throwOnNext) {
        MockUpload.throwOnNext = false;
        throw new Error("constructor failed");
      }
      this.file = file;
      this.options = options;
      MockUpload.instances.push(this);
    }
    start(): void {
      // Tests complete uploads explicitly via succeed()/fail().
    }
    abort(): void {
      // No-op for tests.
    }
    async succeed(assetId: string): Promise<void> {
      await this.options.onSuccess?.({
        lastResponse: {
          getHeader: (name: string) => (name === "x-media-asset-id" ? assetId : null),
        },
      });
    }
    fail(message = "upload failed"): void {
      this.options.onError?.(new Error(message));
    }
    static reset(): void {
      this.instances = [];
      this.throwOnNext = false;
    }
  }
  return { MockUpload };
});

vi.mock("tus-js-client", () => ({ Upload: tusState.MockUpload }));
vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  createLibraryTag: vi.fn<typeof createLibraryTag>(),
  finalizeLibraryUpload: vi.fn<typeof finalizeLibraryUpload>(),
  requestUploadCapability: vi.fn<typeof requestUploadCapability>(),
}));

const createTagMock = vi.mocked(createLibraryTag);
const finalizeMock = vi.mocked(finalizeLibraryUpload);
const capabilityMock = vi.mocked(requestUploadCapability);

function tagView(id: string, name: string): MediaTagView {
  return {
    id,
    name,
    namespace: "web-starter-app",
    referenceCount: 0,
    createdAt: "",
    updatedAt: "",
  };
}

function mountUploader(maxParallel = 1): VueWrapper {
  return mount(LibraryUploader, {
    props: { visibility: "private", maxParallel },
    attachTo: document.body,
  });
}

function editorInput(wrapper: VueWrapper) {
  return wrapper.get('.upload-tag-editor input[type="text"]');
}

function chipNames(wrapper: VueWrapper): string[] {
  return wrapper.findAll(".upload-tag-editor .media-tag-chip-name").map((node) => node.text());
}

async function addTag(
  wrapper: VueWrapper,
  inputName: string,
  canonicalName: string,
  id: string,
): Promise<void> {
  createTagMock.mockResolvedValueOnce(tagView(id, canonicalName));
  const input = editorInput(wrapper);
  await input.setValue(inputName);
  await input.trigger("keydown", { key: "Enter" });
  await vi.waitFor(() => expect(chipNames(wrapper)).toContain(canonicalName));
}

async function selectFiles(wrapper: VueWrapper, files: File[]): Promise<void> {
  const input = wrapper.get('input[type="file"]');
  Object.defineProperty(input.element, "files", { value: files, configurable: true });
  await input.trigger("change");
}

function validFile(name: string): File {
  return new File(["image"], name, { type: "image/png" });
}

function rejectedFile(name = "bad.txt"): File {
  return new File(["text"], name, { type: "text/plain" });
}

beforeEach(() => {
  createTagMock.mockReset();
  finalizeMock.mockReset();
  finalizeMock.mockResolvedValue();
  capabilityMock.mockReset();
  capabilityMock.mockResolvedValue({
    token: "upload-token",
    maxBytes: 1024 * 1024,
    exp: 0,
    uploadUrl: "/media/uploads",
  });
  tusState.MockUpload.reset();
  document.body.innerHTML = "";
});

describe("LibraryUploader upload tags", () => {
  it("checks rejected-only selections and tag flush failures before uploading", async () => {
    const wrapper = mountUploader();
    const input = editorInput(wrapper);
    await input.setValue("NotCreated");
    await selectFiles(wrapper, [rejectedFile()]);
    await vi.waitFor(() =>
      expect(wrapper.findAll(".library-uploader-row").map((row) => row.text())).toHaveLength(1),
    );
    expect(wrapper.get(".library-uploader-row").text()).toContain("bad.txt");
    expect(createTagMock).not.toHaveBeenCalled();
    expect(capabilityMock).not.toHaveBeenCalled();
    expect(tusState.MockUpload.instances).toHaveLength(0);
    expect((input.element as HTMLInputElement).value).toBe("NotCreated");

    createTagMock.mockRejectedValueOnce(new ApiError(400, "invalid_tag_name"));
    await selectFiles(wrapper, [rejectedFile("bad-two.txt"), validFile("good.png")]);
    await vi.waitFor(() => expect(createTagMock).toHaveBeenCalledWith("NotCreated"));
    await vi.waitFor(() =>
      expect(wrapper.find(".upload-tag-editor .action-error").exists()).toBe(true),
    );
    const rows = wrapper.findAll(".library-uploader-row").map((row) => row.text());
    expect(rows).toHaveLength(2);
    expect(rows.join("|")).toContain("bad-two.txt");
    expect(rows.join("|")).not.toContain("good.png");
    expect(wrapper.find(".upload-tag-editor .action-error").text()).toContain(
      "Tag names must be 1–64 characters with no control or line separator characters.",
    );
    expect(capabilityMock).not.toHaveBeenCalled();
    expect(tusState.MockUpload.instances).toHaveLength(0);
    expect((input.element as HTMLInputElement).value).toBe("NotCreated");
    wrapper.unmount();
  });

  it("snapshots tags for a batch, locks controls, and clears after all files succeed", async () => {
    const alphaId = "a".repeat(64);
    const betaId = "b".repeat(64);
    const firstAsset = "1".repeat(64);
    const secondAsset = "2".repeat(64);
    const wrapper = mountUploader(1);
    await addTag(wrapper, "Alpha", "Alpha", alphaId);
    await addTag(wrapper, "Beta", "Beta", betaId);

    await selectFiles(wrapper, [validFile("one.png"), validFile("two.png")]);
    await vi.waitFor(() => expect(tusState.MockUpload.instances).toHaveLength(1));
    expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeDefined();
    expect(editorInput(wrapper).attributes("disabled")).toBeDefined();
    expect(
      wrapper.get('button[aria-label="Remove tag Alpha"]').attributes("disabled"),
    ).toBeDefined();
    expect(
      wrapper
        .findAll(".library-uploader-row")
        .map((row) => row.text())
        .join("|"),
    ).toContain("Queued");

    await tusState.MockUpload.instances[0]!.succeed(firstAsset);
    await vi.waitFor(() => expect(finalizeMock).toHaveBeenCalledTimes(1));
    expect(finalizeMock).toHaveBeenNthCalledWith(
      1,
      firstAsset,
      "private",
      [alphaId, betaId],
      expect.any(AbortSignal),
    );
    await vi.waitFor(() => expect(tusState.MockUpload.instances).toHaveLength(2));
    expect(chipNames(wrapper)).toEqual(["Alpha", "Beta"]);
    expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeDefined();
    expect(editorInput(wrapper).attributes("disabled")).toBeDefined();

    await tusState.MockUpload.instances[1]!.succeed(secondAsset);
    await vi.waitFor(() => expect(finalizeMock).toHaveBeenCalledTimes(2));
    expect(finalizeMock).toHaveBeenNthCalledWith(
      2,
      secondAsset,
      "private",
      [alphaId, betaId],
      expect.any(AbortSignal),
    );
    await vi.waitFor(() => expect(chipNames(wrapper)).toEqual([]));
    expect(wrapper.text()).toContain("No tags");
    expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeUndefined();
    expect(editorInput(wrapper).attributes("disabled")).toBeUndefined();
    expect(wrapper.findAll(".library-uploader-row")).toHaveLength(0);
    wrapper.unmount();
  });

  it("keeps the draft when a selection includes a rejected file, unlocking after jobs finish", async () => {
    const alphaId = "a".repeat(64);
    const assetId = "1".repeat(64);
    const wrapper = mountUploader(1);
    await addTag(wrapper, "Alpha", "Alpha", alphaId);

    await selectFiles(wrapper, [validFile("good.png"), rejectedFile("bad.txt")]);
    await vi.waitFor(() => expect(tusState.MockUpload.instances).toHaveLength(1));
    expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeDefined();
    expect(
      wrapper
        .findAll(".library-uploader-row")
        .map((row) => row.text())
        .join("|"),
    ).toContain("bad.txt");

    await tusState.MockUpload.instances[0]!.succeed(assetId);
    await vi.waitFor(() => expect(finalizeMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeUndefined(),
    );
    expect(chipNames(wrapper)).toEqual(["Alpha"]);
    expect(editorInput(wrapper).attributes("disabled")).toBeUndefined();
    expect(wrapper.findAll(".library-uploader-row")).toHaveLength(1);
    expect(wrapper.get(".library-uploader-row").text()).toContain("bad.txt");
    wrapper.unmount();
  });

  it("keeps the draft after a finalize failure and maps tag validation errors", async () => {
    const alphaId = "a".repeat(64);
    const assetId = "1".repeat(64);
    finalizeMock.mockRejectedValueOnce(new ApiError(400, "invalid_tag_id"));
    const wrapper = mountUploader(1);
    await addTag(wrapper, "Alpha", "Alpha", alphaId);

    await selectFiles(wrapper, [validFile("one.png")]);
    await vi.waitFor(() => expect(tusState.MockUpload.instances).toHaveLength(1));
    await tusState.MockUpload.instances[0]!.succeed(assetId);
    await vi.waitFor(() => expect(finalizeMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(wrapper.get(".library-uploader-row-error").text()).toBe(
        "The selected tags are invalid or no longer available.",
      ),
    );
    expect(chipNames(wrapper)).toEqual(["Alpha"]);
    expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeUndefined();
    expect(editorInput(wrapper).attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });

  it("waits for queued jobs after a pump failure and keeps the draft", async () => {
    const alphaId = "a".repeat(64);
    const secondAsset = "2".repeat(64);
    const wrapper = mountUploader(1);
    await addTag(wrapper, "Alpha", "Alpha", alphaId);
    tusState.MockUpload.throwOnNext = true;

    await selectFiles(wrapper, [validFile("one.png"), validFile("two.png")]);
    await vi.waitFor(() =>
      expect(
        wrapper
          .findAll(".library-uploader-row")
          .map((row) => row.text())
          .join("|"),
      ).toContain("The upload could not be completed. Try again."),
    );
    await vi.waitFor(() => expect(tusState.MockUpload.instances).toHaveLength(1));
    expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeDefined();
    expect(chipNames(wrapper)).toEqual(["Alpha"]);

    await tusState.MockUpload.instances[0]!.succeed(secondAsset);
    await vi.waitFor(() => expect(finalizeMock).toHaveBeenCalledTimes(1));
    expect(finalizeMock).toHaveBeenCalledWith(
      secondAsset,
      "private",
      [alphaId],
      expect.any(AbortSignal),
    );
    await vi.waitFor(() =>
      expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeUndefined(),
    );
    expect(chipNames(wrapper)).toEqual(["Alpha"]);
    expect(wrapper.findAll(".library-uploader-row")).toHaveLength(1);
    expect(wrapper.get(".library-uploader-row").text()).toContain(
      "The upload could not be completed. Try again.",
    );
    wrapper.unmount();
  });

  it("keeps the draft after mixed success and failure in one batch", async () => {
    const alphaId = "a".repeat(64);
    finalizeMock.mockResolvedValueOnce().mockRejectedValueOnce(new ApiError(400, "too_many_tags"));
    const wrapper = mountUploader(1);
    await addTag(wrapper, "Alpha", "Alpha", alphaId);

    await selectFiles(wrapper, [validFile("one.png"), validFile("two.png")]);
    await vi.waitFor(() => expect(tusState.MockUpload.instances).toHaveLength(1));
    await tusState.MockUpload.instances[0]!.succeed("1".repeat(64));
    await vi.waitFor(() => expect(finalizeMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(tusState.MockUpload.instances).toHaveLength(2));
    await flushPromises();
    expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeDefined();
    expect(chipNames(wrapper)).toEqual(["Alpha"]);

    await tusState.MockUpload.instances[1]!.succeed("2".repeat(64));
    await vi.waitFor(() => expect(finalizeMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(wrapper.get(".library-uploader-row-error").text()).toBe(
        "The selected tags are invalid or no longer available.",
      ),
    );
    await vi.waitFor(() =>
      expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeUndefined(),
    );
    expect(chipNames(wrapper)).toEqual(["Alpha"]);
    wrapper.unmount();
  });
});
