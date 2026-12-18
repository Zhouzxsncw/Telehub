import { useCallback, useEffect, useRef, useState } from "react";
import type { ViewportFrame } from "./WasmSimulator";

export type Binding = {
  device: "keyboard" | "gamepad";
  code: string;
  label: string;
  modifiers?: string[];
  trigger?: "down" | "hold" | "up";
  action?: string;
};

export type Manifest = {
  version: number;
  session: string;
  scene?: string;
  revision?: string;
  upload?: boolean;
  gamepad?: "browser" | "host";
  views: { id: string; label?: string; format: "jpeg" | "mjpeg" }[];
  bindings: Binding[];
  freeCamera?: { lookat: number[]; distance: number; azimuth: number; elevation: number };
};

type State = {
  model?: string;
  running?: boolean;
  event?: string;
  ack?: number;
  steps?: number;
  inferMs?: number;
  tokens?: number[];
  base?: number[];
  box?: number[];
  walking?: boolean;
};

export const api = "/sandbox/v1";

export function decode(value: string) {
  return Uint8Array.from(atob(value), c => c.charCodeAt(0)).buffer;
}

function valid(m: Manifest) {
  const nonempty = (s: unknown) => typeof s === "string" && s.length > 0;
  return m.version === 1 && nonempty(m.session) &&
    (!m.scene || nonempty(m.scene)) && (!m.revision || /^[a-z0-9_-]+$/i.test(m.revision)) &&
    Array.isArray(m.views) && m.views.every(v => nonempty(v.id) && (!v.label || nonempty(v.label)) &&
      ["jpeg", "mjpeg"].includes(v.format)) &&
    Array.isArray(m.bindings) && m.bindings.every(b =>
      ["gamepad", "keyboard"].includes(b.device) && nonempty(b.code) && nonempty(b.label) &&
      (!b.modifiers || (Array.isArray(b.modifiers) && b.modifiers.every(nonempty))) &&
      (!b.trigger || ["hold", "up", "down"].includes(b.trigger))) &&
    (!m.freeCamera || (Array.isArray(m.freeCamera.lookat) && m.freeCamera.lookat.length === 3 &&
      m.freeCamera.lookat.every(Number.isFinite) &&
      [m.freeCamera.distance, m.freeCamera.azimuth, m.freeCamera.elevation].every(Number.isFinite)));
}

export function useSandbox(endpoint: string) {
  const [manifest, setManifest] = useState<Manifest>();
  const [state, setState] = useState<State>({});
  const [status, setStatus] = useState("等待连接");
  const [legacy, setLegacy] = useState(false);
  const [error, setError] = useState("");
  const frame = useRef<ViewportFrame | null>(null);
  const transmit = useRef<(type: string, fields?: object) => void>(() => {});
  const send = useCallback((type: string, fields?: object) => transmit.current(type, fields), []);

  useEffect(() => {
    setLegacy(false);
    setManifest(undefined);
    setState({});
    setError("");
    frame.current = null;
    setStatus("等待连接");
    if (!endpoint) return;
    let disposed = false;
    let ws: WebSocket | undefined;
    let retry = 0, timer = 0, heartbeat = 0;
    const connect = () => {
      if (disposed) return;
      setStatus("等待服务");
      const socket = new WebSocket(endpoint.replace(/^http/, "ws") + api + "/ws");
      ws = socket;
      let last = Date.now(), seq = 0;
      let active: Manifest | undefined;
      let rejected = false;
      socket.onopen = () => {
        if (disposed) return;
        setStatus("协商中");
        socket.send(JSON.stringify({ type: "hello", version: 1 }));
      };
      transmit.current = (type, fields) => {
        if (socket.readyState !== WebSocket.OPEN || !active) return;
        if (socket.bufferedAmount > 256 * 1024) return socket.close();
        socket.send(JSON.stringify({ ...fields, type, session: active.session, seq: ++seq }));
      };
      heartbeat = window.setInterval(() => {
        if (Date.now() - last > 6000) socket.close();
        else send("ping");
      }, 1500);
      socket.onmessage = ({ data }) => {
        if (disposed || rejected) return;
        try {
          const msg = JSON.parse(data);
          last = Date.now();
          if (msg.type === "manifest") {
            if (!valid(msg)) throw new Error("版本、键位或画面格式不兼容");
            if (active?.revision !== msg.revision) frame.current = null;
            active = msg;
            retry = 0;
            setManifest(msg);
            setStatus("已连接");
            setError("");
          } else if (msg.type === "error") setError(String(msg.message));
          else if (active && msg.type === "state") {
            setState({
              model: String(msg.model ?? ""), running: msg.running, event: String(msg.event ?? ""),
              ack: Number(msg.ack ?? 0), steps: Number(msg.steps ?? 0),
              inferMs: msg.inferMs == null ? undefined : Number(msg.inferMs),
              tokens: Array.isArray(msg.tokens) ? msg.tokens.map(Number) : undefined,
              base: Array.isArray(msg.base) ? msg.base.map(Number) : undefined,
              box: Array.isArray(msg.box) ? msg.box.map(Number) : undefined,
              walking: typeof msg.walking === "boolean" ? msg.walking : undefined,
            });
          } else if (msg.type === "frame" && active?.revision && active.revision === msg.revision) {
            const transforms = new Float32Array(decode(msg.transforms));
            const [x, y, z, w, a, b, c] = msg.qpos ?? [];
            if (!transforms.length || transforms.length % 12 || !transforms.every(Number.isFinite)) {
              throw new Error("三维姿态帧无效");
            }
            frame.current = {
              transforms, pelvisX: x ?? 0, pelvisY: y ?? 0, pelvisHeight: z ?? 0,
              headingDegrees: c == null ? 0 : Math.atan2(2*(w*c+a*b), 1-2*(b*b+c*c))*180/Math.PI,
            };
          }
        } catch (e) {
          rejected = true;
          setError(String(e));
          socket.close();
        }
      };
      socket.onclose = async ({ code }) => {
        if (disposed) return;
        clearInterval(heartbeat);
        setManifest(undefined);
        setState({});
        frame.current = null;
        if (rejected || code === 4002 || code === 4009) {
          setStatus(code === 4009 ? "服务已被占用" : "协议不兼容");
          return;
        }
        if (!active && socket.protocol === "") {
          try {
            const res = await fetch(endpoint, { signal: AbortSignal.timeout(1500), cache: "no-store" });
            const info = await res.json();
            if (!disposed && res.ok && typeof info.state === "string" &&
              ("harness" in info || "sonic_alive" in info)) {
              setLegacy(true);
              setStatus("兼容模式");
              return;
            }
          } catch { /* 服务尚未启动 */ }
        }
        if (disposed) return;
        const delay = Math.min(8, 2 ** retry++);
        setStatus("等待服务 · " + delay + " 秒后重试");
        timer = window.setTimeout(connect, delay * 1000);
      };
    };
    connect();
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearInterval(heartbeat);
      send("release_all");
      transmit.current = () => {};
      ws?.close();
    };
  }, [endpoint, send]);
  return { status, manifest, state, legacy, frame, send, error, setError };
}
