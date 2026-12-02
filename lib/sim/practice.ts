import type { CmdMsg, LocoFsm, LocoLimits, TeleopStatePayload } from "@/lib/contract/types";
import type { SimEngine } from "./engine";

// v1.2 MVP limits: speed <= 0.8 m/s
export const PRACTICE_LIMITS: LocoLimits = {
  vx: 0.8,
  vy: 0.5,
  wz: 0.8,
  ax: 1.0,
  awz: 2.0,
  maxSpeed: 0.8,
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
  fsm: LocoFsm = "stand"; // 默认站立方便直接练手与挥手

  private readonly engine: SimEngine;
  private readonly freeAdr: number;
  private readonly standZ: number;
  private readonly targets: number[];
  private readonly hipPitchL: number;
  private readonly hipPitchR: number;
  private readonly kneeL: number;
  private readonly kneeR: number;
  private readonly rShoulderPitch: number;
  private readonly rShoulderRoll: number;
  private readonly rShoulderYaw: number;
  private readonly rElbow: number;

  // 右手肘手动控制目标角（WASM 十字键 / 方向键）
  private rElbowTarget = 0;
  private rShoulderPitchTarget = 0;
  private rShoulderYawTarget = 0;
  private rShoulderRollTarget = 0;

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

  // Upper-body wave motion playback with smooth blend_sec
  private motionActive = false;
  private motionElapsed = 0;
  private motionDuration = 3.2;
  private motionBlend = 0.5;
  private motionClip = "wave";
  private onMotionDone?: (clipId: string, status: "completed" | "canceled") => void;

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
    this.z = this.standZ;

    this.targets = new Array(engine.stats.nu).fill(0);
    const names = engine.actuatorNames();
    this.hipPitchL = names.findIndex((n) => /left.*hip.*pitch/i.test(n));
    this.hipPitchR = names.findIndex((n) => /right.*hip.*pitch/i.test(n));
    this.kneeL = names.findIndex((n) => /left.*knee/i.test(n));
    this.kneeR = names.findIndex((n) => /right.*knee/i.test(n));
    this.rShoulderPitch = names.findIndex((n) => /right.*shoulder.*pitch/i.test(n));
    this.rShoulderRoll = names.findIndex((n) => /right.*shoulder.*roll/i.test(n));
    this.rShoulderYaw = names.findIndex((n) => /right.*shoulder.*yaw/i.test(n));
    this.rElbow = names.findIndex((n) => /right.*elbow/i.test(n));
  }

  reset() {
    this.x = 0;
    this.y = 0;
    this.z = this.standZ;
    this.yaw = 0;
    this.vx = 0;
    this.vy = 0;
    this.wz = 0;
    this.gaitPhase = 0;
    this.fsm = "stand";
    this.motionActive = false;
    this.rElbowTarget = 0;
    this.rShoulderPitchTarget = 0;
    this.rShoulderYawTarget = 0;
    this.rShoulderRollTarget = 0;
    this.cmdQueue = [];
    this.activeCmd = null;
  }

  startMotion(
    clipId: string,
    blendSec = 0.5,
    onDone?: (clipId: string, status: "completed" | "canceled") => void,
  ): { ok: boolean; durationSec?: number; reason?: string } {
    if (this.motionActive) return { ok: false, reason: "busy" };
    if (Math.hypot(this.vx, this.vy, this.wz) > 0.05) return { ok: false, reason: "not_standing" };
    if (clipId !== "wave") return { ok: false, reason: "clip_not_found" };
    this.motionActive = true;
    this.motionClip = clipId;
    this.motionBlend = Math.max(0.1, blendSec);
    this.motionDuration = 2.2 + this.motionBlend * 2;
    this.motionElapsed = 0;
    this.onMotionDone = onDone;
    return { ok: true, durationSec: this.motionDuration };
  }

  cancelMotion() {
    if (!this.motionActive) return;
    this.motionActive = false;
    this.onMotionDone?.(this.motionClip, "canceled");
  }

  setSimulatedLatency(ms: number) {
    this.simLatencyMs = Math.max(0, ms);
    this.cmdQueue = [];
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
      return {
        ok: false,
        code: "FSM_TRANSITION_DENIED",
        message: `${this.fsm} 不允许切至 ${target}`,
      };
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
      if (this.motionActive) this.cancelMotion();
    }

    const rawVx = cmd && cmd.deadman ? cmd.loco.vx : 0;
    const rawVy = cmd && cmd.deadman ? cmd.loco.vy : 0;
    const rawWz = cmd && cmd.deadman ? cmd.loco.wz : 0;

    // Auto-switch stand <-> walk when SONIC mode > 0 in practice
    if (!estopped && !this.motionActive && cmd?.deadman && (cmd.mode > 0 || Math.abs(rawWz) > 0.02)) {
      if (this.fsm === "stand") this.fsm = "walk";
    } else if (!estopped && this.fsm === "walk" && Math.hypot(this.vx, this.vy, this.wz) < 0.02 && (!cmd?.deadman || cmd.mode === 0)) {
      this.fsm = "stand";
    }

    const canMove = !estopped && !this.motionActive && this.fsm === "walk";
    const wantVx = canMove ? clamp(rawVx, -this.limits.vx, this.limits.vx) : 0;
    const wantVy = canMove ? clamp(rawVy, -this.limits.vy, this.limits.vy) : 0;
    const wantWz = canMove ? clamp(rawWz, -this.limits.wz, this.limits.wz) : 0;

    const [nvx, clampedX] = ramp(this.vx, wantVx, this.limits.ax, safeDt);
    const [nvy, clampedY] = ramp(this.vy, wantVy, this.limits.ax, safeDt);
    const [nwz, clampedW] = ramp(this.wz, wantWz, this.limits.awz, safeDt);
    this.vx = nvx;
    this.vy = nvy;
    this.wz = nwz;

    const clamped: ("vx" | "vy" | "wz")[] = [];
    if (clampedX) clamped.push("vx");
    if (clampedY) clamped.push("vy");
    if (clampedW) clamped.push("wz");

    this.yaw += this.wz * safeDt;
    const c = Math.cos(this.yaw);
    const s = Math.sin(this.yaw);
    this.x += (this.vx * c - this.vy * s) * safeDt;
    this.y += (this.vx * s + this.vy * c) * safeDt;

    const targetZ =
      this.fsm === "stand" || this.fsm === "walk"
        ? this.standZ
        : Math.max(0.35, this.standZ - 0.25);
    const [nz] = ramp(this.z, targetZ, 0.25, safeDt);
    this.z = nz;

    const halfYaw = this.yaw * 0.5;
    const qw = Math.cos(halfYaw);
    const qz = Math.sin(halfYaw);

    this.targets.fill(0);
    const speedMag = Math.hypot(this.vx, this.vy, this.wz * 0.4);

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

    // Smoothly blended upper-body wave motion, or manual right-elbow control (D-pad / Arrow keys)
    if (this.motionActive) {
      this.motionElapsed += safeDt;
      if (this.motionElapsed >= this.motionDuration) {
        this.motionActive = false;
        this.onMotionDone?.(this.motionClip, "completed");
      } else {
        const b = this.motionBlend;
        const wIn = Math.min(1, this.motionElapsed / b);
        const wOut = Math.min(1, (this.motionDuration - this.motionElapsed) / b);
        const blend = Math.min(wIn, wOut);
        const wave = Math.sin(this.motionElapsed * 5.0) * 0.4;
        if (this.rShoulderPitch >= 0) this.targets[this.rShoulderPitch] = -1.4 * blend;
        if (this.rShoulderRoll >= 0) this.targets[this.rShoulderRoll] = (-0.55 + wave * 0.5) * blend;
        if (this.rElbow >= 0) this.targets[this.rElbow] = (0.7 + wave) * blend;
      }
    } else if (!estopped) {
      const ud = cmd?.arm?.upDown ?? 0;
      const lr = cmd?.arm?.leftRight ?? 0;
      const armRate = 1.6;
      if (ud !== 0) {
        // axis="0 1 0": 负方向抬起、正方向下放
        this.rElbowTarget = clamp(
          this.rElbowTarget - ud * armRate * safeDt,
          this.rElbow >= 0 ? this.engine.ctrlMin[this.rElbow] : -1.0,
          this.rElbow >= 0 ? this.engine.ctrlMax[this.rElbow] : 2.0,
        );
        this.rShoulderPitchTarget = clamp(
          this.rShoulderPitchTarget - ud * armRate * 0.55 * safeDt,
          -2.2,
          0.6,
        );
      }
      if (lr !== 0) {
        // axis="0 0 1" yaw: 正方向向左、负方向向右；耦合少量 shoulder_roll 让左右摆动更自然
        this.rShoulderYawTarget = clamp(
          this.rShoulderYawTarget + lr * armRate * safeDt,
          this.rShoulderYaw >= 0 ? this.engine.ctrlMin[this.rShoulderYaw] : -1.8,
          this.rShoulderYaw >= 0 ? this.engine.ctrlMax[this.rShoulderYaw] : 1.8,
        );
        this.rShoulderRollTarget = clamp(
          this.rShoulderRollTarget + lr * armRate * 0.4 * safeDt,
          -1.4,
          0.3,
        );
      }
      if (this.rElbow >= 0) this.targets[this.rElbow] = this.rElbowTarget;
      if (this.rShoulderPitch >= 0) this.targets[this.rShoulderPitch] = this.rShoulderPitchTarget;
      if (this.rShoulderYaw >= 0) this.targets[this.rShoulderYaw] = this.rShoulderYawTarget;
      if (this.rShoulderRoll >= 0) this.targets[this.rShoulderRoll] = this.rShoulderRollTarget;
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
      policy_live: true,
      motion_active: this.motionActive,
      clock: { a: Date.now() },
      loco: {
        fsm: this.fsm,
        mode: speedMag > 0.02 ? 1 : 0,
        allowed: estopped ? [] : ALLOWED_TRANSITIONS[this.fsm] ?? [],
        cmdVel: [rawVx, rawVy, rawWz],
        appliedVel: [this.vx, this.vy, this.wz],
        measVel: [this.vx, this.vy, this.wz],
        facing: [Math.cos(this.yaw), Math.sin(this.yaw), 0],
      },
      base: {
        pos: [this.x, this.y, this.z],
        vel: [this.vx, this.vy, 0],
        quat: [qw, 0, 0, qz],
        rpy: [0, 0, this.yaw],
      },
      imu: { quat: [qw, 0, 0, qz], omega: [0, 0, this.wz], ts: Date.now() / 1000 },
      safety: {
        clamped,
        attitude: { roll: 0, pitch: 0, limit: 0.35, gravity_z: -1.0 },
        watchdog: { a_b: "unknown", b_c: "unknown" },
      },
      links: {},
      robot: { battery: 1.0, tempMaxC: 36, hardwareEstop: false },
    };
  }
}
