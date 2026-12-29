import { computed, ref } from "vue";
import { defineStore } from "pinia";
import { ApiError } from "./api";
import { fetchMe, loginRequest, logoutRequest } from "./api";
import type { AppUser } from "./types";

export const useAuthStore = defineStore("auth", () => {
  const user = ref<AppUser | null>(null);
  const loaded = ref(false);
  const loading = ref(false);
  let inflight: Promise<void> | null = null;

  const isAdmin = computed(() => user.value?.role === "admin");
  const isSignedIn = computed(() => user.value !== null);

  async function refresh(): Promise<void> {
    if (inflight) return inflight;
    inflight = (async () => {
      loading.value = true;
      try {
        user.value = await fetchMe();
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) {
          console.warn("session refresh failed");
        }
        user.value = null;
      } finally {
        loaded.value = true;
        loading.value = false;
        inflight = null;
      }
    })();
    return inflight;
  }

  async function ensureLoaded(): Promise<void> {
    if (!loaded.value) await refresh();
  }

  async function login(username: string, password: string): Promise<string> {
    const result = await loginRequest(username, password);
    await refresh();
    return result.redirect;
  }

  async function logout(): Promise<void> {
    try {
      await logoutRequest();
    } finally {
      user.value = null;
      loaded.value = true;
    }
  }

  function clear(): void {
    user.value = null;
  }

  return {
    user,
    loaded,
    loading,
    isAdmin,
    isSignedIn,
    refresh,
    ensureLoaded,
    login,
    logout,
    clear,
  };
});
