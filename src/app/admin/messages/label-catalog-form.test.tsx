import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ saveMessageLabelCatalogAction: vi.fn() }));

import { saveMessageLabelCatalogAction } from "./actions";
import { LabelCatalogForm } from "./label-catalog-form";

const mockSave = vi.mocked(saveMessageLabelCatalogAction);

beforeEach(() => {
  vi.clearAllMocks();
  mockSave.mockResolvedValue({ success: false, error: "Invalid catalog." });
});

describe("LabelCatalogForm", () => {
  it("submits the catalog JSON and non-admin cap and reports the result", async () => {
    const { container } = render(
      <LabelCatalogForm catalogJson='{"groups":[],"threads":[]}' nonAdminCap={20} />,
    );
    expect(screen.getByLabelText("Label catalog JSON")).toHaveValue(
      '{"groups":[],"threads":[]}',
    );
    expect(screen.getByLabelText("Non-admin group member limit cap")).toHaveValue(20);
    fireEvent.change(screen.getByLabelText("Label catalog JSON"), {
      target: { value: '{"groups":[],"threads":[{"label":"topic","displayName":"Topic","defaultForwardToEmail":false}]}' },
    });
    fireEvent.change(screen.getByLabelText("Non-admin group member limit cap"), {
      target: { value: "35" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save label catalog" }));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
    const data = mockSave.mock.calls[0]?.[1] as FormData;
    expect(data.get("catalog")).toContain('"label":"topic"');
    expect(data.get("nonAdminCap")).toBe("35");
    await waitFor(() => expect(screen.getByText("Invalid catalog.")).toBeInTheDocument());
    const status = screen.getByText("Invalid catalog.");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(container.querySelector(".message-form")).not.toBeNull();
  });

  it("shows the saved confirmation on success", async () => {
    mockSave.mockResolvedValueOnce({ success: true });
    render(<LabelCatalogForm catalogJson="{}" nonAdminCap={20} />);
    fireEvent.click(screen.getByRole("button", { name: "Save label catalog" }));
    await waitFor(() =>
      expect(screen.getByText("Label catalog saved.")).toBeInTheDocument(),
    );
    expect(mockSave).toHaveBeenCalledTimes(1);
  });
});
