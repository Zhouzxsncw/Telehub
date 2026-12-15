import type { SimPoolSummary, Station, StationOpsStatus } from "@/lib/contract/types";
import { apiFetch } from "./client";
import { browserId } from "./browserId";

export type StationRestartTarget = "sim_stack" | "edge_executor" | "sim_all";

export const stationsApi = {
  async listWithPool(refresh = false): Promise<{ items: Station[]; simPool: SimPoolSummary | null }> {
    const data = await apiFetch<{ items: Station[]; simPool?: SimPoolSummary | null }>(
      refresh ? "/v1/stations?refresh=1" : "/v1/stations",
    );
    return { items: data.items, simPool: data.simPool ?? null };
  },
  async list(refresh = false): Promise<Station[]> {
    const { items } = await this.listWithPool(refresh);
    return items;
  },
  async probe(stationId: string): Promise<Station> {
    const data = await apiFetch<{ station: Station }>(
      `/v1/stations/${encodeURIComponent(stationId)}/probe`,
      { method: "POST" },
    );
    return data.station;
  },
  async allocate(stationId: string, clientId = browserId()): Promise<Station> {
    const data = await apiFetch<{ ok: boolean; station: Station }>(
      `/v1/stations/${encodeURIComponent(stationId)}/allocate`,
      {
        method: "POST",
        body: JSON.stringify({ client_id: clientId }),
      },
    );
    return data.station;
  },
  async release(stationId: string, clientId = browserId()): Promise<Station> {
    const data = await apiFetch<{ ok: boolean; station: Station }>(
      `/v1/stations/${encodeURIComponent(stationId)}/release`,
      {
        method: "POST",
        body: JSON.stringify({ client_id: clientId }),
      },
    );
    return data.station;
  },
  async markSimVerified(stationId: string, clientId = browserId()): Promise<Station> {
    const data = await apiFetch<{ ok: boolean; station: Station }>(
      `/v1/stations/${encodeURIComponent(stationId)}/sim-verified`,
      {
        method: "POST",
        body: JSON.stringify({ client_id: clientId }),
      },
    );
    return data.station;
  },
  async setOpsStatus(stationId: string, opsStatus: StationOpsStatus): Promise<{ station: Station; detail?: string | null }> {
    const data = await apiFetch<{ ok: boolean; detail?: string | null; station: Station }>(
      `/v1/stations/${encodeURIComponent(stationId)}/ops-status`,
      {
        method: "POST",
        body: JSON.stringify({ ops_status: opsStatus }),
      },
    );
    return { station: data.station, detail: data.detail };
  },
  async resetEstop(stationId: string): Promise<{ station: Station; detail: string }> {
    const data = await apiFetch<{ ok: boolean; detail: string; station: Station }>(
      `/v1/stations/${encodeURIComponent(stationId)}/reset-estop`,
      { method: "POST" },
    );
    return { station: data.station, detail: data.detail };
  },
  async restart(
    stationId: string,
    target: StationRestartTarget = "sim_all",
    clientId = browserId(),
  ): Promise<{ ok: boolean; detail: string; station: Station }> {
    return apiFetch<{ ok: boolean; detail: string; station: Station }>(
      `/v1/stations/${encodeURIComponent(stationId)}/restart`,
      {
        method: "POST",
        body: JSON.stringify({ target, client_id: clientId }),
      },
    );
  },
  async panorama(stationId: string): Promise<{ whepUrl: string | null; token?: string; mock?: boolean }> {
    return apiFetch(`/v1/stations/${encodeURIComponent(stationId)}/panorama`);
  },
};
