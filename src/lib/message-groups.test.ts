import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./message-client")>();
  return { ...actual, getMessageSettings: vi.fn() };
});
vi.mock("./message-labels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./message-labels")>();
  return {
    ...actual,
    getMessageGroupNonAdminCap: vi.fn(),
    getMessageLabelCatalog: vi.fn(),
  };
});

import { getMessageSettings } from "./message-client";
import {
  DEFAULT_MESSAGE_LABEL_CATALOG,
  getMessageGroupNonAdminCap,
  getMessageLabelCatalog,
  type MessageLabelCatalog,
} from "./message-labels";
import {
  MessageRuntimeLimitError,
  canManageGroup,
  canPostInGroup,
  canViewGroupMembers,
  getMessageRuntimeLimits,
  groupManageGrantSpec,
  groupMemberLimitCap,
  groupSendBudget,
  resolveGroupLabelView,
  resolveThreadLabelView,
  validateDirectGroupCreateInput,
  validateGroupCreateInput,
  validateGroupCreatePolicy,
} from "./message-groups";
import { makeMessageSettings } from "@/test/message-fixtures";

const mockGetSettings = vi.mocked(getMessageSettings);
const mockGetCap = vi.mocked(getMessageGroupNonAdminCap);
const mockGetCatalog = vi.mocked(getMessageLabelCatalog);

const catalog: MessageLabelCatalog = {
  groups: [
    {
      label: "team",
      displayName: "Team Room",
      kind: "room",
      postPolicy: "members",
      memberVisibility: "members",
      createPolicy: "users",
    },
    {
      label: "announce",
      displayName: "Announcements",
      kind: "list",
      postPolicy: "owners",
      memberVisibility: "owners",
      createPolicy: "admin",
      memberLimit: 50,
    },
  ],
  threads: [
    { label: "topic", displayName: "Topic Thread" },
  ],
};

function settingsWith(overrides: Record<string, number> = {}) {
  const settings = makeMessageSettings();
  return {
    ...settings,
    settings: { ...settings.settings, ...overrides },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCap.mockReturnValue(20);
  mockGetCatalog.mockReturnValue(catalog);
  mockGetSettings.mockResolvedValue(settingsWith());
});

describe("message runtime limits", () => {
  it("reads the four runtime conversation limits from service settings", async () => {
    mockGetSettings.mockResolvedValueOnce(
      settingsWith({
        max_group_members: 500_000,
        max_group_recipients: 250_000,
        max_group_batch_recipients: 500,
        max_sync_recipients: 200,
      }),
    );
    const limits = await getMessageRuntimeLimits();
    expect(limits).toEqual({
      maxGroupMembers: 500_000,
      maxGroupRecipients: 250_000,
      maxGroupBatchRecipients: 500,
      maxSyncRecipients: 200,
    });
    expect(groupSendBudget(limits)).toEqual({ maxRecipients: 250_000 });
  });

  it("fails closed when settings are unavailable or missing required definitions/values", async () => {
    mockGetSettings.mockRejectedValueOnce(new Error("down"));
    await expect(getMessageRuntimeLimits()).rejects.toThrow("down");

    const missingSetting = makeMessageSettings();
    const remaining = { ...missingSetting.settings };
    delete remaining.max_group_members;
    mockGetSettings.mockResolvedValueOnce({ ...missingSetting, settings: remaining });
    await expect(getMessageRuntimeLimits()).rejects.toBeInstanceOf(MessageRuntimeLimitError);

    const missingDefinition = {
      ...makeMessageSettings(),
      definitions: makeMessageSettings().definitions.filter(
        (definition) => definition.key !== "max_group_recipients",
      ),
    };
    mockGetSettings.mockResolvedValueOnce(missingDefinition);
    await expect(getMessageRuntimeLimits()).rejects.toBeInstanceOf(MessageRuntimeLimitError);

    mockGetSettings.mockResolvedValueOnce(settingsWith({ max_group_members: 1_000_001 }));
    await expect(getMessageRuntimeLimits()).rejects.toBeInstanceOf(MessageRuntimeLimitError);

    mockGetSettings.mockResolvedValueOnce(settingsWith({ max_sync_recipients: 0 }));
    await expect(getMessageRuntimeLimits()).rejects.toBeInstanceOf(MessageRuntimeLimitError);

    mockGetSettings.mockResolvedValueOnce(settingsWith({ max_group_batch_recipients: 1.5 }));
    await expect(getMessageRuntimeLimits()).rejects.toBeInstanceOf(MessageRuntimeLimitError);
  });
});

describe("role caps and grants", () => {
  it("caps non-admin member limits by configured cap and runtime; admins by runtime", () => {
    const limits = {
      maxGroupMembers: 100,
      maxGroupRecipients: 200,
      maxGroupBatchRecipients: 300,
      maxSyncRecipients: 40,
    };
    expect(groupMemberLimitCap("guest", limits)).toBe(20);
    expect(groupMemberLimitCap("admin", limits)).toBe(100);
    mockGetCap.mockReturnValue(1_000);
    const wider = { ...limits, maxGroupMembers: 500_000 };
    expect(groupMemberLimitCap("guest", wider)).toBe(1_000);
    expect(groupMemberLimitCap("admin", wider)).toBe(500_000);
    mockGetCap.mockReturnValue(5_000);
    expect(groupMemberLimitCap("guest", wider)).toBe(1_000);
    mockGetCap.mockReturnValue(0);
    expect(groupMemberLimitCap("guest", limits)).toBe(1);
    expect(groupSendBudget(limits)).toEqual({ maxRecipients: 200 });
    expect(groupSendBudget({ ...limits, maxGroupRecipients: 0 })).toEqual({ maxRecipients: 1 });
  });

  it("mints admin scope all with runtime cap and non-admin scope owned with configured cap", () => {
    const limits = {
      maxGroupMembers: 500,
      maxGroupRecipients: 200,
      maxGroupBatchRecipients: 300,
      maxSyncRecipients: 40,
    };
    expect(groupManageGrantSpec("admin", limits)).toEqual({ scope: "owned", maxMembers: 500 });
    expect(groupManageGrantSpec("guest", limits)).toEqual({ scope: "owned", maxMembers: 20 });
    mockGetCap.mockReturnValue(1_500);
    expect(groupManageGrantSpec("guest", limits)).toEqual({
      scope: "owned",
      maxMembers: 1_500,
    });
    mockGetCap.mockReturnValue(-3);
    expect(groupManageGrantSpec("guest", limits)).toEqual({ scope: "owned", maxMembers: 1 });
  });
});

describe("group policy validation and helpers", () => {
  const baseLimits = {
    maxGroupMembers: 100,
    maxGroupRecipients: 200,
    maxGroupBatchRecipients: 300,
    maxSyncRecipients: 40,
  };

  it("validates catalog policy, kind, visibility, and member limits", () => {
    const valid = validateGroupCreateInput({
      role: "guest",
      label: "team",
      displayName: "Team",
      contentProtection: "plaintext",
      kind: "room",
      postPolicy: "members",
      memberVisibility: "members",
      memberLimit: 20,
      initialMembers: [],
      viewerSub: "sub-viewer",
      limits: baseLimits,
      catalog,
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) expect(valid.config.label).toBe("team");

    const adminOnly = validateGroupCreateInput({
      role: "guest",
      label: "announce",
      displayName: "Announcements",
      contentProtection: "plaintext",
      kind: "list",
      postPolicy: "owners",
      memberVisibility: "owners",
      memberLimit: 1,
      initialMembers: [],
      viewerSub: "sub-viewer",
      limits: baseLimits,
      catalog,
    });
    expect(adminOnly).toMatchObject({
      ok: false,
      error: "That group label can only be created by an admin.",
    });
    expect(
      validateGroupCreateInput({
        role: "admin",
        label: "announce",
        displayName: "Announcements",
        contentProtection: "plaintext",
        kind: "list",
        postPolicy: "owners",
        memberVisibility: "owners",
        memberLimit: 100,
        initialMembers: [],
        viewerSub: "sub-viewer",
        limits: baseLimits,
        catalog,
      }).ok,
    ).toBe(true);

    for (const mismatch of [
      { label: "missing" },
      { kind: "list" },
      { postPolicy: "owners" },
      { memberVisibility: "owners" },
      { memberLimit: 21 },
      { memberLimit: 0 },
      { memberLimit: 1_000_001 },
      { memberLimit: 1.5 },
    ]) {
      expect(
        validateGroupCreateInput({
          role: "guest",
          label: "team",
          displayName: "Team",
          contentProtection: "plaintext",
          kind: "room",
          postPolicy: "members",
          memberVisibility: "members",
          memberLimit: 20,
          initialMembers: [],
          viewerSub: "sub-viewer",
          limits: baseLimits,
          catalog,
          ...mismatch,
        }).ok,
        JSON.stringify(mismatch),
      ).toBe(false);
    }
  });

  it("exposes create policy helpers", () => {
    expect(validateGroupCreatePolicy("guest", "team", catalog)).toBe(true);
    expect(validateGroupCreatePolicy("guest", "announce", catalog)).toBe(false);
    expect(validateGroupCreatePolicy("admin", "announce", catalog)).toBe(true);
    expect(validateGroupCreatePolicy("admin", "missing", catalog)).toBe(false);
  });

  it("applies directory, management, and posting rules", () => {
    expect(
      canViewGroupMembers({
        role: "guest",
        membershipRole: "member",
        memberVisibility: "members",
      }),
    ).toBe(true);
    expect(
      canViewGroupMembers({
        role: "guest",
        membershipRole: "member",
        memberVisibility: "owners",
      }),
    ).toBe(false);
    expect(
      canViewGroupMembers({
        role: "guest",
        membershipRole: "owner",
        memberVisibility: "owners",
      }),
    ).toBe(true);
    expect(
      canViewGroupMembers({
        role: "admin",
        membershipRole: null,
        memberVisibility: "owners",
      }),
    ).toBe(true);

    expect(
      canManageGroup({
        role: "guest",
        membershipRole: "owner",
        memberVisibility: "owners",
        postPolicy: "owners",
      }),
    ).toBe(true);
    expect(
      canManageGroup({
        role: "guest",
        membershipRole: "member",
        memberVisibility: "members",
        postPolicy: "members",
      }),
    ).toBe(false);
    expect(
      canManageGroup({
        role: "admin",
        membershipRole: null,
        memberVisibility: "owners",
        postPolicy: "owners",
      }),
    ).toBe(false);

    expect(
      canPostInGroup({
        role: "guest",
        membershipRole: "member",
        postPolicy: "members",
      }),
    ).toBe(true);
    expect(
      canPostInGroup({
        role: "guest",
        membershipRole: "member",
        postPolicy: "owners",
      }),
    ).toBe(false);
    expect(
      canPostInGroup({
        role: "guest",
        membershipRole: "owner",
        postPolicy: "owners",
      }),
    ).toBe(true);
    expect(
      canPostInGroup({
        role: "admin",
        membershipRole: null,
        postPolicy: "members",
      }),
    ).toBe(false);
    expect(
      canPostInGroup({
        role: "guest",
        membershipRole: "member",
        postPolicy: "members",
        isActiveMember: false,
      }),
    ).toBe(false);
  });
});

describe("label resolution helpers", () => {
  it("resolves catalog and unknown labels with safe fallbacks and no reserved bc- prefix", () => {
    expect(resolveGroupLabelView("team", catalog)).toEqual({
      label: "team",
      displayName: "Team Room",
      config: catalog.groups[0],
    });
    expect(resolveGroupLabelView("unknown", catalog)).toEqual({
      label: "unknown",
      displayName: "unknown",
      config: null,
    });
    expect(resolveGroupLabelView("bc-" + "a".repeat(32), catalog)).toEqual({
      label: "bc-" + "a".repeat(32),
      displayName: "bc-" + "a".repeat(32),
      config: null,
    });
    expect(resolveThreadLabelView(undefined, catalog)).toBeNull();
    expect(resolveThreadLabelView("topic", catalog)).toEqual({
      label: "topic",
      displayName: "Topic Thread",
    });
    expect(resolveThreadLabelView("other", catalog)).toEqual({
      label: "other",
      displayName: "other",
    });
    expect(resolveThreadLabelView("bc-deadbeef", catalog)).toEqual({
      label: "bc-deadbeef",
      displayName: "bc-deadbeef",
    });
    expect(resolveThreadLabelView("Bad Label", catalog)).toEqual({
      label: "Bad Label",
      displayName: "Uncategorized thread",
    });
  });

  it("defaults to the actual label catalog when none is passed", () => {
    mockGetCatalog.mockReturnValue(DEFAULT_MESSAGE_LABEL_CATALOG);
    expect(resolveGroupLabelView("general")).toMatchObject({
      displayName: "General",
    });
    expect(resolveThreadLabelView("general")).toEqual({
      label: "general",
      displayName: "General",
    });
  });
});

describe("direct group and protection validation", () => {
  const limits = {
    maxGroupMembers: 100,
    maxGroupRecipients: 200,
    maxGroupBatchRecipients: 300,
    maxSyncRecipients: 40,
  };

  it("creates fresh direct groups for one or many recipients with default titles", () => {
    const one = validateDirectGroupCreateInput({
      recipients: ["sub-peer"],
      displayName: null,
      contentProtection: "plaintext",
      viewerSub: "sub-viewer",
      ownerDisplayName: "Viewer",
      limits,
    });
    expect(one.ok).toBe(true);
    if (one.ok) {
      expect(one.config).toMatchObject({
        label: "direct",
        kind: "direct",
        displayName: "Direct conversation",
        contentProtection: "plaintext",
        memberLimit: 2,
        initialMembers: ["sub-peer"],
      });
    }
    const many = validateDirectGroupCreateInput({
      recipients: ["sub-a", "sub-b"],
      displayName: "  Planning  ",
      contentProtection: "e2ee",
      viewerSub: "sub-viewer",
      limits,
    });
    expect(many).toMatchObject({
      ok: true,
      config: { displayName: "Planning", initialMembers: ["sub-a", "sub-b"] },
    });
  });

  it("rejects self, duplicate, invalid, empty, and oversized recipients or invalid protection", () => {
    const base = {
      recipients: ["sub-peer"],
      displayName: null,
      contentProtection: "plaintext",
      viewerSub: "sub-viewer",
      limits,
    };
    expect(validateDirectGroupCreateInput({ ...base, recipients: [] }).ok).toBe(false);
    expect(validateDirectGroupCreateInput({ ...base, recipients: ["sub-viewer"] }).ok).toBe(false);
    expect(
      validateDirectGroupCreateInput({ ...base, recipients: ["sub-peer", "sub-peer"] }).ok,
    ).toBe(false);
    expect(validateDirectGroupCreateInput({ ...base, contentProtection: "unknown" }).ok).toBe(
      false,
    );
    expect(
      validateDirectGroupCreateInput({
        ...base,
        recipients: Array.from({ length: 101 }, (_, index) => `sub-${index}`),
      }).ok,
    ).toBe(false);
  });

  it("requires an initial non-self member for E2EE groups", () => {
    expect(
      validateGroupCreateInput({
        role: "guest",
        label: "team",
        displayName: "Team",
        contentProtection: "e2ee",
        kind: "room",
        postPolicy: "members",
        memberVisibility: "members",
        memberLimit: 20,
        initialMembers: [],
        viewerSub: "sub-viewer",
        limits,
        catalog,
      }),
    ).toMatchObject({ ok: false, error: "Encrypted groups require at least one other initial member." });
  });
});
