export const CONTRACT_VERSION = 2;

export type Backend = "wasm" | "sim" | "real";
export type SessionMode = "observe" | "auto" | "teleop";
export type Role = "admin" | "developer" | "operator" | "viewer";
export type StationOpsStatus = "READY" | "IN_USE" | "PENDING_RESET" | "CHARGING" | "OFFLINE";

export type SessionState =
  | "requested"
  | "queued"
  | "allocating"
  | "starting" // session_started: TRT / 策略预热中，心跳已保活
  | "preflight"
  | "ready" // policy_live: 策略就绪，teleop 与 motion 有效
  | "active"
  | "estopped"
  | "ending"
  | "ended"
  | "failed";

export type LocoMode = number; // v1.5: SONIC LocomotionModeId (0..26); safe 档白名单 0,1,2,4
export type TeleopProfile = "safe" | "full";
export type UpperBodyPose = "relaxed" | "default";
export type LocoFsm = "zero_torque" | "damp" | "stand" | "walk" | "sit";
export type EstopState = "normal" | "sending" | "latched" | "resetting" | "hardware_tripped";
export type LinkHealth = "ok" | "degraded" | "down" | "unknown";

export type MotionStatus = "idle" | "playing" | "completed" | "canceled" | "rejected";
export type MotionRejectReason = "not_standing" | "busy" | "clip_not_found" | "not_live";

export type Envelope<T extends string, P> = {
  v: number;
  type: T;
  seq: number;
  ts: number;
  session_id?: string;
  payload: P;
};

// ---------- 浏览器 → A（经 A 转发至 B edge-executor v1.2） ----------
export type HelloMsg = Envelope<
  "hello",
  {
    client: string;
    cmdHz: number;
    mode?: SessionMode;
    reset_sim?: boolean;
    record?: boolean;
    resumeSeq?: number;
  }
>;

export type HeartbeatMsg = Envelope<
  "heartbeat",
  {
    session_id: string;
    seq: number;
    a_ts: number; // Unix seconds (float)
  }
>;

/** SONIC planner 下肢行走指令 (10Hz) */
export type SonicTeleopPayload = {
  deadman: boolean;
  mode: LocoMode;
  movement: [number, number, number]; // 移动方向单位向量 [x前, y左, z上]
  facing: [number, number, number]; // 朝向单位向量 [cos(yaw), sin(yaw), 0]
  speed: number; // m/s (MVP <= 0.8)
  height?: number; // m (-1 = 默认)
  speedLevel: 0 | 1 | 2;
  // 兼容旧字段（便于仪表盘显示分轴速度）
  loco: { vx: number; vy: number; wz: number };
  // 仅本地 WASM 练手生效：右手肘关节上下/左右控制（-1..1）
  arm?: { upDown: number; leftRight: number };
};
export type CmdMsg = Envelope<"teleop.cmd", SonicTeleopPayload>;

/** 上肢数采轨迹回放（如按 B 挥手） */
export type MotionReqMsg = Envelope<
  "motion",
  {
    session_id: string;
    action: "play" | "cancel";
    clip_id: string;
    speed_scale?: number; // default 1.0
    blend_sec?: number; // default 0.5
    reqId: string;
  }
>;

/** 仅 backend=sim：复位 MuJoCo 仿真机器人位姿 */
export type SimResetMsg = Envelope<"reset", { session_id: string; reqId: string }>;

/** 正常结束：平滑减速回零站稳，取消 motion，不置 latched */
export type StopMsg = Envelope<"stop", { session_id: string; reqId: string }>;

export type FsmReqMsg = Envelope<"loco.fsm", { target: LocoFsm; reqId: string }>;
export type ControlReqMsg = Envelope<"control.request" | "control.release", Record<string, never>>;
export type EstopMsg = Envelope<
  "estop",
  { source: "ui" | "keyboard" | "gamepad" | "auto"; reason?: string; reqId: string }
>;
export type EstopResetMsg = Envelope<"estop_reset", { reqId: string; confirm: true }>;
export type PingMsg = Envelope<"ping", { t0: number }>;

export type ClientMsg =
  | HelloMsg
  | HeartbeatMsg
  | CmdMsg
  | MotionReqMsg
  | SimResetMsg
  | StopMsg
  | FsmReqMsg
  | ControlReqMsg
  | EstopMsg
  | EstopResetMsg
  | PingMsg;

// ---------- A → 浏览器 ----------
export type CameraSpec = {
  id: "ego" | "panorama" | string;
  label: string;
  path: string; // "C→B→A" | "S→A" | "B→A"
  transport: "webrtc" | "ws_jpeg" | "local_render";
  projection: "rect" | "equirect" | "fisheye";
  width: number;
  height: number;
  fps: number;
  alwaysOn?: boolean;
  whepUrl?: string | null;
};

export type LocoLimits = { vx: number; vy: number; wz: number; ax: number; awz: number; maxSpeed?: number };

export type HelloAckMsg = Envelope<
  "hello_ack",
  {
    sessionId: string;
    backend: Backend;
    mode?: SessionMode;
    stationId?: string;
    model: string;
    assetRef?: { id: string; sha256: string; entry: string };
    qposLayout?: string[];
    cameras: CameraSpec[];
    loco: { fsmStates: LocoFsm[]; limits: LocoLimits };
    availableClips?: string[];
    policyLive?: boolean;
    control: { holder: string | null; you: boolean };
    estop: { state: EstopState; hardwareHealthy: boolean };
    serverVersions: [number, number];
  }
>;

export type HeartbeatAckMsg = Envelope<
  "heartbeat_ack",
  {
    session_id: string;
    seq: number;
    a_ts: number;
    b_ts: number;
  }
>;

export type ArmsState = {
  g1_full_body?: { q: number[]; dq: number[] }; // 29 floats (Unitree G1 SDK order)
  g1_upper_body?: { q: number[]; dq: number[] }; // 17 floats
};

export type ImuState = {
  quat: [number, number, number, number]; // [w, x, y, z]
  omega: [number, number, number];
  ts: number;
};

export type TeleopStatePayload = {
  lastCmdSeq: number;
  backend: Backend;
  mode_machine?: number;
  policy_live?: boolean;
  motion_active?: boolean;
  clock: { robot?: number; b?: number; a: number };
  loco: {
    fsm: LocoFsm;
    mode?: LocoMode;
    allowed: LocoFsm[];
    cmdVel: [number, number, number];
    appliedVel: [number, number, number];
    measVel: [number, number, number];
    facing?: [number, number, number];
  };
  base: {
    pos: [number, number, number];
    vel?: [number, number, number];
    quat: [number, number, number, number]; // [w, x, y, z]
    rpy: [number, number, number];
  };
  imu?: ImuState;
  arms?: ArmsState;
  qpos?: number[];
  safety: {
    clamped: ("vx" | "vy" | "wz" | "speed")[];
    attitude: { roll: number; pitch: number; limit: number; gravity_z?: number };
    watchdog: { a_b: LinkHealth; b_c: LinkHealth };
  };
  links: { a_b?: { rttMs: number }; b_c?: { rttMs: number; loss: number } };
  robot?: { battery: number; tempMaxC: number; hardwareEstop: boolean };
  /** v1.4: 门禁与跟踪安全指标 */
  tele?: { track_err: number; track_j: number; rej: number; age_ms: number };
  /** v1.4: 控制阶段 */
  phase?: string | null;
};

export type StateMsg = Envelope<"teleop.state", TeleopStatePayload>;

/** v1.5 B→A 统一事件（经 A 转发） */
export type EdgeEventName =
  | "control_link_lost"
  | "standing_reattached"
  | "standing_reattach_rejected"
  | "disconnect_stand"
  | "disconnect_stand_rearmed"
  | "disconnect_stand_input_blocked"
  | "standing_recovery_pending"
  | "standing_recovered"
  | "resume_standing_result"
  | "soft_pause_result"
  | "connected"
  | "session_started"
  | "policy_live"
  | "sim_reset_done"
  | "sim_stack_stopped"
  | "harness_state"
  | "harness_sim_only"
  | "harness_failed"
  | "motion_started"
  | "motion_done"
  | "motion_rejected"
  | "arm_teleop_started"
  | "arm_teleop_rejected"
  | "arm_teleop_sim_only"
  | "teleop_mode_rejected"
  | "ramp_start"
  | "wait_confirm"
  | "ramp_confirmed"
  | "ramp_confirm_rejected"
  | "ready_gate"
  | "need_estop_reset"
  | "estop_reset_done"
  | "real_not_enabled"
  | "bridge_unreachable"
  | "control_switched"
  | "control_switch_rejected"
  | "dev_slot_ack"
  | "dev_slot_rejected"
  | "dev_action_ack"
  | "dev_scene_notice"
  | "vla_timeout"
  | "vla_exit"
  | "safety_trip"
  | "session_stopped"
  | "client_exit"
  | "busy"
  | "video_busy"
  | "session_exists"
  | "bad_mode"
  | "bad_backend"
  | "need_host"
  | "bad_message";

export type EdgeEventMsg = Envelope<
  "event",
  {
    session_id?: string;
    event: EdgeEventName;
    ts: number;
    data?: Record<string, unknown>;
  }
>;

/** 临时降级兼容：主控通道内的 Base64 JPEG 帧 */
export type VideoJsonMsg = Envelope<
  "video",
  {
    session_id?: string;
    ts: number;
    jpeg_b64: string;
    width?: number;
    height?: number;
  }
>;

export type FsmAckMsg = Envelope<"loco.fsm_ack", { reqId: string; ok: boolean; code?: string; message?: string }>;
export type ControlMsg = Envelope<"control.granted" | "control.revoked", { holder: string | null; reason?: string }>;
export type EstopAckMsg = Envelope<"estop_ack", { reqId: string; hops: { a: boolean; b: boolean; c?: boolean }; latched: boolean }>;
export type EstopResetAckMsg = Envelope<"estop_reset_ack", { reqId: string; ok: boolean; code?: string }>;
export type SafetyMsg = Envelope<"safety.intercept", { rule: "attitude" | "speed" | "joint_limit"; hop: "B" | "C"; detail: string; action: string }>;
export type SessionMsg = Envelope<"session.state", { state: SessionState; reason?: string; since: number; queuePosition?: number }>;
export type SysEventMsg = Envelope<"sys.event", { level: "info" | "warn" | "error"; source: "A" | "B" | "C"; msg: string }>;
export type PongMsg = Envelope<"pong", { t0: number; tA: number }>;
export type ErrorMsg = Envelope<"error", { code: string; message: string; details?: unknown }>;

export type ServerMsg =
  | HelloAckMsg
  | HeartbeatAckMsg
  | StateMsg
  | EdgeEventMsg
  | VideoJsonMsg
  | FsmAckMsg
  | ControlMsg
  | EstopAckMsg
  | EstopResetAckMsg
  | SafetyMsg
  | SessionMsg
  | SysEventMsg
  | PongMsg
  | ErrorMsg;

// ---------- 管理面资源 ----------
export type StationReadiness = {
  bOnline: boolean;
  simStackReady: boolean;
  ready: boolean;
  latched: boolean;
  bridgeHost?: string | null;
  harnessEnabled?: boolean | null;
  armTeleopSupported?: boolean;
  availableClips?: string[];
  activeBackend?: Backend | string | null;
  checkedAt?: number;
  error?: string | null;
};

export type StationAllocation = {
  holder: string | null;
  allocatedAt: number | null;
  lastActivityAt?: number | null;
  idleTimeoutSec?: number;
  simVerified: boolean;
  simVerifiedAt: number | null;
};

export type SimSessionInfo = {
  session_id: string;
  user_id: number;
  username: string;
  robot_model: string;
  edge_b_host: string;
  tier: "light" | "heavy";
  status: string;
  policy_artifact_id?: number | null;
  scene_artifact_id?: number | null;
  created_at: number;
};

export type SimPoolSummary = {
  edge_b_host: string;
  light_active: number;
  light_max: number;
  heavy_active: number;
  heavy_max: number;
  sessions: SimSessionInfo[];
};

export type Station = {
  id: string;
  name?: string;
  robotModel: string;
  scene: string;
  location: string;
  status: "idle" | "busy" | "offline" | "maintenance";
  opsStatus?: StationOpsStatus;
  holder: string | null;
  queue: number;
  etaS?: number;
  host?: string; // Orin IP (real)
  edgeBHost?: string;
  panorama: CameraSpec;
  robot: { online: boolean; battery?: number; fsm?: LocoFsm | string | null };
  readiness?: StationReadiness;
  allocation?: StationAllocation;
};

export type Session = {
  id: string;
  backend: Backend;
  mode?: SessionMode;
  stationId?: string;
  sceneId?: string;
  robotId?: string;
  reset_sim?: boolean;
  state: SessionState;
  reason?: string;
  createdAt: number;
  readyAt?: number;
};

export type CreateSessionReq =
  | { backend: "real"; stationId: string; mode?: SessionMode; record?: boolean }
  | { backend: "sim"; sceneId: string; robotId: string; mode?: SessionMode; reset_sim?: boolean; record?: boolean };
