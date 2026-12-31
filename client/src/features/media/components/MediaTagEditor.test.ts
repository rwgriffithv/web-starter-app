import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaTagListInput, MediaTagPageView, MediaTagView } from "@/lib/media-admin-types";
import { createLibraryTag, deleteLibraryTag, fetchLibraryTagPage, renameLibraryTag } from "../api";
import MediaTagEditor from "./MediaTagEditor.vue";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  createLibraryTag: vi.fn<(name: string) => Promise<MediaTagView>>(),
  deleteLibraryTag: vi.fn<(tagId: string) => Promise<void>>(),
  fetchLibraryTagPage:
    vi.fn<(input?: MediaTagListInput, signal?: AbortSignal) => Promise<MediaTagPageView>>(),
  renameLibraryTag: vi.fn<(tagId: string, name: string) => Promise<MediaTagView>>(),
}));

const createTagMock = vi.mocked(createLibraryTag);
const deleteTagMock = vi.mocked(deleteLibraryTag);
const fetchTagsMock = vi.mocked(fetchLibraryTagPage);
const renameTagMock = vi.mocked(renameLibraryTag);

function tagView(id: string, name: string): MediaTagView {
  return {
    id,
    name,
    namespace: "web-starter-app",
    referenceCount: 1,
    createdAt: "",
    updatedAt: "",
  };
}

beforeEach(() => {
  createTagMock.mockReset();
  deleteTagMock.mockReset();
  fetchTagsMock.mockReset();
  renameTagMock.mockReset();
});

describe("MediaTagEditor", () => {
  it("reuses an existing normalized tag, reports the ready notice, and refreshes the list", async () => {
    const tag = tagView("a".repeat(64), "Hero");
    createTagMock.mockResolvedValue(tag);
    fetchTagsMock.mockResolvedValue({ items: [tag], total: 1, limit: 20, offset: 0 });
    const wrapper = mount(MediaTagEditor, {
      props: { initialTags: [], initialTotal: 0 },
    });
    await wrapper.get('input[id="media-tag-create-input"]').setValue("Hero");
    await wrapper.get("form.media-tag-create").trigger("submit");
    await flushPromises();

    expect(createTagMock).toHaveBeenCalledWith("Hero");
    expect(fetchTagsMock).toHaveBeenCalledWith({ offset: 0, limit: 20 });
    expect(wrapper.text()).toContain("Tag ready.");
    expect(
      (wrapper.get('input[aria-label="Rename tag Hero"]').element as HTMLInputElement).value,
    ).toBe("Hero");
    expect(wrapper.emitted("changed")).toHaveLength(1);
    wrapper.unmount();
  });

  it("clears the active search input and state when parent props refresh the list", async () => {
    const tag = tagView("a".repeat(64), "Hero");
    fetchTagsMock.mockResolvedValue({ items: [tag], total: 1, limit: 20, offset: 0 });
    const wrapper = mount(MediaTagEditor, {
      props: { initialTags: [], initialTotal: 0 },
    });
    await wrapper.get('input[id="media-tag-search-input"]').setValue("hero");
    await wrapper.get("form.media-tag-search").trigger("submit");
    await flushPromises();

    expect(wrapper.text()).toContain("Clear search");
    await wrapper.setProps({ initialTags: [tag], initialTotal: 1 });
    await flushPromises();

    expect(
      (wrapper.get('input[id="media-tag-search-input"]').element as HTMLInputElement).value,
    ).toBe("");
    expect(wrapper.text()).not.toContain("Clear search");
    expect(wrapper.find('input[aria-label="Rename tag Hero"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
