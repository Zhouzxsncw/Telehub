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

export function getHttpBase(): string {
  const configured = process.env.NEXT_PUBLIC_A_HTTP?.trim();
  if (configured) return configured.replace(/\/$/, "");
  if (process.env.NEXT_PUBLIC_MOCK === "1") return "http://localhost:8787";
  return "";
}

export function getWsBase(): string {
  const configured = process.env.NEXT_PUBLIC_A_WS?.trim();
  if (configured) return configured.replace(/\/$/, "");
  if (process.env.NEXT_PUBLIC_MOCK === "1") return "ws://localhost:8787";
  if (typeof window !== "undefined") {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}`;
  }
  return "ws://localhost:8787";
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
    let body: { code?: string; message?: string; details?: unknown } = {};
    try {
      body = (await res.json()) as typeof body;
    } catch {
      /* ignore */
    }
    const code = body.code ?? "INTERNAL";
    const msg = body.message || ERROR_TEXT[code as ErrorCode] || `HTTP ${res.status}`;
    throw new ApiError(res.status, code, msg, body.details);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
