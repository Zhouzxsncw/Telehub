import { KEYS } from "./mapping";

export type PadSnapshot = {
  connected: boolean;
  id: string;
  mapping: string;
  axes: number[];
  buttons: { pressed: boolean; value: number }[];
};

const CODE_TO_KEY: Record<string, string> = {
  ShiftLeft: "shift",
  ShiftRight: "shift",
  ControlLeft: "control",
  ControlRight: "control",
  AltLeft: "alt",
  AltRight: "alt",
  Space: " ",
  Backspace: "backspace",
  Enter: "enter",
  NumpadEnter: "enter",
  Escape: "escape",
  Equal: "=",
  Minus: "-",
  BracketLeft: "[",
  BracketRight: "]",
  ArrowUp: "arrowup",
  ArrowDown: "arrowdown",
  ArrowLeft: "arrowleft",
  ArrowRight: "arrowright",
};

function normalizeKey(event: KeyboardEvent): string {
  const { code } = event;
  if (code) {
    if (CODE_TO_KEY[code]) return CODE_TO_KEY[code];
    if (code.startsWith("Key") && code.length === 4) return code[3].toLowerCase();
    if (code.startsWith("Digit") && code.length === 6) return code[5];
  }
  return event.key.toLowerCase();
}

/**
 * 兼容 Linux Chrome/Firefox 下非 standard 映射的 Xbox 手柄（xpad / evdev 原始轴序）：
 * - 原始轴序: [0:LX, 1:LY, 2:LT(-1..1), 3:RX, 4:RY, 5:RT(-1..1), 6:HAT_X, 7:HAT_Y]
 * - 归一化为 W3C standard: axes=[LX, LY, RX, RY], buttons[6]=LT, buttons[7]=RT, buttons[12..15]=DPAD
 */
function normalizePad(source: Gamepad): PadSnapshot {
  const rawAxes = Array.from(source.axes);
  const rawButtons = Array.from(source.buttons).map((b) => ({ pressed: b.pressed, value: b.value }));

  if (source.mapping !== "standard" && rawAxes.length >= 6) {
    const lx = rawAxes[0] ?? 0;
    const ly = rawAxes[1] ?? 0;
    const ltVal = Math.max(0, Math.min(1, ((rawAxes[2] ?? -1) + 1) / 2));
    const rx = rawAxes[3] ?? 0;
    const ry = rawAxes[4] ?? 0;
    const rtVal = Math.max(0, Math.min(1, ((rawAxes[5] ?? -1) + 1) / 2));
    const hatX = rawAxes[6] ?? 0;
    const hatY = rawAxes[7] ?? 0;

    // 仅在 Linux xpad 11~12 键精简布局下重排按键索引；若原始已有 >=16 键位则保留原键位，防止把 LT/Start 误映射到 B8(急停)
    let buttons: { pressed: boolean; value: number }[];
    if (rawButtons.length <= 12) {
      const btn = (i: number) => rawButtons[i] ?? { pressed: false, value: 0 };
      buttons = [
        btn(0), // 0: A
        btn(1), // 1: B
        btn(2), // 2: X
        btn(3), // 3: Y
        btn(4), // 4: LB
        btn(5), // 5: RB
        { pressed: ltVal > 0.5, value: ltVal }, // 6: LT
        { pressed: rtVal > 0.5, value: rtVal }, // 7: RT
        btn(6), // 8: Select / View
        btn(7), // 9: Start / Menu
        btn(9), // 10: L3
        btn(10), // 11: R3
        { pressed: hatY < -0.5, value: hatY < -0.5 ? 1 : 0 }, // 12: DPad Up
        { pressed: hatY > 0.5, value: hatY > 0.5 ? 1 : 0 }, // 13: DPad Down
        { pressed: hatX < -0.5, value: hatX < -0.5 ? 1 : 0 }, // 14: DPad Left
        { pressed: hatX > 0.5, value: hatX > 0.5 ? 1 : 0 }, // 15: DPad Right
      ];
    } else {
      buttons = rawButtons.slice();
      if (!buttons[6]?.pressed && ltVal > 0.5) buttons[6] = { pressed: true, value: ltVal };
      if (!buttons[7]?.pressed && rtVal > 0.5) buttons[7] = { pressed: true, value: rtVal };
      if (!buttons[12]?.pressed && hatY < -0.5) buttons[12] = { pressed: true, value: 1 };
      if (!buttons[13]?.pressed && hatY > 0.5) buttons[13] = { pressed: true, value: 1 };
      if (!buttons[14]?.pressed && hatX < -0.5) buttons[14] = { pressed: true, value: 1 };
      if (!buttons[15]?.pressed && hatX > 0.5) buttons[15] = { pressed: true, value: 1 };
    }
    return {
      connected: true,
      id: source.id,
      mapping: source.mapping || "linux-xpad-normalized",
      axes: [lx, ly, rx, ry],
      buttons,
    };
  }

  return {
    connected: true,
    id: source.id,
    mapping: source.mapping || "standard",
    axes: rawAxes,
    buttons: rawButtons,
  };
}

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
    return normalizePad(source);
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
    const key = normalizeKey(event);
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
    const key = normalizeKey(event);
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
