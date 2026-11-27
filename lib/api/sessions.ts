import type { CreateSessionReq, Session, SessionMsg } from "@/lib/contract/types";
import { apiFetch, getHttpBase } from "./client";

export const sessionsApi = {
  create(req: CreateSessionReq): Promise<Session> {
    return apiFetch<Session>("/v1/sessions", {
      method: "POST",
      body: JSON.stringify(req),
    });
  },
  get(id: string): Promise<Session> {
    return apiFetch<Session>(`/v1/sessions/${encodeURIComponent(id)}`);
  },
  end(id: string): Promise<{ ok: boolean }> {
    return apiFetch<{ ok: boolean }>(`/v1/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
  estop(id: string): Promise<{ hops?: { a: boolean; b: boolean; c?: boolean }; latched?: boolean }> {
    return apiFetch(`/v1/sessions/${encodeURIComponent(id)}/estop`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  },
  media(id: string): Promise<{
    sessionId: string;
    cameras: { id: string; whepUrl: string | null; token?: string; mock?: boolean }[];
  }> {
    return apiFetch(`/v1/sessions/${encodeURIComponent(id)}/media`);
  },
  events(id: string, onMsg: (msg: SessionMsg) => void, onError?: () => void): () => void {
    const url = `${getHttpBase()}/v1/sessions/${encodeURIComponent(id)}/events`;
    const es = new EventSource(url);
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data) as SessionMsg;
        if (parsed.type === "session.state") onMsg(parsed);
      } catch {
        /* ignore */
      }
    };
    es.onerror = () => {
      onError?.();
    };
    return () => {
      es.close();
    };
  },
};
