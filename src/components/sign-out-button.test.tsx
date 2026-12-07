import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { SignOutButton } from "./sign-out-button";

vi.mock("@/app/login/actions", () => ({ logout: vi.fn() }));

describe("SignOutButton", () => {
  it("renders the sign-out action", () => {
    render(<SignOutButton />);
    expect(screen.getByRole("button", { name: "Sign Out" })).toBeInTheDocument();
  });
});
