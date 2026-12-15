import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionRefresh } from "./session-refresh";

const refresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));

function pageShow(persisted: boolean) {
  const event = new Event("pageshow");
  Object.defineProperty(event, "persisted", { value: persisted });
  act(() => {
    window.dispatchEvent(event);
  });
}

describe("SessionRefresh", () => {
  beforeEach(() => {
    refresh.mockClear();
  });

  it("refreshes a page restored from the back/forward cache", () => {
    render(<SessionRefresh />);
    pageShow(true);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not refresh a normal page load", () => {
    render(<SessionRefresh />);
    pageShow(false);
    expect(refresh).not.toHaveBeenCalled();
  });
});
