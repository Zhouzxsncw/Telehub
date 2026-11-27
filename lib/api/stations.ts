import type { Station } from "@/lib/contract/types";
import { apiFetch } from "./client";

export const stationsApi = {
  async list(): Promise<Station[]> {
    const data = await apiFetch<{ items: Station[] }>("/v1/stations");
    return data.items;
  },
  async panorama(stationId: string): Promise<{ whepUrl: string | null; token?: string; mock?: boolean }> {
    return apiFetch(`/v1/stations/${encodeURIComponent(stationId)}/panorama`);
  },
};
