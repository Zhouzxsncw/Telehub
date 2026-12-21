import { apiFetch, appendAuthTokenToWsUrl, getHttpBase, getWsBase } from "./client";

export type CatalogRobot = {
  id: string;
  name: string;
  dof: number;
  body_dof: number;
  hand_dof: number;
  control_hz: number;
  supports_vla: boolean;
  description: string;
};

export type CatalogImage = {
  id: string;
  label: string;
  tier: "light" | "heavy";
  role?: "route1_teleop" | "route2_base" | string;
  selectable?: boolean;
  size?: string;
  compute?: string;
  python: string;
  packages: string[];
  summary?: string;
  description: string;
  excludes?: string[];
  notes?: string[];
};

export type PlatformCatalog = {
  robots: CatalogRobot[];
  images: CatalogImage[];
  sdk_url: string;
};

export type PolicyMode = "vla_with_sonic" | "custom_wbc" | "vla_with_custom_wbc";

export type ValidationReport = {
  job_id?: string;
  passed: boolean;
  steps_completed?: number;
  avg_step_ms?: number | null;
  p95_step_ms?: number | null;
  error_stage?: string | null;
  detail?: string;
  verified_at?: number;
};

export type PolicyArtifact = {
  id: number;
  user_id: number;
  owner: string;
  name: string;
  version: string;
  robot_model: string;
  image_id: string;
  frozen_image_id?: string | null;
  policy_mode: PolicyMode;
  source_type?: "upload" | "dev_freeze" | string;
  dev_container_id?: string | null;
  file_url: string;
  sha256: string;
  entrypoint: string;
  verified: boolean;
  sim_verified: boolean;
  sim_verified_at?: number | null;
  validation_report: ValidationReport | null;
  created_at: number;
};

export type SceneArtifact = {
  id: number;
  user_id: number;
  owner: string;
  name: string;
  robot_model: string;
  file_url: string;
  sha256: string;
  verified: boolean;
  created_at: number;
};

export type ValidationLogLine = {
  type: "log";
  job_id?: string;
  session_id?: string;
  stream: "stdout" | "stderr" | string;
  ts: number;
  line: string;
};

export type ValidationStatusPacket = {
  type: "status";
  job_id: string;
  status: "queued" | "downloading" | "validating" | "passed" | "failed";
  report: ValidationReport | null;
  finished_at: number | null;
};

export const artifactsApi = {
  catalog(): Promise<PlatformCatalog> {
    return apiFetch<PlatformCatalog>("/api/catalog");
  },

  sdkDownloadUrl(): string {
    return `${getHttpBase()}/api/sdk/vla-template`;
  },

  async listPolicies(robotModel?: string): Promise<PolicyArtifact[]> {
    const qs = robotModel ? `?robot_model=${encodeURIComponent(robotModel)}` : "";
    const data = await apiFetch<{ items: PolicyArtifact[] }>(`/api/policies${qs}`);
    return data.items;
  },

  async uploadPolicy(params: {
    file: File;
    name: string;
    version: string;
    robot_model: string;
    image_id: string;
    policy_mode: PolicyMode;
    entrypoint: string;
  }): Promise<PolicyArtifact> {
    const form = new FormData();
    form.append("file", params.file);
    form.append("name", params.name);
    form.append("version", params.version);
    form.append("robot_model", params.robot_model);
    form.append("image_id", params.image_id);
    form.append("policy_mode", params.policy_mode);
    form.append("entrypoint", params.entrypoint);
    const data = await apiFetch<{ ok: boolean; policy: PolicyArtifact }>("/api/policies", {
      method: "POST",
      body: form,
    });
    return data.policy;
  },

  deletePolicy(policyId: number): Promise<{ ok: boolean }> {
    return apiFetch<{ ok: boolean }>(`/api/policies/${policyId}`, { method: "DELETE" });
  },

  async listScenes(robotModel?: string): Promise<SceneArtifact[]> {
    const qs = robotModel ? `?robot_model=${encodeURIComponent(robotModel)}` : "";
    const data = await apiFetch<{ items: SceneArtifact[] }>(`/api/scenes${qs}`);
    return data.items;
  },

  async uploadScene(params: {
    file: File;
    name: string;
    robot_model: string;
  }): Promise<SceneArtifact> {
    const form = new FormData();
    form.append("file", params.file);
    form.append("name", params.name);
    form.append("robot_model", params.robot_model);
    const data = await apiFetch<{ ok: boolean; scene: SceneArtifact }>("/api/scenes", {
      method: "POST",
      body: form,
    });
    return data.scene;
  },

  deleteScene(sceneId: number): Promise<{ ok: boolean }> {
    return apiFetch<{ ok: boolean }>(`/api/scenes/${sceneId}`, { method: "DELETE" });
  },

  startValidation(
    policyId: number,
    opts: { scene_artifact_id?: number | null; steps?: number } = {},
  ): Promise<{ ok: boolean; job_id: string; status: string; ws_log_url: string }> {
    return apiFetch(`/api/policies/${policyId}/validate`, {
      method: "POST",
      body: JSON.stringify({
        scene_artifact_id: opts.scene_artifact_id ?? null,
        steps: opts.steps ?? 50,
      }),
    });
  },

  async markPolicySimVerified(policyId: number): Promise<PolicyArtifact> {
    const data = await apiFetch<{ ok: boolean; policy: PolicyArtifact }>(
      `/api/policies/${policyId}/sim-verified`,
      { method: "POST" },
    );
    return data.policy;
  },

  openValidationWs(
    jobId: string,
    handlers: {
      onLog: (log: ValidationLogLine) => void;
      onStatus: (st: ValidationStatusPacket) => void;
      onError?: (msg: string) => void;
    },
  ): () => void {
    const url = appendAuthTokenToWsUrl(`${getWsBase()}/ws/validations/${encodeURIComponent(jobId)}`);
    const ws = new WebSocket(url);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as ValidationLogLine | ValidationStatusPacket;
        if (msg.type === "log") handlers.onLog(msg);
        else if (msg.type === "status") handlers.onStatus(msg);
      } catch {
        /* ignore */
      }
    };
    ws.onerror = () => handlers.onError?.("日志流 WebSocket 连接异常");
    return () => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    };
  },
};
