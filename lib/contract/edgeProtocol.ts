/**
 * A↔B 接口协议 v1.5（edge-executor）扁平消息定义与二进制视频帧解包。
 * 遵循契约 docs/A_B_PROTOCOL_v1.5.md：浏览器 ↔ A 直接透传 A ↔ B JSON。
 */

export type EdgeMode = "observe" | "auto" | "teleop";
export type EdgeBackend = "sim" | "real";
export type EdgeProfile = "safe" | "full";
export type EdgeUpperBodyPose = "relaxed" | "default";
export type EdgePhase =
  | "starting"
  | "ramp_start"
  | "wait_confirm"
  | "confirm_sent"
  | "ready_gate"
  | "rl"
  | "stopped";

// ---------- 浏览器 → A → B (Control WS JSON) ----------
export type EdgeConnectMsg = {
  type: "connect";
  session_id: string;
  mode: EdgeMode;
  backend: EdgeBackend;
  host?: string;
  reset_sim?: boolean;
  record?: boolean;
  /** v1.5: 安全档位（real 强制 safe） */
  profile?: EdgeProfile;
  /** v1.5: 上肢默认防甩臂姿态 */
  upper_body_pose?: EdgeUpperBodyPose;
};

export type EdgeHeartbeatMsg = {
  type: "heartbeat";
  session_id: string;
  seq: number;
  a_ts: number; // Unix seconds (float)
};

export type EdgeTeleopMsg = {
  type: "teleop";
  session_id: string;
  /** v1.5: SONIC LocomotionModeId (0..26); safe 档白名单 0,1,2,4 */
  mode: number;
  movement: [number, number, number];
  facing: [number, number, number];
  speed: number;
  height?: number;
};

export type EdgeMotionMsg = {
  type: "motion";
  session_id: string;
  action: "play" | "cancel";
  clip_id: string;
  speed_scale?: number;
  blend_sec?: number;
};

export type EdgeResetMsg = {
  type: "reset";
  session_id: string;
};

/** v1.3: 仅 backend="sim"，enabled=false 放绳 / enabled=true 挂绳 */
export type EdgeHarnessMsg = {
  type: "harness";
  session_id: string;
  enabled: boolean;
};

/** v1.4: 上肢右肘增量遥操（10Hz，十字键 / 方向键） */
export type EdgeArmTeleopMsg = {
  type: "arm_teleop";
  session_id: string;
  side: "right" | "left" | "both";
  elbow_ud: number;
  elbow_lr: number;
  speed_scale?: number;
  reset?: boolean;
};

/** v1.4: real 人工确认进入 RL（仅 phase=wait_confirm） */
export type EdgeRampConfirmMsg = {
  type: "ramp_confirm";
  session_id: string;
};

/** v1.4: real 人工复位桥急停锁存 */
export type EdgeResetEstopMsg = {
  type: "reset_estop";
  session_id: string;
};

export type EdgeStopMsg = {
  type: "stop";
  session_id: string;
};

export type EdgeEstopMsg = {
  type: "estop";
  session_id: string;
  reason: string;
};

export type EdgeStatusReqMsg = {
  type: "status";
};

/** v2.0: 会话内热切换（SONIC 手柄遥操 ↔ VLA 自主抓取） */
export type EdgeSwitchControlMsg = {
  type: "switch_control";
  session_id: string;
  target: "teleop" | "vla";
  prompt?: string;
};

/** v2.2: 开发容器直连 (dev_live) 槽位热切换：1=Pick / 2=Place / 3=SONIC 站立 */
export type EdgeDevSlotMsg = {
  type: "dev_slot";
  session_id: string;
  slot: 1 | 2 | 3;
};

/** v2.2: 开发容器直连 (dev_live) 3pkg 组合动作：hold(B原位冻结) / carry(LB+A搬运姿) / stow(LB+RB+A张手收臂) / sim_reset(LB+RB+Start联动归位) */
export type EdgeDevActionMsg = {
  type: "dev_action";
  session_id: string;
  action: "hold" | "carry" | "stow" | "sim_reset";
};

/** v2.2: 云仿真第三人称相机视角控制（自由轨道旋转/缩放 或 场景固定机位切换；真机忽略） */
export type EdgeSimCameraMsg = {
  type: "sim_camera";
  session_id: string;
  mode: "orbit" | "fixed";
  name?: string;
  reset?: boolean;
  azimuth?: number;
  elevation?: number;
  distance?: number;
  d_azimuth?: number;
  d_elevation?: number;
  d_distance?: number;
};

export type EdgeClientMsg =
  | EdgeConnectMsg
  | EdgeHeartbeatMsg
  | EdgeTeleopMsg
  | EdgeMotionMsg
  | EdgeResetMsg
  | EdgeHarnessMsg
  | EdgeArmTeleopMsg
  | EdgeRampConfirmMsg
  | EdgeResetEstopMsg
  | EdgeSwitchControlMsg
  | EdgeDevSlotMsg
  | EdgeDevActionMsg
  | EdgeSimCameraMsg
  | { type: "reattach_standing" | "soft_pause"; session_id: string }
  | { type: "resume_standing"; session_id: string; confirm: true }
  | EdgeStopMsg
  | EdgeEstopMsg
  | EdgeStatusReqMsg;

// ---------- B → A → 浏览器 (Control WS JSON) ----------
export type EdgeHeartbeatAckMsg = {
  type: "heartbeat_ack";
  session_id: string;
  seq: number;
  a_ts: number;
  b_ts: number;
  a_b_rtt_ms?: number;
};

export type EdgeRobotStateMsg = {
  type: "state";
  session_id: string;
  ts: number;
  mode_machine: number;
  arms: {
    g1_full_body?: { q: number[]; dq: number[] }; // 29 floats
    g1_upper_body?: { q: number[]; dq: number[] }; // 17 floats
  };
  base: {
    pos: [number, number, number];
    vel: [number, number, number];
  };
  imu: {
    quat: [number, number, number, number]; // [w, x, y, z]
    omega: [number, number, number];
    ts: number;
  };
  /** v1.4: 门禁与跟踪安全指标 */
  tele?: {
    track_err: number;
    track_j: number;
    rej: number;
    age_ms: number;
  };
  /** v1.4: 当前控制阶段 */
  phase?: EdgePhase | string | null;
};

export type EdgeEventType =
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

export type EdgeEventMsg = {
  type: "event";
  session_id?: string;
  event: EdgeEventType;
  ts: number;
  data?: Record<string, unknown>;
};

export type EdgeStatusMsg = {
  type: "status";
  session: {
    session_id: string;
    mode: EdgeMode;
    backend: EdgeBackend;
    live: boolean;
    motion_active: boolean;
    phase?: EdgePhase | string | null;
  } | null;
  latched: boolean;
  bridge_host: string;
  harness_enabled?: boolean | null;
  arm_teleop_supported?: boolean;
  profile?: EdgeProfile;
  supported_modes?: number[];
  available_clips: string[];
};

export type EdgeLegacyVideoMsg = {
  type: "video";
  session_id?: string;
  ts: number;
  jpeg_b64?: string;
  data?: string;
};

export type EdgeLogMsg = {
  type: "log";
  session_id?: string | null;
  job_id?: string | null;
  stream: "stdout" | "stderr" | string;
  ts: number;
  line: string;
};

export type EdgeServerMsg =
  | EdgeHeartbeatAckMsg
  | EdgeRobotStateMsg
  | EdgeEventMsg
  | EdgeStatusMsg
  | EdgeLogMsg
  | EdgeLegacyVideoMsg;

// ---------- REST /api/lease ----------
export type LeaseResponse = {
  session_id: string;
  ws_control_url: string;
  ws_video_url: string;
  panoramic_whep_url: string | null;
};

export type LeaseStatusResponse = {
  active_lease: {
    session_id: string;
    client_id: string;
    backend: EdgeBackend;
    created_at: number;
  } | null;
  panoramic_whep_url?: string | null;
};

/**
 * 解包 /ws/video 二进制帧：
 * [0..7] IEEE 754 float64 大端序 Unix 秒级时间戳 ts
 * [8..N] 裸 JPEG 字节流
 */
export function parseBinaryVideoFrame(buffer: ArrayBuffer): { ts: number; blob: Blob } | null {
  if (buffer.byteLength <= 8) return null;
  const view = new DataView(buffer);
  const ts = view.getFloat64(0, false); // big-endian
  const jpegBytes = buffer.slice(8);
  return { ts, blob: new Blob([jpegBytes], { type: "image/jpeg" }) };
}
