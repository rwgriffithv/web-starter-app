import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api";
import {
  MESSAGE_UNAVAILABLE_MESSAGE,
  MUTATION_TIMEOUT_MESSAGE,
  type GcResult,
  type GcRun,
} from "../admin-types";
import { fetchAdminMessageGcStatus, runAdminMessageGc } from "../admin-api";
import GcForm from "./GcForm.vue";

vi.mock("../admin-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../admin-api")>()),
  runAdminMessageGc: vi.fn<typeof runAdminMessageGc>(),
  fetchAdminMessageGcStatus: vi.fn<typeof fetchAdminMessageGcStatus>(),
}));

const runMock = vi.mocked(runAdminMessageGc);
const statusMock = vi.mocked(fetchAdminMessageGcStatus);

const COUNTS: GcResult = {
  deliveriesPurged: 1,
  messagesPurged: 2,
  emailJobsPurged: 3,
  audiencesPurged: 4,
  tombstonesCreated: 5,
  tombstonesPurged: 6,
  verificationHashesCleared: 7,
  moderationWarningsPurged: 8,
  moderationEventsPurged: 9,
};

function run(overrides: Partial<GcRun> = {}): GcRun {
  return {
    runId: "run-1",
    trigger: "manual",
    state: "running",
    startedAt: 1_700_000_000,
    updatedAt: 1_700_000_010,
    finishedAt: null,
    errorCode: null,
    result: COUNTS,
    ...overrides,
  };
}

function completedRun(overrides: Partial<GcRun> = {}): GcRun {
  return run({
    state: "completed",
    updatedAt: 1_700_000_020,
    finishedAt: 1_700_000_020,
    ...overrides,
  });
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

function mountForm(confirm = vi.fn<(message: string) => boolean>(() => true)): VueWrapper {
  return mount(GcForm, {
    props: { confirm, pollIntervalMs: 1500 },
  });
}

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

async function settle(): Promise<void> {
  await flushPromises();
  await flush();
}

function buttonByText(wrapper: VueWrapper, text: string) {
  const button = wrapper.findAll("button").find((item) => item.text().includes(text));
  if (button === undefined) throw new Error(`missing button containing ${text}`);
  return button;
}

beforeEach(() => {
  vi.useFakeTimers();
  runMock.mockReset();
  statusMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("GcForm", () => {
  it("loads a completed run on mount, renders all fields/counters, and emits completed once", async () => {
    const loaded = completedRun({ runId: "run-mounted", trigger: "periodic" });
    statusMock.mockResolvedValueOnce(loaded);

    const wrapper = mountForm();
    await settle();

    expect(statusMock).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted("completed")).toHaveLength(1);
    const text = wrapper.text();
    expect(text).toContain("run-mounted");
    expect(text).toContain("periodic");
    expect(text).toContain("completed");
    expect(text).toContain("Cleanup completed.");
    expect(text).toContain("Run ID");
    expect(text).toContain("Trigger");
    expect(text).toContain("State");
    expect(text).toContain("Started");
    expect(text).toContain("Updated");
    expect(text).toContain("Finished");
    expect(text).toContain("Error code");
    expect(text).toContain("Deliveries purged1");
    expect(text).toContain("Messages purged2");
    expect(text).toContain("Email jobs purged3");
    expect(text).toContain("Audiences purged4");
    expect(text).toContain("Tombstones created5");
    expect(text).toContain("Tombstones purged6");
    expect(text).toContain("Verification hashes cleared7");
    expect(text).toContain("Moderation warnings purged8");
    expect(text).toContain("Moderation events purged9");
    expect(buttonByText(wrapper, "Run cleanup").attributes("disabled")).toBeUndefined();

    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(statusMock).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted("completed")).toHaveLength(1);
  });

  it("disables trigger during initial load and an active run, and ignores mount state until resolved", async () => {
    const pending = deferred<GcRun | null>();
    statusMock.mockReturnValueOnce(pending.promise);
    const confirm = vi.fn<(message: string) => boolean>(() => true);
    const wrapper = mountForm(confirm);
    await flush();

    const loadingButton = buttonByText(wrapper, "Loading cleanup status");
    expect(loadingButton.attributes("disabled")).toBeDefined();
    await wrapper.get("form").trigger("submit");
    expect(confirm).not.toHaveBeenCalled();
    expect(runMock).not.toHaveBeenCalled();

    pending.resolve(run({ runId: "run-active" }));
    await settle();
    const runningButton = buttonByText(wrapper, "Cleanup running");
    expect(runningButton.attributes("disabled")).toBeDefined();
    expect(wrapper.text()).toContain("Cleanup is running");
    await wrapper.get("form").trigger("submit");
    expect(confirm).not.toHaveBeenCalled();
    expect(runMock).not.toHaveBeenCalled();
  });

  it("polls a triggered run single-flight until completed and emits once", async () => {
    const triggered = run({ runId: "run-poll" });
    const firstPoll = deferred<GcRun | null>();
    const finalRun = completedRun({ runId: "run-poll" });
    statusMock
      .mockResolvedValueOnce(null)
      .mockReturnValueOnce(firstPoll.promise)
      .mockResolvedValueOnce(finalRun);
    runMock.mockResolvedValueOnce({ success: true, run: triggered });

    const wrapper = mountForm();
    await settle();
    expect(wrapper.text()).toContain("No cleanup runs have been recorded yet.");
    expect(statusMock).toHaveBeenCalledTimes(1);

    await wrapper.get("form").trigger("submit");
    await settle();
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(statusMock).toHaveBeenCalledTimes(1);
    expect(buttonByText(wrapper, "Cleanup running").attributes("disabled")).toBeDefined();
    expect(wrapper.emitted("completed")).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1499);
    expect(statusMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(statusMock).toHaveBeenCalledTimes(2);

    // While the status request is pending no overlapping poll is scheduled.
    await vi.advanceTimersByTimeAsync(5000);
    expect(statusMock).toHaveBeenCalledTimes(2);

    firstPoll.resolve(run({ runId: "run-poll", updatedAt: 1_700_000_015 }));
    await settle();
    expect(wrapper.emitted("completed")).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1500);
    await settle();
    expect(statusMock).toHaveBeenCalledTimes(3);
    expect(wrapper.emitted("completed")).toHaveLength(1);
    expect(wrapper.text()).toContain("Cleanup completed.");
    expect(buttonByText(wrapper, "Run cleanup").attributes("disabled")).toBeUndefined();

    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(statusMock).toHaveBeenCalledTimes(3);
    expect(wrapper.emitted("completed")).toHaveLength(1);
  });

  it("handles a POST that immediately returns a completed run without polling", async () => {
    const terminal = completedRun({ runId: "run-fast" });
    statusMock.mockResolvedValueOnce(null);
    runMock.mockResolvedValueOnce({ success: true, run: terminal });

    const wrapper = mountForm();
    await settle();
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(wrapper.emitted("completed")).toHaveLength(1);
    expect(statusMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(statusMock).toHaveBeenCalledTimes(1);
  });

  it("shows distinct failed and interrupted copy, error code, and allows retrigger", async () => {
    statusMock.mockResolvedValueOnce(
      run({
        runId: "run-failed",
        state: "failed",
        updatedAt: 1_700_000_020,
        finishedAt: 1_700_000_020,
        errorCode: "gc_error",
      }),
    );
    const failed = mountForm();
    await settle();
    const failedText = failed.text();
    expect(failedText).toContain("run-failed");
    expect(failedText).toContain("failed");
    expect(failedText).toContain("gc_error");
    expect(failedText).toContain("Cleanup failed before finishing");
    expect(buttonByText(failed, "Run cleanup").attributes("disabled")).toBeUndefined();

    statusMock.mockResolvedValueOnce(
      run({
        runId: "run-interrupted",
        state: "interrupted",
        updatedAt: 1_700_000_020,
        finishedAt: 1_700_000_020,
        errorCode: "interrupted",
      }),
    );
    const interrupted = mountForm();
    await settle();
    const interruptedText = interrupted.text();
    expect(interruptedText).toContain("run-interrupted");
    expect(interruptedText).toContain("interrupted");
    expect(interruptedText).toContain("Cleanup was interrupted before finishing");
    expect(interruptedText).not.toContain("Cleanup failed before finishing");
    expect(buttonByText(interrupted, "Run cleanup").attributes("disabled")).toBeUndefined();

    runMock.mockResolvedValueOnce({ success: true, run: completedRun({ runId: "run-retry" }) });
    await failed.get("form").trigger("submit");
    await settle();
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(failed.text()).toContain("run-retry");
  });

  it("probes GET once after a POST timeout and adopts a running status", async () => {
    statusMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(run({ runId: "run-probed" }))
      .mockResolvedValueOnce(completedRun({ runId: "run-probed" }));
    runMock.mockResolvedValueOnce({
      success: false,
      error: MUTATION_TIMEOUT_MESSAGE,
      probeStatus: true,
    });

    const wrapper = mountForm();
    await settle();
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(runMock).toHaveBeenCalledTimes(1);
    expect(statusMock).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain("run-probed");
    expect(buttonByText(wrapper, "Cleanup running").attributes("disabled")).toBeDefined();
    expect(wrapper.text()).not.toContain(MUTATION_TIMEOUT_MESSAGE);

    await vi.advanceTimersByTimeAsync(1500);
    await settle();
    expect(statusMock).toHaveBeenCalledTimes(3);
    expect(wrapper.emitted("completed")).toHaveLength(1);
    expect(wrapper.text()).toContain("Cleanup completed.");
  });

  it("declares failure after one failed probe and allows retry", async () => {
    statusMock.mockResolvedValueOnce(null).mockRejectedValueOnce(new ApiError(503, "unavailable"));
    runMock.mockResolvedValueOnce({
      success: false,
      error: MESSAGE_UNAVAILABLE_MESSAGE,
      probeStatus: true,
    });

    const wrapper = mountForm();
    await settle();
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(statusMock).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain(MESSAGE_UNAVAILABLE_MESSAGE);
    expect(buttonByText(wrapper, "Run cleanup").attributes("disabled")).toBeUndefined();
    expect(wrapper.emitted("completed")).toBeUndefined();
  });

  it("shows a thrown POST error without probing", async () => {
    statusMock.mockResolvedValueOnce(null);
    runMock.mockRejectedValueOnce(new ApiError(500, "internal_error"));

    const wrapper = mountForm();
    await settle();
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(statusMock).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain(MESSAGE_UNAVAILABLE_MESSAGE);
  });

  it("does not probe after a non-transient POST failure", async () => {
    statusMock.mockResolvedValueOnce(null);
    runMock.mockResolvedValueOnce({
      success: false,
      error: "Request rejected.",
      probeStatus: false,
    });

    const wrapper = mountForm();
    await settle();
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(statusMock).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).toContain("Request rejected.");
  });

  it("preserves the last known run on poll errors and retries status explicitly", async () => {
    const active = run({ runId: "run-preserved" });
    statusMock
      .mockResolvedValueOnce(active)
      .mockRejectedValueOnce(new ApiError(503, "unavailable"))
      .mockResolvedValueOnce(completedRun({ runId: "run-preserved" }));

    const wrapper = mountForm();
    await settle();

    await vi.advanceTimersByTimeAsync(1500);
    await settle();
    expect(statusMock).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain("run-preserved");
    expect(wrapper.text()).toContain("running");
    expect(wrapper.text()).toContain(MESSAGE_UNAVAILABLE_MESSAGE);
    expect(buttonByText(wrapper, "Retry status")).toBeDefined();

    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(statusMock).toHaveBeenCalledTimes(2);

    await buttonByText(wrapper, "Retry status").trigger("click");
    await settle();
    expect(statusMock).toHaveBeenCalledTimes(3);
    expect(wrapper.text()).not.toContain(MESSAGE_UNAVAILABLE_MESSAGE);
    expect(wrapper.text()).toContain("Cleanup completed.");
    expect(wrapper.emitted("completed")).toHaveLength(1);
  });

  it("aborts and ignores an in-flight POST on unmount", async () => {
    statusMock.mockResolvedValueOnce(null);
    const pending = deferred<Awaited<ReturnType<typeof runAdminMessageGc>>>();
    runMock.mockReturnValueOnce(pending.promise);

    const wrapper = mountForm();
    await settle();
    await wrapper.get("form").trigger("submit");
    await flush();
    const signal = runMock.mock.calls[0]?.[0];
    expect(signal?.aborted).toBe(false);
    expect(wrapper.emitted("completed")).toBeUndefined();

    wrapper.unmount();
    expect(signal?.aborted).toBe(true);
    pending.resolve({ success: true, run: completedRun({ runId: "run-stale" }) });
    await settle();
    expect(wrapper.emitted("completed")).toBeUndefined();
    expect(wrapper.text()).not.toContain("run-stale");
  });

  it("aborts and ignores an in-flight poll on unmount", async () => {
    statusMock
      .mockResolvedValueOnce(run({ runId: "run-poll-abort" }))
      .mockReturnValueOnce(deferred<GcRun | null>().promise);

    const wrapper = mountForm();
    await settle();
    await vi.advanceTimersByTimeAsync(1500);
    expect(statusMock).toHaveBeenCalledTimes(2);
    const pollSignal = statusMock.mock.calls[1]?.[0];
    expect(pollSignal?.aborted).toBe(false);

    wrapper.unmount();
    expect(pollSignal?.aborted).toBe(true);
    await settle();
    expect(wrapper.emitted("completed")).toBeUndefined();
  });
});
