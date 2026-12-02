import {
  CONTRACT_VERSION,
  type CmdMsg,
  type EstopAckMsg,
  type EstopMsg,
  type EstopResetAckMsg,
  type FsmAckMsg,
  type HelloAckMsg,
  type LocoFsm,
  type ServerMsg,
} from "@/lib/contract/types";
import { MjcfRenderer } from "@/lib/render/MjcfRenderer";
import type { SimAssetFiles } from "@/lib/sim/engine";
import { PRACTICE_LIMITS } from "@/lib/sim/practice";
import type { WorkerFrame, WorkerInMsg, WorkerOutMsg } from "@/lib/sim/workerProtocol";
import type { Transport } from "./types";

export type LocalSource =
  | { kind: "mjb"; url: string }
  | { kind: "files"; files: SimAssetFiles };

export type LocalProgress = {
  phase: "downloading" | "compiling" | "ready";
  loaded?: number;
  total?: number;
};

export class LocalTransport implements Transport {
  readonly backend = "wasm" as const;
  readonly sessionId: string;

  private readonly source: LocalSource;
  private readonly assetName: string;
  private readonly onProgress?: (p: LocalProgress) => void;
  private readonly listeners = new Set<(m: ServerMsg) => void>();
  private readonly pendingFsm = new Map<string, (ack: FsmAckMsg["payload"]) => void>();

  private worker: Worker | null = null;
  private renderer: MjcfRenderer | null = null;
  private latestFrame: WorkerFrame | null = null;
  private raf = 0;
  private seqOut = 0;
  private seqIn = 0;
  private closed = false;

  constructor(
    source: LocalSource | SimAssetFiles,
    assetName: string,
    onProgress?: (p: LocalProgress) => void,
  ) {
    this.source = "kind" in source ? source : { kind: "files", files: source };
    this.assetName = assetName;
    this.onProgress = onProgress;
    this.sessionId = `wasm_${Math.random().toString(36).slice(2, 8)}`;
  }

  private emit(msg: ServerMsg) {
    for (const fn of this.listeners) fn(msg);
  }

  private postToWorker(msg: WorkerInMsg, transfer?: Transferable[]) {
    if (!this.worker || this.closed) return;
    if (transfer && transfer.length > 0) {
      this.worker.postMessage(msg, transfer);
    } else {
      this.worker.postMessage(msg);
    }
  }

  connect(): Promise<HelloAckMsg["payload"]> {
    if (this.closed) {
      return Promise.reject(new Error("LocalTransport closed"));
    }

    const worker = new Worker(new URL("../../sim/mujoco.worker.ts", import.meta.url), {
      type: "module",
    });
    this.worker = worker;

    return new Promise<HelloAckMsg["payload"]>((resolve, reject) => {
      let settled = false;

      worker.onerror = (ev) => {
        const msg = ev.message || "MuJoCo Worker 启动失败";
        if (!settled) {
          settled = true;
          reject(new Error(msg));
        }
      };

      worker.onmessage = (ev: MessageEvent<WorkerOutMsg>) => {
        if (this.closed) return;
        const msg = ev.data;

        switch (msg.type) {
          case "progress":
            this.onProgress?.({
              phase: msg.phase,
              loaded: msg.loaded,
              total: msg.total,
            });
            break;

          case "ready": {
            this.renderer = new MjcfRenderer(msg.sceneDesc);
            this.renderer.applyFrame(msg.initFrame);

            const renderLoop = () => {
              if (this.closed || !this.renderer) return;
              if (this.latestFrame) {
                this.renderer.applyFrame(this.latestFrame);
                this.latestFrame = null;
              }
              this.renderer.render();
              this.raf = requestAnimationFrame(renderLoop);
            };
            this.raf = requestAnimationFrame(renderLoop);

            if (!settled) {
              settled = true;
              resolve({
                sessionId: this.sessionId,
                backend: "wasm",
                mode: "teleop",
                model: this.assetName,
                availableClips: ["wave"],
                policyLive: true,
                cameras: [
                  {
                    id: "ego",
                    label: "第一人称（WASM）",
                    path: "浏览器本地",
                    transport: "local_render",
                    projection: "rect",
                    width: 1280,
                    height: 720,
                    fps: 60,
                  },
                  {
                    id: "panorama",
                    label: "第三视角（WASM）",
                    path: "浏览器本地",
                    transport: "local_render",
                    projection: "rect",
                    width: 1280,
                    height: 720,
                    fps: 60,
                  },
                ],
                loco: {
                  fsmStates: ["damp", "stand", "walk", "sit"],
                  limits: PRACTICE_LIMITS,
                },
                control: { holder: "local", you: true },
                estop: { state: "normal", hardwareHealthy: true },
                serverVersions: [2, 2],
              });
            }
            break;
          }

          case "frame":
            this.latestFrame = msg.frame;
            break;

          case "state":
            this.emit({
              v: CONTRACT_VERSION,
              type: "teleop.state",
              seq: ++this.seqIn,
              ts: Date.now(),
              session_id: this.sessionId,
              payload: msg.payload,
            });
            break;

          case "fsmAck": {
            const cb = this.pendingFsm.get(msg.payload.reqId);
            if (cb) {
              this.pendingFsm.delete(msg.payload.reqId);
              cb(msg.payload);
            }
            break;
          }

          case "event":
            this.emit({
              v: CONTRACT_VERSION,
              type: "event",
              seq: ++this.seqIn,
              ts: Date.now(),
              session_id: this.sessionId,
              payload: {
                session_id: this.sessionId,
                event: msg.event,
                ts: Date.now() / 1000,
                data: msg.data,
              },
            });
            break;

          case "error":
            if (!settled) {
              settled = true;
              reject(new Error(msg.message));
            }
            break;
        }
      };

      if (this.source.kind === "mjb") {
        this.postToWorker({
          type: "init",
          mjbUrl: this.source.url,
          limits: PRACTICE_LIMITS,
        });
      } else {
        this.postToWorker({
          type: "init",
          asset: this.source.files,
          limits: PRACTICE_LIMITS,
        });
      }
    });
  }

  attachCanvas(canvas: HTMLCanvasElement, view: "scene" | "ego") {
    this.renderer?.attach(canvas, view);
  }

  resize() {
    this.renderer?.resize();
  }

  setSimulatedLatency(ms: number) {
    this.postToWorker({ type: "latency", ms });
  }

  sendCmd(c: CmdMsg["payload"]): number {
    this.seqOut += 1;
    this.postToWorker({ type: "cmd", payload: c });
    return this.seqOut;
  }

  sendMotion(
    action: "play" | "cancel",
    clipId: string,
    opts?: { speed_scale?: number; blend_sec?: number },
  ): void {
    this.postToWorker({
      type: "motion",
      action,
      clipId,
      blendSec: opts?.blend_sec ?? 0.5,
    });
  }

  resetSim(): void {
    this.postToWorker({ type: "reset" });
  }

  gracefulStop(): void {
    this.postToWorker({ type: "motion", action: "cancel", clipId: "wave" });
    this.emit({
      v: CONTRACT_VERSION,
      type: "event",
      seq: ++this.seqIn,
      ts: Date.now(),
      session_id: this.sessionId,
      payload: {
        session_id: this.sessionId,
        event: "session_stopped",
        ts: Date.now() / 1000,
        data: { reason: "a_request" },
      },
    });
  }

  requestFsm(target: LocoFsm): Promise<FsmAckMsg["payload"]> {
    const reqId = `f-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (!this.worker || this.closed) {
      return Promise.resolve({
        reqId,
        ok: false,
        code: "INTERNAL",
        message: "仿真未就绪",
      });
    }
    return new Promise((resolve) => {
      this.pendingFsm.set(reqId, resolve);
      this.postToWorker({ type: "fsm", reqId, target });
    });
  }

  requestControl(): void {
    this.emit({
      v: CONTRACT_VERSION,
      type: "control.granted",
      seq: ++this.seqIn,
      ts: Date.now(),
      session_id: this.sessionId,
      payload: { holder: "local" },
    });
  }

  releaseControl(): void {
    this.emit({
      v: CONTRACT_VERSION,
      type: "control.revoked",
      seq: ++this.seqIn,
      ts: Date.now(),
      session_id: this.sessionId,
      payload: { holder: null, reason: "user_release" },
    });
  }

  async estop(_source: EstopMsg["payload"]["source"]): Promise<EstopAckMsg["payload"]> {
    this.postToWorker({ type: "estop", latched: true });
    return { reqId: `e-${Date.now()}`, hops: { a: true, b: true }, latched: true };
  }

  async resetEstop(): Promise<EstopResetAckMsg["payload"]> {
    this.postToWorker({ type: "estop", latched: false });
    return { reqId: `r-${Date.now()}`, ok: true };
  }

  onMessage(fn: (m: ServerMsg) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  close(): void {
    this.closed = true;
    cancelAnimationFrame(this.raf);
    for (const resolve of this.pendingFsm.values()) {
      resolve({ reqId: "", ok: false, code: "INTERNAL", message: "会话已关闭" });
    }
    this.pendingFsm.clear();
    if (this.worker) {
      try {
        this.worker.postMessage({ type: "dispose" } satisfies WorkerInMsg);
      } catch {
        /* ignore */
      }
      this.worker.terminate();
      this.worker = null;
    }
    this.renderer?.dispose();
    this.renderer = null;
    this.latestFrame = null;
    this.listeners.clear();
  }
}
