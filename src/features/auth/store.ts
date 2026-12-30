import { computed, ref } from "vue";
import { defineStore } from "pinia";
import {
  ApiError,
  fetchMe,
  loginRequest,
  logoutRequest,
  registerAuthUnavailableHandler,
} from "./api";
import type { AppUser } from "./types";

interface RefreshAttempt {
  epoch: number;
  promise: Promise<void>;
}

function isAmbiguousLoginFailure(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status === 0 || error.status === 200 || error.status >= 500;
}

export const useAuthStore = defineStore("auth", () => {
  const user = ref<AppUser | null>(null);
  const loaded = ref(false);
  const loading = ref(false);
  const unavailable = ref(false);
  const inflight = ref<Promise<void> | null>(null);
  const epoch = ref(0);
  let inflightAttempt: RefreshAttempt | null = null;

  const isAdmin = computed(() => user.value?.role === "admin");
  const isSignedIn = computed(() => user.value !== null);

  function advanceEpoch(): void {
    epoch.value += 1;
    inflightAttempt = null;
    inflight.value = null;
    loading.value = false;
  }

  function markUnavailable(): void {
    unavailable.value = true;
  }

  registerAuthUnavailableHandler(markUnavailable);

  function refresh(): Promise<void> {
    const startEpoch = epoch.value;
    if (inflightAttempt && inflightAttempt.epoch === startEpoch) {
      return inflightAttempt.promise;
    }
    loading.value = true;
    const attempt: RefreshAttempt = {
      epoch: startEpoch,
      promise: Promise.resolve(),
    };
    inflightAttempt = attempt;
    let settled = false;
    const run = (async () => {
      try {
        const fetched = await fetchMe();
        if (epoch.value !== startEpoch) return;
        user.value = fetched;
        unavailable.value = false;
        loaded.value = true;
      } catch (error) {
        if (epoch.value !== startEpoch) return;
        if (error instanceof ApiError && error.status === 401) {
          user.value = null;
          unavailable.value = false;
          loaded.value = true;
        } else {
          unavailable.value = true;
          loaded.value = true;
          console.warn("session refresh failed");
        }
      } finally {
        settled = true;
        if (inflightAttempt === attempt) {
          inflightAttempt = null;
          inflight.value = null;
          loading.value = false;
        }
      }
    })();
    attempt.promise = run;
    if (!settled) inflight.value = run;
    return run;
  }

  async function ensureLoaded(): Promise<void> {
    if (!loaded.value || unavailable.value) await refresh();
  }

  async function login(username: string, password: string): Promise<string> {
    let result: { redirect: string };
    try {
      result = await loginRequest(username, password);
    } catch (error) {
      if (isAmbiguousLoginFailure(error)) {
        advanceEpoch();
        user.value = null;
        unavailable.value = true;
      }
      throw error;
    }
    advanceEpoch();
    user.value = null;
    unavailable.value = false;
    await refresh();
    return result.redirect;
  }

  async function logout(): Promise<void> {
    try {
      await logoutRequest();
    } finally {
      advanceEpoch();
      user.value = null;
      unavailable.value = false;
      loaded.value = true;
    }
  }

  function clear(): void {
    advanceEpoch();
    user.value = null;
    unavailable.value = false;
  }

  return {
    user,
    loaded,
    loading,
    unavailable,
    inflight,
    epoch,
    isAdmin,
    isSignedIn,
    refresh,
    ensureLoaded,
    login,
    logout,
    clear,
    markUnavailable,
  };
});
