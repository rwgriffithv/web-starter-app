import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { UserNav } from "./user-nav";

const pathname = vi.fn(() => "/");

vi.mock("next/navigation", () => ({ usePathname: () => pathname() }));
vi.mock("@/app/login/actions", () => ({ logout: vi.fn() }));

describe("UserNav", () => {
  it("shows the username and a sign-out action on site pages", () => {
    pathname.mockReturnValue("/");
    render(<UserNav username="alice" />);
    expect(screen.getByText("alice")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign Out" })).toBeInTheDocument();
  });

  it("renders nothing on the admin dashboard", () => {
    pathname.mockReturnValue("/admin/users");
    const { container } = render(<UserNav username="alice" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders on a non-admin page whose path merely starts with the letters", () => {
    pathname.mockReturnValue("/administrator-guide");
    render(<UserNav username="alice" />);
    expect(screen.getByText("alice")).toBeInTheDocument();
  });
});
