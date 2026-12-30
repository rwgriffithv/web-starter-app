import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api";
import { fetchAdminEmailJobs, retryAdminEmailJob } from "../admin-api";
import { INVALID_EMAIL_STATE_MESSAGE, NOT_FOUND_MESSAGE, type AdminEmailJob } from "../admin-types";
import EmailJobsList from "./EmailJobsList.vue";

vi.mock("../admin-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../admin-api")>()),
  fetchAdminEmailJobs: vi.fn<typeof fetchAdminEmailJobs>(),
  retryAdminEmailJob: vi.fn<typeof retryAdminEmailJob>(),
}));

const fetchMock = vi.mocked(fetchAdminEmailJobs);
const retryMock = vi.mocked(retryAdminEmailJob);

function job(id: string, overrides: Partial<AdminEmailJob> = {}): AdminEmailJob {
  return {
    id,
    purpose: "notification",
    state: "failed",
    attempts: 3,
    nextAttemptAt: null,
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_050,
    skipReason: null,
    lastError: "smtp_unavailable",
    sentAt: null,
    ...overrides,
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function buttonByText(wrapper: VueWrapper, text: string) {
  const button = wrapper.findAll("button").find((item) => item.text().trim() === text);
  if (button === undefined) throw new Error(`missing button with text ${text}`);
  return button;
}

beforeEach(() => {
  fetchMock.mockReset();
  retryMock.mockReset();
});

describe("EmailJobsList", () => {
  it("shows loading then renders failed job rows without sensitive fields", async () => {
    const pending = deferred<Awaited<ReturnType<typeof fetchAdminEmailJobs>>>();
    fetchMock.mockReturnValueOnce(pending.promise);

    const wrapper = mount(EmailJobsList, { props: { pageSize: 5 } });
    expect(wrapper.text()).toContain("Loading failed email jobs...");

    pending.resolve({
      jobs: [
        job("job-1", {
          purpose: "digest",
          attempts: 4,
          lastError: "smtp_down",
          updatedAt: 1_700_000_000,
        }),
      ],
      nextCursor: "cursor-2",
    });
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith({ state: "failed", limit: 5 }, expect.any(AbortSignal));
    const text = wrapper.text();
    expect(text).toContain("digest");
    expect(text).toContain("failed");
    expect(text).toContain("Attempts: 4");
    expect(text).toContain("Last error: smtp_down");
    expect(text).not.toContain("http");
    expect(text).not.toContain("token");
    expect(buttonByText(wrapper, "Previous").attributes("disabled")).toBeDefined();
    expect(buttonByText(wrapper, "Next").attributes("disabled")).toBeUndefined();
  });

  it("renders an empty state", async () => {
    fetchMock.mockResolvedValueOnce({ jobs: [], nextCursor: null });
    const wrapper = mount(EmailJobsList);
    await flushPromises();
    expect(wrapper.text()).toContain("No failed email jobs.");
  });

  it("renders a mapped error state and reloads from the retry button", async () => {
    fetchMock
      .mockRejectedValueOnce(new ApiError(429, "rate_limited"))
      .mockResolvedValueOnce({ jobs: [job("job-1")], nextCursor: null });

    const wrapper = mount(EmailJobsList);
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain("Too many requests");

    await buttonByText(wrapper, "Retry loading").trigger("click");
    await flushPromises();
    expect(wrapper.text()).not.toContain("Too many requests");
    expect(wrapper.text()).toContain("notification");
  });

  it("paginates with opaque cursors and previous navigation", async () => {
    fetchMock
      .mockResolvedValueOnce({ jobs: [job("job-1")], nextCursor: "cursor-2" })
      .mockResolvedValueOnce({
        jobs: [job("job-2", { purpose: "second-page-notification" })],
        nextCursor: null,
      })
      .mockResolvedValueOnce({ jobs: [job("job-1")], nextCursor: "cursor-2" });

    const wrapper = mount(EmailJobsList, { props: { pageSize: 5 } });
    await flushPromises();
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      { state: "failed", limit: 5 },
      expect.any(AbortSignal),
    );

    await buttonByText(wrapper, "Next").trigger("click");
    await flushPromises();
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      { state: "failed", limit: 5, cursor: "cursor-2" },
      expect.any(AbortSignal),
    );
    expect(wrapper.text()).toContain("second-page-notification");
    expect(buttonByText(wrapper, "Next").attributes("disabled")).toBeDefined();
    expect(buttonByText(wrapper, "Previous").attributes("disabled")).toBeUndefined();

    await buttonByText(wrapper, "Previous").trigger("click");
    await flushPromises();
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      { state: "failed", limit: 5 },
      expect.any(AbortSignal),
    );
    expect(wrapper.text()).toContain("notification");
  });

  it("disables a retrying row, reloads the list, and emits retried on success", async () => {
    fetchMock
      .mockResolvedValueOnce({ jobs: [job("job-1")], nextCursor: null })
      .mockResolvedValueOnce({ jobs: [], nextCursor: null });
    const pending = deferred<Awaited<ReturnType<typeof retryAdminEmailJob>>>();
    retryMock.mockReturnValueOnce(pending.promise);

    const wrapper = mount(EmailJobsList);
    await flushPromises();

    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(retryMock).toHaveBeenCalledWith("job-1");
    const pendingButton = buttonByText(wrapper, "Retrying...");
    expect(pendingButton.attributes("disabled")).toBeDefined();

    pending.resolve({ success: true });
    await flushPromises();
    expect(wrapper.emitted("retried")).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain("No failed email jobs.");
    expect(wrapper.find("button").exists()).toBe(false);
  });

  it("maps retry failures safely and re-enables the row", async () => {
    fetchMock.mockResolvedValue({ jobs: [job("job-1")], nextCursor: null });
    retryMock.mockResolvedValueOnce({
      success: false,
      error: INVALID_EMAIL_STATE_MESSAGE,
    });

    const wrapper = mount(EmailJobsList);
    await flushPromises();
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(wrapper.text()).toContain(INVALID_EMAIL_STATE_MESSAGE);
    expect(wrapper.emitted("retried")).toBeUndefined();
    expect(buttonByText(wrapper, "Retry").attributes("disabled")).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    retryMock.mockRejectedValueOnce(new ApiError(404, "not_found"));
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain(NOT_FOUND_MESSAGE);
    expect(buttonByText(wrapper, "Retry").attributes("disabled")).toBeUndefined();
  });
});
