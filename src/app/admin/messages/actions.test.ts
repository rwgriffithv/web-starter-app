import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    getMessageSettings: vi.fn(),
    updateMessageSettings: vi.fn(),
    runMessageGc: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/site-config", () => ({
  getSiteConfig: vi.fn(),
  setSiteConfig: vi.fn(),
  setSiteConfigValues: vi.fn(),
}));
vi.mock("@/lib/message-crypto-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-store")>();
  return { ...actual, purgeExpiredPreparedSends: vi.fn() };
});

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import {
  MessageServiceError,
  getMessageSettings,
  runMessageGc,
  updateMessageSettings,
} from "@/lib/message-client";
import {
  makeMessageSettings,
  MESSAGE_SETTING_DEFINITIONS,
} from "@/test/message-fixtures";
import {
  ADMIN_CREDENTIALS_MESSAGE,
  GC_PARTIAL_MESSAGE,
  INVALID_SETTING_MESSAGE,
  MESSAGE_NOT_CONFIGURED_MESSAGE,
  MESSAGE_UNAVAILABLE_MESSAGE,
  MUTATION_TIMEOUT_MESSAGE,
} from "@/app/messages/error-message";
import { setSiteConfig, setSiteConfigValues } from "@/lib/site-config";
import { purgeExpiredPreparedSends } from "@/lib/message-crypto-store";
import {
  MESSAGE_GROUP_NON_ADMIN_CAP_KEY,
  MESSAGE_LABELS_CONFIG_KEY,
} from "@/lib/message-labels";
import {
  runMessageGcAction,
  saveMessageLabelCatalogAction,
  saveMessageSettingsAction,
} from "./actions";

const mockIsAdmin = vi.mocked(isAdmin);
const mockGetSettings = vi.mocked(getMessageSettings);
const mockUpdateSettings = vi.mocked(updateMessageSettings);
const mockRunGc = vi.mocked(runMessageGc);
const mockRevalidate = vi.mocked(revalidatePath);
const mockSetSiteConfig = vi.mocked(setSiteConfig);
const mockSetSiteConfigValues = vi.mocked(setSiteConfigValues);
const mockPurgePreparedSends = vi.mocked(purgeExpiredPreparedSends);

const GC_RESULT = {
  deliveriesPurged: 1,
  messagesPurged: 2,
  emailJobsPurged: 3,
  audiencesPurged: 4,
  tombstonesCreated: 4,
  tombstonesPurged: 5,
  verificationHashesCleared: 6,
  moderationWarningsPurged: 7,
  moderationEventsPurged: 8,
};

function formData(entries: Array<[string, string | File]> = []): FormData {
  const data = new FormData();
  for (const [key, value] of entries) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsAdmin.mockResolvedValue(true);
  mockGetSettings.mockResolvedValue(makeMessageSettings());
  mockUpdateSettings.mockResolvedValue({ settings: {} });
  mockRunGc.mockResolvedValue(GC_RESULT);
});

describe("admin message actions", () => {
  it("requires an admin for both actions", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect(
      await saveMessageSettingsAction(
        null,
        formData([["setting_rate_limit_send", "30"]]),
      ),
    ).toEqual({ success: false, error: "Unauthorized." });
    expect(await runMessageGcAction(null, formData())).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(mockGetSettings).not.toHaveBeenCalled();
    expect(mockUpdateSettings).not.toHaveBeenCalled();
    expect(mockRunGc).not.toHaveBeenCalled();
    expect(mockPurgePreparedSends).not.toHaveBeenCalled();
  });

  it("validates strictly against service definitions and PATCHes a flat numeric map", async () => {
    expect(
      await saveMessageSettingsAction(
        null,
        formData([
          ["$ACTION_ID_abc123", "ignored"],
          ["setting_rate_limit_send", "45"],
          ["setting_idempotency_tombstone_days", "0"],
          ["setting_gc_interval_hours", "720"],
        ]),
      ),
    ).toEqual({ success: true });
    expect(mockGetSettings).toHaveBeenCalledTimes(1);
    expect(mockUpdateSettings).toHaveBeenCalledWith({
      rate_limit_send: 45,
      idempotency_tombstone_days: 0,
      gc_interval_hours: 720,
    });
    const patch = mockUpdateSettings.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(Object.values(patch).every((value) => typeof value === "number")).toBe(true);
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages");
  });

  it("rejects malformed, out-of-range, unknown, duplicate-invalid, and non-setting fields", async () => {
    const invalidForms: FormData[] = [
      formData([["setting_idempotency_tombstone_days", "1.5"]]),
      formData([["setting_idempotency_tombstone_days", "1e3"]]),
      formData([["setting_idempotency_tombstone_days", ""]]),
      formData([["setting_idempotency_tombstone_days", " 2 "]]),
      formData([["setting_idempotency_tombstone_days", "+2"]]),
      formData([["setting_idempotency_tombstone_days", "-1"]]),
      formData([["setting_idempotency_tombstone_days", "3651"]]),
      formData([["setting_unknown_key", "2"]]),
      formData([["not_a_setting", "2"]]),
      formData([["$ACTION_REF_1", "ok"], ["other", "2"]]),
      formData([["setting_rate_limit_send", new File(["30"], "value.txt")]]),
      formData([["$ACTION_ID_abc123", "ignored"]]),
    ];

    for (const data of invalidForms) {
      expect(await saveMessageSettingsAction(null, data)).toEqual({
        success: false,
        error: INVALID_SETTING_MESSAGE,
      });
    }
    expect(mockUpdateSettings).not.toHaveBeenCalled();
    expect(mockRevalidate).not.toHaveBeenCalled();
  });

  it("maps definition-read, update, rate-limit, timeout, and credential failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetSettings.mockRejectedValueOnce(
      new MessageServiceError({ source: "config", status: 0, code: "not_configured" }),
    );
    expect(
      await saveMessageSettingsAction(null, formData([["setting_rate_limit_send", "30"]])),
    ).toEqual({ success: false, error: MESSAGE_NOT_CONFIGURED_MESSAGE });

    mockGetSettings.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 401, code: "unauthorized" }),
    );
    expect(
      await saveMessageSettingsAction(null, formData([["setting_rate_limit_send", "30"]])),
    ).toEqual({ success: false, error: ADMIN_CREDENTIALS_MESSAGE });

    const cases: Array<[Error, string]> = [
      [
        new MessageServiceError({ source: "message", status: 400, code: "invalid_setting" }),
        INVALID_SETTING_MESSAGE,
      ],
      [
        new MessageServiceError({
          source: "message",
          status: 429,
          code: "rate_limited",
          retryAfterSeconds: 5,
        }),
        "Too many requests. Try again in 5 seconds.",
      ],
      [
        new MessageServiceError({
          source: "message",
          status: 0,
          code: "timeout",
          timedOut: true,
        }),
        MUTATION_TIMEOUT_MESSAGE,
      ],
      [
        new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
        MESSAGE_UNAVAILABLE_MESSAGE,
      ],
      [
        new MessageServiceError({ source: "message", status: 403, code: "forbidden" }),
        ADMIN_CREDENTIALS_MESSAGE,
      ],
    ];
    for (const [error, expected] of cases) {
      mockUpdateSettings.mockRejectedValueOnce(error);
      expect(
        await saveMessageSettingsAction(
          null,
          formData([["setting_rate_limit_send", "30"]]),
        ),
      ).toEqual({ success: false, error: expected });
    }
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("runs GC and returns the result envelope after revalidating admin and message routes", async () => {
    expect(await runMessageGcAction(null, formData())).toEqual({
      success: true,
      result: GC_RESULT,
    });
    expect(mockRunGc).toHaveBeenCalledTimes(1);
    expect(mockPurgePreparedSends).toHaveBeenCalledTimes(1);
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages", "layout");
  });

  it("maps GC partial, credential, configuration, rate-limit, and unavailable failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cases: Array<[Error, string]> = [
      [
        new MessageServiceError({ source: "message", status: 0, code: "gc_partial" }),
        GC_PARTIAL_MESSAGE,
      ],
      [
        new MessageServiceError({
          source: "message",
          status: 0,
          code: "timeout",
          timedOut: true,
        }),
        GC_PARTIAL_MESSAGE,
      ],
      [
        new MessageServiceError({ source: "message", status: 0, code: "unavailable" }),
        GC_PARTIAL_MESSAGE,
      ],
      [
        new MessageServiceError({ source: "message", status: 401, code: "unauthorized" }),
        ADMIN_CREDENTIALS_MESSAGE,
      ],
      [
        new MessageServiceError({ source: "message", status: 403, code: "forbidden" }),
        ADMIN_CREDENTIALS_MESSAGE,
      ],
      [
        new MessageServiceError({ source: "config", status: 0, code: "not_configured" }),
        MESSAGE_NOT_CONFIGURED_MESSAGE,
      ],
      [
        new MessageServiceError({
          source: "message",
          status: 429,
          code: "rate_limited",
          retryAfterSeconds: 9,
        }),
        "Too many requests. Try again in 9 seconds.",
      ],
      [
        new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
        MESSAGE_UNAVAILABLE_MESSAGE,
      ],
    ];
    for (const [error, expected] of cases) {
      mockRunGc.mockRejectedValueOnce(error);
      expect(await runMessageGcAction(null, formData())).toEqual({
        success: false,
        error: expected,
      });
    }
    expect(mockPurgePreparedSends).not.toHaveBeenCalled();
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("ships all 38 service definition keys through the fixture", () => {
    expect(MESSAGE_SETTING_DEFINITIONS).toHaveLength(38);
    expect(new Set(MESSAGE_SETTING_DEFINITIONS.map((item) => item.key)).size).toBe(38);
  });
});

describe("label catalog action", () => {
  const validEntries: Array<[string, string]> = [
    ["groups.0.label", "team"],
    ["groups.0.displayName", " Team "],
    ["groups.0.postPolicy", "members"],
    ["groups.0.memberVisibility", "owners"],
    ["groups.0.createPolicy", "users"],
    ["groups.0.memberLimit", "25"],
    ["threads.0.label", "topic"],
    ["threads.0.displayName", " Topic "],
    ["nonAdminCap", "20"],
  ];
  const normalizedCatalog = {
    groups: [
      {
        label: "team",
        displayName: "Team",
        postPolicy: "members",
        memberVisibility: "owners",
        createPolicy: "users",
        memberLimit: 25,
      },
    ],
    threads: [{ label: "topic", displayName: "Topic" }],
  };

  function labelForm(entries: Array<[string, string | File]> = validEntries): FormData {
    return formData(entries);
  }

  function withoutEntry(
    entries: Array<[string, string]>,
    key: string,
  ): Array<[string, string]> {
    return entries.filter(([name]) => name !== key);
  }

  function withEntry(
    entries: Array<[string, string]>,
    key: string,
    value: string,
  ): Array<[string, string]> {
    return entries.map(([name, current]) => (name === key ? [name, value] : [name, current]));
  }

  it("requires an admin before parsing or writing", async () => {
    mockIsAdmin.mockResolvedValueOnce(false);
    expect(await saveMessageLabelCatalogAction(null, labelForm())).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(mockSetSiteConfig).not.toHaveBeenCalled();
    expect(mockSetSiteConfigValues).not.toHaveBeenCalled();
  });

  it("rejects malformed, unknown, duplicate, non-string, gapped, incomplete, and legacy form fields", async () => {
    const badForms = [
      formData(),
      formData(withoutEntry(validEntries, "nonAdminCap")),
      formData([...validEntries, ["extra", "x"]]),
      formData([...validEntries, ["catalog", "{}"]]),
      formData([...validEntries, ["groups.0.label", "duplicate"]]),
      formData([...validEntries, ["groups.0.kind", "room"]]),
      formData([...validEntries, ["groups.0.unknown", "x"]]),
      formData([...validEntries, ["threads.0.postPolicy", "members"]]),
      formData([
        ...validEntries,
        ["groups.2.label", "other"],
        ["groups.2.displayName", "Other"],
        ["groups.2.postPolicy", "members"],
        ["groups.2.memberVisibility", "members"],
        ["groups.2.createPolicy", "users"],
      ]),
      formData(withoutEntry(validEntries, "groups.0.displayName")),
      formData(withoutEntry(validEntries, "threads.0.displayName")),
      formData([
        ...withoutEntry(validEntries, "groups.0.label"),
        ["groups.0.label", new File(["x"], "label.txt")],
      ]),
      formData(
        validEntries.map(([name, value]) => [
          name.replace("groups.0.", "groups.01."),
          value,
        ]),
      ),
      formData([...validEntries, ["threads.x.label", "topic"]]),
    ];
    for (const data of badForms) {
      expect(await saveMessageLabelCatalogAction(null, data)).toEqual({
        success: false,
        error: "Check the label catalog form values and try again.",
      });
    }
    expect(mockSetSiteConfig).not.toHaveBeenCalled();
    expect(mockSetSiteConfigValues).not.toHaveBeenCalled();
  });

  it("returns specific validation errors and does not write invalid catalogs or caps", async () => {
    const invalidLabel = await saveMessageLabelCatalogAction(
      null,
      labelForm(withEntry(validEntries, "groups.0.label", "Invalid Label")),
    );
    expect(invalidLabel).toEqual({
      success: false,
      error: "groups[0].label must be a lowercase label token",
    });

    const reservedDirect = await saveMessageLabelCatalogAction(
      null,
      labelForm(withEntry(validEntries, "groups.0.label", "direct")),
    );
    expect(reservedDirect).toEqual({
      success: false,
      error: 'groups[0].label must not use reserved label "direct"',
    });

    const invalidLimit = await saveMessageLabelCatalogAction(
      null,
      labelForm(withEntry(validEntries, "groups.0.memberLimit", "1.5")),
    );
    expect(invalidLimit).toEqual({
      success: false,
      error: "groups[0].memberLimit must be an integer 1–1000000",
    });

    const invalidCap = await saveMessageLabelCatalogAction(
      null,
      labelForm(withEntry(validEntries, "nonAdminCap", "1001")),
    );
    expect(invalidCap).toEqual({
      success: false,
      error: "non-admin group member cap must be 1–1000",
    });
    expect(mockSetSiteConfig).not.toHaveBeenCalled();
    expect(mockSetSiteConfigValues).not.toHaveBeenCalled();
  });

  it("validates structured rows and cap before writing and returns normalized results", async () => {
    expect(
      await saveMessageLabelCatalogAction(
        null,
        labelForm([
          ["$ACTION_ID_ignored", "x"],
          ...withEntry(validEntries, "nonAdminCap", "37"),
        ]),
      ),
    ).toEqual({
      success: true,
      catalog: normalizedCatalog,
      nonAdminCap: 37,
    });
    expect(mockSetSiteConfig).not.toHaveBeenCalled();
    expect(mockSetSiteConfigValues).toHaveBeenCalledTimes(1);
    expect(mockSetSiteConfigValues).toHaveBeenCalledWith([
      { key: MESSAGE_GROUP_NON_ADMIN_CAP_KEY, value: "37" },
      { key: MESSAGE_LABELS_CONFIG_KEY, value: expect.any(String) },
    ]);
    const saved = mockSetSiteConfigValues.mock.calls[0]?.[0]?.[1]?.value;
    expect(JSON.parse(saved ?? "{}")).toEqual(normalizedCatalog);
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/new");
  });

  it("normalizes blank optional member limits and accepts an empty catalog", async () => {
    const blankLimit = await saveMessageLabelCatalogAction(
      null,
      labelForm(withEntry(validEntries, "groups.0.memberLimit", "")),
    );
    expect(blankLimit).toEqual({
      success: true,
      catalog: {
        groups: [
          {
            label: "team",
            displayName: "Team",
            postPolicy: "members",
            memberVisibility: "owners",
            createPolicy: "users",
          },
        ],
        threads: [{ label: "topic", displayName: "Topic" }],
      },
      nonAdminCap: 20,
    });
    expect(blankLimit.catalog?.groups[0]).not.toHaveProperty("memberLimit");

    mockSetSiteConfigValues.mockClear();
    const empty = await saveMessageLabelCatalogAction(
      null,
      formData([["nonAdminCap", "20"]]),
    );
    expect(empty).toEqual({
      success: true,
      catalog: { groups: [], threads: [] },
      nonAdminCap: 20,
    });
    expect(mockSetSiteConfigValues).toHaveBeenCalledTimes(1);
  });
});
