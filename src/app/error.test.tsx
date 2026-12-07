import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ErrorPage from "./error";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("error boundary", () => {
  it("renders a fixed message, the digest, and retries", () => {
    vi.stubEnv("NODE_ENV", "production");
    const reset = vi.fn();
    render(<ErrorPage error={Object.assign(new Error("secret details"), { digest: "abc123" })} reset={reset} />);

    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByText(/Reference: abc123/)).toBeInTheDocument();
    expect(screen.queryByText("secret details")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expect(reset).toHaveBeenCalledOnce();
  });

  it("shows raw details only outside production", () => {
    vi.stubEnv("NODE_ENV", "production");
    render(<ErrorPage error={new Error("secret details")} reset={vi.fn()} />);
    expect(screen.queryByText("secret details")).not.toBeInTheDocument();

    vi.stubEnv("NODE_ENV", "development");
    render(<ErrorPage error={new Error("visible details")} reset={vi.fn()} />);
    expect(screen.getByText("visible details")).toBeInTheDocument();
  });
});
