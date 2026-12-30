import { mount, type VueWrapper } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaTagView } from "@/lib/media-admin-types";
import {
  ApiError,
  BackgroundUploadError,
  browseMediaPicker,
  createLibraryTag,
  finalizePickerUpload,
  listPickerTags,
  reconcileMediaPickerUpload,
  selectMediaPicker,
  uploadBackgroundFile,
} from "../api";
import MediaPicker from "./MediaPicker.vue";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  createLibraryTag: vi.fn<typeof createLibraryTag>(),
  finalizePickerUpload: vi.fn<typeof finalizePickerUpload>(),
  reconcileMediaPickerUpload: vi.fn<typeof reconcileMediaPickerUpload>(),
  uploadBackgroundFile: vi.fn<typeof uploadBackgroundFile>(),
  listPickerTags: vi.fn<typeof listPickerTags>(),
  browseMediaPicker: vi.fn<typeof browseMediaPicker>(),
  selectMediaPicker: vi.fn<typeof selectMediaPicker>(),
}));

const createTagMock = vi.mocked(createLibraryTag);
const finalizeMock = vi.mocked(finalizePickerUpload);
const reconcileMock = vi.mocked(reconcileMediaPickerUpload);
const uploadMock = vi.mocked(uploadBackgroundFile);
const listTagsMock = vi.mocked(listPickerTags);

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mountPicker(target: "home" | "admin" = "home", uploadTimeoutMs = 600_000): VueWrapper {
  return mount(MediaPicker, {
    props: { target, accept: "image/png,image/jpeg", uploadTimeoutMs },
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

async function selectFile(wrapper: VueWrapper, file: File): Promise<void> {
  const input = wrapper.get('input[type="file"]');
  Object.defineProperty(input.element, "files", { value: [file], configurable: true });
  await input.trigger("change");
}

function pngFile(name: string): File {
  return new File(["image"], name, { type: "image/png" });
}

beforeEach(() => {
  createTagMock.mockReset();
  finalizeMock.mockReset();
  finalizeMock.mockResolvedValue();
  reconcileMock.mockReset();
  uploadMock.mockReset();
  listTagsMock.mockReset();
  listTagsMock.mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 });
  document.body.innerHTML = "";
});

describe("MediaPicker upload tags", () => {
  it("keeps the draft across Upload/Browse tabs, locks while uploading, sends snapshot, and clears on success", async () => {
    const alphaId = "a".repeat(64);
    const assetId = "1".repeat(64);
    const uploadRequest = deferred<{ assetId: string }>();
    const finalizeRequest = deferred<void>();
    uploadMock.mockReturnValue(uploadRequest.promise);
    finalizeMock.mockReturnValue(finalizeRequest.promise);
    const wrapper = mountPicker("home");
    await addTag(wrapper, "Alpha", "Alpha", alphaId);
    await editorInput(wrapper).setValue("Draft text");

    const tabs = wrapper.findAll('button[role="tab"]');
    await tabs[1]!.trigger("click");
    await vi.waitFor(() => expect(listTagsMock).toHaveBeenCalled());
    expect(wrapper.find(".upload-tag-editor").exists()).toBe(false);
    await wrapper.findAll('button[role="tab"]')[0]!.trigger("click");
    expect(chipNames(wrapper)).toEqual(["Alpha"]);
    expect((editorInput(wrapper).element as HTMLInputElement).value).toBe("Draft text");
    await editorInput(wrapper).setValue("");

    await selectFile(wrapper, pngFile("background.png"));
    await vi.waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));
    expect(uploadMock).toHaveBeenCalledWith(
      expect.objectContaining({ target: "home", file: expect.any(File), timeoutMs: 600_000 }),
    );
    expect(editorInput(wrapper).attributes("disabled")).toBeDefined();
    expect(
      wrapper.get('button[aria-label="Remove tag Alpha"]').attributes("disabled"),
    ).toBeDefined();
    expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeDefined();
    expect(
      wrapper
        .findAll('button[role="tab"]')
        .every((tab) => tab.attributes("disabled") !== undefined),
    ).toBe(true);

    uploadRequest.resolve({ assetId });
    await vi.waitFor(() => expect(finalizeMock).toHaveBeenCalledTimes(1));
    expect(finalizeMock).toHaveBeenCalledWith(assetId, "home", [alphaId]);
    expect(editorInput(wrapper).attributes("disabled")).toBeDefined();

    finalizeRequest.resolve();
    await vi.waitFor(() => expect(wrapper.text()).toContain("Upload complete."));
    expect(chipNames(wrapper)).toEqual([]);
    expect(editorInput(wrapper).attributes("disabled")).toBeUndefined();
    expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeUndefined();
    expect(wrapper.emitted("changed")).toHaveLength(1);
    wrapper.unmount();
  });

  it("locks while uploading and keeps the draft when the upload fails", async () => {
    const alphaId = "a".repeat(64);
    const uploadRequest = deferred<{ assetId: string }>();
    uploadMock.mockReturnValue(uploadRequest.promise);
    const wrapper = mountPicker("home");
    await addTag(wrapper, "Alpha", "Alpha", alphaId);

    await selectFile(wrapper, pngFile("background.png"));
    await vi.waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));
    expect(editorInput(wrapper).attributes("disabled")).toBeDefined();
    uploadRequest.reject(new BackgroundUploadError("network", "Network error while uploading."));
    await vi.waitFor(() => expect(wrapper.text()).toContain("Network error while uploading."));
    expect(chipNames(wrapper)).toEqual(["Alpha"]);
    expect(editorInput(wrapper).attributes("disabled")).toBeUndefined();
    expect(wrapper.get('input[type="file"]').attributes("disabled")).toBeUndefined();
    expect(finalizeMock).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("validates the file before tag flush and starts no upload on tag create failure", async () => {
    const wrapper = mountPicker("home");
    const input = editorInput(wrapper);
    await input.setValue("Bad");

    const gif = new File(["gif"], "bad.gif", { type: "image/gif" });
    await selectFile(wrapper, gif);
    await vi.waitFor(() => expect(wrapper.text()).toContain("GIF is not supported."));
    expect(createTagMock).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
    expect((input.element as HTMLInputElement).value).toBe("Bad");

    createTagMock.mockRejectedValueOnce(new ApiError(400, "invalid_tag_name"));
    await selectFile(wrapper, pngFile("good.png"));
    await vi.waitFor(() => expect(createTagMock).toHaveBeenCalledWith("Bad"));
    await vi.waitFor(() =>
      expect(wrapper.find(".upload-tag-editor .action-error").text()).toContain(
        "Tag names must be 1–64 characters with no control or line separator characters.",
      ),
    );
    expect(uploadMock).not.toHaveBeenCalled();
    expect(finalizeMock).not.toHaveBeenCalled();
    expect(chipNames(wrapper)).toEqual([]);
    expect((input.element as HTMLInputElement).value).toBe("Bad");
    wrapper.unmount();
  });

  it("keeps the draft after a finalize validation error", async () => {
    const alphaId = "a".repeat(64);
    const assetId = "1".repeat(64);
    uploadMock.mockResolvedValue({ assetId });
    finalizeMock.mockRejectedValue(new ApiError(400, "invalid_tags"));
    const wrapper = mountPicker("home");
    await addTag(wrapper, "Alpha", "Alpha", alphaId);

    await selectFile(wrapper, pngFile("background.png"));
    await vi.waitFor(() =>
      expect(wrapper.text()).toContain("The selected tags are invalid or no longer available."),
    );
    expect(finalizeMock).toHaveBeenCalledWith(assetId, "home", [alphaId]);
    expect(chipNames(wrapper)).toEqual(["Alpha"]);
    expect(editorInput(wrapper).attributes("disabled")).toBeUndefined();
    expect(wrapper.emitted("changed")).toBeUndefined();
    wrapper.unmount();
  });

  it("reconciles with exact snapshot tags and clears only on confirmed success", async () => {
    const alphaId = "a".repeat(64);
    const assetId = "1".repeat(64);
    uploadMock.mockResolvedValue({ assetId });
    finalizeMock.mockRejectedValue(new ApiError(504, "finalize_timeout"));
    reconcileMock.mockResolvedValue({
      assetId,
      target: "admin",
      key: "admin_background",
      libraryKey: `library:${assetId}`,
    });
    const wrapper = mountPicker("admin");
    await addTag(wrapper, "Alpha", "Alpha", alphaId);

    await selectFile(wrapper, pngFile("background.png"));
    await vi.waitFor(() => expect(reconcileMock).toHaveBeenCalledTimes(1));
    expect(reconcileMock).toHaveBeenCalledWith({
      assetId,
      target: "admin",
      tagIds: [alphaId],
    });
    await vi.waitFor(() => expect(wrapper.text()).toContain("Upload complete."));
    expect(chipNames(wrapper)).toEqual([]);
    expect(wrapper.emitted("changed")).toHaveLength(1);
    wrapper.unmount();
  });

  it("passes the server upload timeout and explains the enforced limit", async () => {
    const uploadRequest = deferred<{ assetId: string }>();
    uploadMock.mockReturnValue(uploadRequest.promise);
    const wrapper = mountPicker("home", 90_000);
    expect(wrapper.text()).toContain("server-enforced limit of 90 seconds");
    expect(wrapper.text()).toContain("Larger transfers are unsupported.");

    await selectFile(wrapper, pngFile("background.png"));
    await vi.waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));
    expect(uploadMock).toHaveBeenCalledWith(
      expect.objectContaining({ target: "home", timeoutMs: 90_000 }),
    );
    uploadRequest.resolve({ assetId: "1".repeat(64) });
    finalizeMock.mockResolvedValue();
    await vi.waitFor(() => expect(wrapper.text()).toContain("Upload complete."));
    wrapper.unmount();
  });

  it("reports a server timeout clearly and keeps the draft", async () => {
    const alphaId = "a".repeat(64);
    uploadMock.mockRejectedValue(
      new BackgroundUploadError(
        "timeout",
        "Upload exceeded the server-enforced limit of 10 minutes. Larger transfers are unsupported. The upload may have completed; refresh to check.",
      ),
    );
    const wrapper = mountPicker("home");
    await addTag(wrapper, "Alpha", "Alpha", alphaId);

    await selectFile(wrapper, pngFile("background.png"));
    await vi.waitFor(() =>
      expect(wrapper.text()).toContain(
        "Upload exceeded the server-enforced limit of 10 minutes. Larger transfers are unsupported.",
      ),
    );
    expect(finalizeMock).not.toHaveBeenCalled();
    expect(chipNames(wrapper)).toEqual(["Alpha"]);
    expect(editorInput(wrapper).attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });

  it("keeps the draft when timeout reconciliation cannot confirm the upload", async () => {
    const alphaId = "a".repeat(64);
    const assetId = "1".repeat(64);
    uploadMock.mockResolvedValue({ assetId });
    finalizeMock.mockRejectedValue(new ApiError(504, "finalize_timeout"));
    reconcileMock.mockRejectedValue(new ApiError(409, "ambiguous_upload"));
    const wrapper = mountPicker("home");
    await addTag(wrapper, "Alpha", "Alpha", alphaId);

    await selectFile(wrapper, pngFile("background.png"));
    await vi.waitFor(() =>
      expect(wrapper.text()).toContain(
        "The upload timed out and could not be confirmed. Refresh to check before retrying.",
      ),
    );
    expect(reconcileMock).toHaveBeenCalledWith({
      assetId,
      target: "home",
      tagIds: [alphaId],
    });
    expect(chipNames(wrapper)).toEqual(["Alpha"]);
    expect(editorInput(wrapper).attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });
});
