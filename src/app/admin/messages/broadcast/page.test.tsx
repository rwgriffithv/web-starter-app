import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const config = new Map<string, string>();
vi.mock("@/lib/site-config", () => ({
  getSiteConfig: vi.fn((key: string) => config.get(key)),
  setSiteConfig: vi.fn((key: string, value: string) => {
    config.set(key, value);
  }),
}));
vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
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
}));

import { isAdmin } from "@/lib/auth";
import { isMessageConfigured } from "@/lib/message-client";
import { deriveBroadcastLabel } from "@/lib/message-groups";
import {
  MESSAGE_BROADCASTS_CONFIG_KEY,
  newBroadcastRecord,
  type MessageBroadcastRecord,
} from "@/lib/message-broadcasts";
import AdminMessageBroadcastPage from "./page";

const mockAdmin = vi.mocked(isAdmin);
const mockConfigured = vi.mocked(isMessageConfigured);

const SCANNING_ID = "11111111-1111-4111-8111-111111111111";
const SENT_ID = "22222222-2222-4222-8222-222222222222";
const NOW = Math.floor(Date.now() / 1000);

function record(
  broadcastId: string,
  overrides: Partial<MessageBroadcastRecord> = {},
): MessageBroadcastRecord {
  return { ...newBroadcastRecord(broadcastId, NOW), ...overrides };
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
  mockAdmin.mockResolvedValue(true);
  mockConfigured.mockReturnValue(true);
});

describe("AdminMessageBroadcastPage", () => {
  it("shows Unauthorized for non-admins and a config notice when messages are unset", async () => {
    mockAdmin.mockResolvedValueOnce(false);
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

  it("renders a resumable broadcast with safe fields, links, and controls receiving only broadcastId", async () => {
    seed([
      record(SCANNING_ID, {
        groupId: "group-1",
        authOffset: 400,
        eligibleCount: 7,
        lastError: "transient",
      }),
    ]);
    const { container } = render(
      await renderPage({ broadcast: SCANNING_ID }),
    );
    expect(screen.getByRole("heading", { name: "Broadcast: Admin broadcast" })).toBeInTheDocument();
    const current = screen
      .getByRole("heading", { name: "Broadcast: Admin broadcast" })
      .closest("section") as HTMLElement;
    expect(within(current).getByText("Scanning")).toBeInTheDocument();
    expect(within(current).getByText(deriveBroadcastLabel(SCANNING_ID))).toBeInTheDocument();
    expect(within(current).getByRole("link", { name: "View broadcast group" })).toHaveAttribute(
      "href",
      "/messages/groups/group-1",
    );
    expect(within(current).getByText("400")).toBeInTheDocument();
    expect(within(current).getByText("7")).toBeInTheDocument();
    expect(within(current).getByText("transient")).toBeInTheDocument();
    expect(
      JSON.parse(
        screen.getByTestId("advance-form").getAttribute("data-props") ?? "{}",
      ),
    ).toEqual({ broadcastId: SCANNING_ID });
    expect(
      JSON.parse(
        screen.getByTestId("abandon-form").getAttribute("data-props") ?? "{}",
      ),
    ).toEqual({ broadcastId: SCANNING_ID });
    expect(container.innerHTML).not.toContain("authSub");
    expect(container.innerHTML).not.toContain("cap-token");
  });

  it("renders terminal sent records without resume controls and links the sent message", async () => {
    seed([
      record(SENT_ID, {
        groupId: "group-2",
        status: "sent",
        eligibleCount: 3,
        messageId: "message-1",
      }),
    ]);
    const { container } = render(await renderPage({ broadcast: SENT_ID }));
    const current = screen
      .getByRole("heading", { name: "Broadcast: Admin broadcast" })
      .closest("section") as HTMLElement;
    expect(within(current).getByText("Sent")).toBeInTheDocument();
    expect(within(current).getByText(/already sent and cannot send again/)).toBeInTheDocument();
    expect(
      within(current).getByRole("link", { name: "View outbox message and fan-out progress" }),
    ).toHaveAttribute("href", "/messages/outbox/message-1");
    expect(screen.queryByTestId("advance-form")).not.toBeInTheDocument();
    expect(screen.queryByTestId("abandon-form")).not.toBeInTheDocument();
    expect(screen.getByTestId("start-form")).toBeInTheDocument();
    // History cards and links include the record id but never raw auth subs.
    expect(screen.getAllByRole("link", { name: /Admin broadcast/ }).length).toBeGreaterThan(0);
    expect(container.innerHTML).not.toContain("senderAuthSub");
  });

  it("reports missing or invalid query records and lists history entries", async () => {
    seed([
      record(SCANNING_ID, { eligibleCount: 4 }),
      record(SENT_ID, { status: "sent", eligibleCount: 2 }),
    ]);
    const missing = render(
      await renderPage({ broadcast: "33333333-3333-4333-8333-333333333333" }),
    );
    expect(
      screen.getByText(/This broadcast record is not available/),
    ).toBeInTheDocument();
    missing.unmount();

    render(await renderPage({ broadcast: "not-a-uuid" }));
    expect(
      screen.getByText(/This broadcast record is not available/),
    ).toBeInTheDocument();
    const history = screen
      .getByRole("heading", { name: "Recent broadcasts" })
      .closest("section") as HTMLElement;
    expect(within(history).getAllByRole("link")).toHaveLength(2);
    expect(within(history).getByText(/Eligible members 4/)).toBeInTheDocument();
    expect(within(history).getByText(/Eligible members 2/)).toBeInTheDocument();
  });
});
