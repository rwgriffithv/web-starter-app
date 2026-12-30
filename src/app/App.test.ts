import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import { useAuthStore } from "@/features/auth/store";
import { useSiteStore } from "@/features/site/store";
import App from "./App.vue";

beforeEach(() => {
  setActivePinia(createPinia());
});

async function mountApp(unavailable: boolean) {
  const auth = useAuthStore();
  auth.loaded = true;
  auth.unavailable = unavailable;
  vi.spyOn(auth, "refresh").mockResolvedValue();
  const site = useSiteStore();
  vi.spyOn(site, "load").mockResolvedValue();
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: { template: '<main data-testid="page">Mounted page</main>' } },
      {
        path: "/auth-unavailable",
        component: { template: "<main>Auth unavailable page</main>" },
      },
    ],
  });
  await router.push("/");
  await router.isReady();
  const wrapper = mount(App, {
    global: {
      plugins: [router],
      stubs: {
        SiteHeader: true,
        SiteFooter: true,
        AdminShell: true,
        MessagesLayoutShell: true,
      },
    },
  });
  await flushPromises();
  return wrapper;
}

describe("App session-unavailable notice", () => {
  it("renders a compact non-blocking notice with retry link while mounted page stays visible", async () => {
    const wrapper = await mountApp(true);

    const notice = wrapper.get(".session-unavailable-notice");
    expect(notice.text()).toContain("Session checks are temporarily unavailable.");
    const link = notice.get("a");
    expect(link.text()).toContain("Retry");
    expect(link.attributes("href")).toContain("/auth-unavailable");
    expect(wrapper.find('[data-testid="page"]').text()).toBe("Mounted page");

    wrapper.unmount();
  });

  it("does not render the notice when the auth store is available", async () => {
    const wrapper = await mountApp(false);

    expect(wrapper.find(".session-unavailable-notice").exists()).toBe(false);

    wrapper.unmount();
  });
});
