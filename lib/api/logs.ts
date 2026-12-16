import { apiFetch, getHttpBase } from "./client";

export type TraceSource = "a_trace" | "b_real" | "b_sim" | "b_flight";

export type TraceFileItem = {
  source: TraceSource;
  category?: string;
  filename: string;
  size_bytes: number;
  mtime: string;
  mtime_epoch: number;
};

export type TraceListResponse = {
  a_files: TraceFileItem[];
  b_files: TraceFileItem[];
  b_online: boolean;
  b_error?: string | null;
  b_ws_url?: string;
};

export type TraceEntry = {
  _line?: number;
  ts?: string;
  ts_ms?: number;
  mono_ms?: number;
  side?: string;
  stage?: string;
  event?: string;
  [key: string]: unknown;
};

export type TraceReadResponse = {
  source: TraceSource;
  filename: string;
  total_lines: number;
  matched: number;
  truncated: boolean;
  entries: TraceEntry[];
};

export const logsApi = {
  async list(limit = 80): Promise<TraceListResponse> {
    return apiFetch<TraceListResponse>(`/v1/logs/control-traces?limit=${limit}`);
  },
  async read(
    source: TraceSource,
    filename: string,
    opts?: { limit?: number; stage?: string; q?: string },
  ): Promise<TraceReadResponse> {
    const params = new URLSearchParams();
    if (opts?.limit) params.set("limit", String(opts.limit));
    if (opts?.stage) params.set("stage", opts.stage);
    if (opts?.q) params.set("q", opts.q);
    const qs = params.toString();
    return apiFetch<TraceReadResponse>(
      `/v1/logs/control-traces/${encodeURIComponent(source)}/${encodeURIComponent(filename)}${qs ? `?${qs}` : ""}`,
    );
  },
  downloadUrl(source: TraceSource, filename: string): string {
    return `${getHttpBase()}/v1/logs/control-traces/${encodeURIComponent(source)}/${encodeURIComponent(filename)}?download=true`;
  },
};
