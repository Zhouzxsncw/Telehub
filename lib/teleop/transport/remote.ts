import { getWsBase } from "@/lib/api/client";
import {
  CONTRACT_VERSION,
  type Backend,
  type ClientMsg,
  type CmdMsg,
  type EstopAckMsg,
  type EstopMsg,
  type EstopResetAckMsg,
  type FsmAckMsg,
  type HelloAckMsg,
  type LinkHealth,
  type LocoFsm,
  type ServerMsg,
} from "@/lib/contract/types";
import { teleop } from "@/lib/teleop/store";
import type { Transport } from "./types";

const RECONNECT_DELAYS = [500, 1000, 2000, 4000];

export class RemoteTransport implements Transport {
  readonly backend: Backend;
  readonly sessionId: string;

  private readonly token: string;
  private readonly listeners = new Set<(m: ServerMsg) => void>();
  private readonly linkListeners = new Set<(h: LinkHealth, rttMs?: number | null) => void>();
  private readonly pending = new Map<
    string,
    { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  private ws: WebSocket | null = null;
  private seqOut = 0;
  private lastAckSeq = 0;
  private closed = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastPongAt = 0;
  private helloResolve: ((ack: HelloAckMsg["payload"]) => void) | null = null;
  private helloReject: ((err: Error) => void) | null = null;

  constructor(sessionId: string, backend: Backend, token = "") {
    this.sessionId = sessionId;
    this.backend = backend;
    this.token = token;
  }

  private emit(msg: ServerMsg) {
    for (const fn of this.listeners) fn(msg);
  }

  private emitLink(h: LinkHealth, rttMs?: number | null) {
    for (const fn of this.linkListeners) fn(h, rttMs);
  }

  private sendRaw(msg: ClientMsg): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  connect(): Promise<HelloAckMsg["payload"]> {
    return new Promise((resolve, reject) => {
      this.helloResolve = resolve;
      this.helloReject = reject;
      this.openSocket(false);
    });
  }

  private openSocket(isReconnect: boolean) {
    if (this.closed) return;
    const qs = this.token ? `?token=${encodeURIComponent(this.token)}` : "";
    const url = `${getWsBase()}/v1/sessions/${encodeURIComponent(this.sessionId)}/control${qs}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectAttempt = 0;
      this.lastPongAt = Date.now();
      this.emitLink("ok");
      this.sendRaw({
        v: CONTRACT_VERSION,
        type: "hello",
        seq: ++this.seqOut,
        ts: Date.now(),
        payload: {
          client: "web/0.2.0",
          cmdHz: 50,
          resumeSeq: isReconnect ? this.lastAckSeq : undefined,
        },
      });
      this.startPing();
    };

    ws.onmessage = (ev) => {
      let msg: ServerMsg;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMsg;
      } catch {
        return;
      }
      if (msg.type === "hello_ack") {
        const [minV, maxV] = msg.payload.serverVersions;
        if (CONTRACT_VERSION < minV || CONTRACT_VERSION > maxV) {
          const err = new Error(`CONTRACT_VERSION_MISMATCH: server supports ${minV}..${maxV}`);
          this.helloReject?.(err);
          this.helloResolve = null;
          this.helloReject = null;
          this.close();
          return;
        }
        if (isReconnect) {
          teleop.requireReArm(true);
          teleop.log("info", "browser", "控制链路重连成功，请重新按住 deadman 使能");
        }
        this.helloResolve?.(msg.payload);
        this.helloResolve = null;
        this.helloReject = null;
      } else if (msg.type === "pong") {
        this.lastPongAt = Date.now();
        const rtt = Math.max(0, Date.now() - msg.payload.t0);
        this.emitLink(rtt > 150 ? "degraded" : "ok", rtt);
      } else if (msg.type === "teleop.state") {
        this.lastAckSeq = msg.payload.lastCmdSeq;
      } else if (
        msg.type === "loco.fsm_ack" ||
        msg.type === "estop_ack" ||
        msg.type === "estop_reset_ack"
      ) {
        const entry = this.pending.get(msg.payload.reqId);
        if (entry) {
          clearTimeout(entry.timer);
          this.pending.delete(msg.payload.reqId);
          entry.resolve(msg.payload);
        }
      }
      this.emit(msg);
    };

    ws.onclose = () => {
      this.stopPing();
      if (this.closed) return;
      teleop.requireReArm(true);
      this.emitLink("down", null);
      teleop.log("warn", "browser", "控制链路断开，准备自动重连…");
      const delay = RECONNECT_DELAYS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS.length - 1)];
      this.reconnectAttempt += 1;
      this.reconnectTimer = setTimeout(() => this.openSocket(true), delay);
    };

    ws.onerror = () => {
      if (this.helloReject) {
        this.helloReject(new Error("无法连接到平台服务器 A 控制面"));
        this.helloResolve = null;
        this.helloReject = null;
      }
    };
  }

  private startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (Date.now() - this.lastPongAt > 3000) {
        this.emitLink("down", null);
      }
      this.sendRaw({
        v: CONTRACT_VERSION,
        type: "ping",
        seq: ++this.seqOut,
        ts: Date.now(),
        payload: { t0: Date.now() },
      });
    }, 1000);
  }

  private stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private waitReply<T>(reqId: string, timeoutMs = 1000): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`请求超时 (${reqId})`));
      }, timeoutMs);
      this.pending.set(reqId, { resolve, reject, timer });
    });
  }

  sendCmd(c: CmdMsg["payload"]): number {
    const seq = ++this.seqOut;
    const ok = this.sendRaw({
      v: CONTRACT_VERSION,
      type: "teleop.cmd",
      seq,
      ts: Date.now(),
      payload: c,
    });
    return ok ? seq : 0;
  }

  requestFsm(target: LocoFsm): Promise<FsmAckMsg["payload"]> {
    const reqId = `f-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const sent = this.sendRaw({
      v: CONTRACT_VERSION,
      type: "loco.fsm",
      seq: ++this.seqOut,
      ts: Date.now(),
      payload: { target, reqId },
    });
    if (!sent) return Promise.resolve({ reqId, ok: false, code: "BRIDGE_DOWN", message: "控制链路未连接" });
    return this.waitReply<FsmAckMsg["payload"]>(reqId, 1000);
  }

  requestControl(): void {
    this.sendRaw({
      v: CONTRACT_VERSION,
      type: "control.request",
      seq: ++this.seqOut,
      ts: Date.now(),
      payload: {},
    });
  }

  releaseControl(): void {
    this.sendRaw({
      v: CONTRACT_VERSION,
      type: "control.release",
      seq: ++this.seqOut,
      ts: Date.now(),
      payload: {},
    });
  }

  estop(source: EstopMsg["payload"]["source"]): Promise<EstopAckMsg["payload"]> {
    const reqId = `e-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const sent = this.sendRaw({
      v: CONTRACT_VERSION,
      type: "estop",
      seq: ++this.seqOut,
      ts: Date.now(),
      payload: { source, reqId },
    });
    if (!sent) return Promise.reject(new Error("WS_NOT_OPEN"));
    return this.waitReply<EstopAckMsg["payload"]>(reqId, 1000);
  }

  resetEstop(): Promise<EstopResetAckMsg["payload"]> {
    const reqId = `r-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const sent = this.sendRaw({
      v: CONTRACT_VERSION,
      type: "estop_reset",
      seq: ++this.seqOut,
      ts: Date.now(),
      payload: { reqId, confirm: true },
    });
    if (!sent) return Promise.resolve({ reqId, ok: false, code: "BRIDGE_DOWN" });
    return this.waitReply<EstopResetAckMsg["payload"]>(reqId, 1500);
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
    this.stopPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Transport closed"));
    }
    this.pending.clear();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.listeners.clear();
    this.linkListeners.clear();
  }
}
