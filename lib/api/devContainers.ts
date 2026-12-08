import { apiFetch, getHttpBase } from "./client";
import type { PolicyArtifact, PolicyMode } from "./artifacts";

export type DevContainerStatus = "STARTING" | "RUNNING" | "STOPPED" | "DESTROYED";

export type DevContainerItem = {
  id: string;
  user_id: number;
  owner: string;
  name: string;
  robot_model: string;
  base_image_id: string;
  edge_b_host: string;
  ide_port: number | null;
  volume_path: string | null;
  gpu_enabled: boolean;
  status: DevContainerStatus;
  ide_proxy_url: string | null;
  last_active_at: number | null;
  created_at: number | null;
};

export const devContainersApi = {
  async list(): Promise<DevContainerItem[]> {
    const data = await apiFetch<{ items: DevContainerItem[] }>("/api/dev-containers");
    return data.items;
  },

  async create(req: {
    name: string;
    robot_model: string;
    base_image_id: string;
    gpu_enabled: boolean;
  }): Promise<DevContainerItem> {
    const data = await apiFetch<{ ok: boolean; container: DevContainerItem }>(
      "/api/dev-containers",
      {
        method: "POST",
        body: JSON.stringify(req),
      },
    );
    return data.container;
  },

  async resume(containerId: string): Promise<DevContainerItem> {
    const data = await apiFetch<{ ok: boolean; container: DevContainerItem }>(
      `/api/dev-containers/${encodeURIComponent(containerId)}/start`,
      { method: "POST" },
    );
    return data.container;
  },

  async stop(containerId: string): Promise<DevContainerItem> {
    const data = await apiFetch<{ ok: boolean; container: DevContainerItem }>(
      `/api/dev-containers/${encodeURIComponent(containerId)}/stop`,
      { method: "POST" },
    );
    return data.container;
  },

  async destroy(containerId: string): Promise<DevContainerItem> {
    const data = await apiFetch<{ ok: boolean; container: DevContainerItem }>(
      `/api/dev-containers/${encodeURIComponent(containerId)}`,
      { method: "DELETE" },
    );
    return data.container;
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
    return `${getHttpBase()}/dev-proxy/${encodeURIComponent(containerId)}/`;
  },
};
