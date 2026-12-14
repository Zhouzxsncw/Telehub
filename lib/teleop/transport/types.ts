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
  sendMotion(
    action: "play" | "cancel",
    clipId: string,
    opts?: { speed_scale?: number; blend_sec?: number },
  ): void;
  resetSim?(): void;
  setHarness?(enabled: boolean): void;
  sendArmTeleop?(arm: { elbow_ud: number; elbow_lr: number; reset?: boolean }): void;
  switchControl?(target: "teleop" | "vla", prompt?: string): void;
  sendDevSlot?(slot: 1 | 2 | 3): void;
  sendDevAction?(action: "hold" | "carry" | "stow" | "sim_reset"): void;
  sendSimCamera?(req: {
    mode: "orbit" | "fixed";
    name?: string;
    reset?: boolean;
    azimuth?: number;
    elevation?: number;
    distance?: number;
    d_azimuth?: number;
    d_elevation?: number;
    d_distance?: number;
  }): void;
  rampConfirm?(): void;
  gracefulStop?(): void;
  requestFsm(target: LocoFsm): Promise<FsmAckMsg["payload"]>;
  requestControl(): void;
  releaseControl(): void;
  estop(source: EstopMsg["payload"]["source"]): Promise<EstopAckMsg["payload"]>;
  resetEstop(): Promise<EstopResetAckMsg["payload"]>;
  onMessage(fn: (m: ServerMsg) => void): () => void;
  onLinkChange?(fn: (health: LinkHealth, rttMs?: number | null) => void): () => void;
  close(): void;
}
