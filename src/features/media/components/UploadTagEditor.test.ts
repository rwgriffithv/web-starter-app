import { mount } from "@vue/test-utils";
import { defineComponent, h } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaTagView } from "@/lib/media-admin-types";
import { ApiError, createLibraryTag } from "../api";
import { useTagDraft } from "../composables/useTagDraft";
import UploadTagEditor from "./UploadTagEditor.vue";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  createLibraryTag: vi.fn<(name: string) => Promise<MediaTagView>>(),
}));

const createTagMock = vi.mocked(createLibraryTag);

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

beforeEach(() => {
  createTagMock.mockReset();
  document.body.innerHTML = "";
});

describe("UploadTagEditor", () => {
  it("creates and removes chips with context copy and unique input ids", async () => {
    const id = "a".repeat(64);
    createTagMock.mockResolvedValue(tagView(id, "Hero"));
    const draft = useTagDraft();
    const secondDraft = useTagDraft();
    const host = defineComponent({
      setup() {
        return () =>
          h("div", [
            h(UploadTagEditor, { draft, context: "library" }),
            h(UploadTagEditor, { draft: secondDraft, context: "picker" }),
          ]);
      },
    });
    const mounted = mount(host, { attachTo: document.body });
    const wrapper = mounted.findAllComponents(UploadTagEditor)[0]!;
    const second = mounted.findAllComponents(UploadTagEditor)[1]!;

    expect(wrapper.text()).toContain("Tags for new library entries");
    expect(wrapper.text()).toContain("every accepted file in this upload selection");
    expect(second.text()).toContain("Tags for the new library entry");
    expect(second.text()).toContain("background target stays untagged");
    expect(wrapper.get("label").text()).toBe("Add tag");
    expect(wrapper.findAll(".media-tag-chip")).toHaveLength(0);
    const firstInput = wrapper.get('input[type="text"]');
    const secondInput = second.get('input[type="text"]');
    expect(firstInput.attributes("id")).not.toBe(secondInput.attributes("id"));
    expect(firstInput.attributes("aria-describedby")).toMatch(/-upload-tag-help$/);

    await firstInput.setValue(" Hero ");
    await firstInput.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(createTagMock).toHaveBeenCalledWith("Hero"));
    await vi.waitFor(() => expect(wrapper.find(".media-tag-chip-name").text()).toBe("Hero"));
    expect((firstInput.element as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(firstInput.element);

    await wrapper.get('button[aria-label="Remove tag Hero"]').trigger("click");
    expect(wrapper.find(".media-tag-chip").exists()).toBe(false);
    expect(draft.tags).toEqual([]);
    expect(document.activeElement).toBe(firstInput.element);
    mounted.unmount();
  });

  it("keeps input and chips after create failure and retries", async () => {
    const id = "b".repeat(64);
    createTagMock
      .mockRejectedValueOnce(new ApiError(400, "invalid_tag_name"))
      .mockResolvedValueOnce(tagView(id, "Valid"));
    const draft = useTagDraft();
    draft.reset([{ id: "c".repeat(64), name: "Keep" }]);
    const wrapper = mount(UploadTagEditor, {
      props: { draft, context: "library" },
      attachTo: document.body,
    });
    const input = wrapper.get('input[type="text"]');
    await input.setValue("Bad");
    await wrapper.get(".media-tag-entry-row button").trigger("click");
    await vi.waitFor(() =>
      expect(wrapper.find(".action-error").text()).toContain(
        "Tag names must be 1–64 characters with no control or line separator characters.",
      ),
    );
    expect(wrapper.findAll(".media-tag-chip-name").map((node) => node.text())).toEqual(["Keep"]);
    expect((input.element as HTMLInputElement).value).toBe("Bad");

    await input.setValue("Valid");
    await input.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() =>
      expect(wrapper.findAll(".media-tag-chip-name").map((node) => node.text())).toEqual([
        "Keep",
        "Valid",
      ]),
    );
    expect(wrapper.find(".action-error").exists()).toBe(false);
    wrapper.unmount();
  });

  it("locks input, add, and remove controls while pending or externally disabled", async () => {
    const request = deferred<MediaTagView>();
    createTagMock.mockReturnValue(request.promise);
    const draft = useTagDraft();
    draft.reset([{ id: "c".repeat(64), name: "Keep" }]);
    const wrapper = mount(UploadTagEditor, {
      props: { draft, context: "library", disabled: true },
      attachTo: document.body,
    });
    const input = wrapper.get('input[type="text"]');
    expect(input.attributes("disabled")).toBeDefined();
    expect(wrapper.get(".media-tag-entry-row button").attributes("disabled")).toBeDefined();
    expect(
      wrapper.get('button[aria-label="Remove tag Keep"]').attributes("disabled"),
    ).toBeDefined();
    await wrapper.setProps({ disabled: false });

    await input.setValue("Pending");
    await input.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(createTagMock).toHaveBeenCalledTimes(1));
    expect(input.attributes("disabled")).toBeDefined();
    expect(wrapper.text()).toContain("Adding tag...");
    expect(
      wrapper.get('button[aria-label="Remove tag Keep"]').attributes("disabled"),
    ).toBeDefined();

    request.resolve(tagView("d".repeat(64), "Pending"));
    await vi.waitFor(() =>
      expect(wrapper.findAll(".media-tag-chip-name").map((node) => node.text())).toEqual([
        "Keep",
        "Pending",
      ]),
    );
    expect(input.attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });
});
