import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/auth-client", async () => {
  class AuthServiceError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "AuthServiceError";
      this.status = status;
    }
  }
  return {
    createUser: vi.fn(),
    deleteUser: vi.fn(),
    getAuthConfig: vi.fn(),
    getUser: vi.fn(),
    banUser: vi.fn(),
    unbanUser: vi.fn(),
    issueAccountToken: vi.fn(),
    purgeUser: vi.fn(),
    AuthServiceError,
  };
});
vi.mock("@/lib/admin-roster", async () => {
  const actual = await vi.importActual<typeof import("@/lib/admin-roster")>("@/lib/admin-roster");
  return { ...actual, countUsableAdmins: vi.fn() };
});
vi.mock("@/lib/db", () => ({
  setUserRole: vi.fn(),
  deleteUserRole: vi.fn(),
  deleteIdentityVerification: vi.fn(),
  getUserRole: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    banUserFromMessaging: vi.fn(),
    createModerationWarning: vi.fn(),
    unbanUserFromMessaging: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { getCurrentUser, type AppUser } from "@/lib/auth";
import {
  AuthServiceError,
  banUser,
  createUser,
  deleteUser,
  getAuthConfig,
  getUser,
  issueAccountToken,
  purgeUser,
  type IdentityUser,
  unbanUser,
} from "@/lib/auth-client";
import { revalidatePath } from "next/cache";
import { countUsableAdmins } from "@/lib/admin-roster";
import { deleteIdentityVerification, deleteUserRole, getUserRole, setUserRole } from "@/lib/db";
import {
  MessageServiceError,
  banUserFromMessaging,
  createModerationWarning,
  unbanUserFromMessaging,
} from "@/lib/message-client";
import {
  INVALID_BAN_DURATION_MESSAGE,
  INVALID_MODERATION_REASON_MESSAGE,
  MUTATION_TIMEOUT_MESSAGE,
  USER_NOT_BANNED_MESSAGE,
} from "@/app/messages/error-message";
import {
  banUserAction,
  banUserFromMessagingAction,
  createUserAction,
  createVerificationLinkAction,
  deleteUserAction,
  purgeUserAction,
  unbanUserAction,
  unbanUserFromMessagingAction,
  warnUserFromMessagingAction,
} from "./actions";

const mockGetCurrentUser = vi.mocked(getCurrentUser);
const mockCreateUser = vi.mocked(createUser);
const mockDeleteUser = vi.mocked(deleteUser);
const mockGetAuthConfig = vi.mocked(getAuthConfig);
const mockGetUser = vi.mocked(getUser);
const mockBanUser = vi.mocked(banUser);
const mockUnbanUser = vi.mocked(unbanUser);
const mockIssueAccountToken = vi.mocked(issueAccountToken);
const mockPurgeUser = vi.mocked(purgeUser);
const mockDeleteVerification = vi.mocked(deleteIdentityVerification);
const mockSetUserRole = vi.mocked(setUserRole);
const mockDeleteUserRole = vi.mocked(deleteUserRole);
const mockGetUserRole = vi.mocked(getUserRole);
const mockCountUsableAdmins = vi.mocked(countUsableAdmins);
const mockCreateModerationWarning = vi.mocked(createModerationWarning);
const mockBanUserFromMessaging = vi.mocked(banUserFromMessaging);
const mockUnbanUserFromMessaging = vi.mocked(unbanUserFromMessaging);
const mockRevalidatePath = vi.mocked(revalidatePath);

const adminActor: AppUser = {
  sub: "admin-sub",
  username: "admin",
  bannedUntil: null,
  banReason: null,
  name: "Admin",
  role: "admin" as const,
  createdAt: "",
};
const guestActor = { ...adminActor, sub: "guest-sub", username: "guest1", role: "guest" as const };

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

function identity(overrides: Partial<IdentityUser> = {}): IdentityUser {
  return {
    sub: "target-sub",
    username: "target",
    name: "Target",
    bannedUntil: null,
    banReason: null,
    isActive: true,
    createdAt: "",
    updatedAt: "",
    deletedAt: null,
    ...overrides,
  };
}

const validCreate = {
  username: "newbie",
  name: "New User",
  password: "password123",
};

function authConfig(passwordMinLength = 8) {
  return {
    passwordMinLength,
    sessionIdleTtlSeconds: 3600,
    sessionAbsoluteTtlSeconds: 86400,
    accessTtlSeconds: 28800,
    tokenTtlSeconds: 3600,
    issuer: "https://auth.test",
    jwksUrl: "https://auth.test/.well-known/jwks.json",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSetUserRole.mockReset();
  mockGetCurrentUser.mockResolvedValue(adminActor);
  mockCountUsableAdmins.mockResolvedValue(2);
  mockGetAuthConfig.mockResolvedValue(authConfig());
  mockGetUser.mockResolvedValue(identity());
});

describe("admin user actions", () => {
  it("rejects guests and anonymous callers for every action", async () => {
    const unauthorized = { success: false, error: "Unauthorized." };
    for (const actor of [guestActor, null]) {
      mockGetCurrentUser.mockResolvedValue(actor);
      expect(await createUserAction(null, formData(validCreate))).toEqual(unauthorized);
      expect(await deleteUserAction(null, formData({ sub: "some-sub" }))).toEqual(unauthorized);
      expect(await purgeUserAction(null, formData({ sub: "some-sub" }))).toEqual(unauthorized);
      expect(await banUserAction(null, formData({ sub: "some-sub" }))).toEqual(unauthorized);
      expect(await unbanUserAction(null, formData({ sub: "some-sub" }))).toEqual(unauthorized);
    }
    expect(mockCreateUser).not.toHaveBeenCalled();
    expect(mockDeleteUser).not.toHaveBeenCalled();
    expect(mockPurgeUser).not.toHaveBeenCalled();
    expect(mockBanUser).not.toHaveBeenCalled();
    expect(mockUnbanUser).not.toHaveBeenCalled();
  });

  it("creates a user with the default guest role", async () => {
    mockCreateUser.mockResolvedValue(
      identity({ sub: "new-sub", username: "newbie", name: "New User" }),
    );
    expect(await createUserAction(null, formData(validCreate))).toEqual({ success: true });
    expect(mockCreateUser).toHaveBeenCalledWith({
      username: "newbie",
      name: "New User",
      password: "password123",
    });
    expect(mockSetUserRole).toHaveBeenCalledWith("new-sub", "guest");
  });

  it("creates the user when the optional auth config read fails", async () => {
    mockGetAuthConfig.mockRejectedValue(new Error("auth down"));
    mockCreateUser.mockResolvedValue(
      identity({ sub: "new-sub", username: "newbie", name: "New User" }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await createUserAction(null, formData(validCreate))).toEqual({ success: true });
    expect(mockCreateUser).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("auth config read"));
    warn.mockRestore();
  });

  it("creates an admin when the admin role is chosen, including email-shaped usernames", async () => {
    mockCreateUser.mockResolvedValue(
      identity({ sub: "new-sub", username: "boss@example.com", name: "Boss" }),
    );
    const result = await createUserAction(
      null,
      formData({ username: "boss@example.com", name: "Boss", password: "password123", role: "admin" }),
    );
    expect(result).toEqual({ success: true });
    expect(mockCreateUser).toHaveBeenCalledWith(
      expect.objectContaining({ username: "boss@example.com" }),
    );
    expect(mockSetUserRole).toHaveBeenCalledWith("new-sub", "admin");
  });

  it("purges the auth account when the local role write fails", async () => {
    mockCreateUser.mockResolvedValue(
      identity({ sub: "new-sub", username: "newbie", name: "New User" }),
    );
    mockSetUserRole.mockImplementation(() => {
      throw new Error("database is locked");
    });
    mockDeleteUser.mockResolvedValue({ success: true });
    mockPurgeUser.mockResolvedValue({ success: true, purged: true });

    expect(await createUserAction(null, formData(validCreate))).toEqual({
      success: false,
      error: "Failed to create the user.",
    });
    expect(mockDeleteUser).toHaveBeenCalledWith("new-sub");
    expect(mockPurgeUser).toHaveBeenCalledWith("new-sub");
  });

  it("validates input before calling the auth service", async () => {
    expect(
      await createUserAction(null, formData({ ...validCreate, password: "short" })),
    ).toEqual({ success: false, error: "Password must be at least 8 characters." });
    expect(
      await createUserAction(null, formData({ ...validCreate, username: "x" })),
    ).toMatchObject({ success: false });
    expect(
      await createUserAction(null, formData({ ...validCreate, role: "superadmin" })),
    ).toEqual({ success: false, error: "Invalid role." });
    expect(mockCreateUser).not.toHaveBeenCalled();
  });

  it("uses the auth service's runtime password minimum", async () => {
    mockGetAuthConfig.mockResolvedValue(authConfig(12));
    expect(
      await createUserAction(null, formData({ ...validCreate, password: "elevenchars" })),
    ).toEqual({ success: false, error: "Password must be at least 12 characters." });
    expect(mockCreateUser).not.toHaveBeenCalled();

    mockCreateUser.mockResolvedValue(
      identity({ sub: "new-sub", username: "newbie", name: "New User" }),
    );
    expect(
      await createUserAction(null, formData({ ...validCreate, password: "twelvechars!" })),
    ).toEqual({ success: true });
    expect(mockCreateUser).toHaveBeenCalledWith(
      expect.objectContaining({ password: "twelvechars!" }),
    );
  });

  it("maps password_too_short with the configured minimum", async () => {
    mockGetAuthConfig.mockResolvedValue(authConfig(12));
    mockCreateUser.mockRejectedValue(new AuthServiceError(400, "password_too_short"));
    expect(await createUserAction(null, formData(validCreate))).toEqual({
      success: false,
      error: "Password must be at least 12 characters.",
    });
  });

  it("maps a 409 from the auth service to a friendly message", async () => {
    mockCreateUser.mockRejectedValue(new AuthServiceError(409, "username_taken"));
    expect(await createUserAction(null, formData(validCreate))).toEqual({
      success: false,
      error: "That username is already in use.",
    });
    expect(mockSetUserRole).not.toHaveBeenCalled();
  });

  it("explains that a deleted account keeps its username reserved", async () => {
    mockCreateUser.mockRejectedValue(new AuthServiceError(409, "username_reserved"));
    expect(await createUserAction(null, formData(validCreate))).toEqual({
      success: false,
      error:
        "That username belongs to a deleted account. Permanently delete it from Deleted accounts before reusing it.",
    });
    expect(mockSetUserRole).not.toHaveBeenCalled();
  });

  it("deletes a user and their app role", async () => {
    mockGetUserRole.mockReturnValue("guest");
    mockDeleteUser.mockResolvedValue({ success: true });
    expect(await deleteUserAction(null, formData({ sub: "target-sub" }))).toEqual({ success: true });
    expect(mockDeleteUser).toHaveBeenCalledWith("target-sub");
    expect(mockDeleteUserRole).toHaveBeenCalledWith("target-sub");
    expect(mockDeleteVerification).toHaveBeenCalledWith("target-sub");
  });

  it("permanently deletes a tombstone and clears local leftovers", async () => {
    mockPurgeUser.mockResolvedValue({ success: true, purged: true });
    expect(await purgeUserAction(null, formData({ sub: "old-sub" }))).toEqual({ success: true });
    expect(mockPurgeUser).toHaveBeenCalledWith("old-sub");
    expect(mockDeleteUserRole).toHaveBeenCalledWith("old-sub");
    expect(mockDeleteVerification).toHaveBeenCalledWith("old-sub");
  });

  it("refuses to permanently delete an account that is still active", async () => {
    mockPurgeUser.mockRejectedValue(new AuthServiceError(409, "user_not_deleted"));
    expect(await purgeUserAction(null, formData({ sub: "target-sub" }))).toEqual({
      success: false,
      error: "That account is still active. Remove it first, then delete it permanently.",
    });
    expect(mockDeleteUserRole).not.toHaveBeenCalled();
    expect(mockDeleteVerification).not.toHaveBeenCalled();
  });

  it("maps a 404 on delete to a friendly message and deletes non-last admins", async () => {
    mockGetUserRole.mockReturnValue("guest");
    mockGetUser.mockRejectedValue(new AuthServiceError(404, "not_found"));
    expect(await deleteUserAction(null, formData({ sub: "ghost-sub" }))).toEqual({
      success: false,
      error: "User not found.",
    });
    expect(mockDeleteUser).not.toHaveBeenCalled();
    expect(mockDeleteUserRole).not.toHaveBeenCalled();
    mockGetUser.mockResolvedValue(
      identity({ sub: "other-admin-sub", username: "otheradmin", name: "Other Admin" }),
    );

    mockGetUserRole.mockReturnValue("admin");
    mockCountUsableAdmins.mockResolvedValue(2);
    mockDeleteUser.mockResolvedValue({ success: true });
    expect(await deleteUserAction(null, formData({ sub: "other-admin-sub" }))).toEqual({
      success: true,
    });
    expect(mockDeleteUserRole).toHaveBeenCalledWith("other-admin-sub");
  });

  it("refuses to delete yourself or the last admin", async () => {
    expect(await deleteUserAction(null, formData({ sub: "admin-sub" }))).toEqual({
      success: false,
      error: "You cannot remove your own account.",
    });

    mockGetUserRole.mockReturnValue("admin");
    mockCountUsableAdmins.mockResolvedValue(1);
    expect(await deleteUserAction(null, formData({ sub: "other-admin-sub" }))).toEqual({
      success: false,
      error: "Cannot remove the last usable admin. Promote another user to admin first.",
    });
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("allows removing a banned admin without reducing the usable-admin count", async () => {
    mockGetUserRole.mockReturnValue("admin");
    mockCountUsableAdmins.mockResolvedValue(1);
    mockGetUser.mockResolvedValue(
      identity({
        sub: "banned-admin-sub",
        username: "bannedadmin",
        name: "Banned Admin",
        bannedUntil: 4102444800,
        banReason: "spam",
      }),
    );
    mockDeleteUser.mockResolvedValue({ success: true });
    expect(await deleteUserAction(null, formData({ sub: "banned-admin-sub" }))).toEqual({
      success: true,
    });
    expect(mockDeleteUser).toHaveBeenCalledWith("banned-admin-sub");
    expect(mockDeleteUserRole).toHaveBeenCalledWith("banned-admin-sub");
  });

  it("allows removing an inactive admin without reducing the usable-admin count", async () => {
    mockGetUserRole.mockReturnValue("admin");
    mockCountUsableAdmins.mockResolvedValue(1);
    mockGetUser.mockResolvedValue(
      identity({
        sub: "inactive-admin-sub",
        username: "inactiveadmin",
        name: "Inactive Admin",
        isActive: false,
      }),
    );
    mockDeleteUser.mockResolvedValue({ success: true });
    expect(await deleteUserAction(null, formData({ sub: "inactive-admin-sub" }))).toEqual({
      success: true,
    });
    expect(mockDeleteUser).toHaveBeenCalledWith("inactive-admin-sub");
  });

  it("requires a duration, bans for that duration, and refuses self-ban", async () => {
    mockBanUser.mockResolvedValue(identity({ bannedUntil: 1893456000 }));
    // No permanent bans: a missing duration is an error, not a default.
    expect(await banUserAction(null, formData({ sub: "target-sub" }))).toEqual({
      success: false,
      error: "Invalid ban duration.",
    });
    expect(mockBanUser).not.toHaveBeenCalled();

    expect(
      await banUserAction(null, formData({ sub: "target-sub", durationSeconds: "3600", reason: "spam" })),
    ).toEqual({ success: true });
    expect(mockBanUser).toHaveBeenCalledWith("target-sub", { durationSeconds: 3600, reason: "spam" });

    expect(await banUserAction(null, formData({ sub: "target-sub", durationSeconds: "-1" }))).toEqual({
      success: false,
      error: "Invalid ban duration.",
    });

    expect(await banUserAction(null, formData({ sub: "admin-sub" }))).toEqual({
      success: false,
      error: "You cannot ban your own account.",
    });
  });

  it("mints a one-time verification link for admins only", async () => {
    mockIssueAccountToken.mockResolvedValue({ token: "tok-1", expiresAt: 123, purpose: "verify" });
    expect(await createVerificationLinkAction(null, formData({ sub: "target-sub" }))).toEqual({
      success: true,
      link: "/verify?token=tok-1",
    });
    expect(mockIssueAccountToken).toHaveBeenCalledWith("target-sub", "verify", 3600);

    mockGetCurrentUser.mockResolvedValue(guestActor);
    expect(await createVerificationLinkAction(null, formData({ sub: "target-sub" }))).toEqual({
      success: false,
      error: "Unauthorized.",
    });

    mockGetCurrentUser.mockResolvedValue(adminActor);
    mockIssueAccountToken.mockRejectedValue(new Error("auth down"));
    expect(await createVerificationLinkAction(null, formData({ sub: "target-sub" }))).toEqual({
      success: false,
      error: "Failed to create the verification link.",
    });
  });

  it("unbans and maps not-banned conflicts", async () => {
    mockUnbanUser.mockRejectedValue(new AuthServiceError(409, "user_not_banned"));
    expect(await unbanUserAction(null, formData({ sub: "target-sub" }))).toEqual({
      success: false,
      error: "That user is not banned.",
    });

    mockUnbanUser.mockResolvedValue(identity());
    expect(await unbanUserAction(null, formData({ sub: "target-sub" }))).toEqual({ success: true });
    expect(mockUnbanUser).toHaveBeenCalledWith("target-sub");
  });
});

describe("admin messaging moderation actions", () => {
  it("rejects guests and anonymous callers for all messaging moderation actions", async () => {
    const unauthorized = { success: false, error: "Unauthorized." };
    for (const actor of [guestActor, null]) {
      mockGetCurrentUser.mockResolvedValue(actor);
      expect(
        await warnUserFromMessagingAction(null, formData({ sub: "target-sub", warningReason: "x" })),
      ).toEqual(unauthorized);
      expect(
        await banUserFromMessagingAction(
          null,
          formData({ sub: "target-sub", messagingBanDurationSeconds: "60" }),
        ),
      ).toEqual(unauthorized);
      expect(
        await unbanUserFromMessagingAction(null, formData({ sub: "target-sub" })),
      ).toEqual(unauthorized);
    }
    expect(mockCreateModerationWarning).not.toHaveBeenCalled();
    expect(mockBanUserFromMessaging).not.toHaveBeenCalled();
    expect(mockUnbanUserFromMessaging).not.toHaveBeenCalled();
  });

  it("warns a user from messaging and validates target and reason", async () => {
    expect(await warnUserFromMessagingAction(null, formData({}))).toEqual({
      success: false,
      error: "Missing user.",
    });
    expect(
      await warnUserFromMessagingAction(null, formData({ sub: "admin-sub", warningReason: "x" })),
    ).toEqual({
      success: false,
      error: "You cannot issue a messaging moderation warning to your own account.",
    });
    for (const reason of ["", "   ", "line\nbreak", "a".repeat(257)]) {
      expect(
        await warnUserFromMessagingAction(
          null,
          formData({ sub: "target-sub", warningReason: reason }),
        ),
      ).toEqual({ success: false, error: INVALID_MODERATION_REASON_MESSAGE });
    }
    expect(
      await warnUserFromMessagingAction(
        null,
        formData({ sub: "target-sub", warningReason: new File(["x"], "reason.txt") as unknown as string }),
      ),
    ).toEqual({ success: false, error: INVALID_MODERATION_REASON_MESSAGE });
    expect(mockCreateModerationWarning).not.toHaveBeenCalled();

    mockCreateModerationWarning.mockResolvedValueOnce({
      warning: {
        id: "warning-1",
        reason: "Repeated spam",
        source: "admin",
        issuedBy: "admin:admin-sub",
        createdAt: 1_700_000_000,
      },
    });
    expect(
      await warnUserFromMessagingAction(
        null,
        formData({ sub: "target-sub", warningReason: "  Repeated spam  " }),
      ),
    ).toEqual({ success: true });
    expect(mockCreateModerationWarning).toHaveBeenCalledWith("target-sub", {
      reason: "Repeated spam",
      actorAuthSub: "admin-sub",
    });
    expect(mockRevalidatePath).toHaveBeenCalledWith("/admin/users");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/admin/messages/moderation");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/messages", "layout");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/admin");
  });

  it("bans and unbans users from messaging with distinct validation and error mapping", async () => {
    expect(await banUserFromMessagingAction(null, formData({}))).toEqual({
      success: false,
      error: "Missing user.",
    });
    expect(
      await banUserFromMessagingAction(
        null,
        formData({ sub: "admin-sub", messagingBanDurationSeconds: "60" }),
      ),
    ).toEqual({
      success: false,
      error: "You cannot ban your own account from messaging.",
    });
    for (const duration of ["", "0", "-1", "1.5", "abc", "315360001"]) {
      expect(
        await banUserFromMessagingAction(
          null,
          formData({ sub: "target-sub", messagingBanDurationSeconds: duration }),
        ),
      ).toEqual({ success: false, error: INVALID_BAN_DURATION_MESSAGE });
    }
    expect(
      await banUserFromMessagingAction(
        null,
        formData({
          sub: "target-sub",
          messagingBanDurationSeconds: "60",
          messagingBanReason: "bad\nreason",
        }),
      ),
    ).toEqual({ success: false, error: INVALID_MODERATION_REASON_MESSAGE });
    expect(mockBanUserFromMessaging).not.toHaveBeenCalled();

    mockBanUserFromMessaging.mockResolvedValueOnce({
      ban: {
        bannedUntil: 1_700_000_060,
        issuedBy: "admin:admin-sub",
        issuedAt: 1_700_000_000,
        updatedAt: 1_700_000_000,
      },
    });
    expect(
      await banUserFromMessagingAction(
        null,
        formData({
          sub: "target-sub",
          messagingBanDurationSeconds: "60",
          messagingBanReason: "  Spam wave  ",
        }),
      ),
    ).toEqual({ success: true });
    expect(mockBanUserFromMessaging).toHaveBeenCalledWith("target-sub", {
      durationSeconds: 60,
      reason: "Spam wave",
      actorAuthSub: "admin-sub",
    });

    mockBanUserFromMessaging.mockClear();
    mockBanUserFromMessaging.mockResolvedValueOnce({
      ban: {
        bannedUntil: 1_700_086_400,
        issuedBy: "admin:admin-sub",
        issuedAt: 1_700_000_000,
        updatedAt: 1_700_000_000,
      },
    });
    expect(
      await banUserFromMessagingAction(
        null,
        formData({
          sub: "target-sub",
          messagingBanDurationSeconds: "86400",
          messagingBanReason: "   ",
        }),
      ),
    ).toEqual({ success: true });
    expect(mockBanUserFromMessaging).toHaveBeenCalledWith("target-sub", {
      durationSeconds: 86400,
      actorAuthSub: "admin-sub",
    });

    expect(await unbanUserFromMessagingAction(null, formData({}))).toEqual({
      success: false,
      error: "Missing user.",
    });
    mockUnbanUserFromMessaging.mockResolvedValueOnce({ success: true });
    expect(
      await unbanUserFromMessagingAction(null, formData({ sub: "target-sub" })),
    ).toEqual({ success: true });
    expect(mockUnbanUserFromMessaging).toHaveBeenCalledWith("target-sub", {
      actorAuthSub: "admin-sub",
    });
    expect(mockRevalidatePath).toHaveBeenCalledWith("/messages", "layout");
  });

  it("maps messaging moderation service errors to reviewed messages and logs metadata", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockCreateModerationWarning.mockRejectedValueOnce(
      new MessageServiceError({
        source: "message",
        status: 429,
        code: "rate_limited",
        retryAfterSeconds: 4,
      }),
    );
    expect(
      await warnUserFromMessagingAction(
        null,
        formData({ sub: "target-sub", warningReason: "Repeated spam" }),
      ),
    ).toEqual({ success: false, error: "Too many requests. Try again in 4 seconds." });

    mockBanUserFromMessaging.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 0, code: "timeout", timedOut: true }),
    );
    expect(
      await banUserFromMessagingAction(
        null,
        formData({ sub: "target-sub", messagingBanDurationSeconds: "60" }),
      ),
    ).toEqual({ success: false, error: MUTATION_TIMEOUT_MESSAGE });

    mockUnbanUserFromMessaging.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "user_not_banned" }),
    );
    expect(
      await unbanUserFromMessagingAction(null, formData({ sub: "target-sub" })),
    ).toEqual({ success: false, error: USER_NOT_BANNED_MESSAGE });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("messaging moderation warning failed: source=message status=429 code=rate_limited"),
    );
    expect(mockRevalidatePath).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
