import { ERROR_TEXT, type ErrorCode } from "@/lib/contract/codes";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function getBackendPort(): string {
  return process.env.NEXT_PUBLIC_A_PORT?.trim() || "8000";
}

export function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const prefix = `${encodeURIComponent(name)}=`;
  const parts = document.cookie.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length));
      } catch {
        return trimmed.slice(prefix.length);
      }
    }
  }
  return null;
}

export function getAuthToken(): string | null {
  return readCookie("telehub_token");
}

export function getClientUsername(): string | null {
  return readCookie("telehub_session");
}

export function getClientRole(): string | null {
  return readCookie("telehub_role");
}

export function appendAuthTokenToWsUrl(rawUrl: string): string {
  const token = getAuthToken();
  if (!token) return rawUrl;
  try {
    const u = new URL(rawUrl);
    if (!u.searchParams.has("token")) {
      u.searchParams.set("token", token);
    }
    return u.toString();
  } catch {
    const sep = rawUrl.includes("?") ? "&" : "?";
    return `${rawUrl}${sep}token=${encodeURIComponent(token)}`;
  }
}

export function getHttpBase(): string {
  const configured = process.env.NEXT_PUBLIC_A_HTTP?.trim();
  if (configured) return configured.replace(/\/$/, "");
  if (process.env.NEXT_PUBLIC_A_SAME_ORIGIN === "1") return "";
  if (typeof window !== "undefined") {
    return `${window.location.protocol}//${window.location.hostname}:${getBackendPort()}`;
  }
  return `http://localhost:${getBackendPort()}`;
}

export function getWsBase(): string {
  const configured = process.env.NEXT_PUBLIC_A_WS?.trim();
  if (configured) return configured.replace(/\/$/, "");
  if (typeof window !== "undefined") {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    if (process.env.NEXT_PUBLIC_A_SAME_ORIGIN === "1") {
      return `${proto}//${window.location.host}`;
    }
    return `${proto}//${window.location.hostname}:${getBackendPort()}`;
  }
  return `ws://localhost:${getBackendPort()}`;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${getHttpBase()}${path}`;
  const token = getAuthToken();
  const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const headers: Record<string, string> = {};
  if (!isFormData) {
    headers["Content-Type"] = "application/json";
  }
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  if (init?.headers) {
    const extra = new Headers(init.headers);
    extra.forEach((v, k) => {
      headers[k] = v;
    });
  }

  const res = await fetch(url, {
    ...init,
    headers,
  });
  if (!res.ok) {
    let body: { code?: string; message?: string; details?: unknown; detail?: unknown } = {};
    try {
      body = (await res.json()) as typeof body;
    } catch {
      /* ignore */
    }
    const detailObj =
      typeof body.detail === "object" && body.detail !== null
        ? (body.detail as { code?: string; message?: string; details?: unknown })
        : undefined;
    const code = detailObj?.code ?? body.code ?? "INTERNAL";
    const msg =
      detailObj?.message ||
      body.message ||
      (typeof body.detail === "string" ? body.detail : "") ||
      ERROR_TEXT[code as ErrorCode] ||
      `HTTP ${res.status}`;
    throw new ApiError(res.status, code, msg, detailObj?.details ?? body.details);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
