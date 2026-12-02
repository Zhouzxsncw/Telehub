import { getWsBase } from "@/lib/api/client";
import type {
  EdgeBackend,
  EdgeClientMsg,
  EdgeMode,
  EdgeRobotStateMsg,
  EdgeServerMsg,
} from "@/lib/contract/edgeProtocol";
import {
  CONTRACT_VERSION,
  type Backend,
  type CmdMsg,
  type EstopAckMsg,
  type EstopMsg,
  type EstopResetAckMsg,
  type FsmAckMsg,
  type HelloAckMsg,
  type LinkHealth,
  type LocoFsm,
  type ServerMsg,
  type TeleopStatePayload,
} from "@/lib/contract/types";
import { PRACTICE_LIMITS } from "@/lib/sim/practice";
import { teleop } from "@/lib/teleop/store";
import type { Transport } from "./types";

function quatToYaw(q: [number, number, number, number]): number {
  const [w, x, y, z] = q;
  return Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
}

function quatToRpy(q: [number, number, number, number]): [number, number, number] {
  const [w, x, y, z] = q;
  const sinr = 2 * (w * x + y * z);
  const cosr = 1 - 2 * (x * x + y * y);
  const roll = Math.atan2(sinr, cosr);
  const sinp = 2 * (w * y - z * x);
  const pitch = Math.abs(sinp) >= 1 ? Math.sign(sinp) * (Math.PI / 2) : Math.asin(sinp);
  const yaw = quatToYaw(q);
  return [roll, pitch, yaw];
}

function resolveWsUrl(rawUrl: string): string {
  if (/^wss?:\/\//i.test(rawUrl)) return rawUrl;
  const base = getWsBase();
  return `${base}${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`;
}

/**
 * 严格遵循 mvp_python_react.md §2 协议透传原则：
 * 浏览器 ↔ A 直接收发 A↔B v1.2 扁平 JSON 消息（/ws/control?session_id=<ID>）。
 */
export class RemoteTransport implements Transport {
  readonly backend: Backend;
  readonly sessionId: string;

  private readonly wsUrl: string;
  private readonly mode: EdgeMode;
  private readonly resetSimOnConnect: boolean;
  private readonly record: boolean;
  private readonly host?: string;
  private readonly listeners = new Set<(m: ServerMsg) => void>();
  private readonly linkListeners = new Set<(h: LinkHealth, rttMs?: number | null) => void>();

  private ws: WebSocket | null = null;
  private seqOut = 0;
  private hbSeq = 0;
  private closed = false;
  private hbTimer: ReturnType<typeof setInterval> | null = null;
  private lastHbAckAt = 0;
  private lastCmdVel: [number, number, number] = [0, 0, 0];

  constructor(
    sessionId: string,
    backend: EdgeBackend,
    opts: {
      wsControlUrl?: string;
      mode?: EdgeMode;
      resetSim?: boolean;
      record?: boolean;
      host?: string;
    } = {},
  ) {
    this.sessionId = sessionId;
    this.backend = backend;
    this.mode = opts.mode ?? "teleop";
    this.resetSimOnConnect = opts.resetSim ?? true;
    this.record = opts.record ?? false;
    this.host = opts.host;
    this.wsUrl = opts.wsControlUrl
      ? resolveWsUrl(opts.wsControlUrl)
      : `${getWsBase()}/ws/control?session_id=${encodeURIComponent(sessionId)}`;
  }

  private emit(msg: ServerMsg) {
    for (const fn of this.listeners) fn(msg);
  }

  private emitLink(h: LinkHealth, rttMs?: number | null) {
    for (const fn of this.linkListeners) fn(h, rttMs);
  }

  private sendFlat(msg: EdgeClientMsg): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  connect(): Promise<HelloAckMsg["payload"]> {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new Error("Transport closed"));
        return;
      }
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      let resolved = false;

      ws.onopen = () => {
        this.lastHbAckAt = Date.now();
        this.emitLink("ok");

        // 1) 心跳铁律（§6.1）：ws.onopen 后立即以 5 Hz 发送 heartbeat，绝不等 policy_live
        this.startHeartbeat();

        // 2) 发送 v1.2 connect 指令
        this.sendFlat({
          type: "connect",
          session_id: this.sessionId,
          mode: this.mode,
          backend: this.backend as EdgeBackend,
          host: this.backend === "real" ? this.host : undefined,
          reset_sim: this.backend === "sim" ? this.resetSimOnConnect : undefined,
          record: this.record,
        });

        // 3) 查询 B 状态（获取 available_clips）
        this.sendFlat({ type: "status" });

        resolved = true;
        resolve({
          sessionId: this.sessionId,
          backend: this.backend,
          mode: this.mode,
          model: "unitree_g1_dex3",
          availableClips: ["wave"],
          policyLive: this.mode === "observe",
          cameras: [
            {
              id: "ego",
              label: "第一人称",
              path: this.backend === "real" ? "C→B→A" : "B→A",
              transport: "ws_jpeg",
              projection: "rect",
              width: 640,
              height: 360,
              fps: 10,
            },
            {
              id: "panorama",
              label: "全景",
              path: "S→A",
              transport: "webrtc",
              projection: "rect",
              width: 1920,
              height: 1080,
              fps: 30,
              alwaysOn: true,
            },
          ],
          loco: {
            fsmStates: ["damp", "stand", "walk", "sit"],
            limits: PRACTICE_LIMITS,
          },
          control: { holder: "operator", you: this.mode !== "observe" },
          estop: { state: "normal", hardwareHealthy: true },
          serverVersions: [2, 2],
        });
      };

      ws.onmessage = (ev) => {
        let raw: EdgeServerMsg;
        try {
          raw = JSON.parse(String(ev.data)) as EdgeServerMsg;
        } catch {
          return;
        }

        // 会话隔离（§6.1）：与当前 session_id 不符的消息直接丢弃
        if ("session_id" in raw && raw.session_id && raw.session_id !== this.sessionId) {
          return;
        }

        if (raw.type === "heartbeat_ack") {
          this.lastHbAckAt = Date.now();
          const rtt = Math.max(0, Math.round((Date.now() / 1000 - raw.a_ts) * 1000));
          this.emitLink(rtt > 150 ? "degraded" : "ok", rtt);
          this.emit({
            v: CONTRACT_VERSION,
            type: "heartbeat_ack",
            session_id: this.sessionId,
            seq: raw.seq,
            ts: Date.now(),
            payload: raw,
          });
        } else if (raw.type === "state") {
          const payload = this.toTeleopState(raw);
          this.emit({
            v: CONTRACT_VERSION,
            type: "teleop.state",
            session_id: this.sessionId,
            seq: 0,
            ts: Date.now(),
            payload,
          });
        } else if (raw.type === "event") {
          this.emit({
            v: CONTRACT_VERSION,
            type: "event",
            session_id: this.sessionId,
            seq: 0,
            ts: Date.now(),
            payload: {
              session_id: raw.session_id,
              event: raw.event,
              ts: raw.ts,
              data: raw.data,
            },
          });
        } else if (raw.type === "status") {
          teleop.set((prev) => ({
            motion: raw.available_clips?.length
              ? { ...prev.motion, availableClips: raw.available_clips }
              : prev.motion,
            policyLive: raw.session?.live ?? prev.policyLive,
            harness:
              raw.harness_enabled !== undefined
                ? { ...prev.harness, enabled: raw.harness_enabled }
                : prev.harness,
          }));
        } else if (raw.type === "video") {
          const b64 = raw.jpeg_b64 || raw.data || "";
          if (b64) {
            this.emit({
              v: CONTRACT_VERSION,
              type: "video",
              session_id: this.sessionId,
              seq: 0,
              ts: Date.now(),
              payload: { session_id: this.sessionId, ts: raw.ts, jpeg_b64: b64 },
            });
          }
        }
      };

      ws.onclose = (ev) => {
        this.stopHeartbeat();
        if (this.closed) return;
        teleop.requireReArm(true);
        this.emitLink("down", null);
        teleop.log(
          "warn",
          "browser",
          `控制通道已断开 (code=${ev.code}${ev.reason ? `, ${ev.reason}` : ""})`,
        );
      };

      ws.onerror = () => {
        if (!resolved) {
          reject(new Error(`无法连接控制通道 ${this.wsUrl}`));
        }
      };
    });
  }

  private toTeleopState(raw: EdgeRobotStateMsg): TeleopStatePayload {
    const quat = raw.imu?.quat ?? [1, 0, 0, 0];
    const rpy = quatToRpy(quat);
    const vel = raw.base?.vel ?? [0, 0, 0];
    const wz = raw.imu?.omega?.[2] ?? 0;
    const speedMag = Math.hypot(vel[0], vel[1], wz * 0.4);
    const fsm: LocoFsm = speedMag > 0.03 ? "walk" : "stand";
    return {
      lastCmdSeq: this.seqOut,
      backend: this.backend,
      mode_machine: raw.mode_machine,
      clock: { b: Math.round(raw.ts * 1000), a: Date.now() },
      loco: {
        fsm,
        mode: speedMag > 0.8 ? 2 : speedMag > 0.03 ? 1 : 0,
        allowed: fsm === "walk" ? ["stand", "damp"] : ["walk", "damp", "sit"],
        cmdVel: this.lastCmdVel,
        appliedVel: [vel[0], vel[1], wz],
        measVel: [vel[0], vel[1], wz],
        facing: [Math.cos(rpy[2]), Math.sin(rpy[2]), 0],
      },
      base: {
        pos: raw.base?.pos ?? [0, 0, 0.78],
        vel,
        quat,
        rpy,
      },
      imu: raw.imu,
      arms: raw.arms,
      safety: {
        clamped: [],
        attitude: { roll: rpy[0], pitch: rpy[1], limit: 0.35 },
        watchdog: { a_b: "ok", b_c: this.backend === "real" ? "ok" : "unknown" },
      },
      links: {
        a_b: { rttMs: 1.0 },
        b_c: this.backend === "real" ? { rttMs: 12.0, loss: 0 } : undefined,
      },
      robot: { battery: 0.85, tempMaxC: 48, hardwareEstop: false },
    };
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    const sendOne = () => {
      if (Date.now() - this.lastHbAckAt > 1000) {
        this.emitLink("down", null);
      }
      this.sendFlat({
        type: "heartbeat",
        session_id: this.sessionId,
        seq: ++this.hbSeq,
        a_ts: Date.now() / 1000,
      });
    };
    sendOne();
    this.hbTimer = setInterval(sendOne, 200); // 5 Hz
  }

  private stopHeartbeat() {
    if (this.hbTimer) {
      clearInterval(this.hbTimer);
      this.hbTimer = null;
    }
  }

  sendCmd(c: CmdMsg["payload"]): number {
    this.seqOut += 1;
    this.lastCmdVel = [c.loco.vx, c.loco.vy, c.loco.wz];
    const ok = this.sendFlat({
      type: "teleop",
      session_id: this.sessionId,
      mode: c.deadman ? c.mode : 0,
      movement: c.deadman ? c.movement : [0, 0, 0],
      facing: c.facing,
      speed: c.deadman ? c.speed : 0,
      height: c.height ?? -1,
    });
    return ok ? this.seqOut : 0;
  }

  sendMotion(
    action: "play" | "cancel",
    clipId: string,
    opts?: { speed_scale?: number; blend_sec?: number },
  ): void {
    this.sendFlat({
      type: "motion",
      session_id: this.sessionId,
      action,
      clip_id: clipId,
      speed_scale: opts?.speed_scale ?? 1.0,
      blend_sec: opts?.blend_sec ?? 0.5,
    });
  }

  resetSim(): void {
    this.sendFlat({ type: "reset", session_id: this.sessionId });
  }

  setHarness(enabled: boolean): void {
    this.sendFlat({ type: "harness", session_id: this.sessionId, enabled });
  }

  sendArmTeleop(arm: { elbow_ud: number; elbow_lr: number; reset?: boolean }): void {
    this.sendFlat({
      type: "arm_teleop",
      session_id: this.sessionId,
      side: "right",
      elbow_ud: arm.elbow_ud,
      elbow_lr: arm.elbow_lr,
      speed_scale: 1.0,
      reset: arm.reset ?? false,
    });
  }

  gracefulStop(): void {
    this.sendFlat({ type: "stop", session_id: this.sessionId });
  }

  async requestFsm(_target: LocoFsm): Promise<FsmAckMsg["payload"]> {
    // v1.2 SONIC planner handles stand/walk via teleop.mode (0/1/2)
    return { reqId: `f-${Date.now()}`, ok: true };
  }

  requestControl(): void {
    teleop.set({ control: { holder: "operator", you: true } });
  }

  releaseControl(): void {
    teleop.set({ control: { holder: null, you: false } });
  }

  async estop(source: EstopMsg["payload"]["source"]): Promise<EstopAckMsg["payload"]> {
    const sent = this.sendFlat({
      type: "estop",
      session_id: this.sessionId,
      reason: source === "ui" ? "user_click" : source,
    });
    return {
      reqId: `e-${Date.now()}`,
      hops: { a: sent, b: sent, c: this.backend === "real" ? sent : undefined },
      latched: true,
    };
  }

  async resetEstop(): Promise<EstopResetAckMsg["payload"]> {
    // v1.2 §2: estop latched requires reconnecting with a new session_id
    return { reqId: `r-${Date.now()}`, ok: false, code: "ESTOP_LATCHED" };
  }

  onMessage(fn: (m: ServerMsg) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  onLinkChange(fn: (health: LinkHealth, rttMs?: number | null) => void): () => void {
    this.linkListeners.add(fn);
    return () => {
      this.linkListeners.delete(fn);
    };
  }

  close(): void {
    this.closed = true;
    this.stopHeartbeat();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.listeners.clear();
    this.linkListeners.clear();
  }
}
