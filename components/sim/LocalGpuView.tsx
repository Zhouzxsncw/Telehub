"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./wasm-simulator.css";
import "./local-gpu-view.css";

type ModelMeta = { name: string; port: number; prompt?: string };

type OrchStatus = {
  state: string;
  model: number | null;
  event: string;
  harness: boolean;
  z: number | null;
  sonic_alive?: boolean;
  sonic_restarting?: boolean;
  soft_resetting?: boolean;
  start_retrying?: boolean;
  ready_to_drop_harness?: boolean;
  host_gamepad?: boolean;
  host_gamepad_name?: string;
  infer_ms?: number;
  vla_state?: string;
  vla_tx?: number;
  camera_third_ready?: boolean;
  camera_ego_ready?: boolean;
  camera_fps?: number;
  models?: Record<string, ModelMeta>;
};

type CamPose = {
  dist: number;
  azimuth: number;
  elevation: number;
  fixed: boolean;
  lookat?: [number, number, number];
};

type CamPresetKey = "fixed_room" | "fixed_table" | "follow_overview" | "follow_close";

type PadPayload = {
  lx: number;
  ly: number;
  rx: number;
  ry: number;
  lt?: number;
  rt?: number;
  hat_x?: number;
  hat_y?: number;
  buttons: Record<string, boolean>;
};

const CAM_PRESETS: Record<CamPresetKey, { label: string; pose: CamPose }> = {
  follow_overview: {
    label: "跟随视角",
    pose: { dist: 4.8, azimuth: 135, elevation: -22, fixed: false },
  },
  follow_close: {
    label: "近景跟随",
    pose: { dist: 2.6, azimuth: 155, elevation: -18, fixed: false },
  },
  fixed_room: {
    label: "场景固定",
    pose: { dist: 3.85, azimuth: 130, elevation: -24, fixed: true, lookat: [0.65, 0.7, 0.78] },
  },
  fixed_table: {
    label: "餐桌固定",
    pose: { dist: 2.3, azimuth: 130, elevation: -20, fixed: true, lookat: [1.15, 1.45, 0.8] },
  },
};

const DEFAULT_CAM: CamPose = { ...CAM_PRESETS.follow_overview.pose };
const URL_STORAGE_KEY = "telehub_local_gpu_url";

// Polarity verified against gear_sonic/utils/teleop/gamepad/reader.py & controller.py:
// lx: -1 left .. +1 right | ly: -1 back .. +1 forward | rx: -1 turn-left .. +1 turn-right
const STICK_KEYS: Record<string, [number, number, number]> = {
  w: [0, 1, 0],
  s: [0, -1, 0],
  a: [-1, 0, 0],
  d: [1, 0, 0],
  q: [0, 0, -1],
  e: [0, 0, 1],
};

const BUTTON_KEYS: Record<string, string> = {
  enter: "START",
  shift: "LB",
  arrowleft: "DPAD_LEFT",
  arrowright: "DPAD_RIGHT",
  b: "B",
  escape: "SELECT",
  " ": "A",
};

function defaultCtrlUrl(): string {
  if (typeof window === "undefined") return "http://127.0.0.1:15560";
  try {
    const saved = window.localStorage.getItem(URL_STORAGE_KEY);
    if (saved && saved.trim()) return saved.trim().replace(/\/+$/, "");
  } catch {
    // ignore storage errors
  }
  const host = window.location.hostname || "127.0.0.1";
  return `http://${host}:15560`;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function applyDeadzone(v: number, dz = 0.08): number {
  return Math.abs(v) < dz ? 0 : clamp(v, -1, 1);
}

function readBrowserGamepad(): { pad: PadPayload; name: string; active: boolean } | null {
  if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") return null;
  const pads = navigator.getGamepads();
  const gp = Array.from(pads).find((p) => p && p.connected);
  if (!gp) return null;

  const pressed = (idx: number) => Boolean(gp.buttons[idx]?.pressed || (gp.buttons[idx]?.value ?? 0) > 0.5);
  const isStandard = gp.mapping === "standard";

  let lx = applyDeadzone(gp.axes[0] ?? 0);
  let ly = applyDeadzone(-(gp.axes[1] ?? 0));
  let rx = 0;
  let ry = 0;
  let lt = 0;
  let rt = 0;
  let dpadUp = false;
  let dpadDown = false;
  let dpadLeft = false;
  let dpadRight = false;
  let btnSelect = false;
  let btnStart = false;
  let btnL3 = false;
  let btnR3 = false;

  if (isStandard) {
    rx = applyDeadzone(gp.axes[2] ?? 0);
    ry = applyDeadzone(-(gp.axes[3] ?? 0));
    lt = clamp(gp.buttons[6]?.value ?? 0, 0, 1);
    rt = clamp(gp.buttons[7]?.value ?? 0, 0, 1);
    btnSelect = pressed(8);
    btnStart = pressed(9);
    btnL3 = pressed(10);
    btnR3 = pressed(11);
    dpadUp = pressed(12);
    dpadDown = pressed(13);
    dpadLeft = pressed(14);
    dpadRight = pressed(15);
  } else {
    // Raw Linux xpad / evdev layout: axes[2]=LT(-1..1), axes[3/4]=RS, axes[5]=RT(-1..1), axes[6/7]=HAT0X/Y
    lt = clamp(((gp.axes[2] ?? -1) + 1) * 0.5, 0, 1);
    rx = applyDeadzone(gp.axes[3] ?? 0);
    ry = applyDeadzone(-(gp.axes[4] ?? 0));
    rt = clamp(((gp.axes[5] ?? -1) + 1) * 0.5, 0, 1);
    const hatX = gp.axes[6] ?? 0;
    const hatY = gp.axes[7] ?? 0;
    dpadLeft = hatX < -0.5 || pressed(14);
    dpadRight = hatX > 0.5 || pressed(15);
    dpadUp = hatY < -0.5 || pressed(12);
    dpadDown = hatY > 0.5 || pressed(13);
    btnSelect = pressed(6);
    btnStart = pressed(7);
    btnL3 = pressed(9);
    btnR3 = pressed(10);
  }

  const buttons: Record<string, boolean> = {
    A: pressed(0),
    B: pressed(1),
    X: pressed(2),
    Y: pressed(3),
    LB: pressed(4),
    RB: pressed(5),
    SELECT: btnSelect,
    START: btnStart,
    L3: btnL3,
    R3: btnR3,
    DPAD_UP: dpadUp,
    DPAD_DOWN: dpadDown,
    DPAD_LEFT: dpadLeft,
    DPAD_RIGHT: dpadRight,
  };

  const hat_x = dpadLeft ? -1 : dpadRight ? 1 : 0;
  const hat_y = dpadUp ? 1 : dpadDown ? -1 : 0;
  const anyBtn = Object.values(buttons).some(Boolean);
  const active = Boolean(lx || ly || rx || ry || lt > 0.08 || rt > 0.08 || anyBtn);

  return {
    pad: { lx, ly, rx, ry, lt, rt, hat_x, hat_y, buttons },
    name: gp.id,
    active,
  };
}

function stateTone(state?: string): "ok" | "accent" | "warn" | "danger" | undefined {
  if (!state) return undefined;
  if (state === "VLA_RUN" || state === "VLA_PREP") return "accent";
  if (state === "TELEOP" || state === "TELEOP_HOLD") return "ok";
  if (state === "ESTOP") return "danger";
  return "warn";
}

function stateLabel(state?: string): string {
  switch (state) {
    case "STOPPED":
      return "已停止 (STOPPED)";
    case "TELEOP":
      return "SONIC 遥操中";
    case "TELEOP_HOLD":
      return "持臂遥操 (HOLD)";
    case "VLA_PREP":
      return "VLA 准备中…";
    case "VLA_RUN":
      return "VLA 自动执行";
    case "ESTOP":
      return "急停锁定 (ESTOP)";
    default:
      return "未连接";
  }
}

/**
 * Backpressure-safe HD frame canvas player using sequential HTTP/1.1 keep-alive /frame fetches
 * + ETag 304 deduplication + createImageBitmap.
 * - Zero Chrome 6-connection MJPEG deadlock (reuses 1 keep-alive socket)
 * - Zero JS main-thread O(N^2) buffer parsing freeze
 * - Instant AbortController cleanup on unmount / refresh
 */
function FrameCanvas({
  url,
  intervalMs = 50,
  className,
  onReady,
  onResolution,
}: {
  url: string;
  intervalMs?: number;
  className?: string;
  onReady?: (ready: boolean) => void;
  onResolution?: (w: number, h: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onResolutionRef = useRef(onResolution);
  onResolutionRef.current = onResolution;

  useEffect(() => {
    let alive = true;
    let ctrl: AbortController | null = null;
    let timer: number | null = null;
    let lastFrameId: string | null = null;

    const tick = async () => {
      if (!alive) return;
      const t0 = performance.now();
      ctrl = new AbortController();
      // Hard per-request timeout so a stalled keep-alive socket can NEVER freeze the canvas.
      const abortTimer = window.setTimeout(() => ctrl?.abort(), 2500);
      try {
        // Use query param `since=` instead of `If-None-Match` header so cross-origin GET
        // stays a CORS Simple Request with ZERO OPTIONS preflights!
        const reqUrl = lastFrameId
          ? `${url}${url.includes("?") ? "&" : "?"}since=${encodeURIComponent(lastFrameId)}`
          : url;
        const res = await fetch(reqUrl, { cache: "no-store", signal: ctrl.signal });
        if (!alive) return;
        if (res.status === 204 || res.status === 304) {
          onReadyRef.current?.(true);
        } else if (res.ok) {
          const fid = res.headers.get("X-Frame-Id");
          if (fid) lastFrameId = fid;
          const blob = await res.blob();
          if (!alive) return;
          const bmp = await createImageBitmap(blob);
          if (!alive) {
            bmp.close();
            return;
          }
          const canvas = canvasRef.current;
          if (canvas) {
            if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
              canvas.width = bmp.width;
              canvas.height = bmp.height;
              onResolutionRef.current?.(bmp.width, bmp.height);
            }
            const ctx = canvas.getContext("2d", { alpha: false });
            if (ctx) {
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = "high";
              ctx.drawImage(bmp, 0, 0);
              onReadyRef.current?.(true);
            }
          }
          bmp.close();
        } else {
          lastFrameId = null;
          onReadyRef.current?.(false);
        }
      } catch {
        // Recover cleanly on timeout/transient error; force fresh frame next tick.
        lastFrameId = null;
        if (alive) onReadyRef.current?.(false);
      } finally {
        window.clearTimeout(abortTimer);
      }
      if (!alive) return;
      const elapsed = performance.now() - t0;
      const delay = Math.max(16, intervalMs - elapsed);
      timer = window.setTimeout(() => {
        void tick();
      }, delay);
    };

    const onUnload = () => {
      alive = false;
      ctrl?.abort();
    };
    window.addEventListener("beforeunload", onUnload);
    void tick();

    return () => {
      alive = false;
      window.removeEventListener("beforeunload", onUnload);
      if (timer !== null) window.clearTimeout(timer);
      ctrl?.abort();
    };
  }, [url, intervalMs]);

  return <canvas ref={canvasRef} className={className} />;
}

export default function LocalGpuView() {
  const [ctrlUrl, setCtrlUrl] = useState<string>("http://127.0.0.1:15560");
  const [urlDraft, setUrlDraft] = useState<string>("http://127.0.0.1:15560");
  const [status, setStatus] = useState<OrchStatus | null>(null);
  const [streamReady, setStreamReady] = useState(false);
  const [streamRes, setStreamRes] = useState<[number, number] | null>(null);
  const [primaryCam, setPrimaryCam] = useState<"third" | "ego">("third");
  const [camPreset, setCamPreset] = useState<CamPresetKey>("follow_overview");
  const [showPip, setShowPip] = useState(true);
  const [ack, setAck] = useState<string | null>(null);
  const [pending, setPending] = useState<{ label: string; want: string[] } | null>(null);
  const [drivingSource, setDrivingSource] = useState<"idle" | "keyboard" | "gamepad">("idle");
  const [gamepadName, setGamepadName] = useState<string | null>(null);

  const statusRef = useRef<OrchStatus | null>(null);
  statusRef.current = status;
  const keysRef = useRef<Set<string>>(new Set());
  const camRef = useRef<CamPose>({ ...DEFAULT_CAM });
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const camThrottleRef = useRef<{ lastSent: number; timer: number | null }>({ lastSent: 0, timer: null });

  // Serialized latest-wins queue for `pad` POSTs so a zero release frame is NEVER overtaken.
  const padInFlightRef = useRef(false);
  const padQueuedRef = useRef<PadPayload | null>(null);
  const gpHadInputRef = useRef(false);

  useEffect(() => {
    const init = defaultCtrlUrl();
    setCtrlUrl(init);
    setUrlDraft(init);
  }, []);

  const postCmd = useCallback(
    async (body: Record<string, unknown>): Promise<OrchStatus | null> => {
      try {
        const res = await fetch(ctrlUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as OrchStatus;
        setStatus(data);
        return data;
      } catch {
        return null;
      }
    },
    [ctrlUrl],
  );

  const flushPad = useCallback(() => {
    if (padInFlightRef.current) return;
    const next = padQueuedRef.current;
    if (!next) return;
    padQueuedRef.current = null;
    padInFlightRef.current = true;
    void fetch(ctrlUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cmd: "pad", pad: next }),
    })
      .catch(() => {})
      .finally(() => {
        padInFlightRef.current = false;
        if (padQueuedRef.current) flushPad();
      });
  }, [ctrlUrl]);

  const enqueuePad = useCallback(
    (pad: PadPayload) => {
      padQueuedRef.current = pad;
      flushPad();
    },
    [flushPad],
  );

  const sendDiscrete = useCallback(
    (label: string, body: Record<string, unknown>, want?: string[]) => {
      setAck(`已发送：${label}`);
      if (want && want.length > 0) {
        setPending({ label, want });
      } else {
        setPending(null);
      }
      void postCmd(body);
    },
    [postCmd],
  );

  const sendCamThrottled = useCallback(
    (pose: CamPose, immediate = false) => {
      const state = camThrottleRef.current;
      const now = performance.now();
      const sendNow = () => {
        state.lastSent = performance.now();
        if (state.timer !== null) {
          window.clearTimeout(state.timer);
          state.timer = null;
        }
        void fetch(ctrlUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cmd: "cam", ...pose }),
        }).catch(() => {});
      };
      if (immediate || now - state.lastSent >= 35) {
        sendNow();
      } else if (state.timer === null) {
        state.timer = window.setTimeout(sendNow, 35 - (now - state.lastSent));
      }
    },
    [ctrlUrl],
  );

  // 1. Poll lightweight O(1) orchestrator status every 500 ms (with hard 2.5 s timeout).
  useEffect(() => {
    let alive = true;
    let inFlight = false;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      const ctrl = new AbortController();
      const abortTimer = window.setTimeout(() => ctrl.abort(), 2500);
      try {
        const res = await fetch(ctrlUrl, { cache: "no-store", signal: ctrl.signal });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as OrchStatus;
        if (!alive) return;
        setStatus(data);
      } catch {
        if (!alive) return;
        setStatus(null);
        setStreamReady(false);
      } finally {
        window.clearTimeout(abortTimer);
        inFlight = false;
      }
    };
    void poll();
    const t = window.setInterval(poll, 500);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [ctrlUrl]);

  // 2. Pending command ack watcher.
  useEffect(() => {
    if (pending && status && pending.want.includes(status.state)) {
      setAck(`${pending.label}已生效 · ${status.state}`);
      setPending(null);
    }
  }, [status, pending]);

  useEffect(() => {
    if (!pending) return;
    const t = window.setTimeout(() => {
      setAck(`${pending.label}等待超时（请检查当前状态或事件日志）`);
      setPending(null);
    }, 12000);
    return () => window.clearTimeout(t);
  }, [pending]);

  // 3. Unified Keyboard (WASD/QE + 1/2/3/H) + Web Gamepad API (Xbox) input loop at 20 Hz.
  const triggerMode1 = useCallback(() => {
    sendDiscrete("1 · 抓取 VLA (:5552)", { cmd: "switch", slot: 1 }, ["VLA_PREP", "VLA_RUN"]);
  }, [sendDiscrete]);

  const triggerMode2 = useCallback(() => {
    sendDiscrete("2 · 放置 VLA (:5551)", { cmd: "switch", slot: 2 }, ["VLA_PREP", "VLA_RUN"]);
  }, [sendDiscrete]);

  const triggerMode3 = useCallback(() => {
    const cur = statusRef.current?.state;
    if (cur === "STOPPED") {
      sendDiscrete("3 · 启动 SONIC 遥操", { cmd: "start" }, ["TELEOP"]);
    } else if (cur === "VLA_RUN" || cur === "VLA_PREP") {
      sendDiscrete("3 · 切回 SONIC 遥操 (持臂)", { cmd: "teleop" }, ["TELEOP_HOLD", "TELEOP"]);
    } else if (cur === "TELEOP_HOLD") {
      sendDiscrete("3 · 保持持臂遥操", { cmd: "teleop" }, ["TELEOP_HOLD", "TELEOP"]);
    } else {
      setAck("当前已在 SONIC 遥操模式");
    }
  }, [sendDiscrete]);

  useEffect(() => {
    const buildKeyboardPad = (): { pad: PadPayload; active: boolean } => {
      const stick: [number, number, number] = [0, 0, 0];
      const buttons: Record<string, boolean> = {};
      for (const k of keysRef.current) {
        const s = STICK_KEYS[k];
        if (s) {
          stick[0] += s[0];
          stick[1] += s[1];
          stick[2] += s[2];
        }
        const b = BUTTON_KEYS[k];
        if (b) buttons[b] = true;
      }
      if (stick[0] || stick[1] || stick[2]) buttons.LB = true;
      return {
        pad: {
          lx: clamp(stick[0], -1, 1),
          ly: clamp(stick[1], -1, 1),
          rx: clamp(stick[2], -1, 1),
          ry: 0,
          buttons,
        },
        active: keysRef.current.size > 0,
      };
    };

    const pushKeyboard = () => {
      const kb = buildKeyboardPad();
      setDrivingSource(kb.active ? "keyboard" : "idle");
      enqueuePad(kb.pad);
    };

    const isEditable = (t: EventTarget | null) =>
      t instanceof HTMLElement && t.matches("input, textarea, select, [contenteditable]");

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isEditable(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "1") {
        e.preventDefault();
        triggerMode1();
        return;
      }
      if (k === "2") {
        e.preventDefault();
        triggerMode2();
        return;
      }
      if (k === "3") {
        e.preventDefault();
        triggerMode3();
        return;
      }
      if (k === "r") {
        e.preventDefault();
        sendDiscrete("只复位巧克力盒 (R)", { cmd: "reset_object" });
        return;
      }
      if (k === "h") {
        e.preventDefault();
        const cur = statusRef.current;
        const nextHarness = !(cur?.harness ?? true);
        if (!nextHarness) {
          const canDrop =
            cur?.ready_to_drop_harness !== undefined
              ? cur.ready_to_drop_harness
              : cur != null && cur.state !== "STOPPED" && (cur.z ?? 0) >= 0.768;
          if (!canDrop) {
            setAck("请先等 SONIC 加载并站稳（z ≥ 0.77）再放绳");
            return;
          }
        }
        sendDiscrete(nextHarness ? "挂上保护绳" : "放开保护绳", { cmd: "harness", enabled: nextHarness });
        return;
      }
      if (!STICK_KEYS[k] && !BUTTON_KEYS[k]) return;
      e.preventDefault();
      if (keysRef.current.has(k)) return;
      keysRef.current.add(k);
      pushKeyboard();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (!keysRef.current.delete(k)) return;
      pushKeyboard();
    };

    const onBlur = () => {
      if (keysRef.current.size > 0) {
        keysRef.current.clear();
        pushKeyboard();
      }
    };

    const tick = window.setInterval(() => {
      const gp = readBrowserGamepad();
      if (gp) {
        setGamepadName((prev) => (prev === gp.name ? prev : gp.name));
      } else {
        setGamepadName((prev) => (prev === null ? prev : null));
      }

      if (keysRef.current.size > 0) {
        const kb = buildKeyboardPad();
        setDrivingSource("keyboard");
        enqueuePad(kb.pad);
        return;
      }

      // If the host orchestrator already reads the physical Xbox gamepad directly via Linux evdev (50 Hz),
      // do NOT send duplicate browser pad POSTs that would race or overwrite evdev buttons/D-Pad.
      if (statusRef.current?.host_gamepad) {
        if (gpHadInputRef.current) {
          gpHadInputRef.current = false;
        }
        setDrivingSource(gp?.active ? "gamepad" : "idle");
        return;
      }

      if (gp && (gp.active || gpHadInputRef.current)) {
        gpHadInputRef.current = gp.active;
        setDrivingSource(gp.active ? "gamepad" : "idle");
        enqueuePad(gp.pad);
      } else if (gpHadInputRef.current) {
        gpHadInputRef.current = false;
        setDrivingSource("idle");
        enqueuePad({ lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, hat_x: 0, hat_y: 0, buttons: {} });
      }
    }, 50);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      keysRef.current.clear();
    };
  }, [enqueuePad, sendDiscrete, triggerMode1, triggerMode2, triggerMode3]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (primaryCam !== "third") return;
    dragRef.current = { x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current || primaryCam !== "third") return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    dragRef.current = { x: e.clientX, y: e.clientY };
    const c = camRef.current;
    c.azimuth = (c.azimuth + dx * 0.32 + 360) % 360;
    c.elevation = clamp(c.elevation + dy * 0.22, -80, -5);
    sendCamThrottled({ ...c });
  };

  const onPointerUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    sendCamThrottled({ ...camRef.current }, true);
  };

  const onWheel = (e: React.WheelEvent) => {
    if (primaryCam !== "third") return;
    const c = camRef.current;
    c.dist = clamp(c.dist * Math.exp(e.deltaY * 0.001), 1.8, 15);
    sendCamThrottled({ ...c });
  };

  const applyCamPreset = (key: CamPresetKey) => {
    const preset = CAM_PRESETS[key];
    if (!preset) return;
    const nextPose: CamPose = {
      ...preset.pose,
      lookat: preset.pose.lookat ? [...preset.pose.lookat] as [number, number, number] : undefined,
    };
    camRef.current = nextPose;
    setCamPreset(key);
    setPrimaryCam("third");
    sendCamThrottled(nextPose, true);
    setAck(`已切换：${preset.label}`);
  };

  const applyUrl = () => {
    const clean = urlDraft.trim().replace(/\/+$/, "");
    if (!clean) return;
    setCtrlUrl(clean);
    try {
      window.localStorage.setItem(URL_STORAGE_KEY, clean);
    } catch {
      // ignore storage errors
    }
  };

  const online = status !== null;
  const sonicRestarting = Boolean(status?.sonic_restarting || status?.start_retrying);
  const canDropHarness =
    status != null &&
    (status.ready_to_drop_harness !== undefined
      ? status.ready_to_drop_harness
      : status.state !== "STOPPED" && (status.z ?? 0) >= 0.768);
  const activeModeSlot = useMemo<1 | 2 | 3 | null>(() => {
    if (!status) return null;
    if (status.state === "VLA_RUN" || status.state === "VLA_PREP") {
      return status.model === 2 ? 2 : 1;
    }
    if (status.state === "TELEOP" || status.state === "TELEOP_HOLD") {
      return 3;
    }
    return null;
  }, [status]);

  const pickPort = status?.models?.["1"]?.port ?? 5552;
  const placePort = status?.models?.["2"]?.port ?? 5551;
  const secondaryCam = primaryCam === "third" ? "ego" : "third";
  const framePrimarySrc = `${ctrlUrl}/frame?cam=${primaryCam}`;
  const frameSecondarySrc = `${ctrlUrl}/frame?cam=${secondaryCam}`;
  const isFixedCam = camPreset === "fixed_room" || camPreset === "fixed_table";

  return (
    <div className="local-gpu-workspace">
      {/* Left: Live 1280x720 HD MuJoCo Camera Viewport + Ego PiP */}
      <div
        className="local-gpu-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
        onDoubleClick={() => applyCamPreset(camPreset)}
      >
        {/* Top-left Frosted HUD */}
        <div className="local-gpu-hud">
          <div className="local-gpu-hud-top">
            <span className="local-gpu-badge" data-tone={stateTone(status?.state)}>
              {stateLabel(status?.state)}
            </span>
            {activeModeSlot === 1 && (
              <span className="local-gpu-badge" data-tone="accent">
                [1] 抓取 VLA :{pickPort}
              </span>
            )}
            {activeModeSlot === 2 && (
              <span className="local-gpu-badge" data-tone="accent">
                [2] 放置 VLA :{placePort}
              </span>
            )}
            {activeModeSlot === 3 && (
              <span className="local-gpu-badge" data-tone="ok">
                [3] SONIC 遥操
              </span>
            )}
            {primaryCam === "third" && (
              <span className="local-gpu-badge" data-tone={isFixedCam ? "accent" : undefined}>
                {CAM_PRESETS[camPreset].label}
              </span>
            )}
            {drivingSource !== "idle" && (
              <span className="local-gpu-badge" data-tone="ok">
                {drivingSource === "gamepad" ? "Xbox 手柄控制中" : "键盘遥操中"}
              </span>
            )}
          </div>
          <p className="local-gpu-hud-sub">
            {primaryCam === "third"
              ? isFixedCam
                ? "固定机位锁定在房间坐标系（机器人走动不跟随）· 拖拽可微调机位角度 · 双击复位"
                : "跟随机器人机位 · 左键拖拽旋转 · 滚轮缩放 · 快捷键 1/2/3 切换模式"
              : "当前主画面为第一人称 camera_4（VLA 视觉输入）· 点击右下角可切回场景/跟随视角"}
          </p>
        </div>

        {/* Main Video Stream (Backpressure-safe FrameCanvas -> zero freeze, zero connection leak) */}
        {online ? (
          <FrameCanvas
            url={framePrimarySrc}
            intervalMs={66}
            className="local-gpu-stream"
            onReady={setStreamReady}
            onResolution={(w, h) => setStreamRes([w, h])}
          />
        ) : (
          <div className="local-gpu-empty">
            <strong>未连接到本地 GPU 桥接服务</strong>
            <span>请在本机终端启动 3pkg 仿真 + SONIC + VLA 编排服务：</span>
            <code>bash /home/zzx/telehub-local-gpu/restart_all.sh</code>
            <span style={{ fontSize: 11.5, opacity: 0.78 }}>
              当前目标：{ctrlUrl}（可在右侧栏修改地址）
            </span>
          </div>
        )}

        {/* Picture-in-Picture (First-person camera_4 or Third-person) */}
        {online && showPip && (
          <div
            className="local-gpu-pip"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setPrimaryCam(secondaryCam)}
            title="点击切换为主视角"
            style={{ cursor: "pointer" }}
          >
            <FrameCanvas url={frameSecondarySrc} intervalMs={120} />
            <span className="local-gpu-pip-label">
              {secondaryCam === "ego" ? "第一人称 camera_4 (VLA 视角)" : CAM_PRESETS[camPreset].label}
            </span>
          </div>
        )}

        {/* Bottom-right Viewport Controls */}
        <div className="local-gpu-stage-bar" onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            data-active={primaryCam === "third" && camPreset === "fixed_room"}
            onClick={() => applyCamPreset("fixed_room")}
          >
            场景固定
          </button>
          <button
            type="button"
            data-active={primaryCam === "third" && camPreset === "fixed_table"}
            onClick={() => applyCamPreset("fixed_table")}
          >
            餐桌固定
          </button>
          <button
            type="button"
            data-active={primaryCam === "third" && camPreset === "follow_overview"}
            onClick={() => applyCamPreset("follow_overview")}
          >
            跟随视角
          </button>
          <button
            type="button"
            data-active={primaryCam === "third" && camPreset === "follow_close"}
            onClick={() => applyCamPreset("follow_close")}
          >
            近景跟随
          </button>
          <button
            type="button"
            data-active={primaryCam === "ego"}
            onClick={() => setPrimaryCam("ego")}
          >
            第一人称 VLA
          </button>
          <button
            type="button"
            data-active={showPip}
            onClick={() => setShowPip((v) => !v)}
          >
            画中画
          </button>
        </div>
      </div>

      {/* Right: TeleHub Studio Control Panel */}
      <aside className="wasm-sim-panel">
        <div className="wasm-sim-panel-title">
          <h3>本地 GPU 控制台</h3>
          <span className="wasm-sim-state" data-running={online && streamReady}>
            <i />
            {online
              ? streamReady
                ? streamRes
                  ? `${streamRes[0]}×${streamRes[1]} ${streamRes[0] >= 1920 ? "FHD" : "HD"}`
                  : "1920×1080 FHD"
                : "缓冲中…"
              : "未连接"}
          </span>
        </div>

        {/* Live 4-step workflow guide */}
        <div className="local-gpu-flow" aria-label="操作步骤">
          <span
            className="local-gpu-flow-step"
            data-step={
              !online
                ? "pending"
                : status.state === "STOPPED" || sonicRestarting
                  ? "active"
                  : "done"
            }
          >
            1.启动
          </span>
          <span
            className="local-gpu-flow-step"
            data-step={
              !online || status.state === "STOPPED" || sonicRestarting
                ? "pending"
                : status.harness
                  ? "active"
                  : "done"
            }
          >
            2.放绳
          </span>
          <span
            className="local-gpu-flow-step"
            data-step={
              !online || status.harness
                ? "pending"
                : activeModeSlot === 1
                  ? "active"
                  : status.state === "TELEOP_HOLD" || activeModeSlot === 2
                    ? "done"
                    : "active"
            }
          >
            3.抓取[1]
          </span>
          <span
            className="local-gpu-flow-step"
            data-step={
              !online || status.harness
                ? "pending"
                : activeModeSlot === 2
                  ? "active"
                  : "pending"
            }
          >
            4.放置[2]
          </span>
        </div>

        {/* Card 1: 1 / 2 / 3 Mode Selector */}
        <section className="wasm-sim-card">
          <div className="wasm-sim-card-head">
            <span className="wasm-sim-card-title">模式切换（快捷键 1 / 2 / 3）</span>
            <span className="wasm-sim-meta-val" data-tone={online ? "ok" : "warn"}>
              {activeModeSlot ? `当前 #${activeModeSlot}` : "待启动"}
            </span>
          </div>
          <div className="local-gpu-mode-grid">
            <button
              type="button"
              className="local-gpu-mode-btn"
              data-active={activeModeSlot === 1}
              disabled={!online}
              onClick={triggerMode1}
            >
              <span className="local-gpu-mode-left">
                <span className="local-gpu-mode-key">1</span>
                <span>
                  <div className="local-gpu-mode-title">抓取 VLA (Pick)</div>
                  <div className="local-gpu-mode-sub">Policy :{pickPort}</div>
                </span>
              </span>
              <span className="local-gpu-mode-sub">{activeModeSlot === 1 ? "运行中" : "触发"}</span>
            </button>

            <button
              type="button"
              className="local-gpu-mode-btn"
              data-active={activeModeSlot === 2}
              disabled={!online}
              onClick={triggerMode2}
            >
              <span className="local-gpu-mode-left">
                <span className="local-gpu-mode-key">2</span>
                <span>
                  <div className="local-gpu-mode-title">放置 VLA (Place)</div>
                  <div className="local-gpu-mode-sub">Policy :{placePort}</div>
                </span>
              </span>
              <span className="local-gpu-mode-sub">{activeModeSlot === 2 ? "运行中" : "触发"}</span>
            </button>

            <button
              type="button"
              className="local-gpu-mode-btn"
              data-active={activeModeSlot === 3}
              disabled={!online}
              onClick={triggerMode3}
            >
              <span className="local-gpu-mode-left">
                <span className="local-gpu-mode-key">3</span>
                <span>
                  <div className="local-gpu-mode-title">SONIC 遥操</div>
                  <div className="local-gpu-mode-sub">C++ TensorRT v1.1</div>
                </span>
              </span>
              <span className="local-gpu-mode-sub">
                {status?.state === "TELEOP_HOLD" ? "持臂中" : activeModeSlot === 3 ? "运行中" : "切回"}
              </span>
            </button>
          </div>

          {status?.state === "TELEOP_HOLD" && (
            <div className="wasm-sim-inline-actions">
              <button
                type="button"
                className="wasm-sim-btn compact"
                onClick={() => sendDiscrete("举臂搬运姿态 (Carry)", { cmd: "carry" })}
              >
                举臂搬运
              </button>
              <button
                type="button"
                className="wasm-sim-btn compact"
                onClick={() => sendDiscrete("松手放臂回归遥操", { cmd: "arms_down" }, ["TELEOP"])}
              >
                松手放臂
              </button>
            </div>
          )}
        </section>

        {/* Card 2: Run & Safety */}
        <section className="wasm-sim-card">
          <div className="wasm-sim-card-head">
            <span className="wasm-sim-card-title">运行与安全控制</span>
            <span
              className="wasm-sim-meta-val"
              data-tone={!status ? undefined : status.harness ? (canDropHarness ? "ok" : "warn") : "ok"}
            >
              {!status
                ? "—"
                : status.soft_resetting
                  ? "快速复位中 (<1s)…"
                  : status.sonic_restarting
                    ? "SONIC 冷启加载中 (~7s)…"
                    : status.start_retrying
                      ? "正在唤醒 SONIC…"
                      : status.harness
                        ? canDropHarness
                          ? "已站稳 · 可放绳"
                          : "保护绳已挂 · 等待站稳"
                        : "保护绳已放"}
            </span>
          </div>
          <div className="wasm-sim-controls">
            <button
              type="button"
              className={`wasm-sim-btn${status?.state === "STOPPED" || sonicRestarting ? " primary" : ""}`}
              disabled={!online || (status?.state !== "STOPPED" && canDropHarness)}
              onClick={() => sendDiscrete("启动 SONIC（自动等待引擎就绪）", { cmd: "start" }, ["TELEOP"])}
            >
              {status?.start_retrying ? "唤醒 SONIC 中…" : "启动 SONIC"}
            </button>
            <button
              type="button"
              className={`wasm-sim-btn${status?.harness ? (canDropHarness ? " warn-soft" : "") : ""}`}
              disabled={!online || (Boolean(status?.harness) && !canDropHarness)}
              title={
                status?.harness && !canDropHarness
                  ? "复位后等待 SONIC 将机器人稳稳撑起（z ≥ 0.77 m），站稳后自动解锁放绳"
                  : undefined
              }
              onClick={() => {
                const next = !(status?.harness ?? true);
                sendDiscrete(next ? "挂上保护绳" : "放开保护绳", { cmd: "harness", enabled: next });
              }}
            >
              {status?.harness ? (canDropHarness ? "放开保护绳 (H)" : "等待站稳…") : "挂上保护绳 (H)"}
            </button>
            <button
              type="button"
              className="wasm-sim-btn primary"
              disabled={!online}
              title="瞬时把巧克力盒放回餐桌初始位置（<10ms，不动机器人、不重启 SONIC）"
              onClick={() => sendDiscrete("只复位巧克力盒 (R)", { cmd: "reset_object" })}
            >
              复位巧克力盒 (R)
            </button>
            <button
              type="button"
              className="wasm-sim-btn"
              disabled={!online}
              title="快速复位机器人与物体（免重启 SONIC，<1s 恢复；急停后自动冷启）"
              onClick={() => sendDiscrete("快速复位仿真", { cmd: "reset" }, ["TELEOP", "STOPPED"])}
            >
              快速复位仿真
            </button>
            <button
              type="button"
              className="wasm-sim-btn"
              disabled={!online}
              title="仅在 SONIC 引擎异常时使用：强制重启 C++ TensorRT 进程（~7s）"
              onClick={() => sendDiscrete("冷启 SONIC 引擎", { cmd: "hard_reset" }, ["TELEOP"])}
            >
              冷启 SONIC
            </button>
            <button
              type="button"
              className="wasm-sim-btn danger"
              disabled={!online}
              onClick={() => sendDiscrete("急停 E-STOP", { cmd: "estop" }, ["ESTOP"])}
            >
              急停 E-STOP
            </button>
          </div>
        </section>

        {/* Card 3: Live Telemetry */}
        <section className="wasm-sim-card">
          <div className="wasm-sim-card-head">
            <span className="wasm-sim-card-title">实时遥测</span>
            <span className="wasm-sim-meta-val">
              {status?.vla_tx ? `VLA 帧 ${status.vla_tx}` : "本地 MuJoCo"}
            </span>
          </div>
          <dl className="wasm-sim-telemetry">
            <div className="wasm-sim-metric">
              <dt>骨盆高度 z</dt>
              <dd style={{ color: status?.z != null && status.z > 0.72 ? "var(--ok)" : undefined }}>
                {status?.z != null ? status.z.toFixed(2) : "—"} <small>m</small>
              </dd>
            </div>
            <div className="wasm-sim-metric">
              <dt>相机帧率</dt>
              <dd>
                {status?.camera_fps && status.camera_fps > 0 ? status.camera_fps.toFixed(0) : "—"} <small>fps</small>
              </dd>
            </div>
            <div className="wasm-sim-metric">
              <dt>VLA 推理</dt>
              <dd>
                {status?.infer_ms && status.infer_ms > 0 ? status.infer_ms.toFixed(0) : "—"} <small>ms</small>
              </dd>
            </div>
            <div className="wasm-sim-metric">
              <dt>保护绳</dt>
              <dd className="wasm-sim-harness-status" data-attached={String(Boolean(status?.harness))}>
                {status ? (status.harness ? "已挂绳" : "已释放") : "—"}
              </dd>
            </div>
          </dl>
          {(ack || status?.event) && (
            <div className="wasm-sim-meta-row" style={{ paddingTop: 2 }}>
              <span>状态回执</span>
              <span
                className="wasm-sim-meta-val"
                title={ack || status?.event || ""}
                data-tone={status?.event?.includes("ignored") || status?.event?.includes("refused") ? "warn" : "ok"}
              >
                {ack || status?.event}
              </span>
            </div>
          )}
        </section>

        {/* Card 4: Gamepad, Keyboard & Bridge Endpoint */}
        <section className="wasm-sim-card">
          <div className="wasm-sim-card-head">
            <span className="wasm-sim-card-title">控制输入与连接</span>
            <span
              className="wasm-sim-meta-val"
              data-tone={status?.host_gamepad || gamepadName ? "ok" : undefined}
            >
              {status?.host_gamepad
                ? "本机 Xbox 直连 (50Hz)"
                : gamepadName
                  ? "浏览器 Xbox 透传"
                  : "键盘 / 手柄待机"}
            </span>
          </div>
          <p className="local-gpu-keys-hint">
            <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> 移动 · <kbd>Q</kbd><kbd>E</kbd> 左/右转 ·{" "}
            <kbd>1</kbd> 抓取 · <kbd>2</kbd> 放置 · <kbd>3</kbd> SONIC · <kbd>R</kbd> 复位巧克力盒 ·{" "}
            <kbd>H</kbd> 放绳 · <kbd>Esc</kbd> 急停（插上 Xbox 手柄自动直控）
          </p>
          <div className="local-gpu-url-row">
            <input
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") applyUrl();
              }}
              placeholder="http://127.0.0.1:15560"
            />
            <button type="button" className="wasm-sim-btn compact" onClick={applyUrl}>
              重连
            </button>
          </div>
        </section>
      </aside>
    </div>
  );
}
