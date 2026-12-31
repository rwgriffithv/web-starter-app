import { flushPromises, mount, RouterLinkStub } from "@vue/test-utils";
import { defineComponent } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api";
import {
  fetchAdminMessageGcStatus,
  fetchAdminMessagesPage,
  type AdminMessagesPageData,
} from "../admin-api";
import { MESSAGE_UNAVAILABLE_MESSAGE, type GcRun, type MessageStats } from "../admin-types";
import AdminMessagesView from "./AdminMessagesView.vue";

vi.mock("../admin-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../admin-api")>()),
  fetchAdminMessagesPage: vi.fn<typeof fetchAdminMessagesPage>(),
  fetchAdminMessageGcStatus: vi.fn<typeof fetchAdminMessageGcStatus>(),
}));

const pageMock = vi.mocked(fetchAdminMessagesPage);
const statusMock = vi.mocked(fetchAdminMessageGcStatus);

function stats(overrides: Partial<MessageStats["counters"]> = {}): MessageStats {
  return {
    uptimeSeconds: 90,
    counters: {
      requests: 11,
      rateLimited: 12,
      httpServerErrors: 13,
      emailSent: 14,
      emailRetried: 15,
      emailFailed: 16,
      emailSkipped: 17,
      emailReclaimed: 18,
      fanoutBatches: 19,
      fanoutCompleted: 20,
      fanoutFailed: 21,
      gcStarted: 22,
      gcCompleted: 23,
      gcFailed: 24,
      gcInterrupted: 25,
      ...overrides,
    },
    storage: {
      messages: 1,
      deliveries: 2,
      unread: 3,
      read: 4,
      archived: 5,
      softDeleted: 6,
      addresses: 7,
      tombstones: 8,
      preferences: 9,
    },
    emailJobs: { pending: 1, sending: 2, sent: 3, failed: 4, skipped: 5 },
  };
}

function pageData(counterOverrides: Partial<MessageStats["counters"]> = {}): AdminMessagesPageData {
  return {
    stats: stats(counterOverrides),
    statsError: null,
    settings: null,
    settingsError: "Settings unavailable.",
    labelCatalog: { catalog: { groups: [], threads: [] }, warnings: [], readable: true },
    nonAdminCap: 20,
    maxGroups: 50,
    maxThreads: 50,
  };
}

function gcRun(overrides: Partial<GcRun> = {}): GcRun {
  return {
    runId: "run-summary",
    trigger: "periodic",
    state: "completed",
    startedAt: 1_700_000_000,
    updatedAt: 1_700_000_100,
    finishedAt: 1_700_000_100,
    errorCode: null,
    result: {
      deliveriesPurged: 1,
      messagesPurged: 7,
      emailJobsPurged: 2,
      audiencesPurged: 3,
      tombstonesCreated: 4,
      tombstonesPurged: 5,
      verificationHashesCleared: 6,
      moderationWarningsPurged: 8,
      moderationEventsPurged: 9,
    },
    ...overrides,
  };
}

const GcFormStub = defineComponent({
  name: "GcForm",
  emits: ["completed"],
  template: '<button type="button" class="gc-completed" @click="$emit(\'completed\')">gc</button>',
});

const EmailJobsListStub = defineComponent({
  name: "EmailJobsList",
  emits: ["retried"],
  template:
    '<button type="button" class="email-retried" @click="$emit(\'retried\')">email</button>',
});

function mountView() {
  return mount(AdminMessagesView, {
    global: {
      stubs: {
        RouterLink: RouterLinkStub,
        GcForm: GcFormStub,
        EmailJobsList: EmailJobsListStub,
        LabelCatalogForm: true,
        MessageSettingsForm: true,
      },
    },
  });
}

beforeEach(() => {
  pageMock.mockReset();
  statusMock.mockReset();
});

describe("AdminMessagesView", () => {
  it("renders the expanded stats cards and GC status summary", async () => {
    pageMock.mockResolvedValueOnce(pageData());
    statusMock.mockResolvedValueOnce(gcRun());

    const wrapper = mountView();
    await flushPromises();

    const cards = new Map(
      wrapper
        .findAll(".stat-card")
        .map((card) => [card.get(".label").text(), card.get(".value").text()]),
    );
    expect(cards.get("Requests")).toBe("11");
    expect(cards.get("Rate limited")).toBe("12");
    expect(cards.get("HTTP server errors")).toBe("13");
    expect(cards.get("Emails sent")).toBe("14");
    expect(cards.get("Emails retried")).toBe("15");
    expect(cards.get("Emails failed")).toBe("16");
    expect(cards.get("Emails skipped")).toBe("17");
    expect(cards.get("Emails reclaimed")).toBe("18");
    expect(cards.get("Fan-out batches")).toBe("19");
    expect(cards.get("Fan-out completed")).toBe("20");
    expect(cards.get("Fan-out failed")).toBe("21");
    expect(cards.get("GC started")).toBe("22");
    expect(cards.get("GC completed")).toBe("23");
    expect(cards.get("GC failed")).toBe("24");
    expect(cards.get("GC interrupted")).toBe("25");
    expect(wrapper.text()).toContain("Per-serving-replica counters");
    expect(wrapper.text()).toContain("Shared database totals");
    expect(wrapper.text()).toContain("only the replica that served this request");
    expect(wrapper.text()).toContain("shared across replicas");

    const summary = wrapper.get('[aria-label="Cleanup status summary"]');
    expect(summary.text()).toContain("run-summary");
    expect(summary.text()).toContain("periodic");
    expect(summary.text()).toContain("completed");
    expect(summary.text()).toContain("Messages purged7");
    expect(wrapper.find(".gc-completed").exists()).toBe(true);
    expect(wrapper.find(".email-retried").exists()).toBe(true);
  });

  it("keeps stats visible when GC status fails and shows the mapped error", async () => {
    pageMock.mockResolvedValueOnce(pageData());
    statusMock.mockRejectedValueOnce(new ApiError(503, "unavailable"));

    const wrapper = mountView();
    await flushPromises();

    expect(wrapper.text()).toContain("Statistics");
    expect(wrapper.text()).toContain("Requests");
    expect(wrapper.get('[role="alert"]').text()).toContain(MESSAGE_UNAVAILABLE_MESSAGE);
  });

  it("refreshes stats and GC status after cleanup completion", async () => {
    pageMock
      .mockResolvedValueOnce(pageData({ gcCompleted: 23 }))
      .mockResolvedValueOnce(pageData({ gcCompleted: 26 }));
    statusMock
      .mockResolvedValueOnce(gcRun({ state: "running", finishedAt: null }))
      .mockResolvedValueOnce(gcRun({ runId: "run-new" }));

    const wrapper = mountView();
    await flushPromises();
    expect(wrapper.text()).toContain("run-summary");

    await wrapper.get(".gc-completed").trigger("click");
    await flushPromises();

    expect(pageMock).toHaveBeenCalledTimes(2);
    expect(statusMock).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).toContain("run-new");
    expect(
      wrapper
        .findAll(".stat-card")
        .find((card) => card.get(".label").text() === "GC completed")
        ?.text(),
    ).toContain("26");
  });

  it("refreshes stats after an email job retry", async () => {
    pageMock
      .mockResolvedValueOnce(pageData({ emailRetried: 15 }))
      .mockResolvedValueOnce(pageData({ emailRetried: 27 }));
    statusMock.mockResolvedValueOnce(gcRun());

    const wrapper = mountView();
    await flushPromises();

    await wrapper.get(".email-retried").trigger("click");
    await flushPromises();

    expect(pageMock).toHaveBeenCalledTimes(2);
    expect(statusMock).toHaveBeenCalledTimes(1);
    expect(
      wrapper
        .findAll(".stat-card")
        .find((card) => card.get(".label").text() === "Emails retried")
        ?.text(),
    ).toContain("27");
  });
});
