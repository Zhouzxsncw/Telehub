import { browserId } from "./browserId";
import type { EdgeBackend, LeaseResponse, LeaseStatusResponse } from "@/lib/contract/edgeProtocol";
import { apiFetch } from "./client";

export const leaseApi = {
  acquire(req: {
    backend: EdgeBackend;
    client_id?: string;
    station_id?: string;
    robot_model?: string;
    tier?: "light" | "heavy";
    policy_artifact_id?: number | null;
    scene_artifact_id?: number | null;
  }): Promise<LeaseResponse> {
    return apiFetch<LeaseResponse>("/api/lease", {
      method: "POST",
      body: JSON.stringify({ ...req, client_id: req.client_id ?? browserId() }),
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
