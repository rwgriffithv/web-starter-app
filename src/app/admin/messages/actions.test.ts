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

const GC_RESULT = {
  deliveriesPurged: 1,
  messagesPurged: 2,
  emailJobsPurged: 3,
  audiencesPurged: 4,
  tombstonesCreated: 4,
  tombstonesPurged: 5,
  verificationHashesCleared: 6,
};

function formData(entries: Array<[string, string] | [string, File]> = []): FormData {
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
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("ships all 36 service definition keys through the fixture", () => {
    expect(MESSAGE_SETTING_DEFINITIONS).toHaveLength(36);
    expect(new Set(MESSAGE_SETTING_DEFINITIONS.map((item) => item.key)).size).toBe(36);
  });
});

describe("label catalog action", () => {
  const validCatalog = JSON.stringify({
    groups: [
      {
        label: "team",
        displayName: "Team",
        kind: "room",
        postPolicy: "members",
        memberVisibility: "members",
        createPolicy: "users",
        defaultForwardToEmail: false,
        memberLimit: 25,
      },
    ],
    threads: [{ label: "topic", displayName: "Topic", defaultForwardToEmail: true }],
  });

  it("requires an admin before parsing or writing", async () => {
    mockIsAdmin.mockResolvedValueOnce(false);
    expect(
      await saveMessageLabelCatalogAction(
        null,
        formData([
          ["catalog", validCatalog],
          ["nonAdminCap", "20"],
        ]),
      ),
    ).toEqual({ success: false, error: "Unauthorized." });
    expect(mockSetSiteConfig).not.toHaveBeenCalled();
    expect(mockSetSiteConfigValues).not.toHaveBeenCalled();
  });

  it("rejects unknown, duplicate, missing, or non-string fields", async () => {
    const badForms = [
      formData(),
      formData([["catalog", validCatalog]]),
      formData([["nonAdminCap", "20"]]),
      formData([["catalog", validCatalog], ["nonAdminCap", "20"], ["extra", "x"]]),
      formData([["catalog", validCatalog], ["catalog", validCatalog], ["nonAdminCap", "20"]]),
      formData([["catalog", new File(["x"], "catalog.json")], ["nonAdminCap", "20"]]),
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

  it("validates catalog and cap before writing and normalizes display names", async () => {
    const badCatalog = JSON.stringify({
      groups: [
        {
          label: "Invalid Label",
          displayName: "Invalid",
          kind: "room",
          postPolicy: "members",
          memberVisibility: "members",
          createPolicy: "users",
          defaultForwardToEmail: false,
        },
      ],
      threads: [],
    });
    expect(
      await saveMessageLabelCatalogAction(
        null,
        formData([
          ["catalog", badCatalog],
          ["nonAdminCap", "20"],
        ]),
      ),
    ).toMatchObject({ success: false });
    expect(
      await saveMessageLabelCatalogAction(
        null,
        formData([
          ["catalog", validCatalog],
          ["nonAdminCap", "1001"],
        ]),
      ),
    ).toMatchObject({ success: false });
    expect(mockSetSiteConfig).not.toHaveBeenCalled();
    expect(mockSetSiteConfigValues).not.toHaveBeenCalled();

    expect(
      await saveMessageLabelCatalogAction(
        null,
        formData([
          ["$ACTION_ID_ignored", "x"],
          ["catalog", validCatalog],
          ["nonAdminCap", "37"],
        ]),
      ),
    ).toEqual({ success: true });
    expect(mockSetSiteConfigValues).toHaveBeenCalledTimes(1);
    expect(mockSetSiteConfigValues).toHaveBeenCalledWith([
      { key: MESSAGE_GROUP_NON_ADMIN_CAP_KEY, value: "37" },
      { key: MESSAGE_LABELS_CONFIG_KEY, value: expect.any(String) },
    ]);
    const saved = mockSetSiteConfigValues.mock.calls[0]?.[0]?.[1]?.value;
    expect(JSON.parse(saved ?? "{}")).toEqual({
      groups: [
        {
          label: "team",
          displayName: "Team",
          kind: "room",
          postPolicy: "members",
          memberVisibility: "members",
          createPolicy: "users",
          defaultForwardToEmail: false,
          memberLimit: 25,
        },
      ],
      threads: [{ label: "topic", displayName: "Topic", defaultForwardToEmail: true }],
    });
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/groups");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/new");
  });
});
