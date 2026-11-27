export const CONTRACT_VERSION = 2;

export type Backend = "wasm" | "sim" | "real";
export type Role = "admin" | "operator" | "viewer";
export type SessionState =
  | "requested" | "queued" | "allocating" | "preflight" | "ready"
  | "active" | "estopped" | "ending" | "ended" | "failed";
export type LocoFsm = "zero_torque" | "damp" | "stand" | "walk" | "sit";
export type EstopState = "normal" | "sending" | "latched" | "resetting" | "hardware_tripped";
export type LinkHealth = "ok" | "degraded" | "down" | "unknown";

export type Envelope<T extends string, P> = { v: number; type: T; seq: number; ts: number; payload: P };
export type HelloMsg = Envelope<"hello", { client: string; cmdHz: number; resumeSeq?: number }>;
export type CmdMsg = Envelope<"teleop.cmd", { deadman: boolean; loco: { vx: number; vy: number; wz: number }; speedLevel: 0 | 1 | 2 }>;
export type FsmReqMsg = Envelope<"loco.fsm", { target: LocoFsm; reqId: string }>;
export type ControlReqMsg = Envelope<"control.request" | "control.release", Record<string, never>>;
export type EstopMsg = Envelope<"estop", { source: "ui" | "keyboard" | "gamepad" | "auto"; reqId: string }>;
export type EstopResetMsg = Envelope<"estop_reset", { reqId: string; confirm: true }>;
export type PingMsg = Envelope<"ping", { t0: number }>;
export type ClientMsg = HelloMsg | CmdMsg | FsmReqMsg | ControlReqMsg | EstopMsg | EstopResetMsg | PingMsg;

export type CameraSpec = {
  id: "ego" | "panorama" | string; label: string; path: string;
  transport: "webrtc" | "local_render"; projection: "rect" | "equirect" | "fisheye";
  width: number; height: number; fps: number; alwaysOn?: boolean;
};
export type LocoLimits = { vx: number; vy: number; wz: number; ax: number; awz: number };
export type HelloAckMsg = Envelope<"hello_ack", {
  sessionId: string; backend: Backend; stationId?: string; model: string;
  assetRef?: { id: string; sha256: string; entry: string }; qposLayout?: string[];
  cameras: CameraSpec[]; loco: { fsmStates: LocoFsm[]; limits: LocoLimits };
  control: { holder: string | null; you: boolean };
  estop: { state: EstopState; hardwareHealthy: boolean }; serverVersions: [number, number];
}>;
export type TeleopStatePayload = {
  lastCmdSeq: number; backend: Backend; clock: { robot?: number; b?: number; a: number };
  loco: { fsm: LocoFsm; allowed: LocoFsm[]; cmdVel: [number, number, number]; appliedVel: [number, number, number]; measVel: [number, number, number] };
  base: { pos: [number, number, number]; quat: [number, number, number, number]; rpy: [number, number, number] };
  qpos?: number[]; safety: { clamped: ("vx" | "vy" | "wz")[]; attitude: { roll: number; pitch: number; limit: number }; watchdog: { a_b: LinkHealth; b_c: LinkHealth } };
  links: { a_b?: { rttMs: number }; b_c?: { rttMs: number; loss: number } };
  robot?: { battery: number; tempMaxC: number; hardwareEstop: boolean };
};
export type StateMsg = Envelope<"teleop.state", TeleopStatePayload>;
export type FsmAckMsg = Envelope<"loco.fsm_ack", { reqId: string; ok: boolean; code?: string; message?: string }>;
export type ControlMsg = Envelope<"control.granted" | "control.revoked", { holder: string | null; reason?: string }>;
export type EstopAckMsg = Envelope<"estop_ack", { reqId: string; hops: { a: boolean; b: boolean; c?: boolean }; latched: boolean }>;
export type EstopResetAckMsg = Envelope<"estop_reset_ack", { reqId: string; ok: boolean; code?: string }>;
export type SafetyMsg = Envelope<"safety.intercept", { rule: "attitude" | "speed" | "joint_limit"; hop: "B" | "C"; detail: string; action: string }>;
export type SessionMsg = Envelope<"session.state", { state: SessionState; reason?: string; since: number; queuePosition?: number }>;
export type SysEventMsg = Envelope<"sys.event", { level: "info" | "warn" | "error"; source: "A" | "B" | "C"; msg: string }>;
export type PongMsg = Envelope<"pong", { t0: number; tA: number }>;
export type ErrorMsg = Envelope<"error", { code: string; message: string; details?: unknown }>;
export type ServerMsg = HelloAckMsg | StateMsg | FsmAckMsg | ControlMsg | EstopAckMsg | EstopResetAckMsg | SafetyMsg | SessionMsg | SysEventMsg | PongMsg | ErrorMsg;

export type Station = { id: string; robotModel: string; scene: string; location: string; status: "idle" | "busy" | "offline" | "maintenance"; holder: string | null; queue: number; etaS?: number; panorama: CameraSpec; robot: { online: boolean; battery?: number; fsm?: LocoFsm } };
export type Session = { id: string; backend: Backend; stationId?: string; sceneId?: string; robotId?: string; state: SessionState; reason?: string; createdAt: number; readyAt?: number };
export type CreateSessionReq = { backend: "real"; stationId: string } | { backend: "sim"; sceneId: string; robotId: string };
