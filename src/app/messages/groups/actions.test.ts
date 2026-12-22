import { beforeEach, describe, expect, it, vi } from "vitest";

const config = new Map<string, string>();
vi.mock("@/lib/site-config", () => ({
  getSiteConfig: vi.fn((key: string) => config.get(key)),
  setSiteConfig: vi.fn((key: string, value: string) => {
    config.set(key, value);
  }),
}));
vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-client")>();
  return {
    ...actual,
    findUserByUsername: vi.fn(),
    findDeletedUserByUsername: vi.fn(),
  };
});
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    getMessageSettings: vi.fn(),
    createGroup: vi.fn(),
    getGroup: vi.fn(),
    patchGroup: vi.fn(),
    deleteGroup: vi.fn(),
    batchGroupMembers: vi.fn(),
    updateGroupMemberRole: vi.fn(),
    sendGroupSnapshotMessage: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  findDeletedUserByUsername,
  findUserByUsername,
} from "@/lib/auth-client";
import {
  MessageServiceError,
  batchGroupMembers,
  createGroup,
  deleteGroup,
  getGroup,
  getMessageSettings,
  patchGroup,
  sendGroupSnapshotMessage,
  updateGroupMemberRole,
} from "@/lib/message-client";
import { MESSAGE_GROUP_NON_ADMIN_CAP_KEY, MESSAGE_LABELS_CONFIG_KEY } from "@/lib/message-labels";
import { makeAppUser, makeIdentity, makeMessageSettings } from "@/test/message-fixtures";
import {
  MESSAGE_UNAVAILABLE_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  SUBJECT_BODY_ERROR,
} from "../error-message";
import {
  addGroupMembersAction,
  createGroupAction,
  deleteGroupAction,
  removeGroupMembersAction,
  sendGroupMessageAction,
  setGroupMemberRoleAction,
  updateGroupAction,
} from "./actions";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockLookup = vi.mocked(findUserByUsername);
const mockLookupDeleted = vi.mocked(findDeletedUserByUsername);
const mockSettings = vi.mocked(getMessageSettings);
const mockCreate = vi.mocked(createGroup);
const mockGetGroup = vi.mocked(getGroup);
const mockPatch = vi.mocked(patchGroup);
const mockDelete = vi.mocked(deleteGroup);
const mockBatch = vi.mocked(batchGroupMembers);
const mockRole = vi.mocked(updateGroupMemberRole);
const mockSend = vi.mocked(sendGroupSnapshotMessage);
const mockRevalidate = vi.mocked(revalidatePath);
const mockRedirect = vi.mocked(redirect);

const GROUP_ID = "44444444-4444-4444-8444-444444444444";

const catalog = {
  groups: [
    {
      label: "team",
      displayName: "Team Room",
      kind: "room",
      postPolicy: "members",
      memberVisibility: "members",
      createPolicy: "users",
      defaultForwardToEmail: false,
      memberLimit: 15,
    },
    {
      label: "announce",
      displayName: "Announcements",
      kind: "list",
      postPolicy: "owners",
      memberVisibility: "owners",
      createPolicy: "admin",
      defaultForwardToEmail: true,
    },
  ],
  threads: [{ label: "topic", displayName: "Topic Thread", defaultForwardToEmail: true }],
};

function makeGroup(overrides: Record<string, unknown> = {}) {
  return {
    id: GROUP_ID,
    label: "team",
    kind: "room" as const,
    postPolicy: "members" as const,
    memberVisibility: "members" as const,
    memberLimit: 15,
    memberCount: 2,
    membershipVersion: 1,
    role: "owner" as const,
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
    ...overrides,
  };
}

function formData(entries: Array<[string, string | string[]]> = []): FormData {
  const data = new FormData();
  for (const [key, value] of entries) {
    if (Array.isArray(value)) for (const item of value) data.append(key, item);
    else data.append(key, value);
  }
  return data;
}

function settingsWith(overrides: Record<string, number> = {}) {
  const settings = makeMessageSettings();
  return {
    ...settings,
    settings: { ...settings.settings, ...overrides },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  config.clear();
  config.set(MESSAGE_LABELS_CONFIG_KEY, JSON.stringify(catalog));
  config.set(MESSAGE_GROUP_NON_ADMIN_CAP_KEY, "20");
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockSettings.mockResolvedValue(settingsWith());
  mockCreate.mockResolvedValue({ group: makeGroup(), created: true });
  mockGetGroup.mockResolvedValue({ group: makeGroup() });
  mockPatch.mockResolvedValue({ group: makeGroup() });
  mockDelete.mockResolvedValue({ group: makeGroup() });
  mockBatch.mockResolvedValue({
    added: 1,
    removed: 0,
    unchanged: 0,
    memberCount: 3,
    membershipVersion: 2,
  });
  mockRole.mockResolvedValue({ member: { authSub: "sub-peer", role: "owner", addedAt: 1 } });
  mockSend.mockResolvedValue({
    message: {
      id: "m1",
      sourceApp: "app",
      senderPrincipal: "user:sub-viewer",
      senderAuthSub: "sub-viewer",
      senderKind: "user",
      kind: "demo_note",
      subject: "Hi",
      body: "Body",
      idempotencyKey: "key-12345678",
      createdAt: 1,
    },
    idempotentReplay: false,
  });
  mockLookup.mockImplementation(async (username: string) => {
    if (username === "peer.user") return makeIdentity({ sub: "sub-peer", username: "peer.user" });
    if (username === "self.user") {
      return makeIdentity({ sub: "sub-viewer", username: "self.user", name: "Viewer" });
    }
    return null;
  });
  mockLookupDeleted.mockResolvedValue(null);
});

describe("group actions session and validation", () => {
  it("requires a signed-in session for every action", async () => {
    mockUser.mockResolvedValue(null);
    const data = formData([["groupId", GROUP_ID], ["usernames", "peer.user"]]);
    for (const result of [
      await createGroupAction(null, formData([["label", "team"], ["memberLimit", "10"]])),
      await updateGroupAction(null, data),
      await deleteGroupAction(null, data),
      await addGroupMembersAction(null, data),
      await removeGroupMembersAction(null, data),
      await setGroupMemberRoleAction(null, data),
      await sendGroupMessageAction(null, data),
    ]) {
      expect(result).toEqual({ success: false, error: SESSION_EXPIRED_MESSAGE });
    }
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("validates label, member limit, catalog policy, and role caps on create", async () => {
    for (const data of [
      formData([["label", "missing"], ["memberLimit", "10"]]),
      formData([["label", "team"], ["memberLimit", "0"]]),
      formData([["label", "team"], ["memberLimit", "1.5"]]),
      formData([["label", "team"], ["memberLimit", "1000001"]]),
      formData([["label", "team"]]),
      formData([["label", "team"], ["memberLimit", "21"]]),
      formData([["label", "announce"], ["memberLimit", "10"]]),
    ]) {
      const result = await createGroupAction(null, data);
      expect(result.success).toBe(false);
      expect(result.error).toBeTruthy();
    }
    expect(mockCreate).not.toHaveBeenCalled();

    const guestCreated = await createGroupAction(
      null,
      formData([["label", "team"], ["memberLimit", "20"]]),
    );
    expect(guestCreated).toBeUndefined();
    expect(mockCreate).toHaveBeenCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      {
        label: "team",
        kind: "room",
        postPolicy: "members",
        memberVisibility: "members",
        memberLimit: 20,
      },
    );
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/groups");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages/groups");
    expect(mockRedirect).toHaveBeenCalledWith(`/messages/groups/${GROUP_ID}`);
  });

  it("lets admins create admin-only labels with the runtime all-scope grant", async () => {
    mockUser.mockResolvedValue(makeAppUser({ role: "admin" }));
    mockCreate.mockResolvedValueOnce({
      group: makeGroup({ label: "announce", kind: "list", postPolicy: "owners" }),
      created: true,
    });
    await createGroupAction(null, formData([["label", "announce"], ["memberLimit", "50"]]));
    expect(mockCreate).toHaveBeenCalledWith(
      "session-token",
      { scope: "all", maxMembers: 100000 },
      {
        label: "announce",
        kind: "list",
        postPolicy: "owners",
        memberVisibility: "owners",
        memberLimit: 50,
      },
    );
  });

  it("fails closed with a safe error when runtime limits are unavailable", async () => {
    mockSettings.mockResolvedValueOnce(settingsWith({ max_group_members: 0 }));
    const result = await createGroupAction(
      null,
      formData([["label", "team"], ["memberLimit", "10"]]),
    );
    expect(result).toEqual({ success: false, error: MESSAGE_UNAVAILABLE_MESSAGE });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("maps service create errors through safe error messages", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockCreate.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "group_label_taken" }),
    );
    expect(
      await createGroupAction(null, formData([["label", "team"], ["memberLimit", "5"]])),
    ).toEqual({ success: false, error: "That group label is already in use." });
    expect(mockRedirect).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("group update and delete actions", () => {
  it("validates update input and enforces catalog policy and member cap", async () => {
    for (const data of [
      formData(),
      formData([["groupId", GROUP_ID]]),
      formData([["groupId", GROUP_ID], ["postPolicy", "admins"]]),
      formData([["groupId", GROUP_ID], ["memberLimit", "x"]]),
      formData([["groupId", GROUP_ID], ["memberLimit", "0"]]),
    ]) {
      const result = await updateGroupAction(null, data);
      expect(result.success).toBe(false);
    }
    const mismatch = await updateGroupAction(
      null,
      formData([["groupId", GROUP_ID], ["postPolicy", "owners"]]),
    );
    expect(mismatch).toEqual({
      success: false,
      error: "Posting policy must match the configured label.",
    });
    const overCap = await updateGroupAction(
      null,
      formData([["groupId", GROUP_ID], ["memberLimit", "21"]]),
    );
    expect(overCap).toEqual({
      success: false,
      error: "Member limit cannot exceed 20 for this account.",
    });
    expect(mockPatch).not.toHaveBeenCalled();

    expect(
      await updateGroupAction(
        null,
        formData([
          ["groupId", GROUP_ID],
          ["postPolicy", "members"],
          ["memberLimit", "20"],
        ]),
      ),
    ).toEqual({ success: true });
    expect(mockPatch).toHaveBeenCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      GROUP_ID,
      { postPolicy: "members", memberLimit: 20 },
    );
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/groups/${GROUP_ID}`);
  });

  it("deletes with runtime grant and redirects only on success", async () => {
    await deleteGroupAction(null, formData([["groupId", GROUP_ID]]));
    expect(mockDelete).toHaveBeenCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      GROUP_ID,
    );
    expect(mockRedirect).toHaveBeenCalledWith("/messages/groups");

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRedirect.mockClear();
    mockDelete.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 403, code: "group_post_forbidden" }),
    );
    expect(await deleteGroupAction(null, formData([["groupId", GROUP_ID]]))).toEqual({
      success: false,
      error: "Only group owners can post in this group.",
    });
    expect(mockRedirect).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("group membership and message actions", () => {
  it("resolves usernames in bounded batches for add and remove", async () => {
    expect(
      await addGroupMembersAction(
        null,
        formData([["groupId", GROUP_ID], ["usernames", "  "]]),
      ),
    ).toEqual({ success: false, error: "Enter at least one username." });

    const added = await addGroupMembersAction(
      null,
      formData([["groupId", GROUP_ID], ["usernames", "peer.user self.user"]]),
    );
    expect(added).toMatchObject({
      success: true,
      message: "Added 1; unchanged 0. Member count 3.",
    });
    expect(mockBatch).toHaveBeenCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      GROUP_ID,
      { add: ["sub-peer", "sub-viewer"] },
    );

    mockLookup.mockResolvedValueOnce(
      makeIdentity({ sub: "sub-gone", username: "gone.user", deletedAt: "2026-01-01T00:00:00Z" }),
    );
    const removed = await removeGroupMembersAction(
      null,
      formData([["groupId", GROUP_ID], ["usernames", "gone.user"]]),
    );
    expect(removed).toMatchObject({ success: true, message: "Removed 0; unchanged 0. Member count 3." });
    expect(mockBatch).toHaveBeenLastCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      GROUP_ID,
      { remove: ["sub-gone"] },
    );

    mockLookup.mockResolvedValueOnce(null);
    mockLookupDeleted.mockResolvedValueOnce(
      makeIdentity({ sub: "sub-tombstone", username: "tombstone.user", deletedAt: "2026-01-01T00:00:00Z" }),
    );
    const removedDeleted = await removeGroupMembersAction(
      null,
      formData([["groupId", GROUP_ID], ["usernames", "tombstone.user"]]),
    );
    expect(removedDeleted.success).toBe(true);
    expect(mockBatch).toHaveBeenLastCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      GROUP_ID,
      { remove: ["sub-tombstone"] },
    );
  });

  it("rejects too many or unavailable usernames and updates member roles", async () => {
    mockSettings.mockResolvedValueOnce(settingsWith({ max_group_batch_recipients: 2 }));
    expect(
      await addGroupMembersAction(
        null,
        formData([["groupId", GROUP_ID], ["usernames", "a.user b.user c.user"]]),
      ),
    ).toEqual({ success: false, error: "Too many usernames for one batch." });

    expect(
      await addGroupMembersAction(
        null,
        formData([["groupId", GROUP_ID], ["usernames", "peer.user unknown.user"]]),
      ),
    ).toEqual({ success: false, error: "Some usernames are not available." });
    expect(mockBatch).not.toHaveBeenCalled();

    for (const data of [
      formData([["groupId", GROUP_ID], ["username", "peer.user"]]),
      formData([["groupId", GROUP_ID], ["username", "peer.user"], ["role", "admin"]]),
    ]) {
      expect((await setGroupMemberRoleAction(null, data)).success).toBe(false);
    }
    expect(
      await setGroupMemberRoleAction(
        null,
        formData([
          ["groupId", GROUP_ID],
          ["username", "peer.user"],
          ["role", "owner"],
        ]),
      ),
    ).toEqual({ success: true, message: "Member role updated." });
    expect(mockRole).toHaveBeenCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      GROUP_ID,
      "sub-peer",
      "owner",
    );
  });

  it("validates content and thread label, sends with the runtime budget, and rotates keys on idempotency failures", async () => {
    expect(
      await sendGroupMessageAction(
        null,
        formData([
          ["groupId", GROUP_ID],
          ["subject", "Hi"],
          ["body", "Body"],
          ["idempotencyKey", "key-12345678"],
          ["threadLabel", ""],
        ]),
      ),
    ).toEqual({ success: true, message: "Message sent.", regenerateKey: true });
    expect(mockSend).toHaveBeenCalledWith(
      "session-token",
      100_000,
      GROUP_ID,
      {
        kind: "demo_note",
        subject: "Hi",
        body: "Body",
        idempotencyKey: "key-12345678",
        forwardToEmail: false,
      },
    );

    expect(
      await sendGroupMessageAction(
        null,
        formData([
          ["groupId", GROUP_ID],
          ["subject", ""],
          ["body", "Body"],
          ["idempotencyKey", "key-12345678"],
          ["threadLabel", ""],
        ]),
      ),
    ).toMatchObject({ success: false, error: SUBJECT_BODY_ERROR });

    expect(
      await sendGroupMessageAction(
        null,
        formData([
          ["groupId", GROUP_ID],
          ["subject", "Hi"],
          ["body", "Body"],
          ["idempotencyKey", "key-12345678"],
          ["threadLabel", "missing"],
        ]),
      ),
    ).toEqual({ success: false, error: "Choose a configured thread label." });

    await sendGroupMessageAction(
      null,
      formData([
        ["groupId", GROUP_ID],
        ["subject", "Hi"],
        ["body", "Body"],
        ["idempotencyKey", "key-12345678"],
        ["threadLabel", "topic"],
        ["forwardToEmail", "on"],
      ]),
    );
    expect(mockSend).toHaveBeenLastCalledWith(
      "session-token",
      100_000,
      GROUP_ID,
      {
        kind: "demo_note",
        subject: "Hi",
        body: "Body",
        idempotencyKey: "key-12345678",
        forwardToEmail: true,
        threadLabel: "topic",
      },
    );

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockSend.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "idempotency_conflict" }),
    );
    expect(
      await sendGroupMessageAction(
        null,
        formData([
          ["groupId", GROUP_ID],
          ["subject", "Hi"],
          ["body", "Body"],
          ["idempotencyKey", "key-12345678"],
          ["threadLabel", ""],
        ]),
      ),
    ).toMatchObject({ success: false, regenerateKey: true });
    warn.mockRestore();
  });
});
