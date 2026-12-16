import { useSyncExternalStore } from "react";
import type {
  EstopAckMsg,
  EstopState,
  HelloAckMsg,
  LinkHealth,
  MotionStatus,
  SafetyMsg,
  ServerMsg,
  SessionState,
  TeleopProfile,
  TeleopStatePayload,
} from "@/lib/contract/types";
import type { ValidationLogLine } from "@/lib/api/artifacts";
import type { IntentReader, TeleopIntent } from "@/lib/input/intent";
import type { Transport } from "./transport/types";

export type MediaChannelState = {
  status: "idle" | "connecting" | "live" | "error";
  latencyMs: number | null;
  error?: string;
};

export type TeleopEventItem = {
  id: number;
  t: number;
  level: "info" | "warn" | "error";
  source: "browser" | "A" | "B" | "C";
  text: string;
};

export type MotionState = {
  active: boolean;
  clipId: string | null;
  durationSec: number | null;
  startedAt: number | null;
  lastStatus: MotionStatus;
  lastReason?: string;
  availableClips: string[];
};

export type VlaSessionState = {
  attached: boolean;
  policyId: number | null;
  policyName: string | null;
  ready: boolean;
  active: boolean; // true=VLA 自主接管中, false=SONIC 手柄遥操
  prompt: string;
  lastError?: string;
};

export type TeleopStore = {
  route: "practice" | "sim" | "real" | null;
  session: {
    id: string | null;
    stationId?: string;
    state: SessionState | "idle";
    reason?: string;
    since: number;
    queuePosition?: number;
  };
  policyLive: boolean;
  /** v2.0: 会话内 VLA 热切换状态与实时容器日志 */
  vla: VlaSessionState;
  containerLogs: ValidationLogLine[];
  /** v1.4/v1.5: 当前控制阶段（starting/ramp_start/wait_confirm/ready_gate/rl） */
  phase: string | null;
  /** v1.4: real 模式等待人工现场确认进入 RL */
  waitConfirm: boolean;
  /** v1.4: real 模式桥急停锁存，需人工触发 reset_estop */
  needEstopReset: boolean;
  /** v1.5: 当前生效安全档位与支持模式 */
  profile: TeleopProfile;
  supportedModes: number[];
  armTeleopSupported: boolean;
  harness: {
    enabled: boolean | null; // true=挂住, false=已放绳, null=未知/真机
    pelvisZ: number | null;
    releasedAt: number | null;
    error?: string;
  };
  motion: MotionState;
  hello: HelloAckMsg["payload"] | null;
  control: { you: boolean; holder: string | null };
  intent: TeleopIntent | null;
  state: TeleopStatePayload | null;
  edgeRttMs?: number;
  links: {
    browser_a: { rttMs: number | null; health: LinkHealth };
    a_b: LinkHealth;
    b_c: LinkHealth;
  };
  cmd: { hz: number; lastSeq: number; lastAckSeq: number; latencyMs: number | null };
  estop: {
    state: EstopState;
    hops?: EstopAckMsg["payload"]["hops"];
    at?: number;
    resetError?: string;
  };
  media: {
    ego: MediaChannelState;
    panorama: MediaChannelState;
  };
  events: TeleopEventItem[];
  intercepts: (SafetyMsg["payload"] & { id: number; t: number })[];
  stats: {
    startedAt: number | null;
    estopCount: number;
    interceptCount: number;
  };
  preflightPassed: boolean;
};

/**
 * 性能红线（mvp_python_react.md §6.3）：
 * 20 Hz 的 RobotState 严禁触发 React 重渲染；直接写入此非响应式引用，
 * 供 Three.js 60 Hz requestAnimationFrame 循环读取并做 lerp/slerp 插值。
 */
export const latestRobotStateRef: { current: TeleopStatePayload | null } = {
  current: null,
};

function initialState(): TeleopStore {
  return {
    route: null,
    session: { id: null, state: "idle", since: 0 },
    policyLive: false,
    vla: {
      attached: false,
      policyId: null,
      policyName: null,
      ready: false,
      active: false,
      prompt: "",
    },
    containerLogs: [],
    phase: null,
    waitConfirm: false,
    needEstopReset: false,
    profile: "safe",
    supportedModes: [0, 1, 2, 4],
    armTeleopSupported: false,
    harness: { enabled: null, pelvisZ: null, releasedAt: null },
    motion: {
      active: false,
      clipId: null,
      durationSec: null,
      startedAt: null,
      lastStatus: "idle",
      availableClips: ["wave"],
    },
    hello: null,
    control: { you: false, holder: null },
    intent: null,
    state: null,
    links: {
      browser_a: { rttMs: null, health: "unknown" },
      a_b: "unknown",
      b_c: "unknown",
    },
    cmd: { hz: 0, lastSeq: 0, lastAckSeq: 0, latencyMs: null },
    estop: { state: "normal" },
    media: {
      ego: { status: "idle", latencyMs: null },
      panorama: { status: "idle", latencyMs: null },
    },
    events: [],
    intercepts: [],
    stats: { startedAt: null, estopCount: 0, interceptCount: 0 },
    preflightPassed: false,
  };
}

let store: TeleopStore = initialState();
const SERVER_SNAPSHOT: TeleopStore = initialState();
const listeners = new Set<() => void>();
const videoFrameListeners = new Set<(frame: { ts: number; jpegB64: string }) => void>();
let activeTransport: Transport | null = null;
let activeReader: IntentReader | null = null;
let eventId = 1;
const cmdSeqTs = new Map<number, number>();
let reArmRequired = false;
let lastUiStateEmit = 0;

function emit() {
  for (const fn of listeners) fn();
}

export const teleop = {
  get: (): TeleopStore => store,
  getServer: (): TeleopStore => SERVER_SNAPSHOT,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  onFallbackVideo(fn: (frame: { ts: number; jpegB64: string }) => void) {
    videoFrameListeners.add(fn);
    return () => {
      videoFrameListeners.delete(fn);
    };
  },
  pushContainerLog(line: ValidationLogLine) {
    store = {
      ...store,
      containerLogs: [...store.containerLogs.slice(-299), line],
    };
    emit();
  },
  clearContainerLogs() {
    store = { ...store, containerLogs: [] };
    emit();
  },
  set(partial: Partial<TeleopStore> | ((prev: TeleopStore) => Partial<TeleopStore>)) {
    const patch = typeof partial === "function" ? partial(store) : partial;
    store = { ...store, ...patch };
    emit();
  },
  reset(keepRoute = false) {
    const route = keepRoute ? store.route : null;
    cmdSeqTs.clear();
    reArmRequired = false;
    lastUiStateEmit = 0;
    latestRobotStateRef.current = null;
    activeReader?.resetFacing(0);
    store = { ...initialState(), route };
    emit();
  },
  setTransport(t: Transport | null) {
    activeTransport = t;
  },
  getTransport(): Transport | null {
    return activeTransport;
  },
  setReader(r: IntentReader | null) {
    activeReader = r;
  },
  getReader(): IntentReader | null {
    return activeReader;
  },
  requireReArm(flag = true) {
    reArmRequired = flag;
  },
  isReArmRequired() {
    return reArmRequired;
  },
  recordCmdSent(seq: number, ts = performance.now()) {
    cmdSeqTs.set(seq, ts);
    if (cmdSeqTs.size > 64) {
      const oldest = cmdSeqTs.keys().next().value;
      if (oldest !== undefined) cmdSeqTs.delete(oldest);
    }
  },
  log(level: TeleopEventItem["level"], source: TeleopEventItem["source"], text: string) {
    const next: TeleopEventItem = { id: eventId++, t: Date.now(), level, source, text };
    const events = [next, ...store.events].slice(0, 500);
    store = { ...store, events };
    emit();
  },
  setMedia(channel: "ego" | "panorama", patch: Partial<MediaChannelState>) {
    store = {
      ...store,
      media: {
        ...store.media,
        [channel]: { ...store.media[channel], ...patch },
      },
    };
    emit();
  },
  applyHello(ack: HelloAckMsg["payload"]) {
    const isWasm = ack.backend === "wasm";
    store = {
      ...store,
      hello: ack,
      policyLive: ack.policyLive ?? isWasm,
      motion: {
        ...store.motion,
        availableClips: ack.availableClips ?? ["wave"],
      },
      control: ack.control,
      estop: {
        state: ack.estop.hardwareHealthy ? ack.estop.state : "hardware_tripped",
      },
      links: isWasm
        ? {
            browser_a: { rttMs: 0, health: "ok" },
            a_b: "unknown",
            b_c: "unknown",
          }
        : {
            ...store.links,
            browser_a: { ...store.links.browser_a, health: "ok" },
            a_b: "ok",
            b_c: ack.backend === "real" ? "ok" : "unknown",
          },
      stats: {
        ...store.stats,
        startedAt: store.stats.startedAt ?? Date.now(),
      },
    };
    emit();
  },
  handleServerMessage(msg: ServerMsg) {
    if (msg.session_id && store.session.id && msg.session_id !== store.session.id) {
      return;
    }

    switch (msg.type) {
      case "hello_ack": {
        teleop.applyHello(msg.payload);
        break;
      }
      case "heartbeat_ack": {
        const rttMs = Math.max(0, Math.round((Date.now() / 1000 - msg.payload.a_ts) * 1000));
        const health: LinkHealth = rttMs > 150 ? "degraded" : "ok";
        store = {
          ...store,
          links: { ...store.links, browser_a: { rttMs, health } },
        };
        emit();
        break;
      }
      case "video": {
        for (const fn of videoFrameListeners) {
          fn({ ts: msg.payload.ts, jpegB64: msg.payload.jpeg_b64 });
        }
        break;
      }
      case "teleop.state": {
        const p = msg.payload;
        // 1) High-frequency 20Hz path: write directly to non-reactive ref for 60Hz Three.js
        latestRobotStateRef.current = p;

        // 2) Low-frequency UI path: only notify React <= 5Hz (200ms) or on discrete status change
        const now = performance.now();
        const prevState = store.state;
        const hwTripped = !!p.robot?.hardwareEstop;
        const estopState = hwTripped ? "hardware_tripped" : store.estop.state;
        const discreteChanged =
          !prevState ||
          prevState.loco.fsm !== p.loco.fsm ||
          (p.policy_live !== undefined && p.policy_live !== store.policyLive) ||
          (p.motion_active !== undefined && p.motion_active !== store.motion.active) ||
          estopState !== store.estop.state ||
          store.links.a_b !== p.safety.watchdog.a_b ||
          store.links.b_c !== p.safety.watchdog.b_c;

        if (!discreteChanged && now - lastUiStateEmit < 200) {
          return;
        }
        lastUiStateEmit = now;

        let latencyMs = store.cmd.latencyMs;
        if (p.lastCmdSeq > 0) {
          const sentAt = cmdSeqTs.get(p.lastCmdSeq);
          if (sentAt !== undefined) {
            latencyMs = Math.max(0, Math.round(now - sentAt));
          }
        }
        store = {
          ...store,
          state: p,
          policyLive: p.policy_live !== undefined ? p.policy_live : store.policyLive,
          motion:
            p.motion_active !== undefined && p.motion_active !== store.motion.active
              ? { ...store.motion, active: p.motion_active }
              : store.motion,
          cmd: { ...store.cmd, lastAckSeq: p.lastCmdSeq, latencyMs },
          links: {
            ...store.links,
            a_b: p.safety.watchdog.a_b,
            b_c: p.safety.watchdog.b_c,
          },
          estop: estopState !== store.estop.state ? { ...store.estop, state: estopState } : store.estop,
        };
        emit();
        break;
      }
      case "event": {
        const { event, data } = msg.payload;
        switch (event) {
          case "connected":
            if (store.hello?.mode === "observe") {
              store = { ...store, session: { ...store.session, state: "ready", since: Date.now() } };
            }
            teleop.log("info", "B", `observe 连接成功 (${String(data?.backend ?? "")})`);
            break;
          case "session_started":
            activeReader?.resetFacing(0);
            store = {
              ...store,
              policyLive: false,
              session: {
                ...store.session,
                state: "starting",
                reason: "策略预热 / TRT 编译中（5 Hz 心跳保活中）",
                since: Date.now(),
              },
            };
            teleop.log("info", "B", "子进程已启动，策略预热 / TRT 编译中（心跳持续发送）");
            break;
          case "policy_live":
            // 新会话进入 RL 时 SONIC 会将当前机身航向锚定为 0°，浏览器同步清零 facingYaw 防止残留朝向角诱发原地急转
            activeReader?.resetFacing(0);
            store = {
              ...store,
              policyLive: true,
              phase: "rl",
              waitConfirm: false,
              needEstopReset: false,
              vla: {
                ...store.vla,
                ready: Boolean(data?.vla_ready) || store.vla.attached,
                active: data?.active_control === "vla",
                lastError: undefined,
              },
              session:
                store.session.state === "starting" ||
                store.session.state === "allocating" ||
                store.session.state === "requested"
                  ? { ...store.session, state: "ready", reason: "策略已就绪 (policy_live)", since: Date.now() }
                  : store.session,
            };
            teleop.log(
              "info",
              "B",
              `策略就绪（policy_live），下肢遥操与上肢挥手已生效${store.vla.attached ? " · VLA 容器已预热待命" : ""}`,
            );
            break;
          case "ramp_start":
            store = {
              ...store,
              phase: "ramp_start",
              waitConfirm: false,
              session: {
                ...store.session,
                state: "starting",
                reason: "真机平滑起身中 (ramp_start)",
                since: Date.now(),
              },
            };
            teleop.log("info", "B", "真机平滑起身中（ramp_start），请现场看护");
            break;
          case "wait_confirm":
            store = {
              ...store,
              phase: "wait_confirm",
              waitConfirm: true,
              session: {
                ...store.session,
                state: "ready",
                reason: "已站稳，等待现场人工确认进入 RL (wait_confirm)",
                since: Date.now(),
              },
            };
            teleop.log("warn", "B", "ramp 完成（wait_confirm）：请确认双脚落地、站姿稳、无异响后点击「确认进入 RL」");
            break;
          case "ramp_confirmed":
            store = { ...store, phase: "confirm_sent", waitConfirm: false };
            teleop.log("info", "B", "已发送人工确认（ramp_confirmed），等待门禁检查");
            break;
          case "ramp_confirm_rejected":
            teleop.log("warn", "B", `确认进入 RL 被拒绝：${String(data?.reason ?? "")}`);
            break;
          case "ready_gate":
            store = { ...store, phase: "ready_gate", waitConfirm: false };
            teleop.log("info", "B", "准备门禁通过（ready_gate），RL 即将接管");
            break;
          case "need_estop_reset":
            store = {
              ...store,
              needEstopReset: true,
              estop: { state: "latched", hops: { a: true, b: true }, at: Date.now(), resetError: "桥急停锁存" },
              session: {
                ...store.session,
                state: "ready",
                reason: "桥急停锁存，请现场确认安全后点击「复位桥急停」",
                since: Date.now(),
              },
            };
            teleop.log("warn", "B", "检测到桥急停锁存（need_estop_reset），请人工确认后复位");
            break;
          case "estop_reset_done":
            store = {
              ...store,
              needEstopReset: false,
              estop: { state: "normal" },
            };
            teleop.log("info", "B", "桥急停已复位（estop_reset_done）");
            break;
          case "sim_stack_stopped":
            teleop.log("info", "B", "真机建连已自动停止 B 端本地仿真栈（sim_stack_stopped）");
            break;
          case "real_not_enabled":
            store = {
              ...store,
              session: { ...store.session, state: "failed", reason: "B 端未启用真机配置 (real_not_enabled)", since: Date.now() },
            };
            teleop.log("error", "B", "B 端未启用真机配置（real_not_enabled）");
            break;
          case "bridge_unreachable": {
            const detail = String(data?.detail ?? "B 端仿真栈 / Bridge (tcp://127.0.0.1:5555) 未启动或不可达");
            store = {
              ...store,
              policyLive: false,
              session: {
                ...store.session,
                state: "failed",
                reason: `B 端仿真栈 / Bridge 未启动：${detail}`,
                since: Date.now(),
              },
            };
            teleop.log("error", "B", `B 端仿真栈 / Bridge 不可达（bridge_unreachable）：${detail}`);
            break;
          }
          case "arm_teleop_started":
            teleop.log("info", "B", "右臂增量控制已接管（arm_teleop_started）");
            break;
          case "arm_teleop_rejected":
            teleop.log("warn", "B", `右臂增量被拒绝：${String(data?.reason ?? "")}`);
            break;
          case "arm_teleop_sim_only":
            teleop.log("warn", "B", "右臂增量遥操当前仅支持 sim 模式（arm_teleop_sim_only）");
            break;
          case "teleop_mode_rejected":
            teleop.log(
              "warn",
              "B",
              `运动模式被拒绝（mode=${String(data?.mode ?? "")}，profile=${String(data?.profile ?? "")}）：${String(data?.reason ?? "")}`,
            );
            break;
          case "video_busy":
            teleop.log("warn", "B", `视频通道被占用（cam=${String(data?.cam ?? "")}）`);
            break;
          case "sim_reset_done":
            activeReader?.resetFacing(0);
            teleop.log("info", "B", "仿真机器人位姿已复位（mj_resetData）");
            break;
          case "harness_state": {
            const enabled = Boolean(data?.enabled);
            const pelvisZ = typeof data?.pelvis_z === "number" ? data.pelvis_z : store.harness.pelvisZ;
            store = {
              ...store,
              harness: {
                enabled,
                pelvisZ,
                releasedAt: enabled ? null : Date.now(),
                error: undefined,
              },
            };
            teleop.log(
              "info",
              "B",
              enabled
                ? `挂绳已收紧（挂住原地${pelvisZ != null ? ` · pelvis_z=${pelvisZ.toFixed(2)}m` : ""}）`
                : `已放绳（请原地站稳约 1.5s 后再行走${pelvisZ != null ? ` · pelvis_z=${pelvisZ.toFixed(2)}m` : ""}）`,
            );
            break;
          }
          case "harness_sim_only":
            teleop.log("warn", "B", "放绳指令仅在 sim 模式下有效");
            break;
          case "harness_failed": {
            const detail = String(data?.detail ?? "放绳失败");
            store = { ...store, harness: { ...store.harness, error: detail } };
            teleop.log("error", "B", `放绳失败：${detail}`);
            break;
          }
          case "motion_started": {
            const clipId = String(data?.clip_id ?? "wave");
            const durationSec = typeof data?.duration_sec === "number" ? data.duration_sec : null;
            store = {
              ...store,
              motion: {
                ...store.motion,
                active: true,
                clipId,
                durationSec,
                startedAt: Date.now(),
                lastStatus: "playing",
                lastReason: undefined,
              },
            };
            teleop.log(
              "info",
              "B",
              `开始上肢回放：${clipId}${durationSec ? `（约 ${durationSec.toFixed(1)}s，行走已互锁）` : ""}`,
            );
            break;
          }
          case "motion_done": {
            const clipId = String(data?.clip_id ?? store.motion.clipId ?? "wave");
            const status = data?.status === "canceled" ? "canceled" : "completed";
            store = {
              ...store,
              motion: {
                ...store.motion,
                active: false,
                startedAt: null,
                lastStatus: status,
              },
            };
            teleop.log("info", "B", `上肢回放结束：${clipId} (${status})`);
            break;
          }
          case "motion_rejected": {
            const reason = String(data?.reason ?? "unknown");
            store = {
              ...store,
              motion: {
                ...store.motion,
                active: false,
                lastStatus: "rejected",
                lastReason: reason,
              },
            };
            teleop.log("warn", "B", `上肢回放被拒绝：${reason}`);
            break;
          }
          case "dev_slot_ack": {
            const slot = Number(data?.slot ?? 3);
            const nextActive = slot === 1 || slot === 2;
            const prompt = typeof data?.prompt === "string" ? data.prompt : store.vla.prompt;
            store = {
              ...store,
              vla: {
                ...store.vla,
                ready: true,
                active: nextActive,
                prompt: nextActive ? prompt : store.vla.prompt,
                lastError: undefined,
              },
            };
            teleop.log(
              "info",
              "B",
              nextActive
                ? `已切入 VLA 槽位 ${slot}${prompt ? `（${prompt}）` : ""}`
                : "已切回 SONIC 遥操待命 (slot=3)",
            );
            break;
          }
          case "dev_action_ack": {
            const act = String(data?.action ?? "");
            if (act === "hold" || act === "stow" || act === "sim_reset") {
              store = {
                ...store,
                vla: { ...store.vla, active: false, lastError: undefined },
              };
            }
            if (data?.reset_heading) {
              activeReader?.resetFacing(0);
            }
            const labels: Record<string, string> = {
              hold: "已原位冻结上肢与双手握持 (TELEOP_HOLD)，可立刻遥操行走",
              carry: "已平滑抬至左手搬运姿 (CARRY_POSE，手指保持抓紧)",
              stow: "正在平滑张手并收臂复位回 TELEOP",
              sim_reset: "三方联动归位完成（挂绳 + 朝向归零 + 张手）",
            };
            teleop.log("info", "B", labels[act] ?? `3pkg 动作确认：${act}`);
            break;
          }
          case "dev_slot_rejected": {
            const reason = String(data?.reason ?? "rejected");
            store = {
              ...store,
              vla: { ...store.vla, lastError: `槽位切换被拒绝：${reason}` },
            };
            teleop.log("warn", "B", `开发容器槽位切换被拒绝：${reason}`);
            break;
          }
          case "control_switched": {
            const activeTarget = String(data?.active ?? "teleop");
            const nextActive = activeTarget === "vla";
            const prompt = typeof data?.prompt === "string" ? data.prompt : store.vla.prompt;
            const reason = typeof data?.reason === "string" ? data.reason : "";
            store = {
              ...store,
              vla: {
                ...store.vla,
                active: nextActive,
                prompt: nextActive ? prompt : store.vla.prompt,
                lastError: undefined,
              },
            };
            teleop.log(
              reason === "operator_override" ? "warn" : "info",
              "B",
              nextActive
                ? `已热切换至 VLA 自主接管（Prompt: "${prompt || "默认任务"}"）`
                : reason === "operator_override"
                  ? "检测到手柄 RT 强行接管，已立即切回 SONIC 遥操"
                  : "已切回 SONIC 手柄遥操",
            );
            break;
          }
          case "control_switch_rejected": {
            const reason = String(data?.reason ?? "rejected");
            const detail = String(data?.detail ?? reason);
            store = {
              ...store,
              vla: { ...store.vla, lastError: `切换被拒绝：${detail}` },
            };
            teleop.log("warn", "B", `VLA 控制切换被拒绝 (${reason})：${detail}`);
            break;
          }
          case "vla_timeout":
          case "vla_exit": {
            const detail = String(
              data?.detail ??
                (event === "vla_timeout"
                  ? "VLA 推理超时 (>500ms)，底层 SONIC 已保持最后安全姿态原地站稳"
                  : "VLA 策略容器异常退出，底层 SONIC 已保持站稳并切回遥操"),
            );
            store = {
              ...store,
              vla: {
                ...store.vla,
                active: false,
                ready: event === "vla_exit" ? false : store.vla.ready,
                lastError: detail,
              },
            };
            teleop.log("error", "B", `[${event}] ${detail}`);
            break;
          }
          case "safety_trip": {
            reArmRequired = true;
            const detail = String(data?.detail ?? "安全跳闸");
            store = {
              ...store,
              vla: { ...store.vla, active: false },
              motion: { ...store.motion, active: false },
              estop: { state: "latched", hops: { a: true, b: true }, at: Date.now(), resetError: detail },
              session: { ...store.session, state: "estopped", reason: detail, since: Date.now() },
            };
            teleop.log("error", "B", `安全跳闸（safety_trip）：${detail}`);
            break;
          }
          case "session_stopped": {
            const reason = String(data?.reason ?? "a_request");
            const isNormal = reason === "a_request";
            store = {
              ...store,
              vla: { ...store.vla, active: false },
              motion: { ...store.motion, active: false },
              policyLive: false,
              session: {
                ...store.session,
                state: isNormal ? "ended" : "estopped",
                reason,
                since: Date.now(),
              },
              estop: isNormal ? store.estop : { state: "latched", hops: { a: true, b: true }, at: Date.now() },
            };
            teleop.log(
              isNormal ? "info" : "error",
              "B",
              `会话停止（${reason}）${isNormal ? " · 正常退出未锁存" : " · 已锁存"}`,
            );
            break;
          }
          case "client_exit": {
            const failed = typeof data?.rc === "number" && data.rc !== 0;
            const reason = `B 端策略进程已退出 (rc=${String(data?.rc ?? "未知")})`;
            reArmRequired = true;
            store = {
              ...store,
              phase: "stopped",
              policyLive: false,
              motion: { ...store.motion, active: false },
              session: store.session.state === "estopped" || store.session.state === "ended"
                ? store.session
                : { ...store.session, state: "ended", reason, since: Date.now() },
            };
            teleop.log(failed ? "error" : "info", "B", reason);
            break;
          }
          case "busy":
          case "session_exists":
          case "bad_mode":
          case "bad_backend":
          case "need_host":
          case "bad_message":
            teleop.log("error", "B", `B 端拒绝 [${event}]：${String(data?.detail ?? "")}`);
            break;
          default:
            break;
        }
        break;
      }
      case "control.granted": {
        store = {
          ...store,
          control: { holder: msg.payload.holder, you: true },
        };
        teleop.log("info", "A", `已获得控制权 (${msg.payload.holder ?? "当前用户"})`);
        break;
      }
      case "control.revoked": {
        reArmRequired = true;
        store = {
          ...store,
          control: { holder: msg.payload.holder, you: false },
        };
        teleop.log("warn", "A", `控制权已撤销${msg.payload.reason ? ` (${msg.payload.reason})` : ""}`);
        break;
      }
      case "estop_ack": {
        store = {
          ...store,
          motion: { ...store.motion, active: false },
          estop: {
            state: msg.payload.latched ? "latched" : "normal",
            hops: msg.payload.hops,
            at: Date.now(),
          },
          session: msg.payload.latched
            ? { ...store.session, state: "estopped", since: Date.now() }
            : store.session,
        };
        teleop.log(
          "warn",
          "A",
          `急停回执：A=${msg.payload.hops.a ? "✓" : "×"} B=${msg.payload.hops.b ? "✓" : "×"}${msg.payload.hops.c !== undefined ? ` C=${msg.payload.hops.c ? "✓" : "×"}` : ""}`,
        );
        break;
      }
      case "estop_reset_ack": {
        if (msg.payload.ok) {
          reArmRequired = true;
          store = {
            ...store,
            estop: { state: "normal" },
            session: { ...store.session, state: "ready", since: Date.now() },
          };
          teleop.log("info", "A", "急停已复位，请重新按住 LB / Shift 使能");
        } else {
          store = {
            ...store,
            estop: { ...store.estop, state: "latched", resetError: msg.payload.code ?? "复位被拒绝" },
          };
          teleop.log("error", "A", `急停复位失败：${msg.payload.code ?? "未知原因"}`);
        }
        break;
      }
      case "safety.intercept": {
        const item = { ...msg.payload, id: eventId++, t: Date.now() };
        store = {
          ...store,
          intercepts: [item, ...store.intercepts].slice(0, 5),
          stats: { ...store.stats, interceptCount: store.stats.interceptCount + 1 },
        };
        teleop.log(
          "warn",
          msg.payload.hop,
          `安全拦截 [${msg.payload.rule}]：${msg.payload.detail} → ${msg.payload.action}`,
        );
        break;
      }
      case "session.state": {
        const prev = store.session.state;
        const next = msg.payload.state;
        if (next === "estopped" && prev !== "estopped") {
          reArmRequired = true;
        }
        store = {
          ...store,
          session: {
            ...store.session,
            state: next,
            reason: msg.payload.reason,
            since: msg.payload.since,
            queuePosition: msg.payload.queuePosition,
          },
          estop:
            next === "estopped" && store.estop.state === "normal"
              ? { ...store.estop, state: "latched", at: Date.now() }
              : store.estop,
        };
        if (prev !== next) {
          teleop.log("info", "A", `会话状态：${prev} → ${next}${msg.payload.reason ? ` (${msg.payload.reason})` : ""}`);
        }
        break;
      }
      case "sys.event": {
        teleop.log(msg.payload.level, msg.payload.source, msg.payload.msg);
        break;
      }
      case "pong": {
        const rttMs = Math.max(0, Math.round(Date.now() - msg.payload.t0));
        const health: LinkHealth = rttMs > 150 ? "degraded" : "ok";
        store = {
          ...store,
          links: { ...store.links, browser_a: { rttMs, health } },
        };
        emit();
        break;
      }
      case "error": {
        teleop.log("error", "A", `[${msg.payload.code}] ${msg.payload.message}`);
        break;
      }
      default:
        break;
    }
  },
};

export function useTeleop(): TeleopStore {
  return useSyncExternalStore(teleop.subscribe, teleop.get, teleop.getServer);
}
