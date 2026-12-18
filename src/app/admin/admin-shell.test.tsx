import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminShell } from "./admin-shell";

function stubMatchMedia(matches: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

function renderShell() {
  return render(
    <AdminShell>
      <p>Page content</p>
    </AdminShell>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminShell", () => {
  it("starts collapsed on mobile and opens as a drawer", () => {
    stubMatchMedia(false);
    renderShell();
    const toggle = screen.getByRole("button", { name: "Admin menu" });
    const sidebar = screen.getByRole("complementary", { name: "Admin panel" });

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(sidebar).not.toHaveAttribute("data-open");

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(sidebar).toHaveAttribute("data-open", "true");
    expect(within(sidebar).getByRole("button", { name: "Close admin menu" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveAttribute("inert");
  });

  it("closes the drawer from the scrim", () => {
    stubMatchMedia(false);
    renderShell();
    const toggle = screen.getByRole("button", { name: "Admin menu" });
    fireEvent.click(toggle);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss admin menu" }));

    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  it("moves focus into the drawer and restores it on Escape", () => {
    stubMatchMedia(false);
    renderShell();
    const toggle = screen.getByRole("button", { name: "Admin menu" });

    fireEvent.click(toggle);
    const close = screen.getByRole("button", { name: "Close admin menu" });
    expect(close).toHaveFocus();

    fireEvent.keyDown(close, { key: "Escape" });

    expect(toggle).toHaveFocus();
  });

  it("starts expanded on desktop and can be collapsed", () => {
    stubMatchMedia(true);
    renderShell();
    const toggle = screen.getByRole("button", { name: "Admin menu" });

    expect(toggle).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("complementary", { name: "Admin panel" })).toHaveAttribute(
      "data-open",
      "false",
    );
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
  });

  it("returns focus to the toggle when collapsing the desktop sidebar", () => {
    stubMatchMedia(true);
    renderShell();

    fireEvent.click(screen.getByRole("button", { name: "Close admin menu" }));

    expect(screen.getByRole("button", { name: "Admin menu" })).toHaveFocus();
  });
});
