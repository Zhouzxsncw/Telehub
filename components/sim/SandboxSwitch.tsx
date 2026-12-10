"use client";

import { useEffect, useState } from "react";
import WasmSimulator from "@/components/sim/WasmSimulator";
import LocalGpuView from "@/components/sim/LocalGpuView";

const MODE_STORAGE_KEY = "telehub_sandbox_route";
const URL_STORAGE_KEY = "telehub_local_gpu_url";

export default function SandboxSwitch() {
  const [route, setRoute] = useState<"gpu" | "wasm">("gpu");
  const [gpuOnline, setGpuOnline] = useState<boolean | null>(null);

  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(MODE_STORAGE_KEY);
      if (saved === "wasm" || saved === "gpu") {
        setRoute(saved);
      }
    } catch {
      // ignore
    }

    // Lightweight one-shot probe to show live status badge and auto-fallback to WASM if user never chose GPU.
    let target = `http://${window.location.hostname || "127.0.0.1"}:15560`;
    try {
      const custom = window.localStorage.getItem(URL_STORAGE_KEY);
      if (custom && custom.trim()) target = custom.trim().replace(/\/+$/, "");
    } catch {
      // ignore
    }

    const ctrl = new AbortController();
    const timeout = window.setTimeout(() => ctrl.abort(), 900);
    fetch(target, { cache: "no-store", signal: ctrl.signal })
      .then((r) => {
        const ok = r.ok;
        setGpuOnline(ok);
        if (!saved) setRoute(ok ? "gpu" : "wasm");
      })
      .catch(() => {
        setGpuOnline(false);
        if (!saved) setRoute("wasm");
      })
      .finally(() => window.clearTimeout(timeout));

    return () => {
      ctrl.abort();
      window.clearTimeout(timeout);
    };
  }, []);

  const choose = (next: "gpu" | "wasm") => {
    setRoute(next);
    try {
      window.localStorage.setItem(MODE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  };

  return (
    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div
          style={{
            display: "inline-flex",
            gap: 3,
            padding: 3,
            borderRadius: 999,
            border: "1px solid var(--line)",
            background: "var(--surface)",
          }}
        >
          <button
            type="button"
            className={`btn${route === "gpu" ? " primary" : ""}`}
            style={{ borderRadius: 999, padding: "4px 12px", fontSize: 12 }}
            onClick={() => choose("gpu")}
          >
            本地 GPU（SONIC + 双 VLA）
          </button>
          <button
            type="button"
            className={`btn${route === "wasm" ? " primary" : ""}`}
            style={{ borderRadius: 999, padding: "4px 12px", fontSize: 12 }}
            onClick={() => choose("wasm")}
          >
            本地 WASM（零 GPU 离线预览）
          </button>
        </div>

        <span className={`chip ${gpuOnline ? "ok" : ""}`} style={{ fontSize: 11.5 }}>
          <span className="dot" />
          {gpuOnline === null
            ? "正在探测本机 GPU 服务 (:15560)…"
            : gpuOnline
              ? "本机 GPU 桥接在线 (:15560)"
              : "本机 GPU 未启动（可先用 WASM 或运行 restart_all.sh）"}
        </span>
      </div>

      {route === "gpu" ? <LocalGpuView /> : <WasmSimulator />}
    </div>
  );
}
