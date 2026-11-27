import type { SimStats } from "./engine";

export type SimSnapshot = {
  ready: boolean;
  armed: boolean;
  assetName: string;
  fps: number;
  simTime: number;
  stats: SimStats | null;
  targets: number[];
  mainTargets: number[];
  q: number[];
};

const EMPTY: SimSnapshot = {
  ready: false,
  armed: false,
  assetName: "",
  fps: 0,
  simTime: 0,
  stats: null,
  targets: [],
  mainTargets: [],
  q: [],
};

let snapshot: SimSnapshot = EMPTY;
const listeners = new Set<() => void>();

export function publishSimSnapshot(next: SimSnapshot): void {
  snapshot = next;
  listeners.forEach((fn) => fn());
}

export function resetSimSnapshot(): void {
  publishSimSnapshot(EMPTY);
}

export function subscribeSim(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getSimSnapshot(): SimSnapshot {
  return snapshot;
}

export function getSimServerSnapshot(): SimSnapshot {
  return EMPTY;
}
