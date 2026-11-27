import type { CmdMsg, LocoFsm, LocoLimits, TeleopStatePayload } from "@/lib/contract/types";
import type { SimEngine } from "./engine";

// 待与真机 limits 对齐
export const PRACTICE_LIMITS: LocoLimits = {
  vx: 0.6,
  vy: 0.3,
  wz: 0.8,
  ax: 1.0,
  awz: 2.0,
};

const ALLOWED_TRANSITIONS: Record<LocoFsm, LocoFsm[]> = {
  zero_torque: ["damp"],
  damp: ["stand"],
  stand: ["walk", "damp", "sit"],
  walk: ["stand", "damp"],
  sit: ["stand", "damp"],
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function ramp(cur: number, target: number, maxRate: number, dt: number): [number, boolean] {
  const maxDelta = maxRate * dt;
  const diff = target - cur;
  if (Math.abs(diff) <= maxDelta) return [target, false];
  return [cur + Math.sign(diff) * maxDelta, true];
}

export class PracticeController {
  readonly limits: LocoLimits;
  fsm: LocoFsm = "damp";

  private readonly engine: SimEngine;
  private readonly freeAdr: number;
  private readonly standZ: number;
  private readonly targets: number[];
  private readonly hipPitchL: number;
  private readonly hipPitchR: number;
  private readonly kneeL: number;
  private readonly kneeR: number;

  private x = 0;
  private y = 0;
  private z: number;
  private yaw = 0;
  private vx = 0;
  private vy = 0;
  private wz = 0;
  private gaitPhase = 0;
  private simLatencyMs = 0;
  private cmdQueue: { at: number; cmd: CmdMsg["payload"] }[] = [];
  private activeCmd: CmdMsg["payload"] | null = null;

  constructor(engine: SimEngine, limits: LocoLimits = PRACTICE_LIMITS) {
    this.engine = engine;
    this.limits = limits;
    this.freeAdr = engine.freeJointQposAdr();

    const q0 = engine.qpos0();
    if (this.freeAdr >= 0 && q0.length >= this.freeAdr + 7) {
      this.x = q0[this.freeAdr];
      this.y = q0[this.freeAdr + 1];
      this.standZ = q0[this.freeAdr + 2] || 0.79;
    } else {
      this.standZ = 0.79;
    }
    this.z = Math.max(0.35, this.standZ - 0.25);

    this.targets = new Array(engine.stats.nu).fill(0);
    const names = engine.actuatorNames();
    this.hipPitchL = names.findIndex((n) => /left.*hip.*pitch/i.test(n));
    this.hipPitchR = names.findIndex((n) => /right.*hip.*pitch/i.test(n));
    this.kneeL = names.findIndex((n) => /left.*knee/i.test(n));
    this.kneeR = names.findIndex((n) => /right.*knee/i.test(n));
  }

  setSimulatedLatency(ms: number) {
    this.simLatencyMs = Math.max(0, ms);
    this.cmdQueue = [];
  }

  getSimulatedLatency(): number {
    return this.simLatencyMs;
  }

  enqueueCmd(cmd: CmdMsg["payload"], now = performance.now()) {
    if (this.simLatencyMs <= 0) {
      this.activeCmd = cmd;
      return;
    }
    this.cmdQueue.push({ at: now + this.simLatencyMs, cmd });
    if (this.cmdQueue.length > 64) this.cmdQueue.shift();
  }

  requestFsm(target: LocoFsm): { ok: boolean; code?: string; message?: string } {
    if (target === this.fsm) return { ok: true };
    const allowed = ALLOWED_TRANSITIONS[this.fsm] ?? [];
    if (!allowed.includes(target)) {
      const hint =
        this.fsm === "damp" && target === "walk"
          ? "需先站立（stand）再进入行走"
          : `当前状态 ${this.fsm} 不允许切换至 ${target}`;
      return { ok: false, code: "FSM_TRANSITION_DENIED", message: hint };
    }
    this.fsm = target;
    return { ok: true };
  }

  step(
    dt: number,
    lastCmdSeq: number,
    estopped: boolean,
    now = performance.now(),
  ): TeleopStatePayload {
    const safeDt = Math.min(Math.max(dt, 0.001), 0.05);

    while (this.cmdQueue.length > 0 && this.cmdQueue[0].at <= now) {
      this.activeCmd = this.cmdQueue.shift()!.cmd;
    }
    const cmd = this.activeCmd;

    if (estopped) {
      this.fsm = "damp";
      this.vx = 0;
      this.vy = 0;
      this.wz = 0;
    }

    const rawVx = cmd && cmd.deadman ? cmd.loco.vx : 0;
    const rawVy = cmd && cmd.deadman ? cmd.loco.vy : 0;
    const rawWz = cmd && cmd.deadman ? cmd.loco.wz : 0;

    const wantVx = !estopped && this.fsm === "walk" ? clamp(rawVx, -this.limits.vx, this.limits.vx) : 0;
    const wantVy = !estopped && this.fsm === "walk" ? clamp(rawVy, -this.limits.vy, this.limits.vy) : 0;
    const wantWz = !estopped && this.fsm === "walk" ? clamp(rawWz, -this.limits.wz, this.limits.wz) : 0;

    const [nvx, clampedX] = ramp(this.vx, wantVx, this.limits.ax, safeDt);
    const [nvy, clampedY] = ramp(this.vy, wantVy, this.limits.ax, safeDt);
    const [nwz, clampedW] = ramp(this.wz, wantWz, this.limits.awz, safeDt);
    this.vx = nvx;
    this.vy = nvy;
    this.wz = nwz;

    const clamped: ("vx" | "vy" | "wz")[] = [];
    if (clampedX || Math.abs(rawVx) > this.limits.vx + 1e-4) clamped.push("vx");
    if (clampedY || Math.abs(rawVy) > this.limits.vy + 1e-4) clamped.push("vy");
    if (clampedW || Math.abs(rawWz) > this.limits.wz + 1e-4) clamped.push("wz");

    // Integrate kinematic base pose
    this.yaw += this.wz * safeDt;
    const c = Math.cos(this.yaw);
    const s = Math.sin(this.yaw);
    this.x += (this.vx * c - this.vy * s) * safeDt;
    this.y += (this.vx * s + this.vy * c) * safeDt;

    // Smooth standing / crouch height
    const targetZ =
      this.fsm === "stand" || this.fsm === "walk"
        ? this.standZ
        : Math.max(0.35, this.standZ - 0.25);
    const [nz] = ramp(this.z, targetZ, 0.25, safeDt);
    this.z = nz;

    const halfYaw = this.yaw * 0.5;
    const qw = Math.cos(halfYaw);
    const qz = Math.sin(halfYaw);

    // Kinematic gait animation for legs when walking
    const speedMag = Math.hypot(this.vx, this.vy, this.wz * 0.4);
    this.targets.fill(0);
    if (this.fsm === "walk" && speedMag > 0.02) {
      this.gaitPhase += safeDt * 1.8 * Math.PI * 2;
      const amp = Math.min(0.32, speedMag * 0.45);
      const swingL = Math.sin(this.gaitPhase) * amp;
      const swingR = Math.sin(this.gaitPhase + Math.PI) * amp;
      if (this.hipPitchL >= 0) this.targets[this.hipPitchL] = swingL;
      if (this.hipPitchR >= 0) this.targets[this.hipPitchR] = swingR;
      if (this.kneeL >= 0) this.targets[this.kneeL] = Math.max(0, -swingL) * 1.1;
      if (this.kneeR >= 0) this.targets[this.kneeR] = Math.max(0, -swingR) * 1.1;
    } else if (this.fsm === "damp" || this.fsm === "sit") {
      if (this.hipPitchL >= 0) this.targets[this.hipPitchL] = -0.35;
      if (this.hipPitchR >= 0) this.targets[this.hipPitchR] = -0.35;
      if (this.kneeL >= 0) this.targets[this.kneeL] = 0.7;
      if (this.kneeR >= 0) this.targets[this.kneeR] = 0.7;
    }

    const writeBase = () => {
      if (this.freeAdr >= 0) {
        this.engine.setQpos(this.freeAdr, [this.x, this.y, this.z, qw, 0, 0, qz]);
        this.engine.zeroQvel(0, 6);
      }
    };

    writeBase();
    this.engine.step(safeDt, this.targets);
    writeBase();
    this.engine.forward();

    return {
      lastCmdSeq,
      backend: "wasm",
      clock: { a: Date.now() },
      loco: {
        fsm: this.fsm,
        allowed: estopped ? [] : ALLOWED_TRANSITIONS[this.fsm] ?? [],
        cmdVel: [rawVx, rawVy, rawWz],
        appliedVel: [this.vx, this.vy, this.wz],
        measVel: [this.vx, this.vy, this.wz],
      },
      base: {
        pos: [this.x, this.y, this.z],
        quat: [qw, 0, 0, qz],
        rpy: [0, 0, this.yaw],
      },
      safety: {
        clamped,
        attitude: { roll: 0, pitch: 0, limit: 0.35 },
        watchdog: { a_b: "unknown", b_c: "unknown" },
      },
      links: {},
      robot: { battery: 1.0, tempMaxC: 36, hardwareEstop: false },
    };
  }
}
