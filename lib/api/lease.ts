import type { EdgeBackend, LeaseResponse, LeaseStatusResponse } from "@/lib/contract/edgeProtocol";
import { apiFetch } from "./client";

export const leaseApi = {
  acquire(req: { backend: EdgeBackend; client_id?: string; station_id?: string }): Promise<LeaseResponse> {
    return apiFetch<LeaseResponse>("/api/lease", {
      method: "POST",
      body: JSON.stringify(req),
    });
  },
  status(): Promise<LeaseStatusResponse> {
    return apiFetch<LeaseStatusResponse>("/api/lease");
  },
  release(sessionId: string): Promise<{ ok: boolean }> {
    return apiFetch<{ ok: boolean }>(`/api/lease/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
  },
};
