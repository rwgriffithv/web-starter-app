import { mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaReferenceTagView, MediaTagView } from "@/lib/media-admin-types";
import { ApiError, createLibraryTag, setLibraryItemTags } from "../api";
import MediaTagAssignment from "./MediaTagAssignment.vue";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  createLibraryTag: vi.fn<(name: string) => Promise<MediaTagView>>(),
  setLibraryItemTags:
    vi.fn<(mediaId: string, tagIds: string[]) => Promise<MediaReferenceTagView[]>>(),
}));

const createTagMock = vi.mocked(createLibraryTag);
const setTagsMock = vi.mocked(setLibraryItemTags);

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

function mountAssignment(
  overrides: Partial<{
    mediaId: string;
    label: string;
    assignedTags: MediaReferenceTagView[];
  }> = {},
): VueWrapper {
  return mount(MediaTagAssignment, {
    props: {
      mediaId: "media-one",
      label: "One.png",
      assignedTags: [],
      ...overrides,
    },
    attachTo: document.body,
  });
}

function toggleButton(wrapper: VueWrapper, label = "One.png") {
  return wrapper.get(`button[aria-label="Edit tags for ${label}"]`);
}

function textInput(wrapper: VueWrapper) {
  return wrapper.get('input[type="text"]');
}

function chipNames(wrapper: VueWrapper): string[] {
  return wrapper.findAll(".media-tag-chip-name").map((node) => node.text());
}

function dispatchKey(
  target: Element,
  key: string,
  init: { isComposing?: boolean; keyCode?: number } = {},
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  if (init.isComposing !== undefined) {
    Object.defineProperty(event, "isComposing", { value: init.isComposing });
  }
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, "keyCode", { value: init.keyCode });
  }
  target.dispatchEvent(event);
  return event;
}

function addTagButton(wrapper: VueWrapper) {
  return wrapper.get(".media-tag-entry-row button");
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

beforeEach(() => {
  createTagMock.mockReset();
  setTagsMock.mockReset();
  document.body.innerHTML = "";
});

describe("MediaTagAssignment", () => {
  it("renders closed state, creates async chips, and keeps an open draft across props refreshes", async () => {
    const alpha = { id: "a".repeat(64), name: "Alpha" };
    const beta = { id: "b".repeat(64), name: "Beta" };
    createTagMock.mockResolvedValue(tagView(beta.id, beta.name));
    const wrapper = mountAssignment({ assignedTags: [alpha] });
    expect(wrapper.get('.media-tag-assigned[aria-label="Tags for One.png"]').text()).toBe("Alpha");
    expect(wrapper.findAll(".media-tag-chip-remove")).toHaveLength(0);

    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);
    expect(document.activeElement).toBe(input.element);
    expect(wrapper.findAll(".media-tag-assigned")).toHaveLength(1);
    expect(wrapper.findAll(".media-tag-chip-remove")).toHaveLength(1);

    await input.setValue("Beta");
    dispatchKey(input.element, "Enter");
    await vi.waitFor(() => expect(createTagMock).toHaveBeenCalledWith("Beta"));
    await vi.waitFor(() => expect(chipNames(wrapper)).toEqual(["Alpha", "Beta"]));
    expect(wrapper.findAll(".media-tag-assigned")).toHaveLength(1);
    expect(wrapper.findAll(".media-tag-chip-remove")).toHaveLength(2);
    expect((input.element as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(input.element);

    await wrapper.setProps({
      assignedTags: [{ id: "c".repeat(64), name: "Gamma" }],
    });
    expect(wrapper.text()).not.toContain("Gamma");
    expect(chipNames(wrapper)).toEqual(["Alpha", "Beta"]);

    await wrapper.get('button[aria-label="Remove tag Alpha"]').trigger("click");
    expect(chipNames(wrapper)).toEqual(["Beta"]);
    expect(document.activeElement).toBe(input.element);

    await wrapper.get('.form-actions button[type="button"]').trigger("click");
    expect(toggleButton(wrapper).attributes("aria-expanded")).toBe("false");
    expect(wrapper.get('.media-tag-assigned[aria-label="Tags for One.png"]').text()).toBe("Gamma");
    expect(wrapper.findAll(".media-tag-chip-remove")).toHaveLength(0);
    expect(document.activeElement).toBe(toggleButton(wrapper).element);

    await toggleButton(wrapper).trigger("click");
    expect(chipNames(wrapper)).toEqual(["Gamma"]);
    wrapper.unmount();
  });

  it("commits one tag per Enter or Add tag, trims names, ignores blanks, and preserves literal punctuation", async () => {
    const punctuation = { id: "d".repeat(64), name: "Smith, John; Team" };
    createTagMock.mockImplementation(async (name) =>
      tagView(name === "Smith, John; Team" ? punctuation.id : "e".repeat(64), name),
    );
    const wrapper = mountAssignment();
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);

    await input.setValue(" Smith, John; Team ");
    expect(dispatchKey(input.element, ",").defaultPrevented).toBe(false);
    expect(dispatchKey(input.element, ";").defaultPrevented).toBe(false);
    const enter = dispatchKey(input.element, "Enter");
    await nextTick();
    expect(enter.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(chipNames(wrapper)).toEqual(["Smith, John; Team"]));
    expect(createTagMock).toHaveBeenCalledWith("Smith, John; Team");
    expect((input.element as HTMLInputElement).value).toBe("");

    await input.setValue("   ");
    await addTagButton(wrapper).trigger("click");
    expect(createTagMock).toHaveBeenCalledTimes(1);
    expect((input.element as HTMLInputElement).value).toBe("");

    await input.setValue(" Two ");
    await addTagButton(wrapper).trigger("click");
    await vi.waitFor(() => expect(chipNames(wrapper)).toEqual(["Smith, John; Team", "Two"]));
    expect(createTagMock).toHaveBeenLastCalledWith("Two");
    expect((input.element as HTMLInputElement).value).toBe("");
    expect(setTagsMock).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("ignores Enter during IME composition", async () => {
    const wrapper = mountAssignment();
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);
    await input.setValue("Japanese");

    expect(dispatchKey(input.element, "Enter", { isComposing: true }).defaultPrevented).toBe(false);
    expect(dispatchKey(input.element, "Enter", { keyCode: 229 }).defaultPrevented).toBe(false);
    await nextTick();
    expect(chipNames(wrapper)).toEqual([]);
    expect(createTagMock).not.toHaveBeenCalled();
    expect((input.element as HTMLInputElement).value).toBe("Japanese");
    wrapper.unmount();
  });

  it("suppresses exact duplicates and duplicate resolved IDs while allowing case-variant resolution", async () => {
    const heroId = "a".repeat(64);
    const newId = "b".repeat(64);
    createTagMock.mockImplementation(async (name) => {
      if (name.toLowerCase() === "hero") return tagView(heroId, "Hero");
      if (name.toLowerCase() === "new") return tagView(newId, "New");
      throw new Error(`unexpected tag ${name}`);
    });
    const wrapper = mountAssignment({
      assignedTags: [{ id: heroId, name: "Hero" }],
    });
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);

    await input.setValue("Hero");
    dispatchKey(input.element, "Enter");
    await nextTick();
    expect(createTagMock).not.toHaveBeenCalled();
    expect(chipNames(wrapper)).toEqual(["Hero"]);

    await input.setValue("New");
    dispatchKey(input.element, "Enter");
    await vi.waitFor(() => expect(chipNames(wrapper)).toEqual(["Hero", "New"]));

    await input.setValue("hero");
    dispatchKey(input.element, "Enter");
    await vi.waitFor(() => expect(createTagMock).toHaveBeenCalledWith("hero"));
    await vi.waitFor(() => expect((input.element as HTMLInputElement).value).toBe(""));
    expect(chipNames(wrapper)).toEqual(["Hero", "New"]);
    expect(createTagMock).toHaveBeenCalledTimes(2);

    await input.setValue("NEW");
    dispatchKey(input.element, "Enter");
    await vi.waitFor(() => expect(createTagMock).toHaveBeenCalledWith("NEW"));
    await vi.waitFor(() => expect((input.element as HTMLInputElement).value).toBe(""));
    expect(chipNames(wrapper)).toEqual(["Hero", "New"]);
    wrapper.unmount();
  });

  it("removes existing and created chips and allows a removed tag to be re-added", async () => {
    const alphaId = "a".repeat(64);
    const betaId = "b".repeat(64);
    const pendingId = "c".repeat(64);
    createTagMock.mockImplementation(async (name) =>
      tagView(name === "Pending" ? pendingId : "d".repeat(64), name),
    );
    const wrapper = mountAssignment({
      assignedTags: [
        { id: alphaId, name: "Alpha" },
        { id: betaId, name: "Beta" },
      ],
    });
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);
    await input.setValue("Pending");
    dispatchKey(input.element, "Enter");
    await vi.waitFor(() => expect(chipNames(wrapper)).toEqual(["Alpha", "Beta", "Pending"]));

    await wrapper.get('button[aria-label="Remove tag Alpha"]').trigger("click");
    await wrapper.get('button[aria-label="Remove tag Pending"]').trigger("click");
    expect(chipNames(wrapper)).toEqual(["Beta"]);

    await input.setValue("Alpha");
    dispatchKey(input.element, "Enter");
    await vi.waitFor(() => expect(chipNames(wrapper)).toEqual(["Beta", "Alpha"]));
    wrapper.unmount();
  });

  it("resolves pending input before saving and sends ID-only tagIds", async () => {
    const alphaId = "a".repeat(64);
    const heroId = "c".repeat(64);
    const responseTags = [
      { id: alphaId, name: "Alpha" },
      { id: heroId, name: "hero" },
    ];
    createTagMock.mockResolvedValue(tagView(heroId, "hero"));
    setTagsMock.mockResolvedValue(responseTags);
    const wrapper = mountAssignment({
      assignedTags: [{ id: alphaId, name: "Alpha" }],
    });
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);
    await input.setValue("Hero");
    await wrapper.get('button[type="submit"]').trigger("click");
    await vi.waitFor(() => expect(createTagMock).toHaveBeenCalledWith("Hero"));
    await vi.waitFor(() =>
      expect(setTagsMock).toHaveBeenCalledWith("media-one", [alphaId, heroId]),
    );
    expect((input.element as HTMLInputElement).value).toBe("");
    await vi.waitFor(() => expect(toggleButton(wrapper).attributes("aria-expanded")).toBe("false"));

    expect(wrapper.findAll(".media-tag-assigned li").map((node) => node.text())).toEqual([
      "Alpha",
      "hero",
    ]);
    expect(wrapper.emitted("changed")).toHaveLength(1);
    expect(document.activeElement).toBe(toggleButton(wrapper).element);
    wrapper.unmount();
  });

  it("aborts save without writing when pending input tag creation fails", async () => {
    const alphaId = "a".repeat(64);
    createTagMock.mockRejectedValue(new ApiError(400, "invalid_tag_name"));
    const wrapper = mountAssignment({
      assignedTags: [{ id: alphaId, name: "Alpha" }],
    });
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);
    await input.setValue("Bad");
    await wrapper.get('button[type="submit"]').trigger("click");
    await vi.waitFor(() =>
      expect(wrapper.text()).toContain(
        "Tag names must be 1–64 characters with no control or line separator characters.",
      ),
    );
    expect(setTagsMock).not.toHaveBeenCalled();
    expect(toggleButton(wrapper).attributes("aria-expanded")).toBe("true");
    expect(chipNames(wrapper)).toEqual(["Alpha"]);
    expect((input.element as HTMLInputElement).value).toBe("Bad");
    wrapper.unmount();
  });

  it("clears all tags by sending an empty tagIds array", async () => {
    const alphaId = "a".repeat(64);
    setTagsMock.mockResolvedValue([]);
    const wrapper = mountAssignment({
      assignedTags: [{ id: alphaId, name: "Alpha" }],
    });
    await toggleButton(wrapper).trigger("click");
    await wrapper.get('button[aria-label="Remove tag Alpha"]').trigger("click");
    await wrapper.get('button[type="submit"]').trigger("click");
    await vi.waitFor(() => expect(setTagsMock).toHaveBeenCalledWith("media-one", []));
    await vi.waitFor(() => expect(wrapper.text()).toContain("No tags"));
    wrapper.unmount();
  });

  it("keeps the draft and shows invalid_tag_id recovery guidance after a failed save", async () => {
    const alphaId = "a".repeat(64);
    setTagsMock.mockRejectedValue(new ApiError(400, "invalid_tag_id"));
    const wrapper = mountAssignment({
      assignedTags: [{ id: alphaId, name: "Alpha" }],
    });
    await toggleButton(wrapper).trigger("click");
    await wrapper.get('button[type="submit"]').trigger("click");
    await vi.waitFor(() =>
      expect(wrapper.text()).toContain(
        "One of the selected tags is invalid or no longer available. Remove the unavailable tag or cancel and reopen to refresh.",
      ),
    );
    expect(toggleButton(wrapper).attributes("aria-expanded")).toBe("true");
    expect(chipNames(wrapper)).toEqual(["Alpha"]);
    expect(wrapper.emitted("changed")).toBeUndefined();
    expect(createTagMock).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("disables controls while a tag create is pending and retries after failure", async () => {
    const request = deferred<MediaTagView>();
    createTagMock
      .mockReturnValueOnce(request.promise)
      .mockResolvedValueOnce(tagView("b".repeat(64), "Alpha"));
    const wrapper = mountAssignment();
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);
    await input.setValue("Alpha");
    dispatchKey(input.element, "Enter");
    dispatchKey(input.element, "Enter");
    await nextTick();
    expect(createTagMock).toHaveBeenCalledTimes(1);
    expect((input.element as HTMLInputElement).disabled).toBe(true);
    expect(addTagButton(wrapper).attributes("disabled")).toBeDefined();
    expect(wrapper.get('button[type="submit"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('.form-actions button[type="button"]').attributes("disabled")).toBeDefined();
    expect(toggleButton(wrapper).attributes("disabled")).toBeDefined();
    expect(wrapper.text()).toContain("Adding tag...");

    request.reject(new ApiError(0, "network_error"));
    await vi.waitFor(() => expect(wrapper.text()).toContain("The media service is unavailable"));
    expect(chipNames(wrapper)).toEqual([]);
    expect((input.element as HTMLInputElement).value).toBe("Alpha");
    expect((input.element as HTMLInputElement).disabled).toBe(false);

    await input.setValue("Alpha");
    dispatchKey(input.element, "Enter");
    await vi.waitFor(() => expect(chipNames(wrapper)).toEqual(["Alpha"]));
    expect((input.element as HTMLInputElement).value).toBe("");
    wrapper.unmount();
  });

  it("disables controls while saving and ignores double submission", async () => {
    const request = deferred<MediaReferenceTagView[]>();
    setTagsMock.mockReturnValue(request.promise);
    const wrapper = mountAssignment();
    await toggleButton(wrapper).trigger("click");
    const form = wrapper.get("form");
    void form.trigger("submit");
    void form.trigger("submit");
    await nextTick();
    expect(setTagsMock).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain("Saving tags...");
    expect((textInput(wrapper).element as HTMLInputElement).disabled).toBe(true);
    expect(addTagButton(wrapper).attributes("disabled")).toBeDefined();
    expect(wrapper.get('button[type="submit"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('.form-actions button[type="button"]').attributes("disabled")).toBeDefined();

    request.resolve([]);
    await vi.waitFor(() => expect(toggleButton(wrapper).attributes("aria-expanded")).toBe("false"));
    wrapper.unmount();
  });

  it("enforces duplicate-before-cap ordering for 32 tags", async () => {
    const assigned = Array.from({ length: 32 }, (_, index) => ({
      id: `${String(index + 1).padStart(64, "0")}`,
      name: `Tag ${index + 1}`,
    }));
    const wrapper = mountAssignment({ assignedTags: assigned });
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);

    await input.setValue("Tag 1");
    dispatchKey(input.element, "Enter");
    await nextTick();
    expect(createTagMock).not.toHaveBeenCalled();
    expect(wrapper.find(".action-error").exists()).toBe(false);
    expect((input.element as HTMLInputElement).value).toBe("");

    await input.setValue("tag 1");
    dispatchKey(input.element, "Enter");
    await nextTick();
    expect(createTagMock).not.toHaveBeenCalled();
    expect(wrapper.find(".action-error").text()).toContain("A reference can have at most 32 tags.");
    expect((input.element as HTMLInputElement).value).toBe("tag 1");

    const tag32 = assigned[31]!;
    createTagMock.mockResolvedValue(tagView(tag32.id, "Tag 32"));
    await wrapper.get('button[aria-label="Remove tag Tag 32"]').trigger("click");
    expect((input.element as HTMLInputElement).value).toBe("tag 1");
    await input.setValue("tag 32");
    dispatchKey(input.element, "Enter");
    await vi.waitFor(() => expect(createTagMock).toHaveBeenCalledWith("tag 32"));
    await vi.waitFor(() => expect(chipNames(wrapper)).toHaveLength(32));
    expect(wrapper.find(".action-error").exists()).toBe(false);
    wrapper.unmount();
  });

  it("uses unique input labels and ids for multiple cards", async () => {
    const first = mountAssignment({ mediaId: "one", label: "One.png" });
    const second = mountAssignment({ mediaId: "two", label: "Two.png" });
    await toggleButton(first, "One.png").trigger("click");
    await toggleButton(second, "Two.png").trigger("click");
    const firstInput = textInput(first);
    const secondInput = textInput(second);
    expect(firstInput.attributes("id")).toBe("tag-assignment-input-one");
    expect(secondInput.attributes("id")).toBe("tag-assignment-input-two");
    expect(first.get('label[for="tag-assignment-input-one"]').text()).toBe("Add tag");
    expect(second.get('label[for="tag-assignment-input-two"]').text()).toBe("Add tag");
    expect(firstInput.attributes("aria-describedby")).toBe("tag-assignment-help-one");
    expect(secondInput.attributes("aria-describedby")).toBe("tag-assignment-help-two");
    first.unmount();
    second.unmount();
  });
});
