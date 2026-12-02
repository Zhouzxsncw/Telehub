import { KEYS } from "./mapping";

export type PadSnapshot = {
  connected: boolean;
  id: string;
  axes: number[];
  buttons: { pressed: boolean; value: number }[];
};

export type InputSnapshot = {
  pad: PadSnapshot | null;
  keys: Set<string>;
  focusLost: boolean;
  t: number;
};

const EMPTY_KEYS = new Set<string>();
const EMPTY: InputSnapshot = { pad: null, keys: EMPTY_KEYS, focusLost: false, t: 0 };

function padEquals(a: PadSnapshot | null, b: PadSnapshot | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.connected !== b.connected || a.id !== b.id) return false;
  if (a.axes.length !== b.axes.length || a.buttons.length !== b.buttons.length) return false;
  for (let i = 0; i < a.axes.length; i++) {
    if (Math.abs(a.axes[i] - b.axes[i]) > 1e-4) return false;
  }
  for (let i = 0; i < a.buttons.length; i++) {
    if (
      a.buttons[i].pressed !== b.buttons[i].pressed ||
      Math.abs(a.buttons[i].value - b.buttons[i].value) > 1e-3
    ) {
      return false;
    }
  }
  return true;
}

class InputSampler {
  private snapshot: InputSnapshot = EMPTY;
  private listeners = new Set<() => void>();
  private raf = 0;
  private refs = 0;
  private keys = new Set<string>();
  private active = false;
  private estopListeners = new Set<() => void>();

  private notify = () => {
    for (const listener of this.listeners) listener();
  };

  private isEditable = (target: EventTarget | null) => {
    const tag = (target as HTMLElement | null)?.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  };

  private readPad(): PadSnapshot | null {
    const pads =
      typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : [];
    const source = Array.from(pads).find((p): p is Gamepad => !!p && p.connected);
    if (!source) return null;
    return {
      connected: true,
      id: source.id,
      axes: Array.from(source.axes),
      buttons: Array.from(source.buttons).map((b) => ({ pressed: b.pressed, value: b.value })),
    };
  }

  private read = (t = performance.now(), force = false) => {
    const nextPad = this.readPad();
    if (!force && padEquals(this.snapshot.pad, nextPad)) return;
    this.snapshot = {
      pad: nextPad,
      keys: new Set(this.keys),
      focusLost: this.snapshot.focusLost,
      t,
    };
    this.notify();
  };

  private frame = (t: number) => {
    if (!this.active) return;
    this.read(t, false);
    this.raf = requestAnimationFrame(this.frame);
  };

  private onKeyDown = (event: KeyboardEvent) => {
    const key = event.key.toLowerCase();
    // Esc triggers global estop even if an input is focused
    if (key === KEYS.estop && !event.repeat) {
      for (const fn of this.estopListeners) fn();
    }
    if (this.isEditable(event.target)) return;
    if (key === " " || ["arrowup", "arrowdown", "arrowleft", "arrowright"].includes(key)) {
      event.preventDefault();
    }
    if (this.keys.has(key) && !this.snapshot.focusLost) return;
    this.keys.add(key);
    this.snapshot = {
      ...this.snapshot,
      keys: new Set(this.keys),
      focusLost: false,
      t: performance.now(),
    };
    this.notify();
  };

  private onKeyUp = (event: KeyboardEvent) => {
    const key = event.key.toLowerCase();
    if (!this.keys.has(key)) return;
    this.keys.delete(key);
    this.snapshot = {
      ...this.snapshot,
      keys: new Set(this.keys),
      t: performance.now(),
    };
    this.notify();
  };

  private onGamepad = () => this.read(performance.now(), true);

  private loseFocus = () => {
    this.keys.clear();
    this.snapshot = {
      ...this.snapshot,
      keys: EMPTY_KEYS,
      focusLost: true,
      t: performance.now(),
    };
    this.notify();
  };

  private gainFocus = () => {
    if (!this.snapshot.focusLost) return;
    this.snapshot = {
      ...this.snapshot,
      focusLost: false,
      t: performance.now(),
    };
    this.notify();
  };

  private onVisibility = () => {
    if (document.hidden) this.loseFocus();
    else if (document.hasFocus()) this.gainFocus();
  };

  onGlobalEstop = (fn: () => void) => {
    this.estopListeners.add(fn);
    return () => {
      this.estopListeners.delete(fn);
    };
  };

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = () => this.snapshot;

  getServerSnapshot = () => EMPTY;

  start = () => {
    this.refs += 1;
    if (this.active || typeof window === "undefined") return;
    this.active = true;
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.loseFocus);
    window.addEventListener("focus", this.gainFocus);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("gamepadconnected", this.onGamepad);
    window.addEventListener("gamepaddisconnected", this.onGamepad);
    this.read(performance.now(), true);
    this.raf = requestAnimationFrame(this.frame);
  };

  stop = () => {
    this.refs = Math.max(0, this.refs - 1);
    if (this.refs || !this.active) return;
    this.active = false;
    cancelAnimationFrame(this.raf);
    this.keys.clear();
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.loseFocus);
    window.removeEventListener("focus", this.gainFocus);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("gamepadconnected", this.onGamepad);
    window.removeEventListener("gamepaddisconnected", this.onGamepad);
  };
}

export const inputSampler = new InputSampler();
