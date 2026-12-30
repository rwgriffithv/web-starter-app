import { describe, expect, it } from "vitest";
import { sanitizeRedirect } from "./redirect";

describe("sanitizeRedirect", () => {
  it.each([
    "/",
    "/admin",
    "/admin/users?page=2#sessions",
    "/messages/outbox/abc?tab=details",
    "/features/speech?redirect=%2Fadmin",
    "/login-help",
    "/auth-unavailable-help",
  ])("allows internal path %s", (value) => {
    expect(sanitizeRedirect(value)).toBe(value);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["number", 42],
    ["array", ["/admin"]],
    ["object", { path: "/admin" }],
    ["empty string", ""],
    ["relative path", "admin"],
    ["absolute URL", "https://evil.example/admin"],
    ["protocol-relative URL", "//evil.example/admin"],
    ["triple slash", "///evil.example"],
    ["backslash", "/\\evil.example"],
    ["embedded backslash", "/admin\\users"],
    ["slash encoded once", "/%2fevil.example"],
    ["slash encoded twice", "/%252fevil.example"],
    ["backslash encoded", "/%5cevil.example"],
    ["encoded control", "/admin%00users"],
    ["control character", "/admin\nusers"],
    ["tab control", "/admin\tusers"],
    ["auth unavailable target", "/auth-unavailable"],
    ["auth unavailable with query", "/auth-unavailable?redirect=/admin"],
    ["auth unavailable child", "/auth-unavailable/retry"],
    ["login target", "/login"],
    ["login with redirect query", "/login?redirect=/admin/users"],
    ["login child", "/login/session"],
    ["encoded login target", "/%6cogin"],
    ["malformed percent", "/%ZZ"],
  ])("rejects unsafe redirect %s", (_label, value) => {
    expect(sanitizeRedirect(value)).toBe("/");
  });
});
