import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, readSessionProbe } from "../api";
import SessionProbe from "./SessionProbe.vue";

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return {
    ...actual,
    readSessionProbe: vi.fn<typeof actual.readSessionProbe>(),
  };
});

const readSessionProbeMock = vi.mocked(readSessionProbe);

beforeEach(() => {
  readSessionProbeMock.mockReset();
});

describe("SessionProbe", () => {
  it("reports unauthenticated when the session probe succeeds with 200 unauthenticated", async () => {
    readSessionProbeMock.mockResolvedValueOnce({
      authenticated: false,
      username: null,
      isAdmin: false,
    });
    const wrapper = mount(SessionProbe);

    await wrapper.get("button").trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Not authenticated.");
  });

  it("distinguishes a 503 auth_unavailable response from unauthenticated", async () => {
    readSessionProbeMock.mockRejectedValueOnce(new ApiError(503, "auth_unavailable"));
    const wrapper = mount(SessionProbe);

    await wrapper.get("button").trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Session service is unavailable.");
    expect(wrapper.text()).not.toContain("Not authenticated.");
  });

  it("reports a generic failure for other probe errors", async () => {
    readSessionProbeMock.mockRejectedValueOnce(new ApiError(500, "internal_error"));
    const wrapper = mount(SessionProbe);

    await wrapper.get("button").trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Session probe failed.");
  });
});
