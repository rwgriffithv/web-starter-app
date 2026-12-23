import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    listGroups: vi.fn(),
    listInbox: vi.fn(),
    listOutbox: vi.fn(),
  };
});
vi.mock("../labels", () => ({ resolveUserLabels: vi.fn() }));

import { listGroups, listInbox, listOutbox } from "@/lib/message-client";
import { makeMessage, makeServiceMessage } from "@/test/message-fixtures";
import { resolveUserLabels } from "../labels";
import { loadMuteCandidates, publicMuteCandidates } from "./mute-candidates";

const mockGroups = vi.mocked(listGroups);
const mockInbox = vi.mocked(listInbox);
const mockOutbox = vi.mocked(listOutbox);
const mockLabels = vi.mocked(resolveUserLabels);
const VIEWER = { sub: "sub-viewer", username: "viewer" };
const labels = new Map([
  ["sub-b", { label: "Bravo", admin: false, canReply: true, username: "bravo" }],
  ["sub-a", { label: "Alpha", admin: false, canReply: true }],
]);

function group(id: string, kind: "list" | "room" | "direct") {
  return {
    id,
    label: id,
    kind,
    displayName: id,
    contentProtection: "plaintext" as const,
    postPolicy: "members" as const,
    memberVisibility: "members" as const,
    memberLimit: 100,
    membershipVersion: 1,
    role: "member" as const,
    createdAt: 1,
    updatedAt: 1,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGroups
    .mockResolvedValueOnce({
      groups: [group("g-list", "list"), group("g-direct", "direct")],
      nextCursor: "groups-2",
    })
    .mockResolvedValueOnce({ groups: [group("g-room", "room")] });
  mockInbox
    .mockResolvedValueOnce({
      items: [
        { delivery: {} as never, message: makeMessage({ senderAuthSub: "sub-b" }) },
        {
          delivery: {} as never,
          message: makeMessage({ senderAuthSub: "sub-c", groupId: "g-list" }),
        },
        {
          delivery: {} as never,
          message: makeMessage({ senderAuthSub: "sub-d", groupId: "g-direct" }),
        },
        {
          delivery: {} as never,
          message: makeMessage({ senderAuthSub: "sub-e", groupId: "g-room", threadId: "t-1" }),
        },
        { delivery: {} as never, message: makeMessage({ senderAuthSub: "sub-viewer" }) },
        { delivery: {} as never, message: makeServiceMessage() },
        { delivery: {} as never, message: makeMessage({ senderAuthSub: "" }) },
      ],
      nextCursor: "inbox-2",
    })
    .mockResolvedValueOnce({
      items: [
        {
          delivery: {} as never,
          message: makeMessage({ senderAuthSub: "sub-f", groupId: "g-unknown" }),
        },
      ],
    })
    .mockResolvedValueOnce({
      items: [{ delivery: {} as never, message: makeMessage({ senderAuthSub: "sub-a" }) }],
    });
  mockOutbox
    .mockResolvedValueOnce({
      items: [makeMessage({ senderAuthSub: "sub-a" })],
    })
    .mockRejectedValueOnce(new Error("outbox unavailable"));
  mockLabels.mockResolvedValue(labels as never);
});

describe("loadMuteCandidates", () => {
  it("classifies visible user senders, excludes viewer/services, paginates, sorts, and labels", async () => {
    const result = await loadMuteCandidates("token", VIEWER);

    expect(mockGroups).toHaveBeenNthCalledWith(1, "token", {
      scope: "member",
      limit: 20,
    });
    expect(mockGroups).toHaveBeenNthCalledWith(2, "token", {
      scope: "member",
      limit: 20,
      cursor: "groups-2",
    });
    expect(mockInbox).toHaveBeenNthCalledWith(1, "token", {
      state: "active",
      limit: 50,
      includeContent: false,
    });
    expect(mockInbox).toHaveBeenNthCalledWith(2, "token", {
      state: "active",
      limit: 50,
      includeContent: false,
      cursor: "inbox-2",
    });
    expect(mockInbox).toHaveBeenNthCalledWith(3, "token", {
      state: "archived",
      limit: 50,
      includeContent: false,
    });
    expect(mockLabels).toHaveBeenCalledWith(
      ["sub-b", "sub-d", "sub-a", "sub-c", "sub-f", "sub-e"],
      VIEWER,
    );
    expect(result).toEqual({
      direct: [
        { authSub: "sub-a", index: 0, label: "Alpha" },
        { authSub: "sub-b", index: 1, label: "Bravo", username: "bravo" },
        { authSub: "sub-d", index: 2, label: "App user" },
      ],
      group: [
        { authSub: "sub-c", index: 0, label: "App user" },
        { authSub: "sub-f", index: 1, label: "App user" },
      ],
      thread: [{ authSub: "sub-e", index: 0, label: "App user" }],
    });
    expect(result.direct.find((entry) => entry.authSub === "sub-d")?.label).toBe("App user");
    expect(result.direct.find((entry) => entry.authSub === "sub-b")?.username).toBe("bravo");
  });

  it("tolerates group, inbox, and outbox failures and caps pagination loops", async () => {
    mockGroups.mockReset().mockRejectedValue(new Error("groups down"));
    const manyInbox = {
      items: [{ delivery: {} as never, message: makeMessage({ senderAuthSub: "sub-a" }) }],
      nextCursor: "again",
    };
    mockInbox.mockReset().mockResolvedValue(manyInbox);
    mockOutbox.mockReset().mockRejectedValue(new Error("outbox down"));

    const result = await loadMuteCandidates("token", VIEWER);
    expect(result.group).toEqual([]);
    expect(result.direct).toEqual([{ authSub: "sub-a", index: 0, label: "Alpha" }]);
    expect(mockInbox).toHaveBeenCalledTimes(20);
    expect(mockOutbox).toHaveBeenCalledTimes(1);
    expect(mockOutbox).toHaveBeenCalledWith("token", {
      limit: 50,
      includeContent: false,
    });
  });

  it("publicMuteCandidates strips authSubs and optional missing usernames", () => {
    expect(
      publicMuteCandidates([
        { authSub: "secret-1", index: 0, label: "Alpha" },
        { authSub: "secret-2", index: 1, label: "Bravo", username: "bravo" },
      ]),
    ).toEqual([
      { index: 0, label: "Alpha" },
      { index: 1, label: "Bravo", username: "bravo" },
    ]);
  });
});
