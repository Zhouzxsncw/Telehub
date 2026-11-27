import { useSyncExternalStore } from "react";
import type {
  EstopAckMsg,
  EstopState,
  HelloAckMsg,
  LinkHealth,
  SafetyMsg,
  ServerMsg,
  SessionState,
  TeleopStatePayload,
} from "@/lib/contract/types";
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
  hello: HelloAckMsg["payload"] | null;
  control: { you: boolean; holder: string | null };
  intent: TeleopIntent | null;
  state: TeleopStatePayload | null;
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

function initialState(): TeleopStore {
  return {
    route: null,
    session: { id: null, state: "idle", since: 0 },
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
let activeTransport: Transport | null = null;
let activeReader: IntentReader | null = null;
let eventId = 1;
const cmdSeqTs = new Map<number, number>();
let reArmRequired = false;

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
  set(partial: Partial<TeleopStore> | ((prev: TeleopStore) => Partial<TeleopStore>)) {
    const patch = typeof partial === "function" ? partial(store) : partial;
    store = { ...store, ...patch };
    emit();
  },
  reset(keepRoute = false) {
    const route = keepRoute ? store.route : null;
    cmdSeqTs.clear();
    reArmRequired = false;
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
          },
      stats: {
        ...store.stats,
        startedAt: store.stats.startedAt ?? Date.now(),
      },
    };
    emit();
  },
  handleServerMessage(msg: ServerMsg) {
    switch (msg.type) {
      case "hello_ack": {
        teleop.applyHello(msg.payload);
        break;
      }
      case "teleop.state": {
        const p = msg.payload;
        let latencyMs = store.cmd.latencyMs;
        if (p.lastCmdSeq > 0) {
          const sentAt = cmdSeqTs.get(p.lastCmdSeq);
          if (sentAt !== undefined) {
            latencyMs = Math.max(0, Math.round(performance.now() - sentAt));
          }
        }
        const hwTripped = !!p.robot?.hardwareEstop;
        const estopState = hwTripped ? "hardware_tripped" : store.estop.state;
        store = {
          ...store,
          state: p,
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
          estop: {
            state: msg.payload.latched ? "latched" : "normal",
            hops: msg.payload.hops,
            at: Date.now(),
          },
          session: msg.payload.latched
            ? { ...store.session, state: "estopped", since: Date.now() }
            : store.session,
        };
        teleop.log("warn", "A", `急停回执：A=${msg.payload.hops.a ? "✓" : "×"} B=${msg.payload.hops.b ? "✓" : "×"}${msg.payload.hops.c !== undefined ? ` C=${msg.payload.hops.c ? "✓" : "×"}` : ""}`);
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
          teleop.log("info", "A", "急停已复位，请重新按住 deadman 使能");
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
        teleop.log("warn", msg.payload.hop, `安全拦截 [${msg.payload.rule}]：${msg.payload.detail} → ${msg.payload.action}`);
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
