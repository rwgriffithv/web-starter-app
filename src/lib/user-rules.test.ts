import { describe, it, expect } from "vitest";
import { banError, removalError } from "./user-rules";

describe("removalError", () => {
  it("refuses removing your own account", () => {
    expect(removalError("me", "me", "guest", 5, true)).toBe("You cannot remove your own account.");
  });

  it("refuses removing the last usable admin", () => {
    expect(removalError("me", "other", "admin", 1, true)).toBe(
      "Cannot remove the last usable admin. Promote another user to admin first.",
    );
  });

  it("allows removing an admin when another usable admin remains", () => {
    expect(removalError("me", "other", "admin", 2, true)).toBeNull();
  });

  it("allows removing a banned admin when only one usable admin remains", () => {
    expect(removalError("me", "other", "admin", 1, false)).toBeNull();
  });

  it("allows removing an inactive admin when only one usable admin remains", () => {
    expect(removalError("me", "other", "admin", 1, false)).toBeNull();
  });

  it("allows removing a guest regardless of the admin count", () => {
    expect(removalError("me", "other", "guest", 1, false)).toBeNull();
  });
});

describe("banError", () => {
  it("refuses banning your own account", () => {
    expect(banError("me", "me")).toBe("You cannot ban your own account.");
  });

  it("allows banning another account", () => {
    expect(banError("me", "other")).toBeNull();
  });
});
