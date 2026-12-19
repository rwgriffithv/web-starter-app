import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import MessagesLayout from "./layout";
import MessagesLoading from "./loading";

describe("messages segment layout and loading", () => {
  it("passes children through the layout", () => {
    render(MessagesLayout({ children: <p>child content</p> }));
    expect(screen.getByText("child content")).toBeInTheDocument();
  });

  it("renders a sensitive-data-free loading status", () => {
    const { container } = render(<MessagesLoading />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Loading messages");
    expect(container.textContent).toBe("Loading messages…");
  });
});
