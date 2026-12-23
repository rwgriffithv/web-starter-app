import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));

import { redirect } from "next/navigation";
import ConversationsRedirect from "./page";

describe("ConversationsRedirect", () => {
  it("sends the retired conversations list URL to the messages home", () => {
    expect(() => ConversationsRedirect()).toThrow("REDIRECT:/messages");
    expect(redirect).toHaveBeenCalledWith("/messages");
  });
});
