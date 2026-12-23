import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  setInboxStateAction: vi.fn(),
  deleteInboxAction: vi.fn(),
}));

import { deleteInboxAction, setInboxStateAction } from "./actions";
import { InboxActions } from "./inbox-actions";

const mockSetState = vi.mocked(setInboxStateAction);
const mockDelete = vi.mocked(deleteInboxAction);

const ID = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
  mockSetState.mockResolvedValue({ success: false, error: "state failed" });
  mockDelete.mockResolvedValue({ success: false, error: "delete failed" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("InboxActions", () => {
  it("offers the state-machine transitions for unread, read, and archived deliveries", () => {
    const { unmount } = render(<InboxActions id={ID} state="unread" />);
    expect(screen.getByRole("button", { name: "Mark read" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Archive" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark unread" })).not.toBeInTheDocument();
    unmount();

    const { unmount: unmountRead } = render(<InboxActions id={ID} state="read" />);
    expect(screen.getByRole("button", { name: "Mark unread" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Archive" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark read" })).not.toBeInTheDocument();
    unmountRead();

    render(<InboxActions id={ID} state="archived" />);
    expect(screen.getByRole("button", { name: "Mark read" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark unread" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Move to inbox" })).not.toBeInTheDocument();
  });

  it("shows only the latest action error when a later transition succeeds", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    mockSetState.mockResolvedValue({ success: true });
    render(<InboxActions id={ID} state="unread" />);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("delete failed")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
    await waitFor(() => expect(mockSetState).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByText("delete failed")).not.toBeInTheDocument(),
    );
    expect(confirm).toHaveBeenCalledWith("Delete this message?");
  });

  it("shows only the latest action error when a later delete succeeds", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    mockDelete.mockResolvedValue({ success: true });
    render(<InboxActions id={ID} state="read" />);

    fireEvent.click(screen.getByRole("button", { name: "Mark unread" }));
    await waitFor(() => expect(mockSetState).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("state failed")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByText("state failed")).not.toBeInTheDocument(),
    );
    expect(confirm).toHaveBeenCalledWith("Delete this message?");
  });
});
