/**
 * The sole browser fetch boundary. Feature API modules call these helpers;
 * no view or component calls fetch/XMLHttpRequest directly. The media
 * background upload's XHR path is documented in rules/typescript-vue.md §3.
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

export interface ApiRequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal | undefined;
  headers?: Record<string, string>;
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

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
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
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? "GET",
      headers,
      ...(body !== undefined ? { body } : {}),
      credentials: "same-origin",
      cache: "no-store",
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, "network_error");
  }
  let payload: unknown = null;
  const text = await response.text();
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    const code =
      typeof payload === "object" &&
      payload !== null &&
      "error" in payload &&
      typeof (payload as { error?: unknown }).error === "string"
        ? (payload as { error: string }).error
        : `request_failed_${response.status}`;
    if (response.status === 503 && code === "auth_unavailable") {
      notifyAuthUnavailable();
    }
    throw new ApiError(response.status, code);
  }
  return payload as T;
}

interface Envelope<T> {
  success: boolean;
  data?: T;
  error?: string;
}

export async function apiEnvelope<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const payload = await apiRequest<Envelope<T>>(path, options);
  if (payload && typeof payload === "object" && payload.success === true) {
    return payload.data as T;
  }
  const code =
    payload && typeof payload === "object" && typeof payload.error === "string"
      ? payload.error
      : "request_failed";
  throw new ApiError(200, code);
}

export function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  return apiEnvelope<T>(path, { signal });
}
export function apiPost<T>(path: string, body: unknown = {}, signal?: AbortSignal): Promise<T> {
  return apiEnvelope<T>(path, { method: "POST", body, signal });
}
export function apiPut<T>(path: string, body: unknown = {}, signal?: AbortSignal): Promise<T> {
  return apiEnvelope<T>(path, { method: "PUT", body, signal });
}
export function apiPatch<T>(path: string, body: unknown = {}, signal?: AbortSignal): Promise<T> {
  return apiEnvelope<T>(path, { method: "PATCH", body, signal });
}
export function apiDelete<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  return apiEnvelope<T>(path, { method: "DELETE", body, signal });
}

export function errorMessage(error: unknown, fallback = "Something went wrong."): string {
  if (error instanceof ApiError) return error.code || fallback;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
