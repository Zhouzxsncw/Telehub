import type { CmdMsg, EdgeEventName, FsmAckMsg, LocoFsm, LocoLimits, TeleopStatePayload } from "@/lib/contract/types";
import type { SimAssetFiles, SimStats } from "./engine";

export type GeomDescriptor = {
  gid: number;
  type: number;
  size: [number, number, number];
  rgba: [number, number, number, number];
  dataid: number;
};

export type MeshDescriptor = {
  meshId: number;
  verts: Float32Array;
  indices: Uint32Array;
};

export type SceneDescriptor = {
  ngeom: number;
  geoms: GeomDescriptor[];
  meshes: MeshDescriptor[];
  center: [number, number, number];
  radius: number;
  hasRoot: boolean;
  hasHead: boolean;
};

export type WorkerFrame = {
  xpos: Float32Array;
  xquat: Float32Array;
  rootPos: Float32Array | null;
  rootMat: Float32Array | null;
  headPos: Float32Array | null;
  headMat: Float32Array | null;
  simTime: number;
};

export type WorkerInMsg =
  | { type: "init"; mjbUrl?: string; asset?: SimAssetFiles; limits?: LocoLimits; staticPreview?: boolean }
  | { type: "cmd"; payload: CmdMsg["payload"] }
  | { type: "motion"; action: "play" | "cancel"; clipId: string; blendSec?: number }
  | { type: "fsm"; reqId: string; target: LocoFsm }
  | { type: "reset" }
  | { type: "estop"; latched: boolean }
  | { type: "latency"; ms: number }
  | { type: "dispose" };

export type WorkerOutMsg =
  | { type: "progress"; phase: "downloading" | "compiling" | "ready"; loaded?: number; total?: number }
  | { type: "ready"; stats: SimStats; sceneDesc: SceneDescriptor; initFrame: WorkerFrame }
  | { type: "frame"; frame: WorkerFrame }
  | { type: "state"; payload: TeleopStatePayload }
  | { type: "fsmAck"; payload: FsmAckMsg["payload"] }
  | { type: "event"; event: EdgeEventName; data?: Record<string, unknown> }
  | { type: "error"; message: string };
