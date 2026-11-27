"use client";

import { useSyncExternalStore } from "react";

const KEY = "telehub.credits";

function read(): number {
  if (typeof window === "undefined") return 0;
  const raw = window.localStorage.getItem(KEY);
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

let credits = read();
const listeners = new Set<() => void>();

export function subscribeCredits(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getCredits(): number {
  return credits;
}

export function addCredits(amount: number): void {
  const next = Math.max(0, Math.round((credits + amount) * 100) / 100);
  credits = next;
  if (typeof window !== "undefined") {
    window.localStorage.setItem(KEY, String(next));
  }
  listeners.forEach((fn) => fn());
}

export function useCredits(): number {
  return useSyncExternalStore(subscribeCredits, getCredits, () => 0);
}