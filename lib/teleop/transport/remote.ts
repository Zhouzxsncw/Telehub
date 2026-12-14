import { appendAuthTokenToWsUrl, getWsBase } from "@/lib/api/client";
import type {
  EdgeBackend,
  EdgeClientMsg,
  EdgeMode,
  EdgeProfile,
  EdgeRobotStateMsg,
  EdgeServerMsg,
  EdgeUpperBodyPose,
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
  const abs = /^wss?:\/\//i.test(rawUrl)
    ? rawUrl
    : `${getWsBase()}${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`;
  return appendAuthTokenToWsUrl(abs);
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
  private readonly profile: EdgeProfile;
  private readonly upperBodyPose: EdgeUpperBodyPose;
  private readonly listeners = new Set<(m: ServerMsg) => void>();
  private readonly linkListeners = new Set<(h: LinkHealth, rttMs?: number | null) => void>();

  private ws: WebSocket | null = null;
  private seqOut = 0;
  private hbSeq = 0;
  private closed = false;
  private hbWorker: Worker | null = null;
  private hbTimer: ReturnType<typeof setInterval> | null = null;
  private lastHbAckAt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private awaitingStandingResume = false;
  private sessionConfirmed = false;
  private lastCmdVel: [number, number, number] = [0, 0, 0];
  private estopResetWaiters: ((ok: boolean) => void)[] = [];

  constructor(
    sessionId: string,
    backend: EdgeBackend,
    opts: {
      wsControlUrl?: string;
      mode?: EdgeMode;
      resetSim?: boolean;
      record?: boolean;
      host?: string;
      profile?: EdgeProfile;
      upperBodyPose?: EdgeUpperBodyPose;
    } = {},
  ) {
    this.sessionId = sessionId;
    this.backend = backend;
    this.mode = opts.mode ?? "teleop";
    this.resetSimOnConnect = opts.resetSim ?? true;
    this.record = opts.record ?? false;
    this.host = opts.host;
    // v1.5 安全红线：真机强制锁定 safe 档
    this.profile = backend === "real" ? "safe" : (opts.profile ?? "safe");
    this.upperBodyPose = opts.upperBodyPose ?? "relaxed";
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
    if (this.awaitingStandingResume &&
        !["heartbeat", "status", "reattach_standing", "resume_standing", "soft_pause", "estop", "stop"].includes(msg.type)) {
      return false;
    }
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  connect(): Promise<HelloAckMsg["payload"]> {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new Error("Transport closed"));
        return;
      }
      this.open(false, resolve, reject);
    });
  }

  private open(
    recovering: boolean,
    resolve?: (ack: HelloAckMsg["payload"]) => void,
    reject?: (err: Error) => void,
  ): void {
    const ws = new WebSocket(this.wsUrl);
    this.ws = ws;
    let settled = false;
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (recovering) {
        ws.close();
      } else {
        reject?.(new Error(message));
        this.close();
      }
    };
    const timeout = setTimeout(() => fail("等待 B 确认会话超时"), 30000);

    ws.onopen = () => {
      this.lastHbAckAt = Date.now();
      if (recovering) {
        this.sendFlat({ type: "reattach_standing", session_id: this.sessionId });
        this.startHeartbeat();
        return;
      }
      this.emitLink("ok");

      // 1) 先发送 v1.5 connect 指令（对齐 b_client.js 顺序，再启 5 Hz 心跳）
      this.sendFlat({
        type: "connect",
        session_id: this.sessionId,
        mode: this.mode,
        backend: this.backend as EdgeBackend,
        host: this.backend === "real" ? this.host : undefined,
        reset_sim: this.backend === "sim" ? this.resetSimOnConnect : undefined,
        record: this.record,
        profile: this.profile,
        upper_body_pose: this.upperBodyPose,
      });

      // 2) 立即在 Web Worker 中以 5 Hz 发送 heartbeat，绝不等 policy_live
      this.startHeartbeat();

      // 3) 查询 B 状态（获取 available_clips / supported_modes / profile）
      this.sendFlat({ type: "status" });
    };

    const confirm = () => {
      settled = true;
      this.sessionConfirmed = true;
      clearTimeout(timeout);
      const ack: HelloAckMsg["payload"] = {
        sessionId: this.sessionId,
        backend: this.backend,
        mode: this.mode,
        model: "unitree_g1_dex3",
        availableClips: ["kit_wave_gentle", "kit_wave_high"],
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
      };
      this.emit({
        v: CONTRACT_VERSION,
        type: "hello_ack",
        session_id: this.sessionId,
        seq: 0,
        ts: Date.now(),
        payload: ack,
      });
      resolve?.(ack);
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

      if (this.ws !== ws) return;
      if (raw.type === "event" && raw.session_id === this.sessionId) {
        if (raw.event === "standing_reattached") {
          settled = true;
          clearTimeout(timeout);
          this.awaitingStandingResume = true;
          teleop.requireReArm(true);
        } else if (["disconnect_stand", "standing_recovery_pending", "standing_recovered"].includes(raw.event)) {
          this.awaitingStandingResume = true;
          teleop.requireReArm(true);
        } else if (raw.event === "resume_standing_result" && raw.data?.ok === true) {
          this.awaitingStandingResume = false;
          teleop.requireReArm(true);
        }
      }
      if (recovering && !settled && raw.type === "event" &&
          ["busy", "standing_reattach_rejected"].includes(raw.event)) {
        fail(raw.event);
        return;
      }
      if (!recovering && !settled && raw.type === "event") {
        if (raw.session_id === this.sessionId &&
            ["session_started", "connected", "need_estop_reset", "policy_live"].includes(raw.event)) {
          confirm();
        } else if (["busy", "session_exists", "bad_mode", "bad_backend", "need_host", "bad_message",
            "real_not_enabled", "session_stopped", "client_exit"].includes(raw.event)) {
          fail(`B 未能启动会话 (${raw.event} · ${raw.data?.detail ?? raw.data?.reason ?? "请检查工位状态"})`);
          return;
        }
      }
      if (raw.type === "heartbeat_ack") {
        teleop.set({ edgeRttMs: raw.a_b_rtt_ms });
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
        if (raw.event === "estop_reset_done") {
          const waiters = this.estopResetWaiters.splice(0);
          for (const w of waiters) w(true);
        }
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
          motion: Array.isArray(raw.available_clips)
            ? { ...prev.motion, availableClips: raw.available_clips }
            : prev.motion,
          policyLive: raw.session?.live ?? prev.policyLive,
          phase: raw.session?.phase ?? prev.phase,
          profile: raw.profile ?? prev.profile,
          supportedModes: Array.isArray(raw.supported_modes)
            ? raw.supported_modes
            : prev.supportedModes,
          armTeleopSupported: raw.arm_teleop_supported ?? prev.armTeleopSupported,
          harness:
            raw.harness_enabled !== undefined
              ? { ...prev.harness, enabled: raw.harness_enabled }
              : prev.harness,
        }));
      } else if (raw.type === "log") {
        teleop.pushContainerLog({
          type: "log",
          session_id: raw.session_id ?? this.sessionId,
          job_id: raw.job_id ?? undefined,
          stream: raw.stream || "stdout",
          ts: raw.ts || Date.now() / 1000,
          line: raw.line || "",
        });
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
      if (this.ws !== ws) return;
      this.stopHeartbeat();
      clearTimeout(timeout);
      if (!settled && !recovering) fail(`控制通道在 B 确认前断开 (${ev.code})`);
      if (this.closed) return;
      teleop.requireReArm(true);
      teleop.set({ edgeRttMs: undefined });
      this.emitLink("down", null);
      teleop.log(
        "warn",
        "browser",
        `控制通道已断开 (code=${ev.code}${ev.reason ? `, ${ev.reason}` : ""})`,
      );
      if (this.backend === "real") {
        this.awaitingStandingResume = true;
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          if (!this.closed && this.ws === ws) this.open(true);
        }, 1000);
      }
    };

    ws.onerror = () => {
      fail("无法连接平台 A 的控制通道");
    };
  }

  private toTeleopState(raw: EdgeRobotStateMsg): TeleopStatePayload {
    const quat = raw.imu?.quat ?? [1, 0, 0, 0];
    const rpy = quatToRpy(quat);
    const vel = raw.base?.vel ?? [0, 0, 0];
    const wz = raw.imu?.omega?.[2] ?? 0;
    const speedMag = Math.hypot(vel[0], vel[1], wz * 0.4);
    const fsm: LocoFsm = speedMag > 0.03 ? "walk" : "stand";
    return {
      lastCmdSeq: 0, // B state frames do not acknowledge a command sequence.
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
      links: {},
      robot: { battery: 0.85, tempMaxC: 48, hardwareEstop: false },
      tele: raw.tele,
      phase: raw.phase ?? null,
    };
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    const sendOne = () => {
      if (Date.now() - this.lastHbAckAt > 1000) {
        teleop.set({ edgeRttMs: undefined });
        this.emitLink("down", null);
      }
      if (this.backend === "real" && this.sessionConfirmed &&
          Date.now() - this.lastHbAckAt > 3000) {
        this.ws?.close();
        return;
      }
      this.sendFlat({
        type: "heartbeat",
        session_id: this.sessionId,
        seq: ++this.hbSeq,
        a_ts: Date.now() / 1000,
      });
    };
    sendOne();

    // 心跳放 Web Worker：防止浏览器切后台节流页面 setInterval 导致 3s 看门狗误触发
    try {
      if (typeof Worker !== "undefined" && typeof Blob !== "undefined") {
        const src = `let t=null;onmessage=e=>{const d=e.data||{};if(d.cmd==="start"){clearInterval(t);t=setInterval(()=>postMessage(1),d.ms||200);}else{clearInterval(t);t=null;}};`;
        const blob = new Blob([src], { type: "application/javascript" });
        const url = URL.createObjectURL(blob);
        const w = new Worker(url);
        URL.revokeObjectURL(url);
        w.onmessage = () => sendOne();
        w.postMessage({ cmd: "start", ms: 200 });
        this.hbWorker = w;
        return;
      }
    } catch {
      /* fallback to setInterval */
    }
    this.hbTimer = setInterval(sendOne, 200); // 5 Hz
  }

  private stopHeartbeat() {
    if (this.hbWorker) {
      try {
        this.hbWorker.postMessage({ cmd: "stop" });
      } catch {
        /* ignore */
      }
      this.hbWorker.terminate();
      this.hbWorker = null;
    }
    if (this.hbTimer) {
      clearInterval(this.hbTimer);
      this.hbTimer = null;
    }
  }

  sendCmd(c: CmdMsg["payload"]): number {
    if (this.awaitingStandingResume) {
      if (!c.deadman && !teleop.isReArmRequired()) {
        this.sendFlat({ type: "resume_standing", session_id: this.sessionId, confirm: true });
      }
      return 0;
    }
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

  rampConfirm(): void {
    this.sendFlat({ type: "ramp_confirm", session_id: this.sessionId });
  }

  switchControl(target: "teleop" | "vla", prompt = ""): void {
    this.sendFlat({
      type: "switch_control",
      session_id: this.sessionId,
      target,
      prompt: target === "vla" ? prompt : undefined,
    });
  }

  sendDevSlot(slot: 1 | 2 | 3): void {
    this.sendFlat({
      type: "dev_slot",
      session_id: this.sessionId,
      slot,
    });
  }

  sendDevAction(action: "hold" | "carry" | "stow" | "sim_reset"): void {
    this.sendFlat({
      type: "dev_action",
      session_id: this.sessionId,
      action,
    });
  }

  sendSimCamera(req: {
    mode: "orbit" | "fixed";
    name?: string;
    reset?: boolean;
    azimuth?: number;
    elevation?: number;
    distance?: number;
    d_azimuth?: number;
    d_elevation?: number;
    d_distance?: number;
  }): void {
    this.sendFlat({
      type: "sim_camera",
      session_id: this.sessionId,
      ...req,
    });
  }

  softPause(): void {
    this.sendFlat({ type: "soft_pause", session_id: this.sessionId });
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
    if (this.backend === "real") {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        // 连接已断开时允许用新 session_id 重新建连（若桥仍锁存，建连后会收到 need_estop_reset）
        return { reqId: `r-${Date.now()}`, ok: true };
      }
      const sent = this.sendFlat({ type: "reset_estop", session_id: this.sessionId });
      if (!sent) {
        return { reqId: `r-${Date.now()}`, ok: false, code: "WS_CLOSED" };
      }
      const ok = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          const idx = this.estopResetWaiters.indexOf(done);
          if (idx >= 0) this.estopResetWaiters.splice(idx, 1);
          resolve(true); // 若无需桥级复位直接放行重连
        }, 1200);
        const done = (res: boolean) => {
          clearTimeout(timer);
          resolve(res);
        };
        this.estopResetWaiters.push(done);
      });
      return { reqId: `r-${Date.now()}`, ok };
    }
    // sim 下由 estop.ts 走新 session_id 重连解锁
    return { reqId: `r-${Date.now()}`, ok: true };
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
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopHeartbeat();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.listeners.clear();
    this.linkListeners.clear();
  }
}
