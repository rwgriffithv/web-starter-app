import { describe, it, expect } from "vitest";
import { banError, removalError } from "./user-rules";

describe("removalError", () => {
  it("refuses removing your own account", () => {
    expect(removalError("me", "me", "guest", 5)).toBe("You cannot remove your own account.");
  });

  it("refuses removing the last admin", () => {
    expect(removalError("me", "other", "admin", 1)).toBe("Cannot remove the last admin.");
  });

  it("allows removing an admin when another admin remains", () => {
    expect(removalError("me", "other", "admin", 2)).toBeNull();
  });

  it("allows removing a guest", () => {
    expect(removalError("me", "other", "guest", 1)).toBeNull();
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
