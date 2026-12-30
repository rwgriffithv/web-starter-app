import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { ApiError, fetchMe } from "../api";
import { useAuthStore } from "../store";
import type { AppUser } from "../types";
import AuthUnavailableView from "./AuthUnavailableView.vue";

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return {
    ...actual,
    fetchMe: vi.fn<typeof actual.fetchMe>(),
  };
});

const fetchMeMock = vi.mocked(fetchMe);

const adminUser: AppUser = {
  sub: "admin-user",
  username: "admin",
  name: "Admin",
  bannedUntil: null,
  banReason: null,
  role: "admin",
  createdAt: "2026-01-01T00:00:00Z",
};

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  setActivePinia(createPinia());
  fetchMeMock.mockReset();
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warnSpy.mockRestore();
});

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: { template: "<div>home</div>" } },
      { path: "/auth-unavailable", component: AuthUnavailableView },
      { path: "/admin/users", component: { template: "<div>users</div>" } },
    ],
  });
}

async function mountView(redirect?: string): Promise<{
  wrapper: ReturnType<typeof mount>;
  router: Router;
}> {
  const router = makeRouter();
  await router.push({
    path: "/auth-unavailable",
    query: redirect === undefined ? {} : { redirect },
  });
  await router.isReady();
  const wrapper = mount(AuthUnavailableView, {
    global: {
      plugins: [router],
    },
  });
  return { wrapper, router };
}

describe("AuthUnavailableView", () => {
  it("retries refresh and redirects to a validated internal redirect after recovery", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.unavailable = true;
    fetchMeMock.mockResolvedValueOnce(adminUser);
    const { wrapper, router } = await mountView("/admin/users?page=2");

    await wrapper.get("button").trigger("click");
    await flushPromises();

    expect(fetchMeMock).toHaveBeenCalledTimes(1);
    expect(auth.unavailable).toBe(false);
    expect(router.currentRoute.value.fullPath).toBe("/admin/users?page=2");
  });

  it("falls back to / after recovery for an unsafe redirect", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.unavailable = true;
    fetchMeMock.mockResolvedValueOnce(adminUser);
    const { wrapper, router } = await mountView("//evil.example");

    await wrapper.get("button").trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.path).toBe("/");
  });

  it("shows a still-unavailable explanation when retry does not recover", async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.unavailable = true;
    fetchMeMock.mockRejectedValueOnce(new ApiError(503, "auth_unavailable"));
    const { wrapper, router } = await mountView("/admin/users");

    expect(wrapper.text()).toContain("Session check unavailable");
    expect(wrapper.text()).not.toContain("Still unavailable.");

    await wrapper.get("button").trigger("click");
    await flushPromises();

    expect(fetchMeMock).toHaveBeenCalledTimes(1);
    expect(auth.unavailable).toBe(true);
    expect(router.currentRoute.value.path).toBe("/auth-unavailable");
    expect(wrapper.text()).toContain("Still unavailable.");
  });
});
