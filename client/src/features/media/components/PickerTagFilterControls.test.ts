import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaPickerTagPage, MediaTagListInput } from "@/lib/media-admin-types";
import { listPickerTags } from "../api";
import PickerTagFilterControls from "./PickerTagFilterControls.vue";

vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  listPickerTags:
    vi.fn<(input?: MediaTagListInput, signal?: AbortSignal) => Promise<MediaPickerTagPage>>(),
}));

const listTagsMock = vi.mocked(listPickerTags);

function tagPage(name: string): MediaPickerTagPage {
  return {
    items: [{ id: "a".repeat(64), name, referenceCount: 0 }],
    total: 1,
    limit: 20,
    offset: 0,
  };
}

beforeEach(() => {
  listTagsMock.mockReset();
});

describe("PickerTagFilterControls", () => {
  it("refreshes preloaded tag options on mount so deleted tags disappear", async () => {
    listTagsMock.mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 });
    const wrapper = mount(PickerTagFilterControls, {
      props: {
        initialTags: tagPage("Deleted"),
        selectedTagId: "",
      },
    });

    expect(wrapper.text()).toContain("Deleted");
    await flushPromises();
    expect(listTagsMock).toHaveBeenCalledWith({ offset: 0, limit: 20 }, expect.any(AbortSignal));
    expect(wrapper.text()).not.toContain("Deleted");
    expect(wrapper.text()).toContain("No tags available.");
    wrapper.unmount();
  });

  it("syncs refreshed tag props while mounted", async () => {
    listTagsMock.mockResolvedValue({ items: [], total: 0, limit: 20, offset: 0 });
    const wrapper = mount(PickerTagFilterControls, {
      props: {
        initialTags: tagPage("Deleted"),
        selectedTagId: "",
      },
    });
    await flushPromises();

    await wrapper.setProps({ initialTags: tagPage("Current") });
    expect(wrapper.text()).toContain("Current");
    expect(wrapper.text()).not.toContain("Deleted");
    wrapper.unmount();
  });
});
