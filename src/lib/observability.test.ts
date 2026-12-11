import { afterEach, describe, expect, it, vi } from "vitest";
import { logOriginRejection } from "./observability";

function fakeRequest(values: Record<string, string>): Request {
  return {
    url: "http://0.0.0.0:3000/api/media",
    headers: {
      get: (name: string): string | null => values[name] ?? null,
    },
  } as unknown as Request;
}

function loggedLine(warn: { mock: { calls: unknown[][] } }): string {
  const [call] = warn.mock.calls;
  return String(call?.[0] ?? "");
}

describe("logOriginRejection", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs the Origin and the hosts the app compared", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    logOriginRejection(
      "background upload",
      fakeRequest({
        origin: "https://app.example.test",
        host: "app.example.test",
        "x-forwarded-host": "app.example.test",
      }),
    );

    const line = loggedLine(warn);
    expect(line).toContain("[server] background upload rejected cross-origin request:");
    expect(line).toContain("origin=https://app.example.test");
    expect(line).toContain("host=app.example.test");
    expect(line).toContain("forwarded_host=app.example.test");
    expect(line).toContain("request_origin=http://0.0.0.0:3000");
  });

  it("keeps untrusted header values on one line", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    logOriginRejection(
      "test",
      fakeRequest({
        origin: "https://app.example.test\nforged",
        host: "app.example.test\tforged\u2028also-forged",
      }),
    );

    const line = loggedLine(warn);
    expect(line).toContain("origin=https://app.example.test?forged");
    expect(line).toContain("host=app.example.test?forged?also-forged");
    expect(line).not.toContain("\n");
    expect(line).not.toContain("\u2028");
  });

  it("clamps long header values", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const long = "a".repeat(300);

    logOriginRejection(
      "test",
      fakeRequest({
        origin: `https://${long}`,
        host: long,
        "x-forwarded-host": long,
      }),
    );

    const line = loggedLine(warn);
    expect(line).toContain(`${"a".repeat(200)}...`);
    expect(line.length).toBeLessThan(800);
  });
});
