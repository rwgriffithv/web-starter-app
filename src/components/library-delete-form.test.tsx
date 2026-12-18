import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionState } from "@/components/admin/form";
import { LibraryDeleteForm, type LibraryDeleteAction } from "./library-delete-form";

const HASH = "a".repeat(64);

let confirmSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  confirmSpy.mockRestore();
});

describe("LibraryDeleteForm", () => {
  it("cancel keeps the form from submitting", async () => {
    confirmSpy.mockReturnValue(false);
    const action = vi.fn<LibraryDeleteAction>(async () => ({ success: true }));
    render(<LibraryDeleteForm mediaId={HASH} deleteAction={action} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(action).not.toHaveBeenCalled();
  });

  it("confirm submits the media id to the passed action", async () => {
    const action = vi.fn<LibraryDeleteAction>(async () => ({ success: true }));
    render(<LibraryDeleteForm mediaId={HASH} deleteAction={action} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    const [prevState, data] = action.mock.calls[0]!;
    expect(prevState).toBeNull();
    expect(data.get("mediaId")).toBe(HASH);
  });

  it("disables the button while the action is pending", async () => {
    let resolveAction: ((state: ActionState) => void) | undefined;
    const action = vi.fn<LibraryDeleteAction>(
      () =>
        new Promise<ActionState>((resolve) => {
          resolveAction = resolve;
        }),
    );
    render(<LibraryDeleteForm mediaId={HASH} deleteAction={action} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Deleting…" })).toBeDisabled(),
    );
    resolveAction?.({ success: true });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Delete" })).toBeEnabled(),
    );
  });

  it("renders the action error inside the card form", async () => {
    const action = vi.fn<LibraryDeleteAction>(async () => ({
      success: false,
      error: "Failed to delete the library item.",
    }));
    render(<LibraryDeleteForm mediaId={HASH} deleteAction={action} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(
      await screen.findByText("Failed to delete the library item."),
    ).toBeInTheDocument();
  });
});
