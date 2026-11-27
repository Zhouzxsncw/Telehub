import type { LocoLimits } from "@/lib/contract/types";
import { AXES, ESTOP_HOLD_MS, KEYS, PAD } from "./mapping";
import type { InputSnapshot } from "./sampler";

export type IntentEvent = "fsmDamp" | "fsmStand" | "fsmWalk" | "estop" | "release";

export type TeleopIntent = {
  deadman: boolean;
  loco: { vx: number; vy: number; wz: number };
  speedLevel: 0 | 1 | 2;
  events: IntentEvent[];
  source: "gamepad" | "keyboard" | "none";
};

const SPEED_FACTORS = [0.3, 0.6, 1.0] as const;

const clamp = (v: number, n: number) => Math.max(-n, Math.min(n, v));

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
}) {
  let limits = opts.limits;
  const deadzone = opts.deadzone ?? 0.12;
  const expo = opts.expo ?? 1.6;
  let speedLevel: 0 | 1 | 2 = 1;
  let previous = new Set<string>();
  let padEstopStarted = 0;
  let padEstopSent = false;

  const edge = (active: boolean, name: string) => active && !previous.has(name);

  return {
    read(snapshot: InputSnapshot, now = performance.now()): TeleopIntent {
      const pad = snapshot.pad;
      const hasPad = !!pad?.connected;
      const keys = snapshot.keys;
      const button = (i: number) => !!pad?.buttons[i]?.pressed;
      const padAxes = hasPad ? pad.axes : [];

      const padActive =
        hasPad &&
        (button(PAD.deadman) ||
          padAxes.some((v) => Math.abs(v) > deadzone) ||
          pad.buttons.some((b) => b.pressed));
      const source: TeleopIntent["source"] = padActive
        ? "gamepad"
        : keys.size > 0
          ? "keyboard"
          : hasPad
            ? "gamepad"
            : "none";

      const deadman =
        !snapshot.focusLost && (hasPad ? button(PAD.deadman) || keys.has(KEYS.deadman) : keys.has(KEYS.deadman));

      const axis = (axisIndex: number, positiveKey: string, negativeKey: string, invert = false) => {
        const keyVal = (keys.has(positiveKey) ? 1 : 0) - (keys.has(negativeKey) ? 1 : 0);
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
      if (hasPad && edge(button(PAD.speedUp), "speedUp")) {
        speedLevel = Math.min(2, speedLevel + 1) as 0 | 1 | 2;
      }
      if (hasPad && edge(button(PAD.speedDown), "speedDown")) {
        speedLevel = Math.max(0, speedLevel - 1) as 0 | 1 | 2;
      }

      const events: IntentEvent[] = [];
      const mappings: [boolean, string, IntentEvent][] = [
        [(hasPad && button(PAD.fsmDamp)) || keys.has(KEYS.fsmDamp), "fsmDamp", "fsmDamp"],
        [(hasPad && button(PAD.fsmStand)) || keys.has(KEYS.fsmStand), "fsmStand", "fsmStand"],
        [(hasPad && button(PAD.fsmWalk)) || keys.has(KEYS.fsmWalk), "fsmWalk", "fsmWalk"],
        [hasPad && button(PAD.release), "release", "release"],
      ];
      for (const [active, name, event] of mappings) {
        if (edge(active, name)) events.push(event);
      }

      // Keyboard Esc triggers estop immediately regardless of gamepad connection
      const keyEstop = keys.has(KEYS.estop);
      if (edge(keyEstop, "keyEstop")) events.push("estop");

      // Gamepad Y requires holding ESTOP_HOLD_MS
      const padEstop = hasPad && button(PAD.estop);
      if (padEstop) {
        if (!padEstopStarted) padEstopStarted = now;
        if (now - padEstopStarted >= ESTOP_HOLD_MS && !padEstopSent) {
          if (!events.includes("estop")) events.push("estop");
          padEstopSent = true;
        }
      } else {
        padEstopStarted = 0;
        padEstopSent = false;
      }

      const activeActions = new Set<string>();
      for (let i = 0; i < speedKeys.length; i += 1) {
        if (keys.has(speedKeys[i])) activeActions.add(`speed${i}`);
      }
      if (hasPad && button(PAD.speedUp)) activeActions.add("speedUp");
      if (hasPad && button(PAD.speedDown)) activeActions.add("speedDown");
      if (keyEstop) activeActions.add("keyEstop");
      for (const [active, name] of mappings) {
        if (active) activeActions.add(name);
      }
      previous = activeActions;

      const factor = SPEED_FACTORS[speedLevel];
      return {
        deadman,
        loco: deadman
          ? {
              vx: clamp(axis(AXES.vx, KEYS.fwd, KEYS.back, true) * factor * limits.vx, limits.vx),
              vy: clamp(axis(AXES.vy, KEYS.left, KEYS.right, true) * factor * limits.vy, limits.vy),
              wz: clamp(axis(AXES.wz, KEYS.turnL, KEYS.turnR, true) * factor * limits.wz, limits.wz),
            }
          : { vx: 0, vy: 0, wz: 0 },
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
  };
}

export type IntentReader = ReturnType<typeof createIntentReader>;
