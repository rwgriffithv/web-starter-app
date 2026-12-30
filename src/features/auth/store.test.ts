import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  fetchMe,
  loginRequest,
  logoutRequest,
  readSessionProbe,
  registerAuthUnavailableHandler,
} from "./api";
import { useAuthStore } from "./store";
import type { AppUser } from "./types";

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    fetchMe: vi.fn<typeof actual.fetchMe>(),
    loginRequest: vi.fn<typeof actual.loginRequest>(),
    logoutRequest: vi.fn<typeof actual.logoutRequest>(),
  };
});

const fetchMeMock = vi.mocked(fetchMe);
const loginRequestMock = vi.mocked(loginRequest);
const logoutRequestMock = vi.mocked(logoutRequest);

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeUser(sub: string, role: AppUser["role"] = "admin"): AppUser {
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

const oldUser = makeUser("old-user");
const newUser = makeUser("new-user");

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  setActivePinia(createPinia());
  fetchMeMock.mockReset();
  loginRequestMock.mockReset();
  logoutRequestMock.mockReset();
  registerAuthUnavailableHandler(null);
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warnSpy.mockRestore();
  registerAuthUnavailableHandler(null);
  vi.unstubAllGlobals();
});

describe("auth store", () => {
  it("starts with explicit three-state baseline fields", () => {
    const auth = useAuthStore();

    expect(auth.user).toBeNull();
    expect(auth.loaded).toBe(false);
    expect(auth.loading).toBe(false);
    expect(auth.unavailable).toBe(false);
    expect(auth.inflight).toBeNull();
    expect(auth.epoch).toBe(0);
  });

  it("refresh success sets user, clears unavailable, and marks loaded", async () => {
    const auth = useAuthStore();
    const pending = deferred<AppUser | null>();
    fetchMeMock.mockReturnValueOnce(pending.promise);

    const promise = auth.refresh();
    expect(auth.loading).toBe(true);
    expect(auth.inflight).not.toBeNull();
    const joined = auth.refresh();
    expect(fetchMeMock).toHaveBeenCalledTimes(1);
    expect(fetchMeMock).toHaveBeenCalledWith();

    pending.resolve(newUser);
    await Promise.all([promise, joined]);

    expect(auth.user).toEqual(newUser);
    expect(auth.loaded).toBe(true);
    expect(auth.loading).toBe(false);
    expect(auth.unavailable).toBe(false);
    expect(auth.inflight).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("authoritative 200 user:null clears a known user without warning", async () => {
    const auth = useAuthStore();
    auth.user = oldUser;
    auth.loaded = true;
    auth.unavailable = true;
    fetchMeMock.mockResolvedValueOnce(null);

    await auth.refresh();

    expect(auth.user).toBeNull();
    expect(auth.loaded).toBe(true);
    expect(auth.unavailable).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("explicit HTTP 401 clears a known user and unavailable without warning", async () => {
    const auth = useAuthStore();
    auth.user = oldUser;
    auth.loaded = true;
    auth.unavailable = true;
    fetchMeMock.mockRejectedValueOnce(new ApiError(401, "unauthorized"));

    await auth.refresh();

    expect(auth.user).toBeNull();
    expect(auth.loaded).toBe(true);
    expect(auth.unavailable).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each<[string, () => unknown]>([
    ["503 auth_unavailable", () => new ApiError(503, "auth_unavailable")],
    ["other 5xx", () => new ApiError(500, "internal_error")],
    ["network status 0", () => new ApiError(0, "network_error")],
    ["200 unauthorized envelope", () => new ApiError(200, "unauthorized")],
    ["malformed 200 envelope", () => new ApiError(200, "invalid_response")],
    ["unexpected non-ApiError throw", () => new Error("unexpected")],
    ["unexpected non-Error throw", () => "unexpected"],
  ])("preserves known user on indeterminate failure: %s", async (_label, makeFailure) => {
    const auth = useAuthStore();
    auth.user = oldUser;
    auth.loaded = true;
    auth.unavailable = false;
    const failure = makeFailure();
    if (failure instanceof Error) {
      fetchMeMock.mockRejectedValueOnce(failure);
    } else {
      fetchMeMock.mockImplementationOnce(() => {
        throw failure;
      });
    }

    await auth.refresh();

    expect(auth.user).toEqual(oldUser);
    expect(auth.unavailable).toBe(true);
    expect(auth.loaded).toBe(true);
    expect(auth.loading).toBe(false);
    expect(auth.inflight).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith("session refresh failed");
  });

  it("preserves known user for malformed 200 envelope and proxy HTML through real fetchMe", async () => {
    const actual = await vi.importActual<typeof import("./api")>("./api");
    const auth = useAuthStore();
    auth.user = oldUser;
    auth.loaded = true;

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ success: false, error: "unauthorized" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    fetchMeMock.mockImplementationOnce(() => actual.fetchMe());
    await auth.refresh();

    expect(auth.user).toEqual(oldUser);
    expect(auth.unavailable).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(
      new Response("<html>captive portal</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    fetchMeMock.mockImplementationOnce(() => actual.fetchMe());
    await auth.refresh();

    expect(auth.user).toEqual(oldUser);
    expect(auth.unavailable).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });

  it("marks unavailable from a feature 503 auth_unavailable while preserving user", async () => {
    const auth = useAuthStore();
    auth.user = oldUser;
    auth.loaded = true;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        return new Response(JSON.stringify({ success: false, error: "auth_unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    await expect(readSessionProbe()).rejects.toMatchObject({
      status: 503,
      code: "auth_unavailable",
    });

    expect(auth.user).toEqual(oldUser);
    expect(auth.unavailable).toBe(true);
    expect(auth.loaded).toBe(true);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("invokes one registered notifier on 503 auth_unavailable and supports unregistering", async () => {
    const handler = vi.fn<() => void>();
    const unregister = registerAuthUnavailableHandler(handler);
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ success: false, error: "auth_unavailable" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(readSessionProbe()).rejects.toMatchObject({ status: 503 });
    expect(handler).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, error: "maintenance" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(readSessionProbe()).rejects.toMatchObject({
      status: 503,
      code: "maintenance",
    });
    expect(handler).toHaveBeenCalledTimes(1);

    unregister();
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, error: "auth_unavailable" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(readSessionProbe()).rejects.toMatchObject({ status: 503 });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("markUnavailable sets unavailable and preserves user", () => {
    const auth = useAuthStore();
    auth.user = oldUser;
    auth.loaded = true;

    auth.markUnavailable();

    expect(auth.user).toEqual(oldUser);
    expect(auth.unavailable).toBe(true);
    expect(auth.loaded).toBe(true);
  });

  it("ensureLoaded refreshes only when unloaded or unavailable", async () => {
    const auth = useAuthStore();
    fetchMeMock.mockResolvedValueOnce(newUser);

    await auth.ensureLoaded();
    expect(fetchMeMock).toHaveBeenCalledTimes(1);
    expect(auth.loaded).toBe(true);
    expect(auth.unavailable).toBe(false);

    await auth.ensureLoaded();
    expect(fetchMeMock).toHaveBeenCalledTimes(1);

    auth.unavailable = true;
    fetchMeMock.mockResolvedValueOnce(newUser);
    await auth.ensureLoaded();
    expect(fetchMeMock).toHaveBeenCalledTimes(2);
    expect(auth.unavailable).toBe(false);
    expect(auth.user).toEqual(newUser);
  });

  it("login clears prior state before refreshing and ignores an older refresh completion", async () => {
    const auth = useAuthStore();
    auth.user = oldUser;
    auth.loaded = true;
    auth.unavailable = true;
    const stale = deferred<AppUser | null>();
    const fresh = deferred<AppUser | null>();
    fetchMeMock.mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise);
    loginRequestMock.mockResolvedValueOnce({ redirect: "/admin" });

    const stalePromise = auth.refresh();
    expect(fetchMeMock).toHaveBeenCalledTimes(1);

    const loginPromise = auth.login("new-user", "secret");
    await vi.waitFor(() => {
      expect(fetchMeMock).toHaveBeenCalledTimes(2);
    });

    expect(auth.epoch).toBe(1);
    expect(auth.user).toBeNull();
    expect(auth.unavailable).toBe(false);

    stale.resolve(oldUser);
    await stalePromise;
    await Promise.resolve();
    expect(auth.user).toBeNull();
    expect(auth.loading).toBe(true);

    fresh.resolve(newUser);
    await expect(loginPromise).resolves.toBe("/admin");

    expect(auth.user).toEqual(newUser);
    expect(auth.loaded).toBe(true);
    expect(auth.loading).toBe(false);
    expect(auth.unavailable).toBe(false);
    expect(auth.epoch).toBe(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each<[string, () => Error]>([
    ["503", () => new ApiError(503, "auth_unavailable")],
    ["network", () => new ApiError(0, "network_error")],
    ["malformed 200", () => new ApiError(200, "invalid_response")],
    ["unexpected throw", () => new Error("boom")],
  ])(
    "ambiguous login failure (%s) clears prior user and marks unavailable",
    async (_label, makeError) => {
      const auth = useAuthStore();
      auth.user = oldUser;
      auth.loaded = true;
      auth.unavailable = false;
      const failure = makeError();
      loginRequestMock.mockRejectedValueOnce(failure);

      await expect(auth.login("new-user", "secret")).rejects.toBe(failure);

      expect(auth.user).toBeNull();
      expect(auth.unavailable).toBe(true);
      expect(auth.epoch).toBe(1);
    },
  );

  it("ambiguous login failure invalidates an older in-flight refresh", async () => {
    const auth = useAuthStore();
    auth.user = oldUser;
    auth.loaded = true;
    const stale = deferred<AppUser | null>();
    fetchMeMock.mockReturnValueOnce(stale.promise);
    loginRequestMock.mockRejectedValueOnce(new ApiError(500, "role_lookup_failed"));

    const stalePromise = auth.refresh();
    await expect(auth.login("new-user", "secret")).rejects.toBeInstanceOf(ApiError);
    expect(auth.user).toBeNull();
    expect(auth.unavailable).toBe(true);
    expect(auth.epoch).toBe(1);

    stale.resolve(oldUser);
    await stalePromise;
    await Promise.resolve();

    expect(auth.user).toBeNull();
    expect(auth.unavailable).toBe(true);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("logout clears user/unavailable and loaded in finally, ignoring an older refresh", async () => {
    const auth = useAuthStore();
    auth.user = oldUser;
    auth.unavailable = true;
    auth.loaded = false;
    const stale = deferred<AppUser | null>();
    fetchMeMock.mockReturnValueOnce(stale.promise);
    logoutRequestMock.mockResolvedValueOnce(undefined);

    const stalePromise = auth.refresh();
    await auth.logout();

    expect(auth.user).toBeNull();
    expect(auth.unavailable).toBe(false);
    expect(auth.loaded).toBe(true);
    expect(auth.loading).toBe(false);
    expect(auth.epoch).toBe(1);

    stale.resolve(oldUser);
    await stalePromise;
    await Promise.resolve();

    expect(auth.user).toBeNull();
    expect(auth.unavailable).toBe(false);
    expect(auth.loaded).toBe(true);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("logout clears local state even when the server request fails", async () => {
    const auth = useAuthStore();
    auth.user = oldUser;
    auth.unavailable = true;
    logoutRequestMock.mockRejectedValueOnce(new ApiError(503, "auth_unavailable"));

    await expect(auth.logout()).rejects.toMatchObject({ status: 503 });

    expect(auth.user).toBeNull();
    expect(auth.unavailable).toBe(false);
    expect(auth.loaded).toBe(true);
    expect(auth.epoch).toBe(1);
  });

  it("clear clears user/unavailable, increments epoch, and starts a fresh non-joined refresh", async () => {
    const auth = useAuthStore();
    auth.user = oldUser;
    auth.unavailable = true;
    auth.loaded = true;
    const stale = deferred<AppUser | null>();
    const fresh = deferred<AppUser | null>();
    fetchMeMock.mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise);

    const stalePromise = auth.refresh();
    auth.clear();

    expect(auth.user).toBeNull();
    expect(auth.unavailable).toBe(false);
    expect(auth.epoch).toBe(1);
    expect(auth.inflight).toBeNull();
    expect(auth.loading).toBe(false);

    const freshPromise = auth.refresh();
    expect(fetchMeMock).toHaveBeenCalledTimes(2);

    stale.resolve(oldUser);
    await stalePromise;
    await Promise.resolve();
    expect(auth.user).toBeNull();
    expect(auth.loading).toBe(true);

    fresh.resolve(newUser);
    await freshPromise;
    expect(auth.user).toEqual(newUser);
    expect(auth.unavailable).toBe(false);
  });

  it("ignores a stale refresh failure without warning or changing state", async () => {
    const auth = useAuthStore();
    auth.user = newUser;
    auth.loaded = true;
    const stale = deferred<AppUser | null>();
    fetchMeMock.mockReturnValueOnce(stale.promise);

    const stalePromise = auth.refresh();
    auth.clear();
    stale.reject(new ApiError(503, "auth_unavailable"));
    await stalePromise;
    await Promise.resolve();

    expect(auth.user).toBeNull();
    expect(auth.unavailable).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
