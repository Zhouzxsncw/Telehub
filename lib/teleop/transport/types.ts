import type {
  Backend,
  CmdMsg,
  EstopAckMsg,
  EstopMsg,
  EstopResetAckMsg,
  FsmAckMsg,
  HelloAckMsg,
  LinkHealth,
  LocoFsm,
  ServerMsg,
} from "@/lib/contract/types";

export interface Transport {
  readonly backend: Backend;
  readonly sessionId: string;
  connect(): Promise<HelloAckMsg["payload"]>;
  sendCmd(c: CmdMsg["payload"]): number;
  requestFsm(target: LocoFsm): Promise<FsmAckMsg["payload"]>;
  requestControl(): void;
  releaseControl(): void;
  estop(source: EstopMsg["payload"]["source"]): Promise<EstopAckMsg["payload"]>;
  resetEstop(): Promise<EstopResetAckMsg["payload"]>;
  onMessage(fn: (m: ServerMsg) => void): () => void;
  onLinkChange?(fn: (health: LinkHealth, rttMs?: number | null) => void): () => void;
  close(): void;
}
