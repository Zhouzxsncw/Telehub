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
  start_retrying?: boolean;
  ready_to_drop_harness?: boolean;
  infer_ms?: number;
  vla_state?: string;
  vla_tx?: number;
  camera_third_ready?: boolean;
  camera_ego_ready?: boolean;
  camera_fps?: number;
  models?: Record<string, ModelMeta>;
};

type CamPose = { dist: number; azimuth: number; elevation: number };

type PadPayload = {
  lx: number;
  ly: number;
  rx: number;
  ry: number;
  lt?: number;
  rt?: number;
  buttons: Record<string, boolean>;
};

const DEFAULT_CAM: CamPose = { dist: 6, azimuth: 135, elevation: -25 };
const CAM_PRESETS: Record<string, { label: string; pose: CamPose }> = {
  overview: { label: "全局", pose: { dist: 6.0, azimuth: 135, elevation: -25 } },
  closeup: { label: "近景", pose: { dist: 2.8, azimuth: 155, elevation: -18 } },
  side: { label: "侧视抓取", pose: { dist: 2.6, azimuth: 90, elevation: -16 } },
};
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
  const trigger = (idx: number) => clamp(gp.buttons[idx]?.value ?? 0, 0, 1);

  const lx = applyDeadzone(gp.axes[0] ?? 0);
  const ly = applyDeadzone(-(gp.axes[1] ?? 0));
  const rx = applyDeadzone(gp.axes[2] ?? 0);
  const ry = applyDeadzone(-(gp.axes[3] ?? 0));
  const lt = trigger(6);
  const rt = trigger(7);

  const buttons: Record<string, boolean> = {
    A: pressed(0),
    B: pressed(1),
    X: pressed(2),
    Y: pressed(3),
    LB: pressed(4),
    RB: pressed(5),
    SELECT: pressed(8),
    START: pressed(9),
    L3: pressed(10),
    R3: pressed(11),
    DPAD_UP: pressed(12),
    DPAD_DOWN: pressed(13),
    DPAD_LEFT: pressed(14),
    DPAD_RIGHT: pressed(15),
  };

  const anyBtn = Object.values(buttons).some(Boolean);
  const active = Boolean(lx || ly || rx || ry || lt > 0.08 || rt > 0.08 || anyBtn);

  return {
    pad: { lx, ly, rx, ry, lt, rt, buttons },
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

export default function LocalGpuView() {
  const [ctrlUrl, setCtrlUrl] = useState<string>("http://127.0.0.1:15560");
  const [urlDraft, setUrlDraft] = useState<string>("http://127.0.0.1:15560");
  const [status, setStatus] = useState<OrchStatus | null>(null);
  const [streamMode, setStreamMode] = useState<"mjpeg" | "poll">("mjpeg");
  const [streamNonce, setStreamNonce] = useState(1);
  const [streamReady, setStreamReady] = useState(false);
  const [pollFrameUrl, setPollFrameUrl] = useState<string | null>(null);
  const [pollFps, setPollFps] = useState(0);
  const [primaryCam, setPrimaryCam] = useState<"third" | "ego">("third");
  const [showPip, setShowPip] = useState(true);
  const [ack, setAck] = useState<string | null>(null);
  const [pending, setPending] = useState<{ label: string; want: string[] } | null>(null);
  const [drivingSource, setDrivingSource] = useState<"idle" | "keyboard" | "gamepad">("idle");
  const [gamepadName, setGamepadName] = useState<string | null>(null);

  const statusRef = useRef<OrchStatus | null>(null);
  statusRef.current = status;
  const wasOnlineRef = useRef(false);
  const keysRef = useRef<Set<string>>(new Set());
  const camRef = useRef<CamPose>({ ...DEFAULT_CAM });
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const camThrottleRef = useRef<{ lastSent: number; timer: number | null }>({ lastSent: 0, timer: null });
  const prevBlobRef = useRef<string | null>(null);
  const pollFramesRef = useRef(0);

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

  // 1. Poll lightweight O(1) orchestrator status every 500 ms.
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const res = await fetch(ctrlUrl, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as OrchStatus;
        if (!alive) return;
        setStatus(data);
        if (!wasOnlineRef.current) {
          wasOnlineRef.current = true;
          setStreamNonce((n) => n + 1);
        }
      } catch {
        if (!alive) return;
        wasOnlineRef.current = false;
        setStatus(null);
        setStreamReady(false);
      }
    };
    void poll();
    const t = window.setInterval(poll, 500);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [ctrlUrl]);

  // 2. Fallback /frame polling ONLY when MJPEG /stream is unavailable (e.g., before restart_all.sh).
  useEffect(() => {
    if (streamMode !== "poll") {
      if (prevBlobRef.current) {
        URL.revokeObjectURL(prevBlobRef.current);
        prevBlobRef.current = null;
      }
      setPollFrameUrl(null);
      return;
    }
    let alive = true;
    let timer = 0;
    const tick = async () => {
      try {
        const r = await fetch(`${ctrlUrl}/frame?cam=${primaryCam}`, { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const blob = await r.blob();
        if (!alive) return;
        const url = URL.createObjectURL(blob);
        if (prevBlobRef.current) URL.revokeObjectURL(prevBlobRef.current);
        prevBlobRef.current = url;
        setPollFrameUrl(url);
        setStreamReady(true);
        pollFramesRef.current += 1;
      } catch {
        if (alive) setStreamReady(false);
      }
      if (alive) timer = window.setTimeout(tick, 60);
    };
    void tick();
    const fpsTimer = window.setInterval(() => {
      setPollFps(pollFramesRef.current);
      pollFramesRef.current = 0;
    }, 1000);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      window.clearInterval(fpsTimer);
      if (prevBlobRef.current) {
        URL.revokeObjectURL(prevBlobRef.current);
        prevBlobRef.current = null;
      }
    };
  }, [ctrlUrl, primaryCam, streamMode]);

  // 3. Pending command ack watcher.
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

  // 4. Unified Keyboard (WASD/QE + 1/2/3/H) + Web Gamepad API (Xbox) input loop at 20 Hz.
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

      if (gp && (gp.active || gpHadInputRef.current)) {
        gpHadInputRef.current = gp.active;
        setDrivingSource(gp.active ? "gamepad" : "idle");
        enqueuePad(gp.pad);
      } else if (gpHadInputRef.current) {
        gpHadInputRef.current = false;
        setDrivingSource("idle");
        enqueuePad({ lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, buttons: {} });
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
    c.dist = clamp(c.dist * Math.exp(e.deltaY * 0.001), 2, 15);
    sendCamThrottled({ ...c });
  };

  const resetCamera = () => {
    camRef.current = { ...DEFAULT_CAM };
    sendCamThrottled({ ...DEFAULT_CAM }, true);
    setAck("第三人称视角已复位");
  };

  const applyCamPreset = (key: keyof typeof CAM_PRESETS) => {
    const preset = CAM_PRESETS[key];
    if (!preset) return;
    camRef.current = { ...preset.pose };
    setPrimaryCam("third");
    sendCamThrottled({ ...preset.pose }, true);
    setAck(`已切换视角：${preset.label}`);
  };

  const applyUrl = () => {
    const clean = urlDraft.trim().replace(/\/+$/, "");
    if (!clean) return;
    setCtrlUrl(clean);
    setStreamMode("mjpeg");
    setStreamNonce((n) => n + 1);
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
  const mjpegPrimarySrc = `${ctrlUrl}/stream?cam=${primaryCam}&s=${streamNonce}`;
  const mjpegSecondarySrc = `${ctrlUrl}/stream?cam=${secondaryCam}&s=${streamNonce}`;
  const effectiveFps = streamMode === "mjpeg" ? (status?.camera_fps ?? 0) : pollFps;

  return (
    <div className="local-gpu-workspace">
      {/* Left: Live MuJoCo Camera Viewport + Ego PiP */}
      <div
        className="local-gpu-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
        onDoubleClick={resetCamera}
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
            {drivingSource !== "idle" && (
              <span className="local-gpu-badge" data-tone="ok">
                {drivingSource === "gamepad" ? "Xbox 手柄控制中" : "键盘遥操中"}
              </span>
            )}
          </div>
          <p className="local-gpu-hud-sub">
            {primaryCam === "third"
              ? "左键拖拽旋转 · 滚轮缩放 · 双击复位视角 · 快捷键 1/2/3 切换模式"
              : "当前主画面为第一人称 camera_4（VLA 视觉输入）· 点击右下角可切回第三人称"}
          </p>
        </div>

        {/* Main Video Stream */}
        {online ? (
          streamMode === "mjpeg" ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={mjpegPrimarySrc}
              src={mjpegPrimarySrc}
              alt="local gpu camera"
              draggable={false}
              className="local-gpu-stream"
              onLoad={() => setStreamReady(true)}
              onError={() => {
                setStreamReady(false);
                setStreamMode("poll");
              }}
            />
          ) : pollFrameUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={pollFrameUrl}
              alt="local gpu camera fallback"
              draggable={false}
              className="local-gpu-stream"
            />
          ) : (
            <div className="local-gpu-empty">
              <strong>正在等待相机画面…</strong>
              <span>仿真与相机通道启动中（{ctrlUrl}）</span>
            </div>
          )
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
        {online && showPip && streamMode === "mjpeg" && (
          <div
            className="local-gpu-pip"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setPrimaryCam(secondaryCam)}
            title="点击切换为主视角"
            style={{ cursor: "pointer" }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img key={mjpegSecondarySrc} src={mjpegSecondarySrc} alt="secondary camera" draggable={false} />
            <span className="local-gpu-pip-label">
              {secondaryCam === "ego" ? "第一人称 camera_4 (VLA 视角)" : "第三人称视角"}
            </span>
          </div>
        )}

        {/* Bottom-right Viewport Controls */}
        <div className="local-gpu-stage-bar" onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            data-active={primaryCam === "third"}
            onClick={() => setPrimaryCam("third")}
          >
            第三人称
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
          <button type="button" onClick={() => applyCamPreset("closeup")}>
            近景
          </button>
          <button type="button" onClick={() => applyCamPreset("side")}>
            侧视
          </button>
          <button type="button" onClick={resetCamera}>
            全局
          </button>
        </div>
      </div>

      {/* Right: TeleHub Studio Control Panel */}
      <aside className="wasm-sim-panel">
        <div className="wasm-sim-panel-title">
          <h3>本地 GPU 控制台</h3>
          <span className="wasm-sim-state" data-running={online && streamReady}>
            <i />
            {online ? (streamMode === "mjpeg" ? "MJPEG 实时" : "轮询兼容") : "未连接"}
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
                  <div className="local-gpu-mode-sub">C++ TensorRT WBC</div>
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
                : status.sonic_restarting
                  ? "SONIC 重启加载中 (~12s)…"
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
                  ? "复位后 SONIC 需约 12 秒加载 TensorRT 并将机器人撑起至 z ≥ 0.77 m，站稳后自动解锁放绳"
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
              className="wasm-sim-btn"
              disabled={!online}
              onClick={() => sendDiscrete("复位仿真与 SONIC", { cmd: "reset" }, ["STOPPED"])}
            >
              复位仿真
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
                {effectiveFps > 0 ? effectiveFps.toFixed(0) : "—"} <small>fps</small>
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
            <span className="wasm-sim-meta-val" data-tone={gamepadName ? "ok" : undefined}>
              {gamepadName ? "Xbox 手柄已接入" : "键盘 / 手柄待机"}
            </span>
          </div>
          <p className="local-gpu-keys-hint">
            <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> 移动 · <kbd>Q</kbd><kbd>E</kbd> 左/右转 ·{" "}
            <kbd>1</kbd> 抓取 · <kbd>2</kbd> 放置 · <kbd>3</kbd> SONIC · <kbd>H</kbd> 放绳 ·{" "}
            <kbd>Esc</kbd> 急停（插上 Xbox 手柄自动直控）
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
