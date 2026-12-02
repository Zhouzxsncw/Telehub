import type { LocoLimits, LocoMode } from "@/lib/contract/types";
import { AXES, DEFAULT_DEADZONE, KEYS, MVP_MAX_SPEED, PAD } from "./mapping";
import type { InputSnapshot } from "./sampler";

export type IntentEvent =
  | "fsmDamp"
  | "fsmStand"
  | "fsmWalk"
  | "motionWave"
  | "stop"
  | "estop";

export type TeleopIntent = {
  deadman: boolean;
  mode: LocoMode;
  movement: [number, number, number];
  facing: [number, number, number];
  facingYaw: number;
  speed: number;
  loco: { vx: number; vy: number; wz: number };
  arm: { upDown: number; leftRight: number };
  speedLevel: 0 | 1 | 2;
  events: IntentEvent[];
  source: "gamepad" | "keyboard" | "none";
};

const SPEED_FACTORS = [0.375, 0.6875, 1.0] as const;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const curve = (v: number, deadzone: number, expo: number) => {
  const a = Math.abs(v);
  if (a <= deadzone) return 0;
  const normalized = (a - deadzone) / (1 - deadzone);
  return Math.sign(v) * normalized ** expo;
};

export function createIntentReader(opts: {
  limits: LocoLimits;
  deadzone?: number;
  expo?: number;
  dpadControlsArm?: boolean;
}) {
  let limits = opts.limits;
  const deadzone = opts.deadzone ?? DEFAULT_DEADZONE;
  const expo = opts.expo ?? 1.6;
  const dpadControlsArm = opts.dpadControlsArm ?? false;
  let speedLevel: 0 | 1 | 2 = 1;
  let previous = new Set<string>();
  let facingYaw = 0;
  let lastNow = 0;

  const edge = (active: boolean, name: string) => active && !previous.has(name);

  return {
    read(snapshot: InputSnapshot, now = performance.now()): TeleopIntent {
      const dt = lastNow > 0 ? clamp((now - lastNow) / 1000, 0, 0.15) : 0;
      lastNow = now;

      const pad = snapshot.pad;
      const hasPad = !!pad?.connected;
      const keys = snapshot.keys;
      const button = (i: number) => !!pad?.buttons[i]?.pressed;
      // §6.2: RT deadman threshold button[7].value > 0.5
      const trigger = (i: number) => (pad?.buttons[i]?.value ?? 0) > 0.5 || button(i);
      const padAxes = hasPad ? pad.axes : [];

      const padActive =
        hasPad &&
        (trigger(PAD.deadman) ||
          padAxes.some((v) => Math.abs(v) > deadzone) ||
          pad.buttons.some((b) => b.pressed));

      const source: TeleopIntent["source"] = padActive
        ? "gamepad"
        : keys.size > 0
          ? "keyboard"
          : hasPad
            ? "gamepad"
            : "none";

      // RT (buttons[7] > 0.5) or Shift as deadman
      const deadman =
        !snapshot.focusLost &&
        (hasPad ? trigger(PAD.deadman) || keys.has(KEYS.deadman) : keys.has(KEYS.deadman));

      const readAxis = (axisIndex: number, posKey: string, negKey: string, invert = true) => {
        const keyVal = (keys.has(posKey) ? 1 : 0) - (keys.has(negKey) ? 1 : 0);
        if (hasPad) {
          const padVal = curve((padAxes[axisIndex] ?? 0) * (invert ? -1 : 1), deadzone, expo);
          if (Math.abs(padVal) > 0) return padVal;
        }
        return curve(keyVal, deadzone, expo);
      };

      const speedKeys = ["1", "2", "3"];
      for (let i = 0; i < speedKeys.length; i += 1) {
        if (edge(keys.has(speedKeys[i]), `speed${i}`)) speedLevel = i as 0 | 1 | 2;
      }
      if (!dpadControlsArm && hasPad && edge(button(PAD.speedUp), "speedUp")) {
        speedLevel = Math.min(2, speedLevel + 1) as 0 | 1 | 2;
      }
      if (!dpadControlsArm && hasPad && edge(button(PAD.speedDown), "speedDown")) {
        speedLevel = Math.max(0, speedLevel - 1) as 0 | 1 | 2;
      }

      const events: IntentEvent[] = [];
      const lbRbEstop = hasPad && button(PAD.estopL) && button(PAD.estopR);
      const keyEstop = keys.has(KEYS.estop);
      const wavePressed =
        (hasPad && button(PAD.motionWave)) ||
        keys.has(KEYS.motionWave) ||
        keys.has(KEYS.motionWaveAlt);

      const mappings: [boolean, string, IntentEvent][] = [
        [wavePressed, "motionWave", "motionWave"],
        [hasPad && button(PAD.stop), "stop", "stop"],
        [(hasPad && button(PAD.fsmDamp)) || keys.has(KEYS.fsmDamp), "fsmDamp", "fsmDamp"],
        [(hasPad && button(PAD.fsmStand)) || keys.has(KEYS.fsmStand), "fsmStand", "fsmStand"],
        [(hasPad && button(PAD.fsmWalk)) || keys.has(KEYS.fsmWalk), "fsmWalk", "fsmWalk"],
        [lbRbEstop || keyEstop, "estop", "estop"],
      ];
      for (const [active, name, event] of mappings) {
        if (edge(active, name)) events.push(event);
      }

      const activeActions = new Set<string>();
      for (let i = 0; i < speedKeys.length; i += 1) {
        if (keys.has(speedKeys[i])) activeActions.add(`speed${i}`);
      }
      if (hasPad && button(PAD.speedUp)) activeActions.add("speedUp");
      if (hasPad && button(PAD.speedDown)) activeActions.add("speedDown");
      for (const [active, name] of mappings) {
        if (active) activeActions.add(name);
      }
      previous = activeActions;

      const maxSpeed = limits.maxSpeed ?? MVP_MAX_SPEED;
      const factor = SPEED_FACTORS[speedLevel];
      const normX = readAxis(AXES.vx, KEYS.fwd, KEYS.back, true);
      const normY = readAxis(AXES.vy, KEYS.left, KEYS.right, true);
      const normW = readAxis(AXES.wz, KEYS.turnL, KEYS.turnR, true);

      let mode: LocoMode = 0;
      let movement: [number, number, number] = [0, 0, 0];
      let speed = 0;
      let vx = 0;
      let vy = 0;
      let wz = 0;

      if (deadman) {
        const mag = Math.min(1, Math.hypot(normX, normY));
        if (mag > 0.01) {
          movement = [normX / mag, normY / mag, 0];
          // MVP 统一 mode:1 且 speed ∈ [0.1, 0.8] m/s（B 端透传不夹取，限幅在 A/浏览器端）
          const mappedSpeed = clamp(0.1 + mag * (factor * maxSpeed - 0.1), 0.1, Math.min(0.8, maxSpeed));
          speed = mappedSpeed;
          mode = 1;
          vx = clamp(movement[0] * speed, -limits.vx, limits.vx);
          vy = clamp(movement[1] * speed, -limits.vy, limits.vy);
        }
        wz = clamp(normW * factor * limits.wz, -limits.wz, limits.wz);
        if (Math.abs(wz) > 1e-4 && dt > 0) {
          facingYaw += wz * dt;
        }
      }

      const facing: [number, number, number] = [Math.cos(facingYaw), Math.sin(facingYaw), 0];

      // 十字键 / 方向键控制右手肘上下 (+1上/-1下) 与左右 (+1左/-1右)，失焦时归零
      const padArmUp = hasPad && dpadControlsArm && button(PAD.dpadUp) ? 1 : 0;
      const padArmDown = hasPad && dpadControlsArm && button(PAD.dpadDown) ? 1 : 0;
      const padArmLeft = hasPad && dpadControlsArm && button(PAD.dpadLeft) ? 1 : 0;
      const padArmRight = hasPad && dpadControlsArm && button(PAD.dpadRight) ? 1 : 0;
      const keyArmUp = keys.has(KEYS.armUp) ? 1 : 0;
      const keyArmDown = keys.has(KEYS.armDown) ? 1 : 0;
      const keyArmLeft = keys.has(KEYS.armLeft) ? 1 : 0;
      const keyArmRight = keys.has(KEYS.armRight) ? 1 : 0;

      const arm = snapshot.focusLost
        ? { upDown: 0, leftRight: 0 }
        : {
            upDown: clamp((padArmUp || keyArmUp) - (padArmDown || keyArmDown), -1, 1),
            leftRight: clamp((padArmLeft || keyArmLeft) - (padArmRight || keyArmRight), -1, 1),
          };

      return {
        deadman,
        mode,
        movement,
        facing,
        facingYaw,
        speed,
        loco: { vx, vy, wz },
        arm,
        speedLevel,
        events,
        source,
      };
    },
    setLimits(next: LocoLimits) {
      limits = next;
    },
    setSpeedLevel(next: 0 | 1 | 2) {
      speedLevel = next;
    },
    getSpeedLevel(): 0 | 1 | 2 {
      return speedLevel;
    },
    resetFacing(yaw = 0) {
      facingYaw = yaw;
    },
  };
}

export type IntentReader = ReturnType<typeof createIntentReader>;
