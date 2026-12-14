import { apiFetch, getAuthToken, getHttpBase } from "./client";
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

export type DevRuntimeRevision = {
  id: string;
  container_id: string;
  user_id: number;
  robot_model: string;
  policy_mode: PolicyMode;
  entrypoint: string;
  service_port: number;
  service_instance_id: string | null;
  code_sha256: string;
  model_version: string;
  env_hash: string;
  scene_version: string;
  slots: Record<string, { name?: string; prompt?: string; model_dir?: string }>;
  check_passed: boolean;
  check_report: {
    passed?: boolean;
    steps_completed?: number;
    avg_step_ms?: number;
    p95_step_ms?: number;
    gpu_mem_mb?: number | null;
    detail?: string;
  } | null;
  sim_verified: boolean;
  sim_verified_at: number | null;
  sim_session_id: string | null;
  created_at: number | null;
  updated_at: number | null;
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
  latest_revision?: DevRuntimeRevision | null;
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

  async listRevisions(containerId: string): Promise<DevRuntimeRevision[]> {
    const data = await apiFetch<{ ok: boolean; items: DevRuntimeRevision[] }>(
      `/api/dev-containers/${encodeURIComponent(containerId)}/revisions`,
    );
    return data.items;
  },

  async getRevision(revisionId: string): Promise<DevRuntimeRevision> {
    const data = await apiFetch<{ ok: boolean; revision: DevRuntimeRevision }>(
      `/api/dev-revisions/${encodeURIComponent(revisionId)}`,
    );
    return data.revision;
  },

  async markRevisionSimVerified(
    revisionId: string,
    simSessionId?: string | null,
  ): Promise<DevRuntimeRevision> {
    const data = await apiFetch<{ ok: boolean; revision: DevRuntimeRevision }>(
      `/api/dev-revisions/${encodeURIComponent(revisionId)}/sim-verified`,
      {
        method: "POST",
        body: JSON.stringify({ sim_session_id: simSessionId ?? null }),
      },
    );
    return data.revision;
  },

  ideIframeUrl(containerId: string): string {
    return `${getHttpBase()}/dev-env/${encodeURIComponent(containerId)}/?folder=/workspace`;
  },

  telehubCliDownloadUrl(): string {
    return `${getHttpBase()}/api/sdk/telehub-cli`;
  },

  startHereDownloadUrl(): string {
    return `${getHttpBase()}/api/sdk/start-here`;
  },

  aiAdapterPromptDownloadUrl(): string {
    return `${getHttpBase()}/api/sdk/ai-adapter-prompt`;
  },

  async uploadHealth(containerId: string): Promise<{
    ok: boolean;
    ready: boolean;
    free_gb?: number;
    total_gb?: number;
    detail?: string;
  }> {
    return apiFetch(`/api/dev-containers/${encodeURIComponent(containerId)}/upload/health`);
  },

  async uploadStat(
    containerId: string,
    path: string,
  ): Promise<{
    ok: boolean;
    path: string;
    exists: boolean;
    complete: boolean;
    part_size: number;
    size: number;
  }> {
    return apiFetch(
      `/api/dev-containers/${encodeURIComponent(containerId)}/upload/stat?path=${encodeURIComponent(path)}`,
    );
  },

  async uploadChunk(
    containerId: string,
    params: {
      path: string;
      offset: number;
      total: number;
      chunk: Blob;
      signal?: AbortSignal;
    },
  ): Promise<{
    ok: boolean;
    path: string;
    offset: number;
    written: number;
    next_offset: number;
    total: number;
    completed: boolean;
  }> {
    const token = getAuthToken();
    const qs = new URLSearchParams({
      path: params.path,
      offset: String(params.offset),
      total: String(params.total),
    });
    const url = `${getHttpBase()}/api/dev-containers/${encodeURIComponent(containerId)}/upload/chunk?${qs.toString()}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/octet-stream",
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const res = await fetch(url, {
      method: "PUT",
      headers,
      body: params.chunk,
      signal: params.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg =
        (data?.detail && typeof data.detail === "object" ? data.detail.message : data?.detail) ||
        data?.error ||
        `HTTP ${res.status}`;
      throw new Error(String(msg));
    }
    return data;
  },

  async uploadExtract(
    containerId: string,
    req: { path: string; dest?: string; remove_after?: boolean },
  ): Promise<{
    ok: boolean;
    path: string;
    dest: string;
    extracted_files: number;
    elapsed_s: number;
    removed_archive: boolean;
  }> {
    return apiFetch(`/api/dev-containers/${encodeURIComponent(containerId)}/upload/extract`, {
      method: "POST",
      body: JSON.stringify(req),
    });
  },
};
