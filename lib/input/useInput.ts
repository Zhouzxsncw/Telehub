"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { LocoLimits } from "@/lib/contract/types";
import { createIntentReader, type TeleopIntent } from "./intent";
import { MVP_MAX_SPEED } from "./mapping";
import { inputSampler } from "./sampler";

const DEFAULT_LIMITS: LocoLimits = {
  vx: 0.8,
  vy: 0.5,
  wz: 0.8,
  ax: 1.0,
  awz: 2.0,
  maxSpeed: MVP_MAX_SPEED,
};

const EMPTY_INTENT: TeleopIntent = {
  deadman: false,
  mode: 0,
  movement: [0, 0, 0],
  facing: [1, 0, 0],
  facingYaw: 0,
  speed: 0,
  loco: { vx: 0, vy: 0, wz: 0 },
  arm: { upDown: 0, leftRight: 0 },
  speedLevel: 1,
  events: [],
  source: "none",
};

export function useInput(limits = DEFAULT_LIMITS) {
  const snapshot = useSyncExternalStore(
    inputSampler.subscribe,
    inputSampler.getSnapshot,
    inputSampler.getServerSnapshot,
  );
  const [intent, setIntent] = useState<TeleopIntent>(EMPTY_INTENT);

  useEffect(() => {
    inputSampler.start();
    const reader = createIntentReader({ limits });
    const update = () => {
      setIntent(reader.read(inputSampler.getSnapshot()));
    };
    update();
    const unsub = inputSampler.subscribe(update);
    return () => {
      unsub();
      inputSampler.stop();
    };
  }, [limits]);

  return { snapshot, intent };
}
