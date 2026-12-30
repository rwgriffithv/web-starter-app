import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { DELETED_E2EE_HISTORY_MESSAGE } from "../errors";
import E2eeMessageContent from "./E2eeMessageContent.vue";

function mountContent(overrides: Record<string, unknown> = {}) {
  return mount(E2eeMessageContent, {
    props: {
      envelope: "ciphertext",
      sourceApp: "app",
      groupId: "group-1",
      viewerAuthSub: "viewer-1",
      ownWrap: null,
      ...overrides,
    },
  });
}

describe("E2eeMessageContent", () => {
  it("shows the intentional unrecoverable notice for deleted E2EE groups", async () => {
    const wrapper = mountContent({ groupDeleted: true });
    await flushPromises();

    expect(wrapper.text()).toContain(DELETED_E2EE_HISTORY_MESSAGE);
    expect(wrapper.text()).not.toContain("repair");
    expect(wrapper.text()).not.toContain("restore");
    expect(wrapper.text()).not.toContain("Decrypting");
  });

  it("keeps missing-wrap copy separate from deleted-group copy", async () => {
    const wrapper = mountContent({ groupDeleted: false });
    await flushPromises();

    expect(wrapper.text()).toContain("no conversation key is available");
    expect(wrapper.text()).not.toContain(DELETED_E2EE_HISTORY_MESSAGE);
  });
});
