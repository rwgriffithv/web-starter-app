import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    isMessageConfigured: vi.fn(),
    getAddress: vi.fn(),
    getPreferences: vi.fn(),
  };
});
vi.mock("@/lib/message-crypto-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-store")>();
  return { ...actual, getCryptoReadiness: vi.fn() };
});
vi.mock("../labels", () => ({ resolveUserLabels: vi.fn() }));
vi.mock("./mute-candidates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mute-candidates")>();
  return { ...actual, loadMuteCandidates: vi.fn() };
});
vi.mock("./display-name-form", () => ({
  DisplayNameForm: (props: Record<string, unknown>) => (
    <div data-testid="display-name-form" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("./address-forms", () => ({
  AddressForms: (props: Record<string, unknown>) => (
    <div data-testid="address-forms" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("./preferences-forms", () => ({
  PreferencesForms: (props: Record<string, unknown>) => (
    <div data-testid="preferences-forms" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("./crypto-settings", () => ({
  CryptoSettings: (props: Record<string, unknown>) => (
    <div data-testid="crypto-settings" data-props={JSON.stringify(props)} />
  ),
}));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { getCryptoReadiness } from "@/lib/message-crypto-store";
import {
  MessageServiceError,
  getAddress,
  getPreferences,
  isMessageConfigured,
} from "@/lib/message-client";
import { makeAppUser } from "@/test/message-fixtures";
import { resolveUserLabels } from "../labels";
import { loadMuteCandidates } from "./mute-candidates";
import MessageSettingsPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockGetAddress = vi.mocked(getAddress);
const mockGetPrefs = vi.mocked(getPreferences);
const mockReadiness = vi.mocked(getCryptoReadiness);
const mockResolveLabels = vi.mocked(resolveUserLabels);
const mockLoadCandidates = vi.mocked(loadMuteCandidates);

const FINGERPRINT = "a".repeat(64);

function renderPage(params: Record<string, string | string[] | undefined> = {}) {
  return MessageSettingsPage({ searchParams: Promise.resolve(params) });
}

function propsOf(container: HTMLElement, testId: string): unknown {
  return JSON.parse(
    container.querySelector(`[data-testid="${testId}"]`)?.getAttribute("data-props") ?? "null",
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockGetAddress.mockResolvedValue({ address: "peer@example.test", verified: true });
  mockGetPrefs.mockResolvedValue({
    success: true,
    preferences: {
      direct: true,
      group: false,
      thread: true,
      mutedDirect: ["sub-muted"],
      mutedGroup: [],
      mutedThread: [],
    },
  });
  mockLoadCandidates.mockResolvedValue({
    direct: [{ index: 0, authSub: "sub-candidate", label: "Candidate", username: "cand" }],
    group: [],
    thread: [],
  });
  mockResolveLabels.mockResolvedValue(
    new Map([["sub-muted", { label: "Muted User", admin: false, canReply: true, username: "muted" }]]),
  );
  mockReadiness.mockReturnValue({
    identity: {
      authSub: "sub-viewer",
      publicIdentityJson: '{"v":1}',
      fingerprint: FINGERPRINT,
      suite: "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256",
      createdAt: 1,
    },
    backup: {
      authSub: "sub-viewer",
      identityFingerprint: FINGERPRINT,
      suite: "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256",
      kdf: "PBKDF2-SHA-256",
      kdfIterations: 600000,
      salt: "salt",
      nonce: "nonce",
      ciphertext: "cipher",
      version: 2,
      updatedAt: 1,
    },
    ready: true,
    backupVersion: 2,
  });
});

describe("MessageSettingsPage", () => {
  it("prompts signed-out visitors", async () => {
    mockUser.mockResolvedValue(null);
    render(await renderPage());
    expect(screen.getByText("Sign in to manage your message settings.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(mockGetAddress).not.toHaveBeenCalled();
  });

  it("shows the display-name form even when message settings are not configured", async () => {
    mockConfigured.mockReturnValue(false);
    const { container } = render(await renderPage({ verified: "1" }));
    expect(screen.getByText("Message settings are not configured for this deployment.")).toBeInTheDocument();
    expect(screen.getByText("Email address verified.")).toBeInTheDocument();
    expect(propsOf(container, "display-name-form")).toEqual({ currentName: "Viewer User" });
    expect(container.querySelector('[data-testid="address-forms"]')).toBeNull();
    expect(mockGetAddress).not.toHaveBeenCalled();
  });

  it("renders current name, forms, preferences, and crypto state", async () => {
    const { container } = render(await renderPage());
    expect(mockGetAddress).toHaveBeenCalledWith("session-token");
    expect(mockGetPrefs).toHaveBeenCalledWith("session-token");
    expect(mockLoadCandidates).toHaveBeenCalledWith("session-token", {
      sub: "sub-viewer",
      username: "viewer",
    });
    expect(propsOf(container, "address-forms")).toEqual({
      address: "peer@example.test",
      verified: true,
    });
    expect(propsOf(container, "preferences-forms")).toEqual({
      preferences: { direct: true, group: false, thread: true },
      muted: {
        direct: [{ index: 0, label: "Muted User", username: "muted" }],
        group: [],
        thread: [],
      },
      candidates: {
        direct: [{ index: 0, label: "Candidate", username: "cand" }],
        group: [],
        thread: [],
      },
    });
    expect(propsOf(container, "crypto-settings")).toMatchObject({
      viewerAuthSub: "sub-viewer",
      ready: true,
      identity: {
        fingerprint: FINGERPRINT,
        publicIdentityJson: '{"v":1}',
        backup: { version: 2, kdfIterations: 600000 },
      },
    });
    const prefsJson = JSON.stringify(propsOf(container, "preferences-forms"));
    expect(prefsJson).not.toContain("sub-candidate");
    expect(prefsJson).not.toContain("sub-muted");
    expect(container.innerHTML).not.toContain("auth_sub");
  });

  it("shows the verified notice only for a single string verified=1", async () => {
    const { unmount } = render(await renderPage({ verified: "1" }));
    expect(screen.getByText("Email address verified.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/messages/settings",
    );
    unmount();

    const { unmount: unmountArray } = render(await renderPage({ verified: ["1", "1"] }));
    expect(screen.queryByText("Email address verified.")).not.toBeInTheDocument();
    unmountArray();

    render(await renderPage({ verified: "0" }));
    expect(screen.queryByText("Email address verified.")).not.toBeInTheDocument();
  });

  it("degrades address and preferences failures without failing the page", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetAddress.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    mockGetPrefs.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    const { container } = render(await renderPage());
    expect(screen.getByText("Notification settings are unavailable right now.")).toBeInTheDocument();
    expect(screen.getByText("Notification preferences are unavailable right now.")).toBeInTheDocument();
    expect(container.querySelector('[data-testid="display-name-form"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="address-forms"]')).toBeNull();
    expect(container.querySelector('[data-testid="preferences-forms"]')).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      "[server] message settings read failed: source=message status=503 code=unavailable",
    );
    expect(warn).toHaveBeenCalledWith(
      "[server] message preferences read failed: source=message status=503 code=unavailable",
    );
    warn.mockRestore();
  });

  it("degrades crypto readiness failures without hiding message settings", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockReadiness.mockImplementation(() => {
      throw new Error("db down");
    });
    const { container } = render(await renderPage());
    expect(propsOf(container, "crypto-settings")).toEqual({
      viewerAuthSub: "sub-viewer",
      ready: false,
      identity: null,
    });
    expect(warn).toHaveBeenCalledWith("[server] crypto readiness read failed: Error");
    warn.mockRestore();
  });
});
