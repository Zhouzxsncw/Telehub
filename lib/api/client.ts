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
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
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
