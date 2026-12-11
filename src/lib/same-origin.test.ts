import { describe, expect, it } from "vitest";
import { isCrossOriginRequest } from "./same-origin";

function request(
  url: string,
  options: { origin?: string; host?: string; forwardedHost?: string } = {},
): Request {
  const headers: Record<string, string> = {};
  if (options.origin !== undefined) headers.origin = options.origin;
  if (options.host !== undefined) headers.host = options.host;
  if (options.forwardedHost !== undefined) headers["x-forwarded-host"] = options.forwardedHost;
  return new Request(url, { method: "POST", headers, body: "test" });
}

describe("isCrossOriginRequest", () => {
  it("allows the public host when Next sees an internal request URL", () => {
    expect(
      isCrossOriginRequest(
        request("http://0.0.0.0:3000/api/media", {
          origin: "https://app.example.test",
          host: "app.example.test",
          forwardedHost: "app.example.test",
        }),
      ),
    ).toBe(false);
  });

  it("allows a same-host origin when TLS terminates at the proxy", () => {
    expect(
      isCrossOriginRequest(
        request("http://app.example.test/api/media", {
          origin: "https://app.example.test",
        }),
      ),
    ).toBe(false);
  });

  it("uses the first forwarded host", () => {
    expect(
      isCrossOriginRequest(
        request("http://0.0.0.0:3000/api/media", {
          origin: "https://app.example.test",
          forwardedHost: "app.example.test, proxy.internal:8080",
        }),
      ),
    ).toBe(false);
  });

  it("prefers the forwarded public host over an internal Host", () => {
    expect(
      isCrossOriginRequest(
        request("http://0.0.0.0:3000/api/media", {
          origin: "https://app.example.test",
          host: "app:3000",
          forwardedHost: "app.example.test",
        }),
      ),
    ).toBe(false);
  });

  it("rejects when the forwarded host differs from Origin even if Host matches", () => {
    expect(
      isCrossOriginRequest(
        request("http://0.0.0.0:3000/api/media", {
          origin: "https://app.example.test",
          host: "app.example.test",
          forwardedHost: "evil.example",
        }),
      ),
    ).toBe(true);
  });

  it("compares host names case-insensitively", () => {
    expect(
      isCrossOriginRequest(
        request("http://0.0.0.0:3000/api/media", {
          origin: "https://APP.EXAMPLE.TEST",
          forwardedHost: "App.Example.Test",
        }),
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
        request("http://0.0.0.0:3000/api/media", {
          origin: "https://evil.example",
          host: "app.example.test",
          forwardedHost: "app.example.test",
        }),
      ),
    ).toBe(true);
  });

  it("rejects a different port on the same host", () => {
    expect(
      isCrossOriginRequest(
        request("http://app.example.test/api/media", {
          origin: "https://app.example.test:8443",
        }),
      ),
    ).toBe(true);
  });

  it("rejects a forwarded host that differs from Origin", () => {
    expect(
      isCrossOriginRequest(
        request("http://0.0.0.0:3000/api/media", {
          origin: "https://app.example.test",
          forwardedHost: "evil.example",
        }),
      ),
    ).toBe(true);
  });

  it("rejects an invalid Origin", () => {
    expect(
      isCrossOriginRequest(
        request("http://app.example.test/api/media", { origin: "null" }),
      ),
    ).toBe(true);
  });

  it("rejects an Origin that has no host", () => {
    expect(
      isCrossOriginRequest(
        request("http://app.example.test/api/media", { origin: "file:///tmp/a" }),
      ),
    ).toBe(true);
  });
});
