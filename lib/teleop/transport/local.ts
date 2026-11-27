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
import { SimEngine, type SimAssetFiles } from "@/lib/sim/engine";
import { PRACTICE_LIMITS, PracticeController } from "@/lib/sim/practice";
import type { Transport } from "./types";

export class LocalTransport implements Transport {
  readonly backend = "wasm" as const;
  readonly sessionId: string;

  private readonly asset: SimAssetFiles;
  private readonly assetName: string;
  private readonly listeners = new Set<(m: ServerMsg) => void>();

  private engine: SimEngine | null = null;
  private renderer: MjcfRenderer | null = null;
  private controller: PracticeController | null = null;
  private raf = 0;
  private seqOut = 0;
  private seqIn = 0;
  private lastCmdSeq = 0;
  private estopped = false;
  private lastWarnDamp = 0;
  private closed = false;

  constructor(asset: SimAssetFiles, assetName: string) {
    this.asset = asset;
    this.assetName = assetName;
    this.sessionId = `wasm_${Math.random().toString(36).slice(2, 8)}`;
  }

  private emit(msg: ServerMsg) {
    for (const fn of this.listeners) fn(msg);
  }

  async connect(): Promise<HelloAckMsg["payload"]> {
    const engine = await SimEngine.create(this.asset);
    if (this.closed) {
      engine.dispose();
      throw new Error("LocalTransport closed");
    }
    this.engine = engine;
    this.renderer = new MjcfRenderer(engine);
    this.controller = new PracticeController(engine, PRACTICE_LIMITS);

    let lastTime = performance.now();
    let lastEmit = 0;
    const tick = (now: number) => {
      if (this.closed || !this.controller || !this.renderer) return;
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      const state = this.controller.step(dt, this.lastCmdSeq, this.estopped, now);
      this.renderer.syncFromEngine();
      this.renderer.render();

      if (now - lastEmit >= 50) {
        lastEmit = now;
        this.emit({
          v: CONTRACT_VERSION,
          type: "teleop.state",
          seq: ++this.seqIn,
          ts: Date.now(),
          payload: state,
        });
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);

    return {
      sessionId: this.sessionId,
      backend: "wasm",
      model: this.assetName,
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
    };
  }

  attachCanvas(canvas: HTMLCanvasElement, view: "scene" | "ego") {
    this.renderer?.attach(canvas, view);
  }

  resize() {
    this.renderer?.resize();
  }

  setSimulatedLatency(ms: number) {
    this.controller?.setSimulatedLatency(ms);
  }

  sendCmd(c: CmdMsg["payload"]): number {
    this.seqOut += 1;
    this.lastCmdSeq = this.seqOut;
    if (this.controller) {
      const moving = Math.abs(c.loco.vx) > 0.01 || Math.abs(c.loco.vy) > 0.01 || Math.abs(c.loco.wz) > 0.01;
      if (c.deadman && moving && this.controller.fsm !== "walk" && !this.estopped) {
        const now = performance.now();
        if (now - this.lastWarnDamp > 2000) {
          this.lastWarnDamp = now;
          this.emit({
            v: CONTRACT_VERSION,
            type: "sys.event",
            seq: ++this.seqIn,
            ts: Date.now(),
            payload: {
              level: "warn",
              source: "A",
              msg:
                this.controller.fsm === "damp"
                  ? "当前为阻尼状态，需先站立（A / X）再进入行走（X / C）"
                  : `当前为 ${this.controller.fsm} 状态，请先切换到行走（walk）`,
            },
          });
        }
      }
      this.controller.enqueueCmd(c);
    }
    return this.seqOut;
  }

  async requestFsm(target: LocoFsm): Promise<FsmAckMsg["payload"]> {
    const reqId = `f-${Date.now()}`;
    if (this.estopped) {
      return { reqId, ok: false, code: "ESTOP_LATCHED", message: "急停已锁存，请先复位" };
    }
    const res = this.controller?.requestFsm(target) ?? {
      ok: false,
      code: "INTERNAL",
      message: "仿真未就绪",
    };
    return { reqId, ...res };
  }

  requestControl(): void {
    this.emit({
      v: CONTRACT_VERSION,
      type: "control.granted",
      seq: ++this.seqIn,
      ts: Date.now(),
      payload: { holder: "local" },
    });
  }

  releaseControl(): void {
    this.emit({
      v: CONTRACT_VERSION,
      type: "control.revoked",
      seq: ++this.seqIn,
      ts: Date.now(),
      payload: { holder: null, reason: "user_release" },
    });
  }

  async estop(_source: EstopMsg["payload"]["source"]): Promise<EstopAckMsg["payload"]> {
    this.estopped = true;
    return { reqId: `e-${Date.now()}`, hops: { a: true, b: true }, latched: true };
  }

  async resetEstop(): Promise<EstopResetAckMsg["payload"]> {
    this.estopped = false;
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
    this.renderer?.dispose();
    this.engine?.dispose();
    this.renderer = null;
    this.engine = null;
    this.controller = null;
    this.listeners.clear();
  }
}
