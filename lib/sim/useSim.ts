"use client";

import { useSyncExternalStore } from "react";
import { getSimServerSnapshot, getSimSnapshot, subscribeSim } from "./bus";

export function useSimSnapshot() {
  return useSyncExternalStore(subscribeSim, getSimSnapshot, getSimServerSnapshot);
}
