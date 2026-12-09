import { apiFetch, getHttpBase } from "./client";
import type { PolicyArtifact, PolicyMode } from "./artifacts";

export type DevContainerStatus =
  | "CREATING"
  | "RUNNING"
  | "STOPPED"
  | "DELETING"
  | "DELETED"
  | "ERROR";

export type DevContainerQuota = {
  user_running: number;
  user_max_running: number;
  user_total: number;
  user_max_total: number;
  global_running: number;
  global_max_running: number;
  gpu_allowed: boolean;
  disk_quota_mb: number;
  disk_warn_mb: number;
};

export type DevContainerItem = {
  id: string;
  user_id: number;
  owner: string;
  name: string;
  robot_model: string;
  base_image_id: string;
  edge_b_host: string;
  route_path: string | null;
  ide_port: number | null;
  volume_path: string | null;
  disk_used_mb: number;
  disk_quota_mb: number;
  disk_warn_mb: number;
  gpu_enabled: boolean;
  status: DevContainerStatus;
  ide_proxy_url: string | null;
  last_active_at: number | null;
  stopped_at: number | null;
  created_at: number | null;
};

export const devContainersApi = {
  async list(): Promise<{ items: DevContainerItem[]; quota: DevContainerQuota }> {
    return apiFetch<{ items: DevContainerItem[]; quota: DevContainerQuota }>("/api/dev-containers");
  },

  async create(req: {
    name: string;
    robot_model: string;
    base_image_id: string;
    gpu_enabled?: boolean;
  }): Promise<{ container: DevContainerItem; quota: DevContainerQuota }> {
    const data = await apiFetch<{
      ok: boolean;
      container: DevContainerItem;
      quota: DevContainerQuota;
    }>("/api/dev-containers", {
      method: "POST",
      body: JSON.stringify({ ...req, gpu_enabled: Boolean(req.gpu_enabled) }),
    });
    return { container: data.container, quota: data.quota };
  },

  async resume(
    containerId: string,
  ): Promise<{ container: DevContainerItem; quota: DevContainerQuota }> {
    const data = await apiFetch<{
      ok: boolean;
      container: DevContainerItem;
      quota: DevContainerQuota;
    }>(`/api/dev-containers/${encodeURIComponent(containerId)}/start`, { method: "POST" });
    return { container: data.container, quota: data.quota };
  },

  async stop(
    containerId: string,
  ): Promise<{ container: DevContainerItem; quota: DevContainerQuota }> {
    const data = await apiFetch<{
      ok: boolean;
      container: DevContainerItem;
      quota: DevContainerQuota;
    }>(`/api/dev-containers/${encodeURIComponent(containerId)}/stop`, { method: "POST" });
    return { container: data.container, quota: data.quota };
  },

  async destroy(
    containerId: string,
  ): Promise<{ container: DevContainerItem; quota: DevContainerQuota }> {
    const data = await apiFetch<{
      ok: boolean;
      container: DevContainerItem;
      quota: DevContainerQuota;
    }>(`/api/dev-containers/${encodeURIComponent(containerId)}`, { method: "DELETE" });
    return { container: data.container, quota: data.quota };
  },

  async reconcile(): Promise<{
    ok: boolean;
    orphans_destroyed: number;
    status_fixed: number;
    synced: number;
  }> {
    return apiFetch("/api/dev-containers/reconcile", { method: "POST" });
  },

  async freeze(
    containerId: string,
    req: {
      artifact_name: string;
      version: string;
      policy_mode: PolicyMode;
      entrypoint: string;
      scene_artifact_id?: number | null;
      steps?: number;
    },
  ): Promise<{
    ok: boolean;
    policy: PolicyArtifact;
    job_id: string;
    status: string;
    ws_log_url: string;
  }> {
    return apiFetch(`/api/dev-containers/${encodeURIComponent(containerId)}/freeze`, {
      method: "POST",
      body: JSON.stringify(req),
    });
  },

  ideIframeUrl(containerId: string): string {
    return `${getHttpBase()}/dev-env/${encodeURIComponent(containerId)}/?folder=/workspace`;
  },
};
