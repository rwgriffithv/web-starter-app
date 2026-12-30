import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, fetchMe } from "@/features/auth/api";
import { useAuthStore } from "@/features/auth/store";
import { router } from "./router";
import type { AppUser } from "@/features/auth/types";

vi.mock("@/features/auth/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/auth/api")>();
  return {
    ...actual,
    fetchMe: vi.fn<typeof actual.fetchMe>(),
  };
});

const fetchMeMock = vi.mocked(fetchMe);

function makeUser(sub: string, role: AppUser["role"]): AppUser {
  return {
    sub,
    username: sub,
    name: sub,
    bannedUntil: null,
    banReason: null,
    role,
    createdAt: "2026-01-01T00:00:00Z",
  };
}

const adminUser = makeUser("admin-user", "admin");
const guestUser = makeUser("guest-user", "guest");

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  setActivePinia(createPinia());
  fetchMeMock.mockReset();
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  fetchMeMock.mockResolvedValue(null);
  await router.replace("/about");
  fetchMeMock.mockReset();
});

afterEach(() => {
  warnSpy.mockRestore();
});

describe("auth route guard", () => {
  it("declares /auth-unavailable with site layout, title, and noindex metadata", () => {
    const route = router.getRoutes().find((entry) => entry.path === "/auth-unavailable");
    expect(route?.name).toBe("auth-unavailable");
    expect(route?.meta).toMatchObject({
      title: "Session unavailable",
      layout: "site",
      robotsNoIndex: true,
    });
  });

  it("redirects genuine signed-out admin navigation to login with validated deep link", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.user = null;
    auth.unavailable = false;

    await router.push("/admin/users?page=2");

    expect(router.currentRoute.value.path).toBe("/login");
    expect(router.currentRoute.value.query.redirect).toBe("/admin/users?page=2");
  });

  it("allows an active admin on admin routes", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.user = adminUser;
    auth.unavailable = false;

    await router.push("/admin/users");

    expect(router.currentRoute.value.path).toBe("/admin/users");
  });

  it("redirects an active non-admin away from admin routes to /", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.user = guestUser;
    auth.unavailable = false;

    await router.push("/admin/users");

    expect(router.currentRoute.value.path).toBe("/");
  });

  it("sends admin navigation to /auth-unavailable with redirect when unavailable and user unknown", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.user = null;
    auth.unavailable = true;
    fetchMeMock.mockRejectedValue(new ApiError(503, "auth_unavailable"));

    await router.push("/admin/users?page=2");

    expect(router.currentRoute.value.name).toBe("auth-unavailable");
    expect(router.currentRoute.value.query.redirect).toBe("/admin/users?page=2");
  });

  it("allows a preserved known admin on admin routes while unavailable", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.user = adminUser;
    auth.unavailable = true;
    fetchMeMock.mockRejectedValue(new ApiError(503, "auth_unavailable"));

    await router.push("/admin/users");

    expect(router.currentRoute.value.path).toBe("/admin/users");
    expect(auth.user).toEqual(adminUser);
    expect(auth.unavailable).toBe(true);
  });

  it("redirects a preserved known non-admin away from admin routes while unavailable", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.user = guestUser;
    auth.unavailable = true;
    fetchMeMock.mockRejectedValue(new ApiError(503, "auth_unavailable"));

    await router.push("/admin/users");

    expect(router.currentRoute.value.path).toBe("/");
    expect(auth.user).toEqual(guestUser);
  });

  it("redirects /auth-unavailable away when no longer unavailable", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.user = adminUser;
    auth.unavailable = false;

    await router.push({
      path: "/auth-unavailable",
      query: { redirect: "/admin/users?page=2" },
    });

    expect(router.currentRoute.value.path).toBe("/admin/users");
    expect(router.currentRoute.value.query.page).toBe("2");
  });

  it("falls back to / for unsafe or array redirect queries when /auth-unavailable is stale", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.user = null;
    auth.unavailable = false;

    await router.push({ path: "/auth-unavailable", query: { redirect: "//evil.example" } });
    expect(router.currentRoute.value.path).toBe("/");

    await router.push({
      path: "/auth-unavailable",
      query: { redirect: ["/admin", "/about"] },
    });
    expect(router.currentRoute.value.path).toBe("/");
  });

  it("keeps /auth-unavailable visible while unavailable, including after a failed refresh", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.user = null;
    auth.unavailable = true;
    fetchMeMock.mockRejectedValue(new ApiError(503, "auth_unavailable"));

    await router.push("/auth-unavailable");

    expect(router.currentRoute.value.path).toBe("/auth-unavailable");
    expect(auth.unavailable).toBe(true);
  });

  it("redirects from /auth-unavailable to a validated redirect when navigation refresh recovers", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.user = null;
    auth.unavailable = true;
    fetchMeMock.mockResolvedValueOnce(adminUser);

    await router.push({
      path: "/auth-unavailable",
      query: { redirect: "/admin/users?page=3" },
    });

    expect(router.currentRoute.value.path).toBe("/admin/users");
    expect(router.currentRoute.value.query.page).toBe("3");
    expect(auth.user).toEqual(adminUser);
    expect(auth.unavailable).toBe(false);
  });

  it("redirects admins away from /login to /admin", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.user = adminUser;
    auth.unavailable = false;

    await router.push("/login");

    expect(router.currentRoute.value.path).toBe("/admin");
  });
});
