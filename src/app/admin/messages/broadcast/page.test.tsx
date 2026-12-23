import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const config = new Map<string, string>();
vi.mock("@/lib/site-config", () => ({
  getSiteConfig: vi.fn((key: string) => config.get(key)),
  setSiteConfig: vi.fn((key: string, value: string) => {
    config.set(key, value);
  }),
  transactSiteConfig: vi.fn((key: string, fn: (raw: string | undefined) => unknown) => {
    const outcome = fn(config.get(key)) as { result: unknown; next?: string };
    if (outcome.next !== undefined) config.set(key, outcome.next);
    return outcome.result;
  }),
}));
vi.mock("@/lib/auth", () => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return { ...actual, isMessageConfigured: vi.fn() };
});
vi.mock("./broadcast-controls", () => ({
  StartBroadcastForm: () => <div data-testid="start-form" />,
  AdvanceBroadcastForm: (props: { broadcastId: string }) => (
    <div data-testid="advance-form" data-props={JSON.stringify(props)} />
  ),
  AbandonBroadcastForm: (props: { broadcastId: string }) => (
    <div data-testid="abandon-form" data-props={JSON.stringify(props)} />
  ),
  BroadcastAutoRunner: (props: {
    broadcastId: string;
    status: string;
    ownsCurrent: boolean;
  }) => <div data-testid="auto-runner" data-props={JSON.stringify(props)} />,
}));

import { getCurrentUser } from "@/lib/auth";
import { isMessageConfigured } from "@/lib/message-client";
import {
  MESSAGE_BROADCASTS_CONFIG_KEY,
  newBroadcastRecord,
  type MessageBroadcastRecord,
} from "@/lib/message-broadcasts";
import { makeAppUser } from "@/test/message-fixtures";
import AdminMessageBroadcastPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockConfigured = vi.mocked(isMessageConfigured);

const ADMIN_SUB = "sub-admin";
const SCANNING_ID = "11111111-1111-4111-8111-111111111111";
const SENT_ID = "22222222-2222-4222-8222-222222222222";
const AUDIENCE_ID = "33333333-3333-4333-8333-333333333333";
const NOW = Math.floor(Date.now() / 1000);

function record(
  broadcastId: string,
  overrides: Partial<MessageBroadcastRecord> = {},
): MessageBroadcastRecord {
  return {
    ...newBroadcastRecord({
      broadcastId,
      excludeAuthSub: ADMIN_SUB,
      subject: "Maintenance notice",
      body: "The system will be updated tonight.",
      nowSeconds: NOW,
    }),
    ...overrides,
  };
}

function seed(records: MessageBroadcastRecord[]) {
  const kept = records.map((item) => ({ ...item, createdAt: NOW, updatedAt: NOW }));
  config.set(MESSAGE_BROADCASTS_CONFIG_KEY, JSON.stringify(kept));
}

function renderPage(searchParams: Record<string, string | string[] | undefined> = {}) {
  return AdminMessageBroadcastPage({ searchParams: Promise.resolve(searchParams) });
}

beforeEach(() => {
  vi.clearAllMocks();
  config.clear();
  mockUser.mockResolvedValue(makeAppUser({ sub: ADMIN_SUB, role: "admin" }));
  mockConfigured.mockReturnValue(true);
});

describe("AdminMessageBroadcastPage", () => {
  it("shows Unauthorized for non-admins and a config notice when messages are unset", async () => {
    mockUser.mockResolvedValueOnce(makeAppUser({ sub: "sub-guest", role: "guest" }));
    const denied = render(await renderPage());
    expect(screen.getByText("Unauthorized.")).toBeInTheDocument();
    expect(screen.queryByTestId("start-form")).not.toBeInTheDocument();
    denied.unmount();

    mockConfigured.mockReturnValue(false);
    render(await renderPage());
    expect(
      screen.getByText("Messages are not configured for this deployment."),
    ).toBeInTheDocument();
    expect(screen.getByTestId("start-form")).toBeInTheDocument();
    expect(screen.getByText("No broadcast records yet.")).toBeInTheDocument();
  });

  it("renders a resumable keyset scan with safe fields and owner-only controls", async () => {
    seed([
      record(SCANNING_ID, {
        audienceId: AUDIENCE_ID,
        authCursor: "opaque-cursor",
        eligibleCount: 7,
        entryCount: 5,
        lastError: "transient",
      }),
    ]);
    const { container } = render(await renderPage({ broadcast: SCANNING_ID }));
    expect(
      screen.getByRole("heading", { name: `Broadcast: ${SCANNING_ID}` }),
    ).toBeInTheDocument();
    const current = screen
      .getByRole("heading", { name: `Broadcast: ${SCANNING_ID}` })
      .closest("section") as HTMLElement;
    expect(within(current).getByText("Scanning")).toBeInTheDocument();
    expect(within(current).getByText("Explicit audience")).toBeInTheDocument();
    expect(
      within(current).getByText("Staged audience pending seal/send/cleanup"),
    ).toBeInTheDocument();
    expect(
      within(current).getByText("Audience entries").nextElementSibling,
    ).toHaveTextContent("5");
    expect(
      within(current).getByText("Eligible users scanned").nextElementSibling,
    ).toHaveTextContent("7");
    expect(
      within(current).getByText("Auth scan state").nextElementSibling,
    ).toHaveTextContent("In progress");
    expect(within(current).getByText("transient")).toBeInTheDocument();
    expect(container.innerHTML).not.toContain("opaque-cursor");
    expect(container.innerHTML).not.toContain("bc-");
    expect(
      JSON.parse(screen.getByTestId("advance-form").getAttribute("data-props") ?? "{}"),
    ).toEqual({ broadcastId: SCANNING_ID });
    expect(
      JSON.parse(screen.getByTestId("abandon-form").getAttribute("data-props") ?? "{}"),
    ).toEqual({ broadcastId: SCANNING_ID });
    expect(
      JSON.parse(screen.getByTestId("auto-runner").getAttribute("data-props") ?? "{}"),
    ).toEqual({ broadcastId: SCANNING_ID, status: "scanning", ownsCurrent: true });
    expect(container.innerHTML).not.toContain("authSub");
    expect(container.innerHTML).not.toContain(ADMIN_SUB);
    const history = screen
      .getByRole("heading", { name: "Recent broadcasts" })
      .closest("section") as HTMLElement;
    expect(within(history).getByText(/Started by you/)).toBeInTheDocument();
  });

  it("shows a completed auth scan when no cursor remains", async () => {
    seed([record(SCANNING_ID, { audienceId: AUDIENCE_ID })]);
    render(await renderPage({ broadcast: SCANNING_ID }));
    const current = screen
      .getByRole("heading", { name: `Broadcast: ${SCANNING_ID}` })
      .closest("section") as HTMLElement;
    expect(
      within(current).getByText("Auth scan state").nextElementSibling,
    ).toHaveTextContent("Complete for current scan");
  });

  it("shows another admin's record read-only with an ownership notice and no controls", async () => {
    seed([
      record(SCANNING_ID, {
        audienceId: AUDIENCE_ID,
        eligibleCount: 4,
        entryCount: 2,
        excludeAuthSub: "sub-other-admin",
      }),
    ]);
    const { container } = render(await renderPage({ broadcast: SCANNING_ID }));
    const current = screen
      .getByRole("heading", { name: `Broadcast: ${SCANNING_ID}` })
      .closest("section") as HTMLElement;
    expect(within(current).getByText("Scanning")).toBeInTheDocument();
    expect(
      within(current).getByText(
        /Only the admin who started this broadcast can continue or clean it up/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("advance-form")).not.toBeInTheDocument();
    expect(screen.queryByTestId("abandon-form")).not.toBeInTheDocument();
    expect(screen.queryByTestId("auto-runner")).not.toBeInTheDocument();
    expect(screen.getByTestId("start-form")).toBeInTheDocument();
    const history = screen
      .getByRole("heading", { name: "Recent broadcasts" })
      .closest("section") as HTMLElement;
    expect(within(history).getByText(/Started by another admin/)).toBeInTheDocument();
    expect(container.innerHTML).not.toContain("sub-other-admin");
    expect(container.innerHTML).not.toContain("excludeAuthSub");
  });

  it("renders terminal sent records without resume controls and links the sent message", async () => {
    seed([
      record(SENT_ID, {
        status: "sent",
        eligibleCount: 3,
        entryCount: 2,
        messageId: "message-1",
      }),
    ]);
    const { container } = render(await renderPage({ broadcast: SENT_ID }));
    const current = screen
      .getByRole("heading", { name: `Broadcast: ${SENT_ID}` })
      .closest("section") as HTMLElement;
    expect(within(current).getByText("Sent")).toBeInTheDocument();
    expect(within(current).getByText(/already sent and cannot send again/)).toBeInTheDocument();
    expect(
      within(current).getByRole("link", { name: "View outbox message and fan-out progress" }),
    ).toHaveAttribute("href", "/messages/outbox/message-1");
    expect(screen.queryByTestId("advance-form")).not.toBeInTheDocument();
    expect(screen.queryByTestId("abandon-form")).not.toBeInTheDocument();
    expect(screen.queryByTestId("auto-runner")).not.toBeInTheDocument();
    expect(screen.getByTestId("start-form")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Broadcast 22222222/ })).toBeInTheDocument();
    expect(container.innerHTML).not.toContain("senderAuthSub");
    expect(container.innerHTML).not.toContain("/messages/groups/");
    expect(container.innerHTML).not.toContain("bc-");
  });

  it("shows stopped, abandoned, and no-recipient terminal states without controls", async () => {
    seed([
      record(SCANNING_ID, {
        status: "stopped",
        lastError: "audience failed",
        audienceId: AUDIENCE_ID,
      }),
      record(SENT_ID, { status: "abandoned" }),
    ]);
    render(await renderPage({ broadcast: SCANNING_ID }));
    const current = screen
      .getByRole("heading", { name: `Broadcast: ${SCANNING_ID}` })
      .closest("section") as HTMLElement;
    expect(within(current).getAllByText(/audience failed/).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("advance-form")).not.toBeInTheDocument();
    expect(screen.queryByTestId("abandon-form")).not.toBeInTheDocument();
  });

  it("shows terminal sent records without a message link after message GC", async () => {
    seed([
      record(SENT_ID, {
        status: "sent",
        eligibleCount: 2,
        entryCount: 2,
      }),
    ]);
    render(await renderPage({ broadcast: SENT_ID }));
    const current = screen
      .getByRole("heading", { name: `Broadcast: ${SENT_ID}` })
      .closest("section") as HTMLElement;
    expect(within(current).getByText("Sent")).toBeInTheDocument();
    expect(
      within(current).queryByRole("link", { name: "View outbox message and fan-out progress" }),
    ).not.toBeInTheDocument();
  });

  it("reports missing or invalid query records and lists history entries", async () => {
    seed([
      record(SCANNING_ID, { eligibleCount: 4, entryCount: 3 }),
      record(SENT_ID, { status: "sent", eligibleCount: 2, entryCount: 2 }),
    ]);
    const missing = render(
      await renderPage({ broadcast: "44444444-4444-4444-8444-444444444444" }),
    );
    expect(screen.getByText(/This broadcast record is not available/)).toBeInTheDocument();
    missing.unmount();

    render(await renderPage({ broadcast: "not-a-uuid" }));
    expect(screen.getByText(/This broadcast record is not available/)).toBeInTheDocument();
    const history = screen
      .getByRole("heading", { name: "Recent broadcasts" })
      .closest("section") as HTMLElement;
    expect(within(history).getAllByRole("link")).toHaveLength(2);
    expect(within(history).getByText(/Audience entries 3 · eligible 4/)).toBeInTheDocument();
    expect(within(history).getByText(/Audience entries 2 · eligible 2/)).toBeInTheDocument();
  });

  it("reports corrupt storage without listing records and hides the missing-record notice", async () => {
    config.set(MESSAGE_BROADCASTS_CONFIG_KEY, "not-json");
    render(await renderPage({ broadcast: SCANNING_ID }));
    expect(
      screen.getByText(
        "Broadcast storage is unavailable or invalid. Check stored broadcast records before continuing.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/This broadcast record is not available/)).not.toBeInTheDocument();
    expect(screen.getByText("No broadcast records yet.")).toBeInTheDocument();
  });
});
