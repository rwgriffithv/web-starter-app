import { mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaReferenceTagView } from "@/lib/media-admin-types";
import { ApiError, setLibraryItemTags } from "../api";
import MediaTagAssignment from "./MediaTagAssignment.vue";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  setLibraryItemTags:
    vi.fn<
      (mediaId: string, tagIds: string[], tagNames?: string[]) => Promise<MediaReferenceTagView[]>
    >(),
}));

const setTagsMock = vi.mocked(setLibraryItemTags);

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

function dispatchPaste(target: Element, text: string): Event {
  const event =
    typeof ClipboardEvent === "undefined"
      ? new Event("paste", { bubbles: true, cancelable: true })
      : new ClipboardEvent("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { getData: (type: string) => (type === "text/plain" ? text : "") },
  });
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
  setTagsMock.mockReset();
  document.body.innerHTML = "";
});

describe("MediaTagAssignment", () => {
  it("renders closed state and keeps an open draft across props refreshes", async () => {
    const wrapper = mountAssignment({
      assignedTags: [{ id: "a".repeat(64), name: "Alpha" }],
    });
    expect(wrapper.get('.media-tag-assigned[aria-label="Tags for One.png"]').text()).toBe("Alpha");

    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);
    expect(document.activeElement).toBe(input.element);

    await input.setValue("Beta");
    dispatchKey(input.element, "Enter");
    await nextTick();
    expect(chipNames(wrapper)).toEqual(["Alpha", "Beta"]);

    await wrapper.setProps({
      assignedTags: [{ id: "b".repeat(64), name: "Gamma" }],
    });
    expect(wrapper.text()).toContain("Gamma");
    expect(chipNames(wrapper)).toEqual(["Alpha", "Beta"]);

    await wrapper.get('button[aria-label="Remove tag Alpha"]').trigger("click");
    expect(chipNames(wrapper)).toEqual(["Beta"]);
    expect(document.activeElement).toBe(input.element);

    await wrapper.get('.form-actions button[type="button"]').trigger("click");
    expect(toggleButton(wrapper).attributes("aria-expanded")).toBe("false");
    expect(wrapper.get('.media-tag-assigned[aria-label="Tags for One.png"]').text()).toBe("Gamma");
    expect(document.activeElement).toBe(toggleButton(wrapper).element);

    await toggleButton(wrapper).trigger("click");
    expect(chipNames(wrapper)).toEqual(["Gamma"]);
    wrapper.unmount();
  });

  it("commits comma, semicolon, Enter, and Add tag without inserting delimiters", async () => {
    const wrapper = mountAssignment();
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);

    await input.setValue("One");
    const comma = dispatchKey(input.element, ",");
    await nextTick();
    expect(comma.defaultPrevented).toBe(true);
    expect((input.element as HTMLInputElement).value).toBe("");

    await input.setValue(" Two ");
    const semicolon = dispatchKey(input.element, ";");
    await nextTick();
    expect(semicolon.defaultPrevented).toBe(true);

    await input.setValue("Three");
    const enter = dispatchKey(input.element, "Enter");
    await nextTick();
    expect(enter.defaultPrevented).toBe(true);

    await input.setValue("Four");
    await addTagButton(wrapper).trigger("click");

    expect(chipNames(wrapper)).toEqual(["One", "Two", "Three", "Four"]);
    expect((input.element as HTMLInputElement).value).toBe("");
    expect(setTagsMock).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("ignores separator and Enter keys during IME composition", async () => {
    const wrapper = mountAssignment();
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);
    await input.setValue("Japanese");

    expect(dispatchKey(input.element, "Enter", { isComposing: true }).defaultPrevented).toBe(false);
    expect(dispatchKey(input.element, ",", { isComposing: true }).defaultPrevented).toBe(false);
    expect(dispatchKey(input.element, ";", { keyCode: 229 }).defaultPrevented).toBe(false);
    await nextTick();
    expect(chipNames(wrapper)).toEqual([]);
    expect((input.element as HTMLInputElement).value).toBe("Japanese");
    wrapper.unmount();
  });

  it("splits delimited paste text and leaves plain single-line paste to native input", async () => {
    const wrapper = mountAssignment();
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);

    const pasted = dispatchPaste(
      input.element,
      " Alpha , Beta;\n\n Gamma\r\nDelta\u2028Epsilon\u2029Zeta\u2029 ",
    );
    expect(pasted.defaultPrevented).toBe(true);
    await nextTick();
    expect(chipNames(wrapper)).toEqual(["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"]);

    const plain = dispatchPaste(input.element, "Smith John");
    expect(plain.defaultPrevented).toBe(false);
    await input.setValue("Smith John");
    expect((input.element as HTMLInputElement).value).toBe("Smith John");

    const literal = dispatchPaste(input.element, "Topic: Media，其他；分号");
    expect(literal.defaultPrevented).toBe(false);
    await input.setValue("Topic: Media，其他；分号");
    expect((input.element as HTMLInputElement).value).toBe("Topic: Media，其他；分号");
    wrapper.unmount();
  });

  it("suppresses exact duplicates and exact existing matches but keeps case variants pending", async () => {
    const existingId = "a".repeat(64);
    const wrapper = mountAssignment({
      assignedTags: [{ id: existingId, name: "Hero" }],
    });
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);

    await input.setValue("Hero");
    dispatchKey(input.element, "Enter");
    await input.setValue("New");
    dispatchKey(input.element, "Enter");
    await input.setValue("New");
    dispatchKey(input.element, "Enter");
    await input.setValue("hero");
    dispatchKey(input.element, "Enter");
    await nextTick();

    expect(chipNames(wrapper)).toEqual(["Hero", "New", "hero"]);

    await input.setValue("Hero,New,hero");
    setTagsMock.mockResolvedValue([
      { id: existingId, name: "Hero" },
      { id: "b".repeat(64), name: "New" },
    ]);
    await wrapper.get("form").trigger("submit");
    await nextTick();
    expect(setTagsMock).toHaveBeenCalledWith("media-one", [existingId], ["New", "hero"]);
    expect(wrapper.findAll(".media-tag-assigned li").map((node) => node.text())).toEqual([
      "Hero",
      "New",
    ]);
    wrapper.unmount();
  });

  it("removes existing and pending chips and allows a removed existing name to be retyped", async () => {
    const alphaId = "a".repeat(64);
    const betaId = "b".repeat(64);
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
    await nextTick();

    await wrapper.get('button[aria-label="Remove tag Alpha"]').trigger("click");
    await wrapper.get('button[aria-label="Remove tag Pending"]').trigger("click");
    expect(chipNames(wrapper)).toEqual(["Beta"]);

    await input.setValue("Alpha");
    dispatchKey(input.element, "Enter");
    await nextTick();
    expect(chipNames(wrapper)).toEqual(["Beta", "Alpha"]);
    wrapper.unmount();
  });

  it("sends kept ids and flushed pending names on save and collapses the response", async () => {
    const alphaId = "a".repeat(64);
    const responseTags = [
      { id: alphaId, name: "Alpha" },
      { id: "c".repeat(64), name: "hero" },
    ];
    setTagsMock.mockResolvedValue(responseTags);
    const wrapper = mountAssignment({
      assignedTags: [{ id: alphaId, name: "Alpha" }],
    });
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);
    await input.setValue("Hero, New");
    await wrapper.get('button[type="submit"]').trigger("click");
    await vi.waitFor(() => expect(setTagsMock).toHaveBeenCalled());
    expect(setTagsMock).toHaveBeenCalledWith("media-one", [alphaId], ["Hero", "New"]);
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

  it("clears all tags by sending both arrays empty", async () => {
    const alphaId = "a".repeat(64);
    setTagsMock.mockResolvedValue([]);
    const wrapper = mountAssignment({
      assignedTags: [{ id: alphaId, name: "Alpha" }],
    });
    await toggleButton(wrapper).trigger("click");
    await wrapper.get('button[aria-label="Remove tag Alpha"]').trigger("click");
    await wrapper.get('button[type="submit"]').trigger("click");
    await vi.waitFor(() => expect(setTagsMock).toHaveBeenCalled());
    expect(setTagsMock).toHaveBeenCalledWith("media-one", [], []);
    await vi.waitFor(() => expect(wrapper.text()).toContain("No tags"));
    wrapper.unmount();
  });

  it("keeps the draft and error copy after a failed save", async () => {
    const alphaId = "a".repeat(64);
    setTagsMock.mockRejectedValue(new ApiError(400, "invalid_tag_name"));
    const wrapper = mountAssignment({
      assignedTags: [{ id: alphaId, name: "Alpha" }],
    });
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);
    await input.setValue("Keep");
    dispatchKey(input.element, "Enter");
    await nextTick();
    await input.setValue("Typed");
    await wrapper.get('button[type="submit"]').trigger("click");
    await vi.waitFor(() =>
      expect(wrapper.text()).toContain(
        "Tag names must be 1–64 characters and cannot contain commas, semicolons, control, or line separator characters.",
      ),
    );
    expect(toggleButton(wrapper).attributes("aria-expanded")).toBe("true");
    expect(chipNames(wrapper)).toEqual(["Alpha", "Keep", "Typed"]);
    expect((input.element as HTMLInputElement).value).toBe("");
    expect(wrapper.emitted("changed")).toBeUndefined();
    wrapper.unmount();
  });

  it("disables controls while pending and ignores double submission", async () => {
    const request = deferred<MediaReferenceTagView[]>();
    setTagsMock.mockReturnValue(request.promise);
    const wrapper = mountAssignment();
    await toggleButton(wrapper).trigger("click");
    const input = textInput(wrapper);
    await input.setValue("Alpha");
    dispatchKey(input.element, "Enter");
    await nextTick();

    const form = wrapper.get("form");
    void form.trigger("submit");
    void form.trigger("submit");
    await nextTick();
    expect(setTagsMock).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain("Saving tags...");
    expect((input.element as HTMLInputElement).disabled).toBe(true);
    expect(addTagButton(wrapper).attributes("disabled")).toBeDefined();
    expect(
      wrapper.get('button[aria-label="Remove tag Alpha"]').attributes("disabled"),
    ).toBeDefined();
    expect(wrapper.get('.form-actions button[type="button"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('button[type="submit"]').attributes("disabled")).toBeDefined();

    request.resolve([]);
    await vi.waitFor(() => expect(toggleButton(wrapper).attributes("aria-expanded")).toBe("false"));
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
