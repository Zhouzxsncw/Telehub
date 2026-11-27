"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { LocoLimits } from "@/lib/contract/types";
import { createIntentReader, type TeleopIntent } from "./intent";
import { inputSampler } from "./sampler";

const DEFAULT_LIMITS: LocoLimits = { vx: 0.6, vy: 0.3, wz: 0.8, ax: 1, awz: 2 };

const EMPTY_INTENT: TeleopIntent = {
  deadman: false,
  loco: { vx: 0, vy: 0, wz: 0 },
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
