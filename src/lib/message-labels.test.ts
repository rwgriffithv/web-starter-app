import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./site-config", () => ({
  getSiteConfig: vi.fn(),
  setSiteConfig: vi.fn(),
  setSiteConfigValues: vi.fn(),
}));

import { getSiteConfig, setSiteConfig, setSiteConfigValues } from "./site-config";
import {
  DEFAULT_MESSAGE_LABEL_CATALOG,
  MESSAGE_BROADCAST_LABEL_PREFIX,
  MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT,
  MESSAGE_LABELS_CONFIG_KEY,
  MESSAGE_GROUP_NON_ADMIN_CAP_KEY,
  MessageLabelCatalogError,
  findGroupLabelConfig,
  findThreadLabelConfig,
  getMessageGroupNonAdminCap,
  getMessageLabelCatalog,
  isMessageLabelToken,
  parseMessageGroupNonAdminCap,
  parseMessageLabelCatalog,
  serializeMessageLabelCatalog,
  setMessageGroupNonAdminCap,
  setMessageLabelCatalog,
  setMessageLabelConfig,
  type MessageLabelCatalog,
} from "./message-labels";

const mockGet = vi.mocked(getSiteConfig);
const mockSet = vi.mocked(setSiteConfig);
const mockSetValues = vi.mocked(setSiteConfigValues);

const fullCatalog: MessageLabelCatalog = {
  groups: [
    {
      label: "team.chat",
      displayName: " Team Chat ",
      kind: "room",
      postPolicy: "members",
      memberVisibility: "owners",
      createPolicy: "users",
      defaultForwardToEmail: true,
      memberLimit: 25,
    },
  ],
  threads: [
    {
      label: "topic_1",
      displayName: " Topic ",
      defaultForwardToEmail: true,
    },
  ],
};

function rawCatalog(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    groups: [
      {
        label: "team",
        displayName: "Team",
        kind: "room",
        postPolicy: "members",
        memberVisibility: "members",
        createPolicy: "users",
        defaultForwardToEmail: false,
      },
    ],
    threads: [
      { label: "topic", displayName: "Topic", defaultForwardToEmail: false },
    ],
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("message label catalog parsing", () => {
  it("returns a cloned default catalog for absent or blank configuration", () => {
    for (const raw of [null, undefined, "", "   "]) {
      const parsed = parseMessageLabelCatalog(raw);
      expect(parsed).toEqual(DEFAULT_MESSAGE_LABEL_CATALOG);
      expect(parsed).not.toBe(DEFAULT_MESSAGE_LABEL_CATALOG);
      expect(parsed.groups[0]).not.toBe(DEFAULT_MESSAGE_LABEL_CATALOG.groups[0]);
    }
  });

  it("parses valid catalogs, trims display names, and preserves optional member limits", () => {
    const parsed = parseMessageLabelCatalog(JSON.stringify(fullCatalog));
    expect(parsed).toEqual({
      groups: [
        {
          label: "team.chat",
          displayName: "Team Chat",
          kind: "room",
          postPolicy: "members",
          memberVisibility: "owners",
          createPolicy: "users",
          defaultForwardToEmail: true,
          memberLimit: 25,
        },
      ],
      threads: [
        {
          label: "topic_1",
          displayName: "Topic",
          defaultForwardToEmail: true,
        },
      ],
    });
    expect(parseMessageLabelCatalog(rawCatalog())).toEqual({
      groups: [
        {
          label: "team",
          displayName: "Team",
          kind: "room",
          postPolicy: "members",
          memberVisibility: "members",
          createPolicy: "users",
          defaultForwardToEmail: false,
        },
      ],
      threads: [
        { label: "topic", displayName: "Topic", defaultForwardToEmail: false },
      ],
    });
  });

  it("round-trips serialized catalogs", () => {
    const serialized = serializeMessageLabelCatalog(fullCatalog);
    expect(parseMessageLabelCatalog(serialized)).toEqual({
      groups: [{ ...fullCatalog.groups[0], displayName: "Team Chat" }],
      threads: [{ ...fullCatalog.threads[0], displayName: "Topic" }],
    });
  });

  it("rejects malformed JSON, oversized payloads, wrong roots, and missing arrays", () => {
    const cases = [
      "{",
      "x".repeat(64 * 1024 + 1),
      JSON.stringify([]),
      JSON.stringify({ groups: [] }),
      JSON.stringify({ groups: [], threads: [], extra: true }),
      JSON.stringify({ groups: {}, threads: [] }),
      JSON.stringify({ groups: [], threads: {} }),
      JSON.stringify({ groups: "nope", threads: [] }),
    ];
    for (const raw of cases) {
      expect(() => parseMessageLabelCatalog(raw)).toThrow(MessageLabelCatalogError);
    }
  });

  it("enforces bounded catalog sizes", () => {
    const groups = Array.from({ length: 51 }, (_, index) => ({
      label: `group${index}`,
      displayName: `Group ${index}`,
      kind: "room",
      postPolicy: "members",
      memberVisibility: "members",
      createPolicy: "users",
      defaultForwardToEmail: false,
    }));
    expect(() =>
      parseMessageLabelCatalog(JSON.stringify({ groups, threads: [] })),
    ).toThrow(/too many entries/);
    const threads = Array.from({ length: 51 }, (_, index) => ({
      label: `thread${index}`,
      displayName: `Thread ${index}`,
      defaultForwardToEmail: false,
    }));
    expect(() =>
      parseMessageLabelCatalog(JSON.stringify({ groups: [], threads })),
    ).toThrow(/too many entries/);
  });

  it("validates label grammar, reserved bc- namespace, and display names", () => {
    const invalidLabels = [
      "",
      "Upper",
      "1start",
      "with space",
      "x".repeat(65),
      `${MESSAGE_BROADCAST_LABEL_PREFIX}1234`,
    ];
    for (const label of invalidLabels) {
      const raw = rawCatalog({
        groups: [
          {
            ...JSON.parse(rawCatalog()).groups[0],
            label,
          },
        ],
        threads: [],
      });
      expect(() => parseMessageLabelCatalog(raw), label).toThrow(MessageLabelCatalogError);
    }
    for (const label of ["bc-1234", "BC-abc"]) {
      expect(() =>
        parseMessageLabelCatalog(
          JSON.stringify({
            groups: [],
            threads: [
              {
                label,
                displayName: "Reserved",
                defaultForwardToEmail: false,
              },
            ],
          }),
        ),
      ).toThrow(MessageLabelCatalogError);
    }
    for (const displayName of ["", "   ", "x".repeat(81), "é".repeat(41)]) {
      expect(() =>
        parseMessageLabelCatalog(
          rawCatalog({
            groups: [
              {
                ...JSON.parse(rawCatalog()).groups[0],
                displayName,
              },
            ],
            threads: [],
          }),
        ),
      ).toThrow(/displayName/);
    }
  });

  it("rejects unknown fields, invalid enums, invalid member limits, and duplicate labels", () => {
    const base = JSON.parse(rawCatalog());
    const invalidPayloads: unknown[] = [
      { groups: [{ ...base.groups[0], extra: 1 }], threads: [] },
      { groups: [{ ...base.groups[0], kind: "forum" }], threads: [] },
      { groups: [{ ...base.groups[0], postPolicy: "admins" }], threads: [] },
      { groups: [{ ...base.groups[0], memberVisibility: "public" }], threads: [] },
      { groups: [{ ...base.groups[0], createPolicy: "open" }], threads: [] },
      { groups: [{ ...base.groups[0], defaultForwardToEmail: "yes" }], threads: [] },
      { groups: [{ ...base.groups[0], memberLimit: 0 }], threads: [] },
      { groups: [{ ...base.groups[0], memberLimit: 1.5 }], threads: [] },
      { groups: [{ ...base.groups[0], memberLimit: 1_000_001 }], threads: [] },
      { groups: [base.groups[0], base.groups[0]], threads: [] },
      {
        groups: [{ ...base.groups[0], memberVisibility: undefined }],
        threads: [],
      },
      {
        groups: [],
        threads: [{ ...base.threads[0], extra: true }],
      },
      {
        groups: [],
        threads: [{ label: "topic", displayName: "Topic" }],
      },
      {
        groups: [],
        threads: [base.threads[0], base.threads[0]],
      },
    ];
    for (const payload of invalidPayloads) {
      expect(() =>
        parseMessageLabelCatalog(JSON.stringify(payload)),
      ).toThrow(MessageLabelCatalogError);
    }
  });

  it("looks up configured labels and distinguishes valid tokens from reserved prefixes", () => {
    const catalog = parseMessageLabelCatalog(JSON.stringify(fullCatalog));
    expect(findGroupLabelConfig(catalog, "team.chat")?.displayName).toBe("Team Chat");
    expect(findGroupLabelConfig(catalog, "missing")).toBeNull();
    expect(findThreadLabelConfig(catalog, "topic_1")?.displayName).toBe("Topic");
    expect(findThreadLabelConfig(catalog, "missing")).toBeNull();
    expect(isMessageLabelToken("team.chat")).toBe(true);
    expect(isMessageLabelToken("bc-deadbeef")).toBe(false);
    expect(isMessageLabelToken("UPPER")).toBe(false);
  });
});

describe("label catalog storage and non-admin cap", () => {
  it("uses stored catalogs and falls back safely on corrupt or unavailable reads", () => {
    mockGet.mockReturnValueOnce(rawCatalog());
    expect(getMessageLabelCatalog().groups[0]?.displayName).toBe("Team");
    mockGet.mockReturnValueOnce("{corrupt");
    expect(getMessageLabelCatalog()).toEqual(DEFAULT_MESSAGE_LABEL_CATALOG);
    mockGet.mockImplementationOnce(() => {
      throw new Error("db unavailable");
    });
    expect(getMessageLabelCatalog()).toEqual(DEFAULT_MESSAGE_LABEL_CATALOG);
    mockGet.mockReturnValueOnce(undefined);
    expect(getMessageLabelCatalog()).toEqual(DEFAULT_MESSAGE_LABEL_CATALOG);
  });

  it("validates before writing the label catalog", () => {
    setMessageLabelCatalog(fullCatalog);
    expect(mockSet).toHaveBeenCalledTimes(1);
    const [key, raw] = mockSet.mock.calls[0] as [string, string];
    expect(key).toBe(MESSAGE_LABELS_CONFIG_KEY);
    expect(JSON.parse(raw)).toEqual({
      groups: [{ ...fullCatalog.groups[0], displayName: "Team Chat" }],
      threads: [{ ...fullCatalog.threads[0], displayName: "Topic" }],
    });
    expect(() =>
      setMessageLabelCatalog({
        groups: [{ ...fullCatalog.groups[0]!, label: "bc-bad" }],
        threads: [],
      }),
    ).toThrow(MessageLabelCatalogError);
    expect(mockSet).toHaveBeenCalledTimes(1);
  });

  it("parses bounded non-admin member caps with default fallback", () => {
    expect(parseMessageGroupNonAdminCap(null)).toBe(MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT);
    expect(parseMessageGroupNonAdminCap(undefined)).toBe(MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT);
    expect(parseMessageGroupNonAdminCap("  ")).toBe(MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT);
    expect(parseMessageGroupNonAdminCap("1")).toBe(1);
    expect(parseMessageGroupNonAdminCap(" 42 ")).toBe(42);
    expect(parseMessageGroupNonAdminCap("1000")).toBe(1000);
    for (const raw of ["0", "1001", "-1", "1.5", "abc", "20x", "+20"]) {
      expect(() => parseMessageGroupNonAdminCap(raw)).toThrow(MessageLabelCatalogError);
    }
  });

  it("reads, falls back, and writes the configured non-admin cap", () => {
    mockGet.mockReturnValueOnce("37");
    expect(getMessageGroupNonAdminCap()).toBe(37);
    mockGet.mockReturnValueOnce("9001");
    expect(getMessageGroupNonAdminCap()).toBe(MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT);
    mockGet.mockImplementationOnce(() => {
      throw new Error("db unavailable");
    });
    expect(getMessageGroupNonAdminCap()).toBe(MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT);

    setMessageGroupNonAdminCap(55);
    expect(mockSet).toHaveBeenLastCalledWith(MESSAGE_GROUP_NON_ADMIN_CAP_KEY, "55");
    expect(() => setMessageGroupNonAdminCap(0)).toThrow(MessageLabelCatalogError);
    expect(() => setMessageGroupNonAdminCap(1001)).toThrow(MessageLabelCatalogError);
  });

  it("validates and writes the catalog and cap in one transactional call", () => {
    setMessageLabelConfig(fullCatalog, 37);
    expect(mockSetValues).toHaveBeenCalledTimes(1);
    expect(mockSetValues).toHaveBeenCalledWith([
      { key: MESSAGE_GROUP_NON_ADMIN_CAP_KEY, value: "37" },
      {
        key: MESSAGE_LABELS_CONFIG_KEY,
        value: expect.any(String),
      },
    ]);
    const entries = mockSetValues.mock.calls[0]?.[0] as Array<{ key: string; value: string }>;
    expect(JSON.parse(entries[1]!.value)).toEqual({
      groups: [{ ...fullCatalog.groups[0], displayName: "Team Chat" }],
      threads: [{ ...fullCatalog.threads[0], displayName: "Topic" }],
    });

    mockSetValues.mockClear();
    expect(() => setMessageLabelConfig(fullCatalog, 0)).toThrow(MessageLabelCatalogError);
    expect(() =>
      setMessageLabelConfig(
        { groups: [{ ...fullCatalog.groups[0]!, label: "bc-bad" }], threads: [] },
        20,
      ),
    ).toThrow(MessageLabelCatalogError);
    expect(mockSetValues).not.toHaveBeenCalled();
  });
});
