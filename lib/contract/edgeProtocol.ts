/**
 * A↔B 接口协议 v1.2（edge-executor）扁平消息定义与二进制视频帧解包。
 * 遵循 mvp_python_react.md §2 协议透传原则：浏览器 ↔ A 直接复用 A ↔ B v1.2 格式。
 */

export type EdgeMode = "observe" | "auto" | "teleop";
export type EdgeBackend = "sim" | "real";

// ---------- 浏览器 → A → B (Control WS JSON) ----------
export type EdgeConnectMsg = {
  type: "connect";
  session_id: string;
  mode: EdgeMode;
  backend: EdgeBackend;
  host?: string;
  reset_sim?: boolean;
  record?: boolean;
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
  mode: 0 | 1 | 2;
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

export type EdgeClientMsg =
  | EdgeConnectMsg
  | EdgeHeartbeatMsg
  | EdgeTeleopMsg
  | EdgeMotionMsg
  | EdgeResetMsg
  | EdgeHarnessMsg
  | EdgeArmTeleopMsg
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
};

export type EdgeEventType =
  | "connected"
  | "session_started"
  | "policy_live"
  | "sim_reset_done"
  | "harness_state"
  | "harness_sim_only"
  | "harness_failed"
  | "motion_started"
  | "motion_done"
  | "motion_rejected"
  | "safety_trip"
  | "session_stopped"
  | "client_exit"
  | "busy"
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
  } | null;
  latched: boolean;
  bridge_host: string;
  harness_enabled?: boolean | null;
  available_clips: string[];
};

export type EdgeLegacyVideoMsg = {
  type: "video";
  session_id?: string;
  ts: number;
  jpeg_b64?: string;
  data?: string;
};

export type EdgeServerMsg =
  | EdgeHeartbeatAckMsg
  | EdgeRobotStateMsg
  | EdgeEventMsg
  | EdgeStatusMsg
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
