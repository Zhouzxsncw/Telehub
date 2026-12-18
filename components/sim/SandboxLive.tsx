"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { MeshGeometry, VisualGeom } from "@/lib/wasm-sim/protocol";
import { WasmViewport, type ViewportFrame } from "./WasmSimulator";
import { FrameCanvas } from "./LocalGpuView";
import { api, decode, type Binding, type Manifest, type useSandbox } from "./useSandbox";

type Live = ReturnType<typeof useSandbox> & { endpoint: string; manifest: Manifest };
type Geometry = { meshes: MeshGeometry[]; geoms: VisualGeom[] };

function ThreeView({ url, session, frame }: {
  url: string; session: string; frame: RefObject<ViewportFrame | null>;
}) {
  const [scene, setScene] = useState<Geometry>();
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    async function load() {
      const response = await fetch(url, {
        signal: ctrl.signal, headers: { Authorization: "Bearer " + session },
      });
      if (!response.ok) throw new Error("三维资源加载失败 " + response.status);
      const { meshes, geoms } = await response.json();
      const geometry = meshes.map((m: { positions: string; triangles: string }) => ({
        positions: new Float32Array(decode(m.positions)),
        triangles: new Uint32Array(decode(m.triangles)),
      }));
      if (!Array.isArray(geoms) || !geoms.length || geoms.some(g =>
        !["mesh", "plane", "sphere", "ellipsoid", "box", "cylinder", "capsule"].includes(g.kind) ||
        g.size?.length !== 3 || g.rgba?.length !== 4 || (g.kind === "mesh" && !geometry[g.mesh])
      )) throw new Error("不支持的场景几何");
      if (!ctrl.signal.aborted) setScene({ meshes: geometry, geoms });
    }
    load().catch(e => { if (!ctrl.signal.aborted) setError(String(e)); });
    return () => ctrl.abort();
  }, [url, session]);
  return scene ? <>
    <WasmViewport scene={scene} sceneGeneration={generation} robotModel="g1-full" frameRef={frame} follow={false} />
    <button className="btn sb-reset" onClick={() => setGeneration(n => n + 1)}>重置视角</button>
  </> : <span>{error || "加载三维资源…"}</span>;
}

function freeUrl(url: string, p: NonNullable<Manifest["freeCamera"]>): string {
  const u = new URL(url);
  u.searchParams.set("az", p.azimuth.toFixed(3));
  u.searchParams.set("el", p.elevation.toFixed(3));
  u.searchParams.set("dist", p.distance.toFixed(3));
  u.searchParams.set("lx", p.lookat[0].toFixed(3));
  u.searchParams.set("ly", p.lookat[1].toFixed(3));
  u.searchParams.set("lz", p.lookat[2].toFixed(3));
  return u.toString();
}

function Camera({ url, session, format, freeCamera }: {
  url: string; session: string; format: string; freeCamera?: Manifest["freeCamera"];
}) {
  const [ready, setReady] = useState<boolean | null>(null);
  const stream = useRef<HTMLImageElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const pose = useRef<{ lookat: number[]; distance: number; azimuth: number; elevation: number } | null>(
    freeCamera ? { ...freeCamera, lookat: [...freeCamera.lookat] } : null,
  );
  const drag = useRef<{ pan: boolean; x: number; y: number } | null>(null);
  const lastPush = useRef(0);
  const pending = useRef(false);
  const [viewUrl, setViewUrl] = useState(() => (pose.current ? freeUrl(url, pose.current) : url));

  const flush = useCallback((force = false) => {
    if (!pose.current) return;
    const now = performance.now();
    if (!force && now - lastPush.current < 50) {
      pending.current = true;
      return;
    }
    lastPush.current = now;
    pending.current = false;
    setViewUrl(freeUrl(url, pose.current));
  }, [url]);

  useEffect(() => {
    const el = area.current;
    if (!pose.current || !el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = pose.current!;
      p.distance = Math.max(0.3, Math.min(30, p.distance * Math.exp(e.deltaY * 0.0012)));
      flush(true);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [flush]);

  useEffect(() => {
    if (format !== "mjpeg") return;
    const ctrl = new AbortController();
    let objectURL = "";
    async function read() {
      const res = await fetch(url, { headers: { Authorization: "Bearer " + session }, signal: ctrl.signal });
      if (!res.ok || !res.body) throw new Error("相机连接失败");
      const reader = res.body.getReader();
      // JPEG SOI/EOI markers can straddle consecutive HTTP chunks.
      let previous = 0, size = 0;
      const buffer = new Uint8Array(8 * 1024 * 1024);
      while (!ctrl.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const byte of value) {
          if (previous === 255 && byte === 216 && size === 0) {
            buffer[size++] = previous;
          }
          if (size > 0) {
            if (size === buffer.length) throw new Error("相机帧过大");
            buffer[size++] = byte;
            if (previous === 255 && byte === 217 && stream.current) {
              URL.revokeObjectURL(objectURL);
              objectURL = URL.createObjectURL(new Blob([buffer.slice(0, size)], { type: "image/jpeg" }));
              stream.current.src = objectURL;
              size = 0;
            }
          }
          previous = byte;
        }
      }
    }
    void read().catch(() => { if (!ctrl.signal.aborted) setReady(false); });
    return () => { ctrl.abort(); URL.revokeObjectURL(objectURL); };
  }, [format, url, session]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!pose.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { pan: e.button === 2 || e.shiftKey, x: e.clientX, y: e.clientY };
    e.preventDefault();
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current, p = pose.current;
    if (!d || !p) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.x = e.clientX;
    d.y = e.clientY;
    if (d.pan) {
      const az = (p.azimuth * Math.PI) / 180, el = (p.elevation * Math.PI) / 180;
      const off = [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)];
      const fwd = [-off[0], -off[1], -off[2]];
      const rl = Math.hypot(fwd[1], fwd[0]) || 1;
      const right = [fwd[1] / rl, -fwd[0] / rl, 0];
      const up = [
        right[1] * fwd[2] - right[2] * fwd[1],
        right[2] * fwd[0] - right[0] * fwd[2],
        right[0] * fwd[1] - right[1] * fwd[0],
      ];
      const k = p.distance * 0.0016;
      p.lookat[0] += (-right[0] * dx + up[0] * dy) * k;
      p.lookat[1] += (-right[1] * dx + up[1] * dy) * k;
      p.lookat[2] += (-right[2] * dx + up[2] * dy) * k;
    } else {
      p.azimuth -= dx * 0.35;
      p.elevation = Math.max(-89, Math.min(89, p.elevation - dy * 0.3));
    }
    flush();
  };
  const endDrag = (e: React.PointerEvent) => {
    if (drag.current) {
      drag.current = null;
      if (pending.current) flush(true);
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const reset = () => {
    if (!freeCamera || !pose.current) return;
    pose.current = { ...freeCamera, lookat: [...freeCamera.lookat] };
    flush(true);
  };

  if (freeCamera && pose.current) {
    return <>
      <div className="sb-free" ref={area}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={endDrag} onPointerCancel={endDrag}
        onDoubleClick={reset} onContextMenu={e => e.preventDefault()}>
        <FrameCanvas className="sb-camera" session={session} url={viewUrl} onReady={setReady} />
      </div>
      <button type="button" className="btn sb-reset" onClick={reset}>重置视角</button>
      {ready === false && <span className="sb-overlay">相机无信号，请检查本地渲染服务</span>}
    </>;
  }
  return <>
    {format === "jpeg"
      ? <FrameCanvas className="sb-camera" session={session} url={url} onReady={setReady} />
      : <img className="sb-camera" ref={stream} alt="实时相机"
          onLoad={() => setReady(true)} onError={() => setReady(false)} />}
    {ready === false && <span className="sb-overlay">相机无信号，请检查本地渲染服务</span>}
  </>;
}

const modifiers = ["Control", "Alt", "Shift", "Meta"] as const;

const GP_LABELS: Record<string, string> = {
  Button0: "A", Button1: "B", Button2: "X", Button3: "Y",
  Button4: "LB", Button5: "RB", Button6: "LT", Button7: "RT",
  Button8: "View", Button9: "Start", Button10: "L3", Button11: "R3",
  Button12: "D↑", Button13: "D↓", Button14: "D←", Button15: "D→",
};

function normalizeGamepad(device: Gamepad | null | undefined) {
  if (!device) return { device: "gamepad", axes: [] as number[], buttons: [] as number[] };
  const rawA = Array.from(device.axes);
  const rawB = Array.from(device.buttons, b => b.value);
  if (device.mapping === "standard") {
    return {
      device: "gamepad",
      axes: [rawA[0] ?? 0, rawA[1] ?? 0, rawA[2] ?? 0, rawA[3] ?? 0],
      buttons: Array.from({ length: 16 }, (_, i) => rawB[i] ?? 0),
    };
  }
  const buttons = new Array<number>(16).fill(0);
  for (let i = 0; i < 6; i++) buttons[i] = rawB[i] ?? 0;
  buttons[6] = Math.max(0, Math.min(1, ((rawA[2] ?? -1) + 1) * 0.5));
  buttons[7] = Math.max(0, Math.min(1, ((rawA[5] ?? -1) + 1) * 0.5));
  buttons[8] = rawB[6] ?? 0;
  buttons[9] = rawB[7] ?? 0;
  buttons[10] = rawB[9] ?? 0;
  buttons[11] = rawB[10] ?? 0;
  const hatX = rawA[6] ?? 0;
  const hatY = rawA[7] ?? 0;
  if (hatX < -0.5 || (rawB[14] ?? 0) > 0.5) buttons[14] = 1;
  if (hatX > 0.5 || (rawB[15] ?? 0) > 0.5) buttons[15] = 1;
  if (hatY < -0.5 || (rawB[12] ?? 0) > 0.5) buttons[12] = 1;
  if (hatY > 0.5 || (rawB[13] ?? 0) > 0.5) buttons[13] = 1;
  return {
    device: "gamepad",
    axes: [rawA[0] ?? 0, rawA[1] ?? 0, rawA[3] ?? 0, rawA[4] ?? 0],
    buttons,
  };
}

function prettyKey(parts: string[]): string {
  return parts.map(p => {
    if (/^Key[A-Z]$/.test(p)) return p.slice(3);
    if (/^Digit\d$/.test(p)) return p.slice(5);
    if (p === "Escape") return "Esc";
    return p;
  }).join(" + ");
}

const KEY_ACTIONS = ["pick", "place", "start", "stop", "reset"] as const;

export default function SandboxLive({ endpoint, manifest: m, state, frame, send, setError }: Live) {
  const [choice, setChoice] = useState("");
  const [focused, setFocused] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pad, setPad] = useState("");
  const [log, setLog] = useState<string[]>([]);
  const down = useRef(new Set<string>());
  const area = useRef<HTMLDivElement>(null);
  const selected = m.views.find(v => v.id === choice) ?? (choice === "__3d" && m.revision ? undefined : m.views[0]);
  const base = endpoint + api;
  const release = useCallback(() => {
    down.current.clear();
    setFocused(false);
    setPad("");
    send("release_all");
  }, [send]);
  useEffect(() => {
    const hide = () => { if (document.hidden) release(); };
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [release]);
  useEffect(() => {
    if (state.event) setLog(old => [String(state.event), ...old].slice(0, 6));
  }, [state.event]);
  useEffect(() => {
    if (!focused || m.gamepad !== "browser") return;
    let last = "";
    const id = setInterval(() => {
      let device: Gamepad | null | undefined;
      try { device = navigator.getGamepads?.().find(Boolean); }
      catch { setPad("浏览器未授权手柄"); return; }
      setPad(device?.id ?? "");
      if (!device && !last) return;
      const snapshot = normalizeGamepad(device);
      const serialized = JSON.stringify(snapshot);
      if (serialized !== last) send("input", snapshot);
      last = device ? serialized : "";
    }, 40);
    return () => clearInterval(id);
  }, [focused, m.gamepad, send]);

  function keyboard(e: KeyboardEvent, phase: "down" | "up") {
    if (!focused || uploading || e.nativeEvent.isComposing) return;
    const mods: string[] = modifiers.filter(k => k !== e.key && e.getModifierState(k));
    if (phase === "down") {
      if (!m.bindings.some(b => b.device === "keyboard" && b.code === e.code &&
        (b.modifiers?.length ?? 0) === mods.length && (b.modifiers ?? []).every(k => mods.includes(k)))) return;
      down.current.add(e.code);
    } else if (!down.current.delete(e.code)) return;
    e.preventDefault();
    e.stopPropagation();
    send("input", { device: "keyboard", code: e.code, key: e.key, phase, modifiers: mods, repeat: e.repeat });
  }

  function triggerBinding(b: Binding | undefined) {
    if (!b || uploading) return;
    const msg = { device: b.device, code: b.code, modifiers: b.modifiers ?? [], repeat: false };
    send("input", { ...msg, phase: "down" });
    send("input", { ...msg, phase: "up" });
  }

  async function upload(file: File) {
    if (file.size > 50 * 1024 * 1024) return setError("场景包不能超过 50 MiB");
    setUploading(true);
    release();
    setError("");
    try {
      const response = await fetch(base + "/scenes", {
        method: "POST", body: file, headers: { Authorization: "Bearer " + m.session },
        signal: AbortSignal.timeout(60000),
      });
      if (!response.ok) throw new Error((await response.text()).slice(0, 300) || response.statusText);
      setLog(old => ["场景已加载 · " + file.name, ...old].slice(0, 6));
    } catch (e) { setError("场景上传失败 · " + String(e)); }
    finally { setUploading(false); }
  }

  const keyGroups = KEY_ACTIONS.flatMap(action => {
    const list = m.bindings.filter(b => (b.action ?? b.code) === action);
    if (!list.length) return [];
    return [{
      action,
      label: list[0].label,
      keys: list.map(b => b.device === "gamepad"
        ? `手柄 ${GP_LABELS[b.code] ?? b.code}`
        : prettyKey([...(b.modifiers ?? []), b.code])),
      binding: list.find(b => b.device === "keyboard") ?? list[0],
    }];
  });
  return <div className="sb-live" ref={area} tabIndex={0}
    onFocus={() => setFocused(true)}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) release(); }}
    onPointerDown={e => {
      if (!(e.target as HTMLElement).closest("button,input,label")) area.current?.focus();
      setFocused(true);
    }}
    onKeyDown={e => keyboard(e, "down")} onKeyUp={e => keyboard(e, "up")}>
    <div className="sb-main">
      <div className="sb-strip">
        {m.views.map(v => <button key={v.id} className={"btn" + (v === selected ? " primary" : "")}
          onClick={() => setChoice(v.id)}>{v.label || v.id}</button>)}
        {m.revision && <button className={"btn" + (!selected ? " primary" : "")}
          onClick={() => setChoice("__3d")}>三维同步</button>}
        <span className="sb-spacer" />
        {m.upload && <label className="btn">{uploading ? "正在加载…" : "上传场景到本地服务"}
          <input hidden disabled={uploading} type="file" accept=".zip,.tar.gz,.tgz"
            onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void upload(file); }} />
        </label>}
      </div>
      <div className="sb-stage">
        {selected ? <Camera key={selected.id + ":" + (m.revision ?? "")} url={base + "/views/" + encodeURIComponent(selected.id)}
          session={m.session} format={selected.format}
          freeCamera={selected.id === "main" ? m.freeCamera : undefined} />
          : m.revision ? <ThreeView key={m.revision} url={base + "/geometry/" + m.revision}
            session={m.session} frame={frame} /> : "服务未提供画面"}
      </div>
      <div className="sb-strip">
        <strong>{focused ? "控制已激活" : "点击画面激活控制"}</strong>
        {selected
          ? (selected.id === "main" && m.freeCamera && "拖动旋转 · 右键/Shift 拖动平移 · 滚轮缩放 · 双击重置")
          : m.revision && "左键旋转 · 右键平移 · 滚轮缩放"}
        <span className="sb-spacer" />{m.scene}
      </div>
    </div>
    <aside>
      <h3>{state.model || "本地服务"}</h3>
      <div className="sb-meta">
        <b>{state.running == null ? "等待状态" : state.running ? "运行中" : "已暂停"}</b>
        {state.inferMs != null && <span>{state.inferMs} ms</span>}
        {state.steps != null && <span>步数 {state.steps}</span>}
        {state.tokens && <span>Token {state.tokens.join(" × ")}</span>}
        {state.base && <span className="mono">位置 {state.base.map(v => v.toFixed(2)).join(", ")}</span>}
        {state.box && <span className="mono">盒子 {state.box.map(v => v.toFixed(3)).join(", ")}</span>}
      </div>
      {keyGroups.length > 0 && <h4>关键按键</h4>}
      {keyGroups.map(g => g.action === "reset" ? (
        <button type="button" className="sb-key" key={g.action} disabled={uploading}
          onClick={() => triggerBinding(g.binding)}>
          <span>{g.label}</span>
          <span className="sb-keys">{g.keys.map(k => <kbd key={k}>{k}</kbd>)}</span>
        </button>
      ) : (
        <div className="sb-key static" key={g.action}>
          <span>{g.label}</span>
          <span className="sb-keys">{g.keys.map(k => <kbd key={k}>{k}</kbd>)}</span>
        </div>
      ))}
      {m.gamepad && <p>{m.gamepad === "host" ? "手柄由本地服务采集" : pad ? `手柄 · ${pad}` : "手柄：点击画面后按任一键唤醒"}</p>}
      <h4>操作记录 · 回执 {state.ack ?? "—"}</h4>
      {log.map((entry, i) => <p key={i}>{entry}</p>)}
    </aside>
  </div>;
}
