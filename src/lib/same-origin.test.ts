import { describe, expect, it } from "vitest";
import { isCrossOriginRequest } from "./same-origin";

function request(url: string, origin?: string): Request {
  return new Request(url, {
    method: "POST",
    headers: origin === undefined ? {} : { origin },
    body: "test",
  });
}

describe("isCrossOriginRequest", () => {
  it("allows a same-host origin when TLS terminates at the proxy", () => {
    expect(
      isCrossOriginRequest(
        request("http://app.example.test/api/media", "https://app.example.test"),
      ),
    ).toBe(false);
  });

  it("allows a same-origin request", () => {
    expect(
      isCrossOriginRequest(
        request("https://app.example.test/api/media", "https://app.example.test"),
      ),
    ).toBe(false);
  });

  it("allows non-browser clients that omit Origin", () => {
    expect(isCrossOriginRequest(request("http://app.example.test/api/media"))).toBe(
      false,
    );
  });

  it("rejects a different host", () => {
    expect(
      isCrossOriginRequest(
        request("http://app.example.test/api/media", "https://evil.example"),
      ),
    ).toBe(true);
  });

  it("rejects a different port on the same host", () => {
    expect(
      isCrossOriginRequest(
        request("http://app.example.test/api/media", "https://app.example.test:8443"),
      ),
    ).toBe(true);
  });

  it("rejects an invalid Origin", () => {
    expect(
      isCrossOriginRequest(request("http://app.example.test/api/media", "null")),
    ).toBe(true);
  });
});
