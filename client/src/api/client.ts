/**
 * The sole browser fetch boundary. Feature API modules call these helpers;
 * no view or component calls fetch/XMLHttpRequest directly. The media
 * upload XHR paths (background upload and capability chunk upload) are
 * documented in rules/typescript-vue.md §3.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export const DEFAULT_API_TIMEOUT_MS = 15_000;

export interface ApiRequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal | undefined;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export type AuthUnavailableHandler = () => void;

let authUnavailableHandler: AuthUnavailableHandler | null = null;

/**
 * Register the single auth-store hook invoked when any shared API request sees
 * an authoritative `503 auth_unavailable` response. Keeping this hook here
 * avoids a feature-store import cycle in the sole fetch boundary.
 */
export function registerAuthUnavailableHandler(handler: AuthUnavailableHandler | null): () => void {
  authUnavailableHandler = handler;
  return () => {
    if (authUnavailableHandler === handler) authUnavailableHandler = null;
  };
}

function notifyAuthUnavailable(): void {
  if (!authUnavailableHandler) return;
  try {
    authUnavailableHandler();
  } catch {
    // Notification is best effort and must never mask the API error.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readErrorCode(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;
  const code = payload.error;
  return typeof code === "string" && code.length > 0 ? code : undefined;
}

export async function apiRequest(path: string, options: ApiRequestOptions = {}): Promise<unknown> {
  const headers: Record<string, string> = { accept: "application/json", ...options.headers };
  let body: BodyInit | undefined;
  if (options.body !== undefined) {
    if (
      options.body instanceof FormData ||
      options.body instanceof Blob ||
      options.body instanceof URLSearchParams
    ) {
      body = options.body;
    } else {
      headers["content-type"] = "application/json";
      body = JSON.stringify(options.body);
    }
  }
  const callerSignal = options.signal;
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS);
  const onCallerAbort = (): void => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  let response: Response;
  let text: string;
  try {
    try {
      response = await fetch(path, {
        method: options.method ?? "GET",
        headers,
        ...(body !== undefined ? { body } : {}),
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
      text = await response.text();
    } catch (error) {
      if (timedOut) throw new ApiError(0, "timeout");
      if (callerSignal?.aborted) throw error;
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new ApiError(0, "network_error");
    }
  } finally {
    clearTimeout(timeoutId);
    if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort);
  }
  let payload: unknown = null;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    const code = readErrorCode(payload) ?? `request_failed_${response.status}`;
    if (response.status === 503 && code === "auth_unavailable") {
      notifyAuthUnavailable();
    }
    throw new ApiError(response.status, code);
  }
  return payload;
}

export async function apiEnvelope(path: string, options: ApiRequestOptions = {}): Promise<unknown> {
  const payload = await apiRequest(path, options);
  if (!isRecord(payload)) throw new ApiError(200, "invalid_response");
  if (payload.success !== true) {
    throw new ApiError(200, readErrorCode(payload) ?? "request_failed");
  }
  if (!("data" in payload)) throw new ApiError(200, "invalid_response");
  return payload.data;
}

function requestOptions(
  options: ApiRequestOptions,
  signal?: AbortSignal,
  timeoutMs?: number,
): ApiRequestOptions {
  return {
    ...options,
    ...(signal === undefined ? {} : { signal }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

export function apiGet(path: string, signal?: AbortSignal, timeoutMs?: number): Promise<unknown> {
  return apiEnvelope(path, requestOptions({}, signal, timeoutMs));
}
export function apiPost(
  path: string,
  body: unknown = {},
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<unknown> {
  return apiEnvelope(path, requestOptions({ method: "POST", body }, signal, timeoutMs));
}
export function apiPut(
  path: string,
  body: unknown = {},
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<unknown> {
  return apiEnvelope(path, requestOptions({ method: "PUT", body }, signal, timeoutMs));
}
export function apiPatch(
  path: string,
  body: unknown = {},
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<unknown> {
  return apiEnvelope(path, requestOptions({ method: "PATCH", body }, signal, timeoutMs));
}
export function apiDelete(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<unknown> {
  return apiEnvelope(path, requestOptions({ method: "DELETE", body }, signal, timeoutMs));
}
