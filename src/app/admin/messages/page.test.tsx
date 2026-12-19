import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    getMessageStats: vi.fn(),
    getMessageSettings: vi.fn(),
  };
});
vi.mock("./actions", () => ({
  saveMessageSettingsAction: vi.fn(),
  runMessageGcAction: vi.fn(),
  saveMessageLabelCatalogAction: vi.fn(),
}));

import {
  MessageServiceError,
  getMessageSettings,
  getMessageStats,
} from "@/lib/message-client";
import {
  ADMIN_CREDENTIALS_MESSAGE,
  MESSAGE_NOT_CONFIGURED_MESSAGE,
  MESSAGE_UNAVAILABLE_MESSAGE,
} from "@/app/messages/error-message";
import {
  MESSAGE_SETTING_DEFINITIONS,
  makeMessageSettings,
  makeMessageStats,
} from "@/test/message-fixtures";
import AdminMessagesPage from "./page";

const mockStats = vi.mocked(getMessageStats);
const mockSettings = vi.mocked(getMessageSettings);

beforeEach(() => {
  vi.clearAllMocks();
  mockStats.mockResolvedValue(makeMessageStats());
  mockSettings.mockResolvedValue(
    makeMessageSettings({
      settings: {
        ...makeMessageSettings().settings,
        idempotency_tombstone_days: 31,
      },
    }),
  );
});

describe("AdminMessagesPage", () => {
  it("renders every stats card and definitions-driven settings fields in service order", async () => {
    const { container } = render(await AdminMessagesPage());
    expect(mockStats).toHaveBeenCalledTimes(1);
    expect(mockSettings).toHaveBeenCalledTimes(1);

    const statsSection = screen
      .getByRole("heading", { name: "Statistics" })
      .closest("section") as HTMLElement;
    const statValues: Array<[string, string]> = [
      ["Uptime", "2m 5s"],
      ["Requests", "42"],
      ["Rate limited", "3"],
      ["Messages", "7"],
      ["Deliveries", "9"],
      ["Unread", "4"],
      ["Read", "3"],
      ["Archived", "2"],
      ["Soft-deleted", "1"],
      ["Addresses", "5"],
      ["Preferences", "8"],
      ["Tombstones", "6"],
      ["Email jobs pending", "1"],
      ["Email jobs sending", "2"],
      ["Email jobs sent", "3"],
      ["Email jobs failed", "4"],
      ["Email jobs skipped", "5"],
    ];
    for (const [label, value] of statValues) {
      const card = within(statsSection).getByText(label).closest(".stat-card");
      expect(card, label).not.toBeNull();
      expect(within(card as HTMLElement).getByText(value)).toBeInTheDocument();
    }

    expect(screen.getByRole("heading", { name: "Statistics" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Maintenance" })).toBeInTheDocument();

    const inputs = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[name^="setting_"]'),
    );
    expect(inputs).toHaveLength(34);
    expect(inputs.map((input) => input.name)).toEqual(
      MESSAGE_SETTING_DEFINITIONS.map((definition) => `setting_${definition.key}`),
    );
    const tombstoneInput = container.querySelector<HTMLInputElement>(
      'input[name="setting_idempotency_tombstone_days"]',
    );
    expect(tombstoneInput?.value).toBe("31");
    expect(tombstoneInput).toHaveAttribute("min", "0");
    expect(tombstoneInput).toHaveAttribute("max", "3650");
    expect(screen.getByText("Messages sent per principal (req/window)")).toBeInTheDocument();
    expect(screen.getByText("Idempotency tombstone retention (days)")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "Run cleanup" })).toBeInTheDocument();
    expect(screen.getByText(/Retention cleanup permanently purges/)).toBeInTheDocument();
  });

  it("isolates stats read failure from available settings and renders credential errors", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockStats.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 401, code: "unauthorized" }),
    );
    const { container } = render(await AdminMessagesPage());
    expect(screen.getByText(ADMIN_CREDENTIALS_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText(/session expired/i)).not.toBeInTheDocument();
    expect(container.querySelectorAll('input[name^="setting_"]')).toHaveLength(34);
    expect(screen.getByRole("button", { name: "Run cleanup" })).toBeInTheDocument();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("isolates settings read failure from available stats and maps errors by source", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockSettings.mockRejectedValue(
      new MessageServiceError({ source: "config", status: 0, code: "not_configured" }),
    );
    const { container } = render(await AdminMessagesPage());
    expect(screen.getByText(MESSAGE_NOT_CONFIGURED_MESSAGE)).toBeInTheDocument();
    expect(screen.getByText("Requests").closest(".stat-card")).toHaveTextContent("42");
    expect(container.querySelectorAll('input[name^="setting_"]')).toHaveLength(0);

    vi.clearAllMocks();
    mockStats.mockResolvedValue(makeMessageStats());
    mockSettings.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    const second = render(await AdminMessagesPage());
    expect(screen.getByText(MESSAGE_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
    expect(second.container.querySelectorAll('input[name^="setting_"]')).toHaveLength(0);
    warn.mockRestore();
  });
});
