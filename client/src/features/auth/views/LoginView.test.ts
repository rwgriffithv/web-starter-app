import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { fetchMe, loginRequest } from "../api";
import { useAuthStore } from "../store";
import type { AppUser } from "../types";
import LoginView from "./LoginView.vue";

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return {
    ...actual,
    fetchMe: vi.fn<typeof actual.fetchMe>(),
    loginRequest: vi.fn<typeof actual.loginRequest>(),
    logoutRequest: vi.fn<typeof actual.logoutRequest>(),
  };
});

const fetchMeMock = vi.mocked(fetchMe);
const loginRequestMock = vi.mocked(loginRequest);

const adminUser: AppUser = {
  sub: "admin-user",
  username: "admin",
  name: "Admin",
  bannedUntil: null,
  banReason: null,
  role: "admin",
  createdAt: "2026-01-01T00:00:00Z",
};

beforeEach(() => {
  setActivePinia(createPinia());
  fetchMeMock.mockReset();
  loginRequestMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: { template: "<div>home</div>" } },
      { path: "/login", component: LoginView },
      { path: "/admin", component: { template: "<div>admin</div>" } },
      { path: "/admin/users", component: { template: "<div>users</div>" } },
      { path: "/admin/media", component: { template: "<div>media</div>" } },
    ],
  });
}

async function mountView(redirect?: string): Promise<{
  wrapper: ReturnType<typeof mount>;
  router: Router;
}> {
  const router = makeRouter();
  await router.push({
    path: "/login",
    query: redirect === undefined ? {} : { redirect },
  });
  await router.isReady();
  const wrapper = mount(LoginView, {
    global: {
      plugins: [router],
    },
  });
  return { wrapper, router };
}

async function submitLogin(wrapper: ReturnType<typeof mount>): Promise<void> {
  await wrapper.get("#username").setValue("alice");
  await wrapper.get("#password").setValue("secret");
  await wrapper.get("form").trigger("submit");
  await flushPromises();
}

describe("LoginView", () => {
  it("shows an unavailable notice only while the auth store is unavailable", async () => {
    const auth = useAuthStore();
    auth.unavailable = true;
    const first = await mountView();
    expect(first.wrapper.text()).toContain("Session checks are temporarily unavailable.");
    first.wrapper.unmount();

    auth.unavailable = false;
    const second = await mountView();
    expect(second.wrapper.text()).not.toContain("Session checks are temporarily unavailable.");
  });

  it("preserves a validated redirect query through successful login", async () => {
    loginRequestMock.mockResolvedValueOnce({ redirect: "/admin" });
    fetchMeMock.mockResolvedValueOnce(adminUser);
    const { wrapper, router } = await mountView("/admin/users?page=2");

    await submitLogin(wrapper);

    expect(loginRequestMock).toHaveBeenCalledWith("alice", "secret");
    expect(router.currentRoute.value.fullPath).toBe("/admin/users?page=2");
  });

  it("falls back to / when the redirect query is unsafe", async () => {
    loginRequestMock.mockResolvedValueOnce({ redirect: "/admin" });
    fetchMeMock.mockResolvedValueOnce(adminUser);
    const { wrapper, router } = await mountView("//evil.example");

    await submitLogin(wrapper);

    expect(router.currentRoute.value.path).toBe("/");
  });

  it("uses a validated server redirect when no redirect query is present", async () => {
    loginRequestMock.mockResolvedValueOnce({ redirect: "/admin/media" });
    fetchMeMock.mockResolvedValueOnce(adminUser);
    const { wrapper, router } = await mountView();

    await submitLogin(wrapper);

    expect(router.currentRoute.value.path).toBe("/admin/media");
  });

  it("shows explicit 403 account status messages at sign-in", async () => {
    const { ApiError } = await import("../api");
    loginRequestMock.mockRejectedValueOnce(
      new ApiError(
        403,
        "This account is banned until 2026-12-31. Please contact an administrator.",
      ),
    );
    const { wrapper } = await mountView();

    await submitLogin(wrapper);

    expect(wrapper.text()).toContain("This account is banned until 2026-12-31.");
  });

  it("maps a machine-style 403 login code to permission denied", async () => {
    const { ApiError } = await import("../api");
    loginRequestMock.mockRejectedValueOnce(new ApiError(403, "cross_origin_request"));
    const { wrapper } = await mountView();

    await submitLogin(wrapper);

    expect(wrapper.text()).toContain("You do not have permission to perform this action.");
  });

  it("shows invalid credentials for a 401 login response", async () => {
    const { ApiError } = await import("../api");
    loginRequestMock.mockRejectedValueOnce(new ApiError(401, "unauthorized"));
    const { wrapper } = await mountView();

    await submitLogin(wrapper);

    expect(wrapper.text()).toContain("Invalid username or password.");
  });
});
