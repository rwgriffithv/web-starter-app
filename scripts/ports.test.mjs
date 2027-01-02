import { describe, expect, it } from "vitest";
import { LOCAL_DEV_PORTS } from "./dev-defaults.mjs";
import { resolveE2EPorts } from "./ports.mjs";

describe("resolveE2EPorts", () => {
  it("defaults all nine disposable ports away from developer defaults", () => {
    expect(resolveE2EPorts({})).toEqual({
      E2E_PORT: "3100",
      E2E_SERVER_PORT: "3187",
      E2E_MEDIA_PORT: "3181",
      E2E_AUTH_PORT: "3182",
      E2E_SPEECH_PORT: "3183",
      E2E_MESSAGE_PORT: "3184",
      E2E_SMTP_PORT: "3185",
      E2E_SMTP_HTTP_PORT: "3186",
      E2E_POSTGRES_PORT: "55433",
    });
  });

  it("rejects developer default ports and the system PostgreSQL port", () => {
    expect(() =>
      resolveE2EPorts({ E2E_POSTGRES_PORT: String(LOCAL_DEV_PORTS.localPostgres) }),
    ).toThrow(/developer default port/);
    expect(() => resolveE2EPorts({ E2E_SMTP_PORT: String(LOCAL_DEV_PORTS.vite) })).toThrow(
      /developer default port/,
    );
    expect(() => resolveE2EPorts({ E2E_POSTGRES_PORT: "5432" })).toThrow(/reserved system port/);
  });

  it("rejects duplicate and invalid ports", () => {
    expect(() => resolveE2EPorts({ E2E_PORT: "55433" })).toThrow(/same port 55433/);
    expect(() => resolveE2EPorts({ E2E_POSTGRES_PORT: "not-a-port" })).toThrow(
      /must be a port between 1 and 65535/,
    );
    expect(() => resolveE2EPorts({ E2E_POSTGRES_PORT: "70000" })).toThrow(
      /must be a port between 1 and 65535/,
    );
  });
});
