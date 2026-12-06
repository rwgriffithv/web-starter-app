import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ refreshSession: vi.fn() }));

import { refreshSession } from "@/lib/auth";
import { POST } from "./route";

const mockRefreshSession = vi.mocked(refreshSession);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/auth/refresh", () => {
  it("returns 200 when the session rotates", async () => {
    mockRefreshSession.mockResolvedValue(true);
    const response = await POST();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
  });

  it("returns 401 when there is no valid refresh token", async () => {
    mockRefreshSession.mockResolvedValue(false);
    const response = await POST();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ success: false });
  });
});
