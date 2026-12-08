import type { LocoLimits, LocoMode, TeleopProfile } from "@/lib/contract/types";
import {
  AXES,
  DEFAULT_DEADZONE,
  KEYS,
  LOCOMOTION_MODE_NAMES,
  LocomotionModeId,
  MVP_MAX_SPEED,
  PAD,
} from "./mapping";
import type { InputSnapshot } from "./sampler";

export type IntentEvent =
  | "fsmDamp"
  | "fsmStand"
  | "fsmWalk"
  | "motionWave"
  | "softPause"
  | "rampConfirm"
  | "stop"
  | "estop";

export type TeleopIntent = {
  deadman: boolean;
  mode: LocoMode;
  modeName?: string;
  motionSet?: 0 | 1 | 2 | 3;
  movement: [number, number, number];
  facing: [number, number, number];
  facingYaw: number;
  speed: number;
  height?: number;
  microStep?: boolean;
  loco: { vx: number; vy: number; wz: number };
  arm: { upDown: number; leftRight: number };
  speedLevel: 0 | 1 | 2;
  events: IntentEvent[];
  source: "gamepad" | "keyboard" | "none";
};

type MotionSetId = 0 | 1 | 2 | 3;

const SAFE_MOTION_SETS: Record<number, readonly number[]> = {
  0: [LocomotionModeId.SLOW_WALK, LocomotionModeId.WALK],
  1: [LocomotionModeId.IDLE_SQUAT],
};

const FULL_MOTION_SETS: Record<number, readonly number[]> = {
  0: [LocomotionModeId.SLOW_WALK, LocomotionModeId.WALK, LocomotionModeId.RUN],
  1: [
    LocomotionModeId.IDLE_SQUAT,
    LocomotionModeId.IDLE_KNEEL_TWO_LEGS,
    LocomotionModeId.IDLE_KNEEL,
    LocomotionModeId.CRAWLING,
    LocomotionModeId.ELBOW_CRAWLING,
  ],
  2: [LocomotionModeId.IDLE_BOXING],
  3: [
    LocomotionModeId.STEALTH_WALK,
    LocomotionModeId.INJURED_WALK,
    LocomotionModeId.LEDGE_WALKING,
    LocomotionModeId.OBJECT_CARRYING,
    LocomotionModeId.STEALTH_WALK_2,
    LocomotionModeId.HAPPY_DANCE_WALK,
    LocomotionModeId.ZOMBIE_WALK,
    LocomotionModeId.GUN_WALK,
    LocomotionModeId.SCARE_WALK,
  ],
};

const SQUAT_HEIGHT_MODES = new Set<number>([
  LocomotionModeId.IDLE_SQUAT,
  LocomotionModeId.IDLE_KNEEL_TWO_LEGS,
  LocomotionModeId.IDLE_KNEEL,
]);

const STATIC_POSTURE_MODES = new Set<number>([
  LocomotionModeId.IDLE,
  LocomotionModeId.IDLE_SQUAT,
  LocomotionModeId.IDLE_KNEEL_TWO_LEGS,
  LocomotionModeId.IDLE_KNEEL,
  LocomotionModeId.IDLE_LYING_FACE_DOWN,
  LocomotionModeId.IDLE_BOXING,
]);

const SPEED_LIMITS_SAFE: Record<number, [number, number]> = {
  [LocomotionModeId.SLOW_WALK]: [0.2, 0.65],
  [LocomotionModeId.WALK]: [0.45, 0.8],
};

const SPEED_LIMITS_FULL: Record<number, [number, number]> = {
  [LocomotionModeId.SLOW_WALK]: [0.2, 0.65],
  [LocomotionModeId.WALK]: [0.45, 1.2],
  [LocomotionModeId.RUN]: [0.8, 2.5],
  [LocomotionModeId.CRAWLING]: [0.15, 0.5],
  [LocomotionModeId.ELBOW_CRAWLING]: [0.15, 0.45],
  [LocomotionModeId.WALK_BOXING]: [0.2, 0.7],
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const curve = (v: number, deadzone: number, expo: number) => {
  const a = Math.abs(v);
  if (a <= deadzone) return 0;
  const normalized = (a - deadzone) / (1 - deadzone);
  return Math.sign(v) * normalized ** expo;
};

export function createIntentReader(opts: {
  limits: LocoLimits;
  profile?: TeleopProfile;
  deadzone?: number;
  expo?: number;
  dpadControlsArm?: boolean;
}) {
  let limits = opts.limits;
  let profile: TeleopProfile = opts.profile ?? "safe";
  const deadzone = opts.deadzone ?? DEFAULT_DEADZONE;
  const expo = opts.expo ?? 1.6;
  const dpadControlsArm = opts.dpadControlsArm ?? false;

  let motionSet: MotionSetId = 0;
  const setIndex: Record<MotionSetId, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
  let targetSpeed = 0.55;
  let speedLevel: 0 | 1 | 2 = 1;
  let squatHeight = 0.78;
  let boxingActionMode: number | null = null;
  let boxingRevertAt = 0;

  let previous = new Set<string>();
  let facingYaw = 0;
  let lastNow = 0;

  const edge = (active: boolean, name: string) => active && !previous.has(name);

  const getMotionSets = () => (profile === "full" ? FULL_MOTION_SETS : SAFE_MOTION_SETS);
  const getHeightRange = (): [number, number] => (profile === "full" ? [0.2, 0.8] : [0.3, 0.8]);
  const getMaxSpeedCap = () =>
    profile === "full" ? 2.5 : Math.min(0.8, limits.maxSpeed ?? MVP_MAX_SPEED);

  const getSpeedBounds = (m: number): [number, number] => {
    const cap = getMaxSpeedCap();
    const table = profile === "full" ? SPEED_LIMITS_FULL : SPEED_LIMITS_SAFE;
    const b = table[m] ?? [0.2, Math.min(0.8, cap)];
    return [Math.min(b[0], cap), Math.min(b[1], cap)];
  };

  const resetToIdleStand = () => {
    motionSet = 0;
    setIndex[0] = 0;
    squatHeight = 0.8;
    boxingActionMode = null;
    boxingRevertAt = 0;
  };

  return {
    read(snapshot: InputSnapshot, now = performance.now()): TeleopIntent {
      const dt = lastNow > 0 ? clamp((now - lastNow) / 1000, 0, 0.15) : 0;
      lastNow = now;

      const pad = snapshot.pad;
      const hasPad = !!pad?.connected;
      const keys = snapshot.keys;
      const button = (i: number) => !!pad?.buttons[i]?.pressed;
      const trigger = (i: number) => (pad?.buttons[i]?.value ?? 0) > 0.5 || button(i);
      const padAxes = hasPad ? pad.axes : [];

      const padActive =
        hasPad &&
        (trigger(PAD.deadman) ||
          trigger(PAD.lt) ||
          padAxes.some((v) => Math.abs(v) > deadzone) ||
          pad.buttons.some((b) => b.pressed));

      const source: TeleopIntent["source"] = padActive
        ? "gamepad"
        : keys.size > 0
          ? "keyboard"
          : hasPad
            ? "gamepad"
            : "none";

      // 死人开关：RT 右扳机（buttons[7] > 0.5）或键盘 Shift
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

      // 全局事件（无需按住 RT）
      const estopPressed = (hasPad && button(PAD.estop)) || keys.has(KEYS.estop);
      const softPausePressed = (hasPad && button(PAD.b)) || keys.has(KEYS.softPause);
      const rampConfirmPressed = (hasPad && button(PAD.start)) || keys.has(KEYS.rampConfirm);

      // 需按住 RT 的组合按键
      const dUp = deadman && ((hasPad && button(PAD.dpadUp)) || keys.has(KEYS.group0));
      const dDown = deadman && ((hasPad && button(PAD.dpadDown)) || keys.has(KEYS.group1));
      const dLeft = deadman && ((hasPad && button(PAD.dpadLeft)) || keys.has(KEYS.group2));
      const dRight = deadman && ((hasPad && button(PAD.dpadRight)) || keys.has(KEYS.group3));
      const btnX = deadman && ((hasPad && button(PAD.x)) || keys.has(KEYS.modePrev));
      const btnY = deadman && ((hasPad && button(PAD.y)) || keys.has(KEYS.modeNext));
      const btnA = deadman && ((hasPad && button(PAD.a)) || keys.has(KEYS.motionWave));
      const btnLb = deadman && ((hasPad && button(PAD.lb)) || keys.has(KEYS.speedOrHeightUp));
      const btnLt = deadman && ((hasPad && trigger(PAD.lt)) || keys.has(KEYS.speedOrHeightDown));
      const btnRb = deadman && ((hasPad && button(PAD.rb)) || keys.has(KEYS.microStep));
      const btnR3 = deadman && ((hasPad && button(PAD.r3)) || keys.has(KEYS.resetFacing));

      const events: IntentEvent[] = [];

      if (edge(estopPressed, "estop")) events.push("estop");
      if (edge(softPausePressed, "softPause")) {
        resetToIdleStand();
        events.push("softPause");
      }
      if (edge(rampConfirmPressed, "rampConfirm")) events.push("rampConfirm");

      // 本地练手键盘 FSM 快捷切换
      if (edge(keys.has(KEYS.fsmDamp), "fsmDamp")) events.push("fsmDamp");
      if (edge(keys.has(KEYS.fsmStand), "fsmStand")) events.push("fsmStand");
      if (edge(keys.has(KEYS.fsmWalk), "fsmWalk")) events.push("fsmWalk");

      const sets = getMotionSets();

      if (deadman) {
        if (edge(btnR3, "r3")) {
          facingYaw = 0;
        }
        if (edge(dUp, "g0") && sets[0]) {
          motionSet = 0;
          boxingActionMode = null;
        } else if (edge(dDown, "g1") && sets[1]) {
          motionSet = 1;
          boxingActionMode = null;
        } else if (edge(dLeft, "g2") && sets[2]) {
          motionSet = 2;
          boxingActionMode = null;
        } else if (edge(dRight, "g3") && sets[3]) {
          motionSet = 3;
          boxingActionMode = null;
        }

        const curModes = sets[motionSet] ?? sets[0];
        if (motionSet === 2 && profile === "full") {
          // 拳击组动作触发
          if (edge(btnY, "y")) {
            boxingActionMode = LocomotionModeId.RANDOM_PUNCH;
            boxingRevertAt = now + 600;
          } else if (edge(btnRb, "rb")) {
            boxingActionMode = LocomotionModeId.RIGHT_PUNCH;
            boxingRevertAt = now + 600;
          } else if (edge(btnLt, "lt")) {
            boxingActionMode = LocomotionModeId.LEFT_HOOK;
            boxingRevertAt = now + 600;
          } else if (edge(btnLb, "lb")) {
            boxingActionMode = LocomotionModeId.RIGHT_HOOK;
            boxingRevertAt = now + 600;
          }
          if (boxingActionMode !== null && now >= boxingRevertAt) {
            boxingActionMode = null;
          }
        } else if (curModes.length > 1) {
          if (edge(btnX, "x")) {
            setIndex[motionSet] = (setIndex[motionSet] - 1 + curModes.length) % curModes.length;
          }
          if (edge(btnY, "y")) {
            setIndex[motionSet] = (setIndex[motionSet] + 1) % curModes.length;
          }
        }
      }

      const normX = readAxis(AXES.vx, KEYS.fwd, KEYS.back, true);
      const normY = readAxis(AXES.vy, KEYS.left, KEYS.right, true);
      const normW = readAxis(AXES.wz, KEYS.turnL, KEYS.turnR, true);
      const stickMag = Math.min(1, Math.hypot(normX, normY));

      // 仅组 0 且原地站稳时，RT + A 触发挥手
      if (deadman && motionSet === 0 && stickMag <= 0.01 && edge(btnA, "waveA")) {
        events.push("motionWave");
      }

      // 更新边沿状态缓存
      const activeActions = new Set<string>();
      const trackList: [boolean, string][] = [
        [estopPressed, "estop"],
        [softPausePressed, "softPause"],
        [rampConfirmPressed, "rampConfirm"],
        [keys.has(KEYS.fsmDamp), "fsmDamp"],
        [keys.has(KEYS.fsmStand), "fsmStand"],
        [keys.has(KEYS.fsmWalk), "fsmWalk"],
        [btnR3, "r3"],
        [dUp, "g0"],
        [dDown, "g1"],
        [dLeft, "g2"],
        [dRight, "g3"],
        [btnX, "x"],
        [btnY, "y"],
        [btnA, "waveA"],
        [btnLb, "lb"],
        [btnLt, "lt"],
        [btnRb, "rb"],
      ];
      for (const [act, name] of trackList) {
        if (act) activeActions.add(name);
      }
      previous = activeActions;

      // 计算当前模式、速度、高度与朝向
      let mode: LocoMode = LocomotionModeId.IDLE;
      let movement: [number, number, number] = [0, 0, 0];
      let speed = 0;
      let height = -1;
      let vx = 0;
      let vy = 0;
      let wz = 0;
      const microStep = deadman && btnRb && motionSet !== 2;

      if (deadman) {
        const curModes = sets[motionSet] ?? sets[0];
        const selectedMode = curModes[setIndex[motionSet] % curModes.length] ?? LocomotionModeId.SLOW_WALK;

        // 连续调速（组 0 / 组 3）或连续调蹲高（组 1）
        if (SQUAT_HEIGHT_MODES.has(selectedMode)) {
          const [minH, maxH] = getHeightRange();
          const hDelta = (btnLb ? 1 : 0) - (btnLt ? 1 : 0);
          if (hDelta !== 0 && dt > 0) {
            squatHeight = clamp(squatHeight + hDelta * 0.25 * dt, minH, maxH);
          } else {
            squatHeight = clamp(squatHeight, minH, maxH);
          }
          height = Number(squatHeight.toFixed(3));
        } else if (motionSet === 0 || motionSet === 3) {
          const [lo, hi] = getSpeedBounds(selectedMode);
          const sDelta = (btnLb ? 1 : 0) - (btnLt ? 1 : 0);
          if (sDelta !== 0 && dt > 0) {
            targetSpeed = clamp(targetSpeed + sDelta * 0.5 * dt, lo, hi);
          } else {
            targetSpeed = clamp(targetSpeed, lo, hi);
          }
          // 同步 speedLevel 供旧 HUD 显示
          speedLevel = targetSpeed <= 0.35 ? 0 : targetSpeed <= 0.65 ? 1 : 2;
        }

        if (motionSet === 2 && profile === "full") {
          if (boxingActionMode !== null) {
            mode = boxingActionMode;
          } else if (btnX && stickMag > 0.01) {
            mode = LocomotionModeId.WALK_BOXING;
            movement = [normX / stickMag, normY / stickMag, 0];
            speed = clamp(stickMag * 0.6, 0.15, 0.7);
          } else {
            mode = LocomotionModeId.IDLE_BOXING;
          }
        } else if (STATIC_POSTURE_MODES.has(selectedMode)) {
          mode = selectedMode;
        } else if (stickMag > 0.01) {
          mode = selectedMode;
          movement = [normX / stickMag, normY / stickMag, 0];
          const [lo, hi] = getSpeedBounds(selectedMode);
          let maxCap = microStep ? Math.min(0.3, hi) : clamp(targetSpeed, lo, hi);
          // 纯侧移限速保护（safe 档 <= 0.45 m/s）
          if (profile === "safe" && Math.abs(movement[1]) > 0.7 && Math.abs(movement[0]) < 0.3) {
            maxCap = Math.min(maxCap, 0.45);
          }
          speed = clamp(0.1 + stickMag * (maxCap - 0.1), 0.1, maxCap);
          vx = clamp(movement[0] * speed, -Math.max(limits.vx, maxCap), Math.max(limits.vx, maxCap));
          vy = clamp(movement[1] * speed, -Math.max(limits.vy, maxCap), Math.max(limits.vy, maxCap));
        } else {
          mode = LocomotionModeId.IDLE;
        }

        const yawLimit = limits.wz || 0.9;
        wz = clamp(normW * (microStep ? 0.5 : 1.0) * yawLimit, -yawLimit, yawLimit);
        if (Math.abs(wz) > 1e-4 && dt > 0) {
          facingYaw += wz * dt;
        }
      }

      const facing: [number, number, number] = [Math.cos(facingYaw), Math.sin(facingYaw), 0];

      // 不按 RT 时，十字键 / 方向键控制右手肘微调（与 RT+十字键切动作组零冲突）
      const padArmAllowed = hasPad && dpadControlsArm && !deadman;
      const padArmUp = padArmAllowed && button(PAD.dpadUp) ? 1 : 0;
      const padArmDown = padArmAllowed && button(PAD.dpadDown) ? 1 : 0;
      const padArmLeft = padArmAllowed && button(PAD.dpadLeft) ? 1 : 0;
      const padArmRight = padArmAllowed && button(PAD.dpadRight) ? 1 : 0;
      const keyArmUp = !deadman && keys.has(KEYS.armUp) ? 1 : 0;
      const keyArmDown = !deadman && keys.has(KEYS.armDown) ? 1 : 0;
      const keyArmLeft = !deadman && keys.has(KEYS.armLeft) ? 1 : 0;
      const keyArmRight = !deadman && keys.has(KEYS.armRight) ? 1 : 0;

      const arm = snapshot.focusLost
        ? { upDown: 0, leftRight: 0 }
        : {
            upDown: clamp((padArmUp || keyArmUp) - (padArmDown || keyArmDown), -1, 1),
            leftRight: clamp((padArmLeft || keyArmLeft) - (padArmRight || keyArmRight), -1, 1),
          };

      return {
        deadman,
        mode,
        modeName: LOCOMOTION_MODE_NAMES[mode] ?? `MODE_${mode}`,
        motionSet,
        movement,
        facing,
        facingYaw,
        speed,
        height,
        microStep,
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
    setProfile(next: TeleopProfile) {
      profile = next;
      if (profile === "safe" && (motionSet === 2 || motionSet === 3)) {
        resetToIdleStand();
      }
    },
    setSpeedLevel(next: 0 | 1 | 2) {
      speedLevel = next;
      targetSpeed = next === 0 ? 0.3 : next === 1 ? 0.55 : 0.8;
    },
    getSpeedLevel(): 0 | 1 | 2 {
      return speedLevel;
    },
    softPause() {
      resetToIdleStand();
    },
    resetFacing(yaw = 0) {
      facingYaw = yaw;
    },
  };
}

export type IntentReader = ReturnType<typeof createIntentReader>;
