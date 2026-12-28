import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./site-config", () => ({
  getSiteConfig: vi.fn(),
  setSiteConfig: vi.fn(),
  setSiteConfigValues: vi.fn(),
}));

import { getSiteConfig, setSiteConfigValues } from "./site-config";
import {
  DEFAULT_MESSAGE_LABEL_CATALOG,
  MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT,
  MESSAGE_LABELS_CONFIG_KEY,
  MESSAGE_GROUP_NON_ADMIN_CAP_KEY,
  MessageLabelCatalogError,
  findGroupLabelConfig,
  getMessageGroupNonAdminCap,
  getMessageLabelCatalog,
  getMessageLabelCatalogState,
  isMessageLabelToken,
  parseMessageGroupNonAdminCap,
  parseMessageLabelCatalogDetailed,
  setMessageLabelConfig,
  validateMessageLabelCatalog,
  type MessageLabelCatalog,
} from "./message-labels";

const mockGet = vi.mocked(getSiteConfig);
const mockSetValues = vi.mocked(setSiteConfigValues);

function parseMessageLabelCatalog(raw: string | null | undefined): MessageLabelCatalog {
  return parseMessageLabelCatalogDetailed(raw).catalog;
}

const fullCatalog: MessageLabelCatalog = {
  groups: [
    {
      label: "team.chat",
      displayName: " Team Chat ",
      postPolicy: "members",
      memberVisibility: "owners",
      createPolicy: "users",
      memberLimit: 25,
    },
  ],
  threads: [
    {
      label: "topic_1",
      displayName: " Topic ",
    },
  ],
};

function rawCatalog(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    groups: [
      {
        label: "team",
        displayName: "Team",
        postPolicy: "members",
        memberVisibility: "members",
        createPolicy: "users",
      },
    ],
    threads: [
      { label: "topic", displayName: "Topic" },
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
          postPolicy: "members",
          memberVisibility: "owners",
          createPolicy: "users",
          memberLimit: 25,
        },
      ],
      threads: [
        {
          label: "topic_1",
          displayName: "Topic",
        },
      ],
    });
    expect(parseMessageLabelCatalog(rawCatalog())).toEqual({
      groups: [
        {
          label: "team",
          displayName: "Team",
          postPolicy: "members",
          memberVisibility: "members",
          createPolicy: "users",
        },
      ],
      threads: [
        { label: "topic", displayName: "Topic" },
      ],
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
      postPolicy: "members",
      memberVisibility: "members",
      createPolicy: "users",
    }));
    expect(() =>
      parseMessageLabelCatalog(JSON.stringify({ groups, threads: [] })),
    ).toThrow(/too many entries/);
    const threads = Array.from({ length: 51 }, (_, index) => ({
      label: `thread${index}`,
      displayName: `Thread ${index}`,
    }));
    expect(() =>
      parseMessageLabelCatalog(JSON.stringify({ groups: [], threads })),
    ).toThrow(/too many entries/);
  });

  it("validates decoded catalog values for structured saves and rejects reserved direct", () => {
    const decoded = validateMessageLabelCatalog({
      groups: [
        {
          label: "team.chat",
          displayName: " Team Chat ",
          postPolicy: "members",
          memberVisibility: "owners",
          createPolicy: "users",
          memberLimit: 25,
        },
      ],
      threads: [{ label: "topic_1", displayName: " Topic " }],
    });
    expect(decoded).toEqual({
      groups: [
        {
          label: "team.chat",
          displayName: "Team Chat",
          postPolicy: "members",
          memberVisibility: "owners",
          createPolicy: "users",
          memberLimit: 25,
        },
      ],
      threads: [{ label: "topic_1", displayName: "Topic" }],
    });

    expect(() =>
      validateMessageLabelCatalog({
        groups: [
          {
            label: "direct",
            displayName: "Direct",
            postPolicy: "members",
            memberVisibility: "members",
            createPolicy: "users",
          },
        ],
        threads: [],
      }),
    ).toThrow(/groups\[0\]\.label must not use reserved label "direct"/);
    expect(() =>
      validateMessageLabelCatalog({
        groups: [
          {
            ...fullCatalog.groups[0],
            kind: "room",
          },
        ],
        threads: [],
      }),
    ).toThrow(MessageLabelCatalogError);

    // Stored catalogs retain the existing reserved-direct warning/omission path.
    const state = parseMessageLabelCatalogDetailed(
      JSON.stringify({
        groups: [
          {
            label: "direct",
            displayName: "Direct",
            postPolicy: "members",
            memberVisibility: "members",
            createPolicy: "users",
          },
        ],
        threads: [],
      }),
    );
    expect(state.catalog).toEqual({ groups: [], threads: [] });
    expect(state.readable).toBe(true);
    expect(state.warnings).toEqual([
      'groups[0] uses reserved label "direct" and is not offered as a general group label.',
    ]);
  });

  it("validates label grammar and display names without a reserved bc- prefix", () => {
    const invalidLabels = ["", "Upper", "1start", "with space", "x".repeat(65)];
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
    const bcCatalog = parseMessageLabelCatalog(
      JSON.stringify({
        groups: [],
        threads: [
          {
            label: "bc-1234",
            displayName: "Not reserved",
                },
        ],
      }),
    );
    expect(bcCatalog.threads[0]?.label).toBe("bc-1234");
    expect(() =>
      parseMessageLabelCatalog(
        JSON.stringify({
          groups: [],
          threads: [
            {
              label: "BC-abc",
              displayName: "Invalid",
                    },
          ],
        }),
      ),
    ).toThrow(MessageLabelCatalogError);
    for (const displayName of ["", "   ", "x".repeat(81), "é".repeat(81)]) {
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
      // Old stored shape containing removed group kind is rejected as unknown.
      { groups: [{ ...base.groups[0], kind: "room" }], threads: [] },
      { groups: [{ ...base.groups[0], postPolicy: "admins" }], threads: [] },
      { groups: [{ ...base.groups[0], memberVisibility: "public" }], threads: [] },
      { groups: [{ ...base.groups[0], createPolicy: "open" }], threads: [] },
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
        threads: [base.threads[0], base.threads[0]],
      },
    ];
    for (const payload of invalidPayloads) {
      expect(() =>
        parseMessageLabelCatalog(JSON.stringify(payload)),
      ).toThrow(MessageLabelCatalogError);
    }
  });

  it("treats an old stored catalog containing removed group kind as malformed", () => {
    const base = JSON.parse(rawCatalog());
    const oldShape = JSON.stringify({
      groups: [{ ...base.groups[0], kind: "room" }],
      threads: base.threads,
    });
    expect(() => parseMessageLabelCatalog(oldShape)).toThrow(MessageLabelCatalogError);
    mockGet.mockReturnValueOnce(oldShape);
    const state = getMessageLabelCatalogState();
    expect(state.catalog).toEqual(DEFAULT_MESSAGE_LABEL_CATALOG);
    expect(state.readable).toBe(false);
    expect(state.warnings).toHaveLength(1);
    expect(state.warnings[0]).toContain("could not be read");
    expect(mockSetValues).not.toHaveBeenCalled();
  });

  it("rejects unknown fields and falls back to defaults for stored catalogs with unknown fields", () => {
    const base = JSON.parse(rawCatalog());
    const unknownGroup = JSON.stringify({
      groups: [{ ...base.groups[0], unexpected: true }],
      threads: [],
    });
    const unknownThread = JSON.stringify({
      groups: [],
      threads: [{ ...base.threads[0], unexpected: true }],
    });
    expect(() => parseMessageLabelCatalog(unknownGroup)).toThrow(MessageLabelCatalogError);
    expect(() => parseMessageLabelCatalog(unknownThread)).toThrow(MessageLabelCatalogError);
    mockGet.mockReturnValueOnce(unknownGroup);
    const state = getMessageLabelCatalogState();
    expect(state.catalog).toEqual(DEFAULT_MESSAGE_LABEL_CATALOG);
    expect(state.readable).toBe(false);
    expect(state.warnings).toHaveLength(1);
    expect(state.warnings[0]).toContain("could not be read");
  });

  it("looks up configured labels and validates tokens including bc- labels", () => {
    const catalog = parseMessageLabelCatalog(JSON.stringify(fullCatalog));
    expect(findGroupLabelConfig(catalog, "team.chat")?.displayName).toBe("Team Chat");
    expect(findGroupLabelConfig(catalog, "missing")).toBeNull();
    expect(isMessageLabelToken("team.chat")).toBe(true);
    expect(isMessageLabelToken("bc-deadbeef")).toBe(true);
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
        { groups: [{ ...fullCatalog.groups[0]!, label: "Bad Label" }], threads: [] },
        20,
      ),
    ).toThrow(MessageLabelCatalogError);
    expect(() =>
      setMessageLabelConfig(
        { groups: [{ ...fullCatalog.groups[0]!, label: "direct" }], threads: [] },
        20,
      ),
    ).toThrow(/reserved label "direct"/);
    expect(mockSetValues).not.toHaveBeenCalled();
  });
});
